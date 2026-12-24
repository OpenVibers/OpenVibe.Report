'use strict';
/**
 * The AI meter in Report (plan L40 and L41): the consumer of ai.call.recorded, the ledger, the roll-up job and the
 * three routes.
 */
const assert = require('assert');
const crypto = require('crypto');
const { signDeliveryV2 } = require('openvibe-sdk/events');
const { serviceAuth } = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const { createAiUsageJobs } = require('../server/jobs/ai-usage');

const SECRET = 'test-report-events-secret-32-characters-long';
const ISSUER = 'https://openvibe.network';
const NOW = Date.parse('2026-10-31T12:00:00.000Z');
const SUBJECT = 'usr_01J0000000000000000000000A';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/** A service token for the operator route. */
function token(cap) {
    const now = Math.floor(NOW / 1000);   // the app's own clock: the token is minted for it
    return serviceAuth.signServiceToken({
        iss: ISSUER, sub: 'svc:operator', actor_type: 'service', aud: ['openvibe.report'], cap, ns: ['*'],
        iat: now, exp: now + 300, jti: 'tok_aiusage_' + String(now).slice(-6),
    }, privateKey);
}

/** One ai.call.recorded event (the shape OpenVibe.AI publishes). */
function usageEvent(over = {}) {
    return {
        event_id: 'evt_AIUSAGE001',
        event_type: 'ai.call.recorded',
        source: 'ai',
        occurred_at: '2026-10-31T10:00:00.000Z',
        payload: {
            subject: SUBJECT, attribution: 'site:design', surface: 'ai.generate', system: 'ai',
            provider: 'anthropic', model: 'claude-sonnet-4-5', effort: null,
            paid_by: 'own_key', paid_by_detail: 'anthropic ...a1b2',
            input: 200, output: 80, reasoning: 0, cache_read: 800, cache_write: 0, cache_write_ttl: null,
            images: 0, audio_seconds: 0, video_seconds: 0,
            list_cost_usd: 0.0021, charged_usd: 0, fee_usd: 0, cache_saved_usd: 0.0012,
            price_source: 'models', price_date: '2026-10-31',
            latency_ms: 1200, ttft_ms: 300, attempts: 1, outcome: 'succeeded',
            run_id: 'run_01JAB2C3D4E5F6G7H8J9K0MNPQ', turn_id: null, at: '2026-10-31T10:00:00.000Z',
            ...over,
        },
    };
}

/** A signed delivery, the way OpenVibe.Events sends one. */
function delivery(event) {
    const raw = JSON.stringify({ event });
    const ts = Math.floor(NOW / 1000);
    return { raw, headers: { 'content-type': 'application/json', 'x-openvibe-timestamp': String(ts), 'x-openvibe-signature-v2': signDeliveryV2(raw, SECRET, ts) } };
}

