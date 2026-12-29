'use strict';
/**
 * The AI meter in Report (plan L40 and L41): the consumer of ai.call.recorded, the ledger, the roll-up job and the
 * three routes.
 */
const assert = require('assert');
const crypto = require('crypto');
const { signDeliveryV2 } = require('openvibe-sdk/events');
const contracts = require('openvibe-contracts');
const { serviceAuth } = contracts;
const { boot, check, done } = require('./helpers/boot');
const { createAiUsageJobs } = require('../server/jobs/ai-usage');

const SECRET = 'test-report-events-secret-32-characters-long';
const ISSUER = 'https://openvibe.network';
const NOW = Date.parse('2026-10-31T12:00:00.000Z');
const SUBJECT = 'usr_01J0000000000000000000000A';
// The S10 checks run after SUBJECT's account is erased, and an erasure stays (migrations/0023): their own person.
const S10_SUBJECT = 'usr_01J0000000000000000000000D';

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
            assert.ok(!('cost_per_call' in body.usage[0]), 'legacy operator rows keep their published shape, no cost_per_call');
            const cv = contracts.validate('report.ai-usage-result@1', body);
            assert.ok(cv.valid, 'legacy operator response matches report.ai-usage-result@1: ' + JSON.stringify(cv.errors));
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

        await check('S10: effort survives the roll-up and answers as an effort-versus-cost group', async () => {
            const post = async (event) => {
                const d = delivery(event);
                const r = await t.get('/internal/events', { method: 'POST', headers: d.headers, body: d.raw });
                assert.strictEqual(r.status, 200, r.text);
                assert.strictEqual(r.json().outcome, 'usage:recorded', r.text);
            };
            await post({ ...usageEvent({ subject: S10_SUBJECT, run_id: 'run_EFFORTLOW000000000001', effort: 'low', charged_usd: 0.001, list_cost_usd: 0.002 }), event_id: 'evt_EFFORT001' });
            await post({ ...usageEvent({ subject: S10_SUBJECT, run_id: 'run_EFFORTLOW000000000002', effort: 'low', charged_usd: 0.001, list_cost_usd: 0.002 }), event_id: 'evt_EFFORT002' });
            await post({ ...usageEvent({ subject: S10_SUBJECT, run_id: 'run_EFFORTHIGH00000000001', effort: 'high', charged_usd: 0.004, list_cost_usd: 0.008 }), event_id: 'evt_EFFORT003' });
            await post({ ...usageEvent({ subject: S10_SUBJECT, run_id: 'run_EFFORTNONE00000000001', effort: null, charged_usd: 0 }), event_id: 'evt_EFFORT004' });
            const jobs = createAiUsageJobs({ config: t.config, store: t.ctx.store, now: () => NOW });
            await jobs.runOnce();
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_ai_usage_days'), 3, 'one roll-up row per rung, the empty rung apart');

            const none = await t.get('/api/v1/ai/usage?group=effort');
            assert.strictEqual(none.status, 401, 'no token, no effort rows');
            const wrong = await t.get('/api/v1/ai/usage?group=effort', { headers: { authorization: 'Bearer ' + token(['report.other.read']) } });
            assert.strictEqual(wrong.status, 403, 'the wrong capability gets no effort rows');
            const bogus = await t.get('/api/v1/ai/usage?group=bogus', { headers: { authorization: 'Bearer ' + token(['report.ai_usage.read']) } });
            assert.strictEqual(bogus.status, 422, 'an unknown group is still refused');

            const ok = await t.get('/api/v1/ai/usage?group=effort', { headers: { authorization: 'Bearer ' + token(['report.ai_usage.read']) } });
            assert.strictEqual(ok.status, 200, ok.text);
            const body = ok.json();
            assert.strictEqual(body.group, 'effort');
            assert.deepStrictEqual(body.usage.map((r) => r.key), ['', 'high', 'low'], 'every rung, the unrecorded one first');
            const byKey = Object.fromEntries(body.usage.map((r) => [r.key, r]));
            assert.strictEqual(byKey.low.calls, 2);
            assert.strictEqual(byKey.low.charged_usd, 0.002);
            assert.strictEqual(byKey.low.cost_per_call, 0.001, 'the low rung costs a tenth of a cent a call');
            assert.strictEqual(byKey.high.calls, 1);
            assert.strictEqual(byKey.high.cost_per_call, 0.004, 'the high rung costs more a call: the comparison S10 asks for');
            assert.strictEqual(byKey[''].calls, 1);
            assert.strictEqual(body.totals.calls, 4);
            assert.ok(!('cost_per_call' in body.totals), 'totals keep the published shape');
            for (const r of body.usage) assert.deepStrictEqual(Object.keys(r).sort(), ['audio_seconds','cache_read','cache_saved_usd','cache_write','calls','charged_usd','cost_per_call','fee_usd','group','images','input','key','list_cost_usd','output','people','reasoning','video_seconds'].sort(), 'effort rows are the legacy row plus cost_per_call (the updated shape)');
            const ev = contracts.validate('report.ai-usage-result@2', body);
            assert.ok(ev.valid, 'the real effort operator response matches report.ai-usage-result@2: ' + JSON.stringify(ev.errors));
        });

        await check('S10: a person can read their own calls by effort, and no other group slips in', async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const mine = await aiUsage.personUsage(t.ctx.store, { subject: S10_SUBJECT, group: 'effort', now: NOW });
            assert.deepStrictEqual(mine.rows.map((r) => r.key), ['high', 'low', 'unknown'], 'the empty rung reads unknown for a person');
            const byKey = Object.fromEntries(mine.rows.map((r) => [r.key, r]));
            assert.strictEqual(byKey.low.calls, 2);
            assert.strictEqual(byKey.low.cost_per_call, 0.001, 'personal effort rows carry cost_per_call too');
            assert.strictEqual(byKey.high.calls, 1);
            assert.strictEqual(byKey.high.cost_per_call, 0.004);
            assert.ok(!('cost_per_call' in mine.totals) && !('cost_per_call' in mine.by_paid_by.own_key), 'personal totals keep the published measure shape');
            const legacy = await aiUsage.personUsage(t.ctx.store, { subject: S10_SUBJECT, group: 'model', now: NOW });
            assert.ok(legacy.rows.every((r) => !('cost_per_call' in r)), 'legacy personal rows keep their published shape');
            await assert.rejects(() => aiUsage.personUsage(t.ctx.store, { subject: S10_SUBJECT, group: 'bogus', now: NOW }), RangeError);
        });

        // The review's case: a rung whose calls came without a price has charged_usd 0, so charged_usd / calls is $0 a
        // call, a price the meter never learned. Both closed contracts need a number there; the answers say it is a
        // floor (some calls unpriced) or not known (all of them), the operator's in a header, the person's in a line.
        await check('S10 unpriced rungs: cost per call is at least, or not known, never an unqualified $0', async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const U = 'usr_01J0000000000000000000S10P';
            const DAY = '2026-10-29';
            const at = DAY + 'T10:00:00.000Z';
            const unpriced = { price_source: '', list_cost_usd: 0, charged_usd: 0, cache_saved_usd: 0, paid_by: 'openvibe_key' };
            let n = 0;
            const post = async (over) => {
                n += 1;
                const d = delivery({ ...usageEvent({ subject: U, at, run_id: `run_S10UNPRICED${String(n).padStart(12, '0')}`, ...over }), event_id: `evt_S10UNPRICED${n}`, occurred_at: at });
                const r = await t.get('/internal/events', { method: 'POST', headers: d.headers, body: d.raw });
                assert.strictEqual(r.json().outcome, 'usage:recorded', r.text);
            };
            await post({ effort: 'low', charged_usd: 0 });                       // a typed $0 is a price
            await post({ effort: 'medium', charged_usd: 0.003, list_cost_usd: 0.004 });
            await post({ effort: 'medium', ...unpriced });
            await post({ effort: 'max', ...unpriced });
            const jobs = createAiUsageJobs({ config: t.config, store: t.ctx.store, now: () => NOW });
            await jobs.runOnce();
            const operator = async (q) => {
                const r = await t.get('/api/v1/ai/usage?' + q, { headers: { authorization: 'Bearer ' + token(['report.ai_usage.read']) } });
                assert.strictEqual(r.status, 200, r.text);
                return r;
            };
            const r = await operator(`group=effort&from=${DAY}&to=${DAY}`);
            const body = r.json();
            const byKey = Object.fromEntries(body.usage.map((x) => [x.key, x]));
            assert.deepStrictEqual(Object.keys(byKey).sort(), ['low', 'max', 'medium']);
            assert.deepStrictEqual(JSON.parse(r.headers.get('openvibe-unpriced-calls')), { max: 1, medium: 1 },
                'the rungs whose $0 charge is not a known one are named beside the body');
            assert.strictEqual(byKey.low.cost_per_call, 0, 'a typed $0 is a verified $0 a call');
            assert.ok(!('low' in JSON.parse(r.headers.get('openvibe-unpriced-calls'))), 'the priced rung is not named');
            assert.strictEqual(byKey.medium.cost_per_call, 0.0015, 'charged_usd / calls, the contract figure, a floor here');
            assert.ok(contracts.validate('report.ai-usage-result@2', body).valid, 'the body stays report.ai-usage-result@2');
            const priced = await operator('group=effort&from=2026-10-31&to=2026-10-31');
            assert.strictEqual(priced.headers.get('openvibe-unpriced-calls'), '{}', 'every call priced: said, not left out');
            assert.strictEqual((await operator('group=model')).headers.get('openvibe-unpriced-calls'), null, 'only the effort group carries a cost per call');

            const mine = await aiUsage.personUsage(t.ctx.store, { subject: U, group: 'effort', from: DAY, to: DAY, now: NOW });
            const line = mine.insights.find((l) => /^The cost per call is /.test(l));
            assert.strictEqual(line, 'The cost per call is not known on the max rung and at least $0.0015 on the medium rung: 2 calls there had no price, so their $0 is not a known charge.', mine.insights.join(' | '));
            const ev = contracts.validate('report.ai-usage-me-result@3', aiUsage.contractBody(mine));
            assert.ok(ev.valid, 'the line travels in the published body: ' + JSON.stringify(ev.errors));
            const legacyGroup = await aiUsage.personUsage(t.ctx.store, { subject: U, group: 'model', from: DAY, to: DAY, now: NOW });
            assert.ok(legacyGroup.insights.every((l) => !/cost per call/.test(l)), 'no cost per call, no line about it');

            // LATE: an unpriced call arrives after the priced rung was rolled up; the next pass names that rung too.
            await post({ effort: 'low', ...unpriced, paid_by: 'own_key' });
            await jobs.runOnce();
            const late = await operator(`group=effort&from=${DAY}&to=${DAY}`);
            assert.deepStrictEqual(JSON.parse(late.headers.get('openvibe-unpriced-calls')), { low: 1, max: 1, medium: 1 });
            const lateMine = await aiUsage.personUsage(t.ctx.store, { subject: U, group: 'effort', from: DAY, to: DAY, now: NOW });
            assert.ok(lateMine.insights.some((l) => /at least \$0\.00 on the low rung/.test(l)), lateMine.insights.join(' | '));

            // BORN BEFORE: a roll-up written before the roll-ups kept their evidence (unpriced_calls NULL) is not priced.
            await db.prepare("INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, effort, paid_by, calls, charged_usd, list_cost_usd) VALUES ('2026-10-28', ?, 'site:design', 'ai', 'ai.generate', 'anthropic', 'claude-sonnet-4-5', 'high', 'openvibe_key', 2, 0.004, 0.008)").run(U);
            const old = await operator('group=effort&from=2026-10-28&to=2026-10-28');
            assert.deepStrictEqual(JSON.parse(old.headers.get('openvibe-unpriced-calls')), { high: 2 }, 'no evidence kept: every call counts as unpriced');
        });

        // Unresolved legacy calls (never added to calls or money) live in two places: the roll-up's unresolved_* columns once
        // the cutoff folded them, and raw records at rollup_state 3 before it. The meter across everyone says both.
        await check('the operator and open meters say what their totals may leave out, and an evidence-only bucket is no row', async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const U = 'usr_01J0000000000000000000S10V';
            const DAY = '2026-10-27';
            // What foldUnresolved writes when no saved bucket is left for the key: a row with no confirmed call.
            await db.prepare(`INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, effort, paid_by, calls,
                unresolved_calls, unresolved_unpriced_calls, unresolved_list_cost_usd, unresolved_charged_usd, unresolved_fee_usd)
                VALUES (?::date, ?, 'site:design', 'ai', 'ai.generate', 'anthropic', 'claude-sonnet-4-5', 'low', 'openvibe_key', 0, 1, 0, 0.032, 0.016, 0.004)`).run(DAY, U);
            // A raw record the reconciliation left unresolved, still inside the retention.
            await t.ctx.store.tx((tx) => aiUsage.recordUsage(tx, { system: 'ai', run_id: 'run_S10_STATE3', subject: U, attribution: 'site:design', surface: 'ai.generate', provider: 'anthropic', model: 'claude-sonnet-4-5', effort: 'low', paid_by: 'openvibe_key', input: 1, output: 1, list_cost_usd: 0.01, charged_usd: 0.008, fee_usd: 0.002, price_source: 'models', at: DAY + 'T09:00:00.000Z' }));
            await db.prepare("UPDATE report_ai_usage SET rollup_state = 3 WHERE run_id = 'run_S10_STATE3'").run();
            const auth = { headers: { authorization: 'Bearer ' + token(['report.ai_usage.read']) } };
            const op = await t.get(`/api/v1/ai/usage?group=day&from=${DAY}&to=${DAY}`, auth);
            assert.strictEqual(op.status, 200, op.text);
            assert.deepStrictEqual(op.json().usage, [], 'a bucket of unresolved evidence only is not a day of 0 calls');
            assert.strictEqual(op.headers.get('openvibe-unresolved'), 'calls=2; unpriced_calls=0; list_cost_usd=0.042; charged_usd=0.024; fee_usd=0.006');
            assert.ok(contracts.validate('report.ai-usage-result@1', op.json()).valid, 'the body keeps its contract');
            const other = await t.get('/api/v1/ai/usage?group=day&from=2026-10-31&to=2026-10-31', auth);
            assert.strictEqual(other.headers.get('openvibe-unresolved'), 'calls=0; unpriced_calls=0; list_cost_usd=0; charged_usd=0; fee_usd=0', 'nothing left out is said, not omitted');
            const open = await t.get('/api/v1/ai/usage/open');
            assert.strictEqual(open.status, 200, open.text);
            assert.strictEqual(open.headers.get('openvibe-unresolved'), 'calls=2; unpriced_calls=0; list_cost_usd=0.042; charged_usd=0.024; fee_usd=0.006', 'the open totals cover every day, so does their disclosure');
            assert.ok(/openvibe-unresolved/i.test(open.headers.get('access-control-expose-headers') || ''), 'a browser may read it');
            assert.ok(contracts.validate('report.ai-usage-open-result@1', open.json()).valid);
            // The same reads in the ledger: one statement over both places, so a fold between two reads cannot drop it.
            assert.deepStrictEqual(await aiUsage.unresolvedUsage(t.ctx.store, { from: DAY, to: DAY, subject: U }),
                { calls: 2, unpriced_calls: 0, list_cost_usd: 0.042, charged_usd: 0.024, fee_usd: 0.006 });
            // A failed read of what the totals leave out is a 500, never the totals sent as complete.
            const real = t.ctx.aiUsage.unresolved;
            t.ctx.aiUsage.unresolved = async () => { throw new Error('the unresolved read failed'); };
            try {
                assert.strictEqual((await t.get(`/api/v1/ai/usage?group=day&from=${DAY}&to=${DAY}`, auth)).status, 500, 'operator');
                assert.strictEqual((await t.get('/api/v1/ai/usage/open')).status, 500, 'open');
            } finally { t.ctx.aiUsage.unresolved = real; }
            await db.prepare("DELETE FROM report_ai_usage WHERE run_id = 'run_S10_STATE3'").run();
            await db.prepare('DELETE FROM report_ai_usage_days WHERE subject = ?').run(U);
        });

        await check('S10: matching surviving calls do not reattribute pre-effort history', async () => {
            const aiUsage = require('../server/analytics/ai-usage');
            const store = t.ctx.store;
            // The pre-effort aggregate matches these raw values but carries no receipt membership.
            await store.tx((tx) => aiUsage.recordUsage(tx, { system: 'ai', run_id: 'run_BACKFILLLOW000000001', subject: S10_SUBJECT, attribution: 'site:design', surface: 'ai.generate', provider: 'anthropic', model: 'claude-sonnet-4-5', effort: 'low', paid_by: 'own_key', input: 10, output: 1, list_cost_usd: 0.002, charged_usd: 0.002, at: '2026-08-15T10:00:00.000Z' }));
            await store.tx((tx) => aiUsage.recordUsage(tx, { system: 'ai', run_id: 'run_BACKFILLHIGH00000001', subject: S10_SUBJECT, attribution: 'site:design', surface: 'ai.generate', provider: 'anthropic', model: 'claude-sonnet-4-5', effort: 'high', paid_by: 'own_key', input: 10, output: 1, list_cost_usd: 0.006, charged_usd: 0.006, at: '2026-08-15T11:00:00.000Z' }));
            await db.prepare("INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, effort, paid_by, calls, tokens_input, tokens_output, attempts, charged_usd, list_cost_usd) VALUES ('2026-08-15', ?, 'site:design', 'ai', 'ai.generate', 'anthropic', 'claude-sonnet-4-5', '', 'own_key', 2, 20, 2, 2, 0.008, 0.008)").run(S10_SUBJECT);
            await db.prepare("UPDATE report_ai_usage SET rollup_state = 1 WHERE day = '2026-08-15'").run();
            // Already-pruned: a '' roll-up on 2026-07-01 with no raw left.
            await db.prepare("INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, effort, paid_by, calls, charged_usd, list_cost_usd) VALUES ('2026-07-01', ?, 'site:design', 'ai', 'ai.generate', 'anthropic', 'claude-sonnet-4-5', '', 'own_key', 1, 0, 0)").run(S10_SUBJECT);
            const out = await aiUsage.rollup(store, { days: 1 });
            assert.ok(out.backfilled_days >= 1, 'the legacy candidates are examined outside the 1-day window: ' + JSON.stringify(out));
            const rec = await db.prepare("SELECT effort, calls FROM report_ai_usage_days WHERE day = '2026-08-15' ORDER BY effort").all();
            assert.deepStrictEqual(rec.map((r) => [r.effort, Number(r.calls)]), [['', 2]], 'matching totals do not reassign old effort');
            const retained = await db.prepare("SELECT rollup_state FROM report_ai_usage WHERE day = '2026-08-15'").all();
            assert.deepStrictEqual(retained.map((r) => Number(r.rollup_state)), [3, 3], 'both uncertain receipts are retained');
            const pruned = await db.prepare("SELECT effort, calls FROM report_ai_usage_days WHERE day = '2026-07-01'").all();
            assert.deepStrictEqual(pruned.map((r) => [r.effort, Number(r.calls)]), [['', 1]], 'already-pruned history stays the empty rung: nothing invented');
            const mine = await aiUsage.personUsage(store, { subject: S10_SUBJECT, from: '2026-07-01', to: '2026-07-01', group: 'effort', now: NOW });
            assert.deepStrictEqual(mine.rows.map((r) => r.key), ['unknown'], 'pruned history reads unknown for a person');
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

        await check('unknown-vs-zero: a call without a price or a count is unpriced, never a verified $0 or a whole charge', async () => {
            const ledger = require('../server/analytics/ai-usage');
            const views = require('../server/views');
            const store = t.ctx.store;
            const WHO = 'usr_01J0000000000000000000000E';
            const base = { system: 'ai', subject: WHO, attribution: 'site:design', surface: 'ai.generate', provider: 'openai', outcome: 'succeeded', at: '2026-10-31T10:00:00.000Z' };
            // Priced and charged on the OpenVibe key.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_ev_1', model: 'gpt-5', paid_by: 'openvibe_key', input: 100, output: 10, list_cost_usd: 0.05, charged_usd: 0.06, fee_usd: 0.01, price_source: 'models' }));
            // OpenVibe.AI had no rate card ('unknown'): zeros it never knew, on the OpenVibe key.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_ev_2', model: 'gpt-5', paid_by: 'openvibe_key', input: 200, output: 20, list_cost_usd: 0, charged_usd: 0, fee_usd: 0, price_source: 'unknown' }));
            // No price and no count at all, on the person's own key.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_ev_3', model: 'mystery', paid_by: 'own_key' }));
            const aiUsage = t.ctx.aiUsage;
            const byDay = await aiUsage.forPerson({ subject: WHO, from: '2026-10-25', to: '2026-10-31', group: 'day' });
            assert.deepStrictEqual(byDay.evidence.totals, { unpriced_calls: 2, untokened_calls: 1 }, 'two calls had no price, one had no count');
            assert.strictEqual(byDay.evidence.by_paid_by.openvibe_key.unpriced_calls, 1, 'one paid call had no price');
            assert.ok(!byDay.insights.includes('OpenVibe charged you nothing for these calls.'), 'a charge over an unpriced paid call is not a verified $0');
            assert.ok(!byDay.insights.includes('Your calls cost $0.06, including $0.01 in fees.'), 'nor a whole charge');
            assert.ok(byDay.insights.includes('Your priced calls cost $0.06, including $0.01 in fees; 1 call OpenVibe pays for had no price, so the whole charge is not known.'));
            assert.ok(byDay.insights.includes('No cache savings on the priced calls; for 2 calls without a price they are not known.'));
            assert.ok(byDay.insights.includes('1 call came without a token count; the tokens shown leave it out.'));
            assert.deepStrictEqual(byDay.range, { from: '2026-10-25', to: '2026-10-31', days: 7 }, 'the window the meter answered for');
            assert.strictEqual(byDay.read_at, new Date(NOW).toISOString(), 'when the meter answered');
            // The JSON answer stays the published contract; its insights carry what the evidence means.
            const body = ledger.contractBody(byDay);
            assert.ok(!('evidence' in body) && !('range' in body) && !('read_at' in body));
            const { validate } = require('openvibe-contracts');
            const v = validate('report.ai-usage-me-result@2', body);
            assert.ok(v.valid, JSON.stringify(v.errors));
            const byModel = await aiUsage.forPerson({ subject: WHO, from: '2026-10-25', to: '2026-10-31', group: 'model' });
            assert.deepStrictEqual(byModel.evidence.rows['gpt-5'], { unpriced_calls: 1, untokened_calls: 0 });
            assert.deepStrictEqual(byModel.evidence.rows.mystery, { unpriced_calls: 1, untokened_calls: 1 });
            // The page: the meter's evidence is shown, not a $0 or a whole charge.
            const html = views.you({ user: { username: 'e', display_name: 'E' }, days: 7, ai: byDay, aiModels: byModel, aiRead: { from: '2026-10-25', to: '2026-10-31', at: byDay.read_at } });
            assert.ok(html.includes('<b class="rp-tile-v">$0.05 + 2 unpriced</b>'), 'the cost tile says what it leaves out');
            assert.ok(html.includes('<b class="rp-tile-v">$0.01 + 1 unpriced</b>'), 'the fees tile too');
            assert.ok(html.includes('<b>The OpenVibe key</b> 2 calls \u00b7 $0.06 + 1 unpriced'), 'the paid charge is partial');
            assert.ok(html.includes('<b>Your own keys</b> 1 call \u00b7 no charge'), 'an own key is never charged: a verified no charge');
            assert.ok(html.includes('data-label="Cost">No price<') && html.includes('data-label="Tokens">Not counted<'), 'the model with no evidence');
            assert.ok(html.includes('data-label="Cost">$0.05 + 1 unpriced<'), 'the model with partial evidence');
            assert.ok(!html.includes('data-label="Cost">$0<'), 'no unpriced row reads as a verified $0');
            // The roll-ups keep the evidence; a row rolled up before they did counts its calls as unpriced.
            await ledger.rollupDay(store, '2026-10-31');
            const later = Date.parse('2027-03-01T12:00:00.000Z');
            const rolled = await ledger.personUsage(store, { subject: WHO, from: '2026-10-25', to: '2026-10-31', group: 'day', now: later });
            assert.strictEqual(rolled.source, 'rollups');
            assert.deepStrictEqual(rolled.evidence.totals, { unpriced_calls: 2, untokened_calls: 1 }, 'the roll-ups say the same');
            assert.ok(rolled.rollups_at, 'the roll-ups say when they were rolled up');
            await db.prepare('UPDATE report_ai_usage_days SET unpriced_calls = NULL, untokened_calls = NULL WHERE subject = ?').run(WHO);
            const legacy = await ledger.personUsage(store, { subject: WHO, from: '2026-10-25', to: '2026-10-31', group: 'day', now: later });
            assert.strictEqual(legacy.evidence.totals.unpriced_calls, 3, 'no evidence kept: every call counts as unpriced, never as priced');
            assert.strictEqual(legacy.evidence.totals.untokened_calls, 1, 'the row with no count at all');
        });

        await check('no-rate-card: a call OpenVibe.AI priced with no rate card at all is unpriced, never a verified $0', async () => {
            const ledger = require('../server/analytics/ai-usage');
            const views = require('../server/views');
            const store = t.ctx.store;
            const WHO = 'usr_01J0000000000000000000000F';
            // OpenVibe.AI's publishUsage with no rate card: pricesOf(null) answers in = out = 0 and source
            // 'no cache price', so moneyOf sends zeros it never knew for tokens it did count.
            const base = { system: 'ai', subject: WHO, attribution: 'site:design', surface: 'ai.generate', provider: 'newco', outcome: 'succeeded', at: '2026-10-30T10:00:00.000Z' };
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_nc_1', model: 'newco-1', paid_by: 'openvibe_key', input: 1200, output: 300, list_cost_usd: 0, charged_usd: 0, fee_usd: 0, cache_saved_usd: 0, price_source: 'no cache price' }));
            // The same label with real in/out prices (only the cache price was not typed) is a priced call.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_nc_2', model: 'gpt-5', paid_by: 'openvibe_key', input: 1000, output: 100, list_cost_usd: 0.02, charged_usd: 0.02, fee_usd: 0, price_source: 'no cache price' }));
            // No tokens and no cost under the same label: not a typed price and no recorded cost, so not priced either
            // (the accounts table's rule, #524): a $0 the meter never had is never a verified $0.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_nc_3', model: 'gpt-5', paid_by: 'own_key', input: 0, output: 0, price_source: 'no cache price' }));
            const day = await t.ctx.aiUsage.forPerson({ subject: WHO, from: '2026-10-24', to: '2026-10-30', group: 'day' });
            assert.strictEqual(day.evidence.totals.unpriced_calls, 2, 'the two $0 calls under the untyped label are unpriced; the one with a cost is priced');
            assert.strictEqual(day.evidence.by_paid_by.openvibe_key.unpriced_calls, 1);
            assert.ok(!day.insights.includes('Your calls cost $0.02, with no fee.'), 'not a whole charge');
            assert.ok(day.insights.includes('Your priced calls cost $0.02; 1 call OpenVibe pays for had no price, so the whole charge is not known.'), day.insights.join(' | '));
            const model = await t.ctx.aiUsage.forPerson({ subject: WHO, from: '2026-10-24', to: '2026-10-30', group: 'model' });
            assert.deepStrictEqual(model.evidence.rows['newco-1'], { unpriced_calls: 1, untokened_calls: 0 });
            assert.strictEqual(model.evidence.rows['gpt-5'].unpriced_calls, 1, 'a call with real in/out prices stays priced; the $0 one beside it does not');
            const html = views.you({ user: { username: 'f', display_name: 'F' }, days: 7, ai: day, aiModels: model, aiRead: { from: '2026-10-24', to: '2026-10-30', at: day.read_at } });
            assert.ok(html.includes('data-label="Cost">No price<'), 'the model without a rate card reads "No price", not $0');
            // Alone, on the OpenVibe key, it is never "OpenVibe charged you nothing".
            const ALONE = 'usr_01J0000000000000000000000G';
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, subject: ALONE, run_id: 'run_nc_4', model: 'newco-1', paid_by: 'openvibe_key', input: 500, output: 50, price_source: 'no cache price' }));
            const alone = await t.ctx.aiUsage.forPerson({ subject: ALONE, from: '2026-10-24', to: '2026-10-30', group: 'day' });
            assert.ok(!alone.insights.includes('OpenVibe charged you nothing for these calls.'), alone.insights.join(' | '));
            assert.ok(alone.insights.includes('What OpenVibe charged is not known: 1 call it pays for had no price.'));
            // The roll-ups keep the same evidence.
            await ledger.rollupDay(store, '2026-10-30');
            const rolled = await ledger.personUsage(store, { subject: WHO, from: '2026-10-24', to: '2026-10-30', group: 'day', now: Date.parse('2027-03-01T12:00:00.000Z') });
            assert.strictEqual(rolled.source, 'rollups');
            assert.strictEqual(rolled.evidence.totals.unpriced_calls, 2, 'rolled up the same');
        });

        await check('S10 + plan 107: a late call into a bucket rolled up before the evidence keeps the old calls unknown', async () => {
            const ledger = require('../server/analytics/ai-usage');
            const store = t.ctx.store;
            const WHO = 'usr_01J0000000000000000000000J';
            const DAY = '2026-10-29';
            // Rolled up before the roll-ups kept their evidence: two calls, no count, NULL evidence.
            await db.prepare("INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, effort, paid_by, calls, charged_usd, list_cost_usd) VALUES (?::date, ?, 'site:design', 'ai', 'ai.generate', 'openai', 'gpt-5', '', 'openvibe_key', 2, 0, 0)").run(DAY, WHO);
            const base = { system: 'ai', subject: WHO, attribution: 'site:design', surface: 'ai.generate', provider: 'openai', model: 'gpt-5', paid_by: 'openvibe_key', outcome: 'succeeded', at: DAY + 'T10:00:00.000Z' };
            // Late into the same bucket: one priced and counted call, one with no price and no count.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_lv_1', input: 100, output: 10, list_cost_usd: 0.05, charged_usd: 0.06, price_source: 'models' }));
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_lv_2' }));
            await ledger.rollupDay(store, DAY);
            const rows = await db.prepare('SELECT effort, calls, unpriced_calls, untokened_calls FROM report_ai_usage_days WHERE subject = ?').all(WHO);
            assert.deepStrictEqual(rows.map((r) => [r.effort, Number(r.calls), Number(r.unpriced_calls), Number(r.untokened_calls)]), [['', 4, 3, 3]],
                'the two old calls stay unpriced and uncounted; the late ones add what their records say');
            const read = await ledger.personUsage(store, { subject: WHO, from: '2026-10-23', to: DAY, group: 'effort', now: Date.parse('2027-03-01T12:00:00.000Z') });
            assert.strictEqual(read.source, 'rollups');
            assert.deepStrictEqual(read.evidence.totals, { unpriced_calls: 3, untokened_calls: 3 }, 'never a verified price for the old calls');
            assert.ok(read.insights.some((l) => /3 calls OpenVibe pays for had no price/.test(l)), read.insights.join(' | '));
            // A fresh bucket keeps exact evidence through the incremental roll-up.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_lv_3', effort: 'high', input: 5, output: 1, list_cost_usd: 0.01, charged_usd: 0.01, price_source: 'models' }));
            await ledger.rollupDay(store, DAY);
            const fresh = await db.prepare("SELECT calls, unpriced_calls, untokened_calls FROM report_ai_usage_days WHERE subject = ? AND effort = 'high'").all(WHO);
            assert.deepStrictEqual(fresh.map((r) => [Number(r.calls), Number(r.unpriced_calls), Number(r.untokened_calls)]), [[1, 0, 0]]);
        });

        await check('me-twin: /me and /u read the meter\u2019s evidence and its window, never a verified $0', async () => {
            const ledger = require('../server/analytics/ai-usage');
            const views = require('../server/views');
            const { createMeStats, contractDocument } = require('../server/me-stats');
            const { validate } = require('openvibe-contracts');
            const store = t.ctx.store;
            const WHO = 'usr_01J0000000000000000000000H';
            const user = { subject_id: WHO, username: 'twin', display_name: 'Twin' };
            const base = { system: 'ai', subject: WHO, attribution: 'site:design', surface: 'ai.generate', provider: 'newco', outcome: 'succeeded' };
            // The no-rate-card call /you already reads as "No price", on the OpenVibe key.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_tw_1', model: 'newco-1', paid_by: 'openvibe_key', input: 1200, output: 300, price_source: 'no cache price', at: '2026-10-30T10:00:00.000Z' }));
            // A priced call one millisecond after the window's last day ends.
            await store.tx((tx) => ledger.recordUsage(tx, { ...base, run_id: 'run_tw_2', model: 'gpt-5', paid_by: 'openvibe_key', input: 100, output: 10, list_cost_usd: 0.02, charged_usd: 0.02, price_source: 'models', at: '2026-10-31T00:00:00.001Z' }));
            // The page fixes its window at 23:59:59.9 UTC; the meter answers after midnight.
            let clock = Date.parse('2026-10-30T23:59:59.900Z');
            const meter = ledger.createAiUsage({ store, now: () => clock });
            const read = meter.forPerson;
            meter.forPerson = async (opts) => { clock = Date.parse('2026-10-31T00:00:00.500Z'); return read(opts); };
            const me = createMeStats({ store, aiUsage: meter, now: () => clock });
            const doc = await me.compute({ user, days: 7 });
            assert.deepStrictEqual(doc.window, { days: 7, from: '2026-10-24', to: '2026-10-30' });
            assert.strictEqual(doc.sections.ai.calls, 1, 'the call after the window\u2019s last day is not counted in it');
            assert.deepStrictEqual(doc.sections.ai.daily, [{ day: '2026-10-30', calls: 1 }]);
            assert.deepStrictEqual(doc.sections.ai.evidence, { unpriced_calls: 1, untokened_calls: 0 }, 'the meter\u2019s evidence stays with the snapshot');
            // /me: the cost the meter never had is not $0, and the JSON link answers the same days.
            const page = views.me({ user, doc, days: 7, chartNow: clock });
            const section = page.slice(page.indexOf('id="rp-me-ai"'), page.indexOf('id="rp-share"'));
            assert.ok(section.includes('<span class="rp-tile-l">Cost</span><b class="rp-tile-v">No price</b>'), section);
            assert.ok(!section.includes('>$0<'), 'never a verified $0');
            assert.ok(section.includes('href="/api/v1/me/ai/usage?from=2026-10-24&amp;to=2026-10-30"'), 'the JSON link carries the window');
            assert.ok(section.includes('href="/you?days=7#rp-you-ai"'), '/you opens on the same days');
            // /u: the published snapshot says the same.
            const pub = views.publicStats({ doc: { ...doc, published: { sites: false, activity: false, made: false, ai: true, money: false } }, chartNow: clock });
            assert.ok(pub.includes('<span class="rp-tile-l">Cost</span><b class="rp-tile-v">No price</b>'), 'the public page too');
            // The wire stays report.me-stats@1: the evidence is the pages\u2019, the document is not changed.
            const wire = contractDocument(doc);
            assert.ok(!('evidence' in wire.sections.ai) && doc.sections.ai.evidence, 'stripped from a copy');
            const v = validate('report.me-stats@1', wire);
            assert.ok(v.valid, JSON.stringify(v.errors));
            // A priced call next to it: the cost is the priced part plus the count it does not include.
            clock = Date.parse('2026-10-31T12:00:00.000Z');
            const later = await me.compute({ user, days: 7 });
            assert.deepStrictEqual(later.sections.ai.evidence, { unpriced_calls: 1, untokened_calls: 0 });
            const both = views.me({ user, doc: later, days: 7, chartNow: clock });
            assert.ok(both.includes('<b class="rp-tile-v">$0.02 + 1 unpriced</b>'), 'the priced part and the unpriced count');
            // A snapshot stored before the snapshot kept its evidence: not known, so never a verified $0.
            const { evidence, ...legacy } = doc.sections.ai;
            const old = views.publicStats({ doc: { ...doc, sections: { ai: legacy }, published: { sites: false, activity: false, made: false, ai: true, money: false } }, chartNow: clock });
            assert.ok(old.includes('<span class="rp-tile-l">Cost</span><b class="rp-tile-v">No price</b>'), 'an older snapshot is not read as priced');
            // A meter that failed is said, never read as "no AI calls".
            const failed = createMeStats({ store, aiUsage: { forPerson: async () => { throw new Error('connection reset'); } }, now: () => clock });
            const none = await failed.compute({ user, days: 7 });
            assert.ok(!none.sections.ai, 'absent, not a zero');
            assert.ok(/AI meter did not answer/.test(none.note || ''), String(none.note));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