(async () => {
    const t = await boot({ db: true, now: () => NOW, env: { REPORT_EVENTS_SECRET: SECRET, OV_NETWORK_PUBLIC_KEY: publicKey } });
    const db = t.ctx.store.db;
    try {
        await check('a signed ai.call.recorded is stored once, and a replay is a duplicate', async () => {
            const d = delivery(usageEvent());
            const first = await t.get('/internal/events', { method: 'POST', headers: d.headers, body: d.raw });
            assert.strictEqual(first.status, 200, first.text);
            assert.strictEqual(first.json().outcome, 'usage:recorded', first.text);
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage'), 1);
            const again = await t.get('/internal/events', { method: 'POST', headers: d.headers, body: d.raw });
            assert.strictEqual(again.status, 200, again.text);
            assert.strictEqual(again.json().duplicate, true, again.text);
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage'), 1, 'one row');
            assert.strictEqual(await db.value("SELECT COUNT(*)::int AS n FROM report_events WHERE topic = 'ai.call.recorded'"), 0,
                'no raw copy naming the person outlives its record');
        });

        await check('the same run under another event id is still one record', async () => {
            const d = delivery(usageEvent({ input: 999 }));
            const other = { ...usageEvent({ input: 999 }), event_id: 'evt_AIUSAGE002' };
            const d2 = delivery(other);
            const r = await t.get('/internal/events', { method: 'POST', headers: d2.headers, body: d2.raw });
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.json().outcome, 'usage:duplicate', 'the run is counted once');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage'), 1);
        });

        await check('the roll-up job writes the day rows, and the job is off under drill mode', async () => {
            const jobs = createAiUsageJobs({ config: t.config, store: t.ctx.store, now: () => NOW });
            const out = await jobs.runOnce();
            assert.strictEqual(out.days, 1, 'one day rolled up');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage_days'), 1);
            const again = await jobs.runOnce();
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage_days'), 1, 'the second pass counts nothing twice');
            const drilled = createAiUsageJobs({ config: { ...t.config, drill: true }, store: t.ctx.store, now: () => NOW });
            assert.strictEqual((await drilled.runOnce()).skipped, 'drill', 'a drill never changes the numbers');
        });

        await check('the open route answers the totals and names nobody', async () => {
            const r = await t.get('/api/v1/ai/usage/open');
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            assert.strictEqual(body.calls, 1, 'one call');
            assert.strictEqual(body.tokens.cache_read, 800, 'the cache read is counted');
            assert.strictEqual(body.own_key_calls, 1, 'the own key paid for it');
            assert.ok(body.spend_by_week.length >= 1, 'the spend by week is there');
            const text = JSON.stringify(body);
            for (const leak of ['usr_', 'site:design', 'anthropic', 'a1b2', SUBJECT]) {
                assert.ok(!text.includes(leak), 'the open route names nobody: ' + leak);
            }
        });

        await check('the operator route needs a service token with report.ai_usage.read', async () => {
            const none = await t.get('/api/v1/ai/usage');
            assert.strictEqual(none.status, 401, 'no token');
            const wrong = await t.get('/api/v1/ai/usage', { headers: { authorization: 'Bearer ' + token(['report.other.read']) } });
            assert.strictEqual(wrong.status, 403, 'the wrong capability');
            const ok = await t.get('/api/v1/ai/usage?group=site', { headers: { authorization: 'Bearer ' + token(['report.ai_usage.read']) } });
            assert.strictEqual(ok.status, 200, ok.text);
            const body = ok.json();
            assert.strictEqual(body.group, 'site');
            assert.strictEqual(body.usage.length, 1, 'one site');
            assert.strictEqual(body.usage[0].key, 'site:design');
            assert.strictEqual(body.usage[0].people, 'fewer than 10', 'a group with fewer than ten people does not count them');
            assert.strictEqual(body.totals.calls, 1);
        });

        await check('the route for a person refuses a caller with no session, privately', async () => {
            const r = await t.get('/api/v1/me/ai/usage');
            assert.strictEqual(r.status, 401, r.text);
            assert.strictEqual(r.json().code, 'auth.sign_in_required');
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
        });

        await check('one cutoff: a call and its raw copy expire together, even when their timestamps straddle midnight UTC', async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const store = t.ctx.store;
            const floor = aiUsage.rawFloor(NOW);
            assert.strictEqual(floor, '2026-08-02', 'the retention keeps 90 days back from the clock');
            // Synthetic timestamps a second either side of the cutoff's midnight: the call's own time (payload.at)
            // decides its record's day, the envelope's occurred_at was what dated the copy.
            const pairs = [
                { run: 'run_straddle_old', at: '2026-08-01T23:59:30.000Z', occurred: '2026-08-02T00:00:30.000Z' },
                { run: 'run_straddle_new', at: '2026-08-02T00:00:30.000Z', occurred: '2026-08-01T23:59:30.000Z' },
            ];
            for (const p of pairs) {
                await store.tx((tx) => aiUsage.recordUsage(tx, { subject: SUBJECT, system: 'ai', run_id: p.run, provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 1, output: 1, at: p.at }, { occurredAt: p.occurred }));
                await db.prepare("INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES (?, 'ai', 'ai.call.recorded', ?, ?::jsonb)")
                    .run(`evt_${p.run}`, p.occurred, JSON.stringify({ subject: SUBJECT, system: 'ai', run_id: p.run, at: p.at }));
            }
            // A copy whose record is already gone (or never matched one) never outlives it.
            await db.prepare("INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES ('evt_orphan_copy', 'ai', 'ai.call.recorded', '2026-10-30T10:00:00Z', ?::jsonb)")
                .run(JSON.stringify({ subject: SUBJECT, system: 'ai', run_id: 'run_without_record' }));

            // Before any prune: the expired record is already out of the export.
            const before = await aiUsage.exportFor(store, SUBJECT, { now: NOW });
            const runs = (list) => list.map((r) => r.run_id).sort();
            assert.ok(!runs(before.records).includes('run_straddle_old'), 'an expired raw record is not exported before the prune removes it');
            assert.ok(runs(before.records).includes('run_straddle_new'), 'a record on the cutoff day is exported');

            const out = await createAiUsageJobs({ config: t.config, store, now: () => NOW }).runOnce();
            assert.strictEqual(out.raw_pruned, 1, JSON.stringify(out));
            assert.strictEqual(out.events_pruned, 2, JSON.stringify(out));
            const records = await db.prepare("SELECT run_id FROM report_ai_usage WHERE run_id LIKE 'run_straddle_%' ORDER BY run_id").all();
            const copies = await db.prepare("SELECT payload->>'run_id' AS run_id FROM report_events WHERE topic = 'ai.call.recorded' ORDER BY 1").all();
            assert.deepStrictEqual(records.map((r) => r.run_id), ['run_straddle_new'], 'the record before the cutoff went, the one on it stayed');
            assert.deepStrictEqual(copies.map((r) => r.run_id), ['run_straddle_new'], 'each copy went or stayed with its own record');
        });

        await check('ADR-033: the records and the roll-ups leave with the account', async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const store = t.ctx.store;
            const exported = await aiUsage.exportFor(store, SUBJECT, { now: NOW });
            assert.strictEqual(exported.records.length, 2, 'the records inside the retention are exported');
            assert.strictEqual(exported.days.length, 3, 'the roll-ups are exported (the day kept for good too)');
            assert.ok(!JSON.stringify(exported).includes('anthropic ...a1b2') === false, 'the export keeps what the record says');
            const erased = await aiUsage.eraseFor(store, SUBJECT);
            assert.strictEqual(erased.records, 2, 'the records are erased');
            assert.strictEqual(erased.days, 3, 'the roll-ups are erased');
            assert.strictEqual(erased.events, 1, 'the raw copy is erased');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage'), 0);
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage_days'), 0);
        });

        await check('a 30-day retention in a zone far from UTC: one cutoff, both subject forms before cleanup, and the erasure stays', async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const { recordEvent } = require('../server/analytics/ingest');
            const store = t.ctx.store;
            const S = 'usr_01J0000000000000000000000B';
            const RET = 30;
            const runs = (list) => list.map((r) => r.run_id).sort();
            const prevTz = process.env.TZ;
            process.env.TZ = 'Pacific/Kiritimati';
            await db.exec("SET TIME ZONE 'Pacific/Kiritimati'");
            try {
                assert.strictEqual(aiUsage.rawFloor(NOW, RET), '2026-10-01', 'the cutoff is a UTC day, whatever the zone');
                const rec = (who, run, at) => store.tx((tx) => aiUsage.recordUsage(tx, { subject: who, system: 'ai', run_id: run, provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 1, output: 1, at }));
                await rec(S, 'run_b_cutoff_day', '2026-10-01T00:00:30.000Z');
                await rec(`user:${S}`, 'run_b_user_form', '2026-10-20T10:00:00.000Z');
                await rec(S, 'run_b_expired', '2026-09-30T23:59:30.000Z');
                // Before any cleanup: the export reads both forms and nothing before the cutoff.
                const before = await aiUsage.exportFor(store, S, { now: NOW, retentionDays: RET });
                assert.deepStrictEqual(runs(before.records), ['run_b_cutoff_day', 'run_b_user_form'], 'both forms inside the retention, the expired one out');
                const jobs = createAiUsageJobs({ config: { ...t.config, jobs: { ...t.config.jobs, aiUsageRetentionDays: RET } }, store, now: () => NOW });
                const out = await jobs.runOnce();
                assert.ok(!out.error, JSON.stringify(out));
                const left = await db.many("SELECT run_id FROM report_ai_usage WHERE run_id LIKE 'run_b_%' ORDER BY run_id");
                assert.deepStrictEqual(runs(left), ['run_b_cutoff_day', 'run_b_user_form'], 'the prune keeps the same days the export answered for');
                const after = await aiUsage.exportFor(store, S, { now: NOW, retentionDays: RET });
                assert.deepStrictEqual(runs(after.records), runs(before.records), 'the export is the same before and after the cleanup');

                const erased = await aiUsage.eraseFor(store, S);
                assert.strictEqual(erased.records, 2, JSON.stringify(erased));
                const late = await recordEvent(store, { event_id: 'evt_b_late', event_type: 'ai.call.recorded', source: 'ai', occurred_at: '2026-10-31T11:00:00.000Z',
                    payload: { subject: `user:${S}`, system: 'ai', run_id: 'run_b_late', provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 1, output: 1, at: '2026-10-31T11:00:00.000Z' } });
                assert.strictEqual(late.outcome, 'usage:erased', 'a call delivered after the erasure is refused, in either form');
                await db.exec("INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES ('evt_b_n1', 'ai', 'ai.call.recorded', now(), $1::jsonb)",
                    [JSON.stringify({ subject: S, system: 'ai', run_id: 'run_b_n1' })]);
                await jobs.runOnce();
                assert.strictEqual(await db.value("SELECT COUNT(*)::int AS n FROM report_ai_usage WHERE subject = ANY($1::text[])", [[S, `user:${S}`]]), 0, 'no record');
                assert.strictEqual(await db.value("SELECT COUNT(*)::int AS n FROM report_ai_usage_days WHERE subject = ANY($1::text[])", [[S, `user:${S}`]]), 0, 'the roll-up after it names nobody erased');
                assert.strictEqual(await db.value("SELECT COUNT(*)::int AS n FROM report_events WHERE payload->>'subject' = ANY($1::text[])", [[S, `user:${S}`]]), 0, "an older release's raw copy is refused");
            } finally {
                await db.exec('RESET TIME ZONE');
                if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
            }
        });

        await check("a 30-day retention: the person's AI accounts and largest jobs read from the same cutoff, before any cleanup", async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const store = t.ctx.store;
            const S = 'usr_01J0000000000000000000000C';
            const RET = 30;
            const ledger = aiUsage.createAiUsage({ store, now: () => NOW, retentionDays: RET });
            const rec = (run, at, cost) => store.tx((tx) => aiUsage.recordUsage(tx, { subject: S, system: 'ai', run_id: run, provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', paid_by_detail: 'anthropic ...c0c0', input: 1, output: 1, list_cost_usd: cost, price_source: 'models', at }));
            await rec('run_c_cutoff_day', '2026-10-01T00:00:30.000Z', 0.25);
            await rec('run_c_expired', '2026-09-30T23:59:30.000Z', 0.75);
            const largest = await ledger.largestForPerson({ subject: S, from: '2026-01-01' });
            assert.strictEqual(largest.from, aiUsage.rawFloor(NOW, RET), 'the answer starts at the cutoff');
            assert.deepStrictEqual(largest.calls.map((c) => c.cost_usd), [0.25], 'an expired, not yet pruned call is not listed');
            await assert.rejects(() => ledger.largestForPerson({ subject: S, from: '2026-09-01', to: '2026-09-30' }), /kept 30 days/);
            const accounts = await ledger.accountsForPerson({ subject: S, from: '2026-01-01' });
            assert.strictEqual(accounts.from, aiUsage.rawFloor(NOW, RET));
            assert.deepStrictEqual(accounts.accounts.map((a) => [a.calls, a.value_usd]), [[1, 0.25]], 'the expired call is not counted');
            await aiUsage.eraseFor(store, S);
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
