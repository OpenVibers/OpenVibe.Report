'use strict';

// The real upgrade, real job and prune run on each migrated store. Every record is synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDb } = require('openvibe-sdk/db');
const { createTestDb } = require('openvibe-sdk/testing');
const { createStore, MIGRATIONS } = require('../server/db');
const ledger = require('../server/analytics/ai-usage');
const { createAiUsageJobs } = require('../server/jobs/ai-usage');

const NOW = Date.parse('2026-07-01T10:00:00Z');
const A = 'usr_01J8Z3Q4R5S6T7V8W9X0Y1Z2Y1';
const B = 'usr_01J8Z3Q4R5S6T7V8W9X0Y1Z2Y2';
const OLD_RECEIPT = '2026-04-01T01:00:00Z';
const OLD_ROLL = '2026-04-01T02:00:00Z';
const LATE_RECEIPT = '2026-04-01T03:00:00Z';
const GONE = '2026-01-01';
const PARTIAL = '2026-02-01';
const COMPLETE = '2026-03-01';
const TYPED = '2026-03-02';
const REFUSED = '2026-03-03';
const MISMATCH = '2026-03-04';
const NEW = '2026-06-30';
const allMeasures = [
    'calls', 'tokens_input', 'tokens_output', 'tokens_reasoning', 'tokens_cache_read', 'tokens_cache_write',
    'images', 'audio_seconds', 'video_seconds', 'list_cost_usd', 'charged_usd', 'fee_usd', 'cache_saved_usd', 'latency_ms', 'attempts',
];
const amount = (charged, n = 1) => [n, 10*n, 2*n, 3*n, 4*n, 5*n, n, 0.25*n, 0.5*n,
    2*charged, charged, charged/4, charged/8, 12*n, 2*n];

(async () => {
    const existingMigrations = fs.mkdtempSync(path.join(os.tmpdir(), 'report-pre-reconcile-'));
    for (const file of fs.readdirSync(MIGRATIONS)) {
        if (/^\d{4}_/.test(file) && file < '0022_') fs.copyFileSync(path.join(MIGRATIONS, file), path.join(existingMigrations, file));
    }
    let t;
    let failed = 0;
    const check = async (name, fn) => {
        try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
        catch (e) { failed++; process.stderr.write(`  ✗ ${name}\n      ${e.stack || e}\n`); }
    };
    try {
        t = await createTestDb({ migrations: existingMigrations, store: process.env.REPORT_TEST_STORE || 'pglite', max: 4, service: 'report' });
        const db = t.db;
        const store = createStore(db, { now: () => NOW });
        const job = createAiUsageJobs({ store, now: () => NOW, config: { jobs: { aiUsageRollupDays: 1 } }, log: { warn() {} } });
        const raw = async ({ day, id, effort = 'low', charged = 0.008, receipt, who = A, paidBy = 'own_key' }) => {
            const outcome = await store.tx((tx) => ledger.recordUsage(tx, {
                system: 'ai', run_id: id, subject: who, attribution: 'site:report', surface: 'ai.generate', provider: 'fixture',
                model: 'fixture-model', effort, paid_by: paidBy, at: day + 'T10:00:00.000Z', input: 10, output: 2,
                reasoning: 3, cache_read: 4, cache_write: 5, images: 1, audio_seconds: 0.25, video_seconds: 0.5,
                list_cost_usd: 2*charged, charged_usd: charged, fee_usd: charged/4, cache_saved_usd: charged/8, latency_ms: 12, attempts: 2,
            }));
            if (receipt) await db.prepare('UPDATE report_ai_usage SET received_at = ?::timestamptz WHERE run_id = ?').run(receipt, id);
            return outcome;
        };
        const dayRow = ({ day, n, charged, effort = '', who = A, paidBy = 'own_key' }) => db.prepare(
            `INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, effort, paid_by,
               ${allMeasures.join(', ')}, updated_at)
            VALUES (?::date, ?, 'site:report', 'ai', 'ai.generate', 'fixture', 'fixture-model', ?, ?,
                ${allMeasures.map(() => '?').join(', ')}, ?::timestamptz)`,
        ).run(day, who, effort, paidBy, ...amount(charged, n), OLD_ROLL);
        const rows = (day) => db.prepare(`SELECT subject, paid_by, effort, ${allMeasures.join(', ')}
             FROM report_ai_usage_days WHERE day = ?::date ORDER BY subject, paid_by, effort`).all(day);
        const compact = (r) => [r.subject, r.paid_by, r.effort, Number(r.calls), ledger.money(r.charged_usd)];
        const read = async (day) => (await rows(day)).map(compact);
        const rawStates = (day) => db.prepare(
            'SELECT run_id, rollup_state FROM report_ai_usage WHERE day = ?::date ORDER BY run_id',
        ).all(day);
        // Simulate a deployed old meter: wholly pruned history, a partially retained bucket, a recoverable
        // legacy bucket, and a typed bucket already backfilled. Some pending arrivals predate this migration.
        await dayRow({ day: GONE, n: 3, charged: 0.096 });
        await dayRow({ day: PARTIAL, n: 2, charged: 0.048 });
        await dayRow({ day: PARTIAL, n: 1, charged: 0.8, who: B, paidBy: 'org_key' });
        await raw({ day: PARTIAL, id: 'partial-old', effort: 'high', charged: 0.016, receipt: OLD_RECEIPT });
        await raw({ day: PARTIAL, id: 'partial-late', effort: 'low', charged: 0.008, receipt: LATE_RECEIPT });
        await dayRow({ day: COMPLETE, n: 2, charged: 0.04 });
        await raw({ day: COMPLETE, id: 'complete-low', effort: 'low', charged: 0.008, receipt: OLD_RECEIPT });
        await raw({ day: COMPLETE, id: 'complete-high', effort: 'high', charged: 0.032, receipt: OLD_RECEIPT });
        await raw({ day: COMPLETE, id: 'complete-late', effort: 'high', charged: 0.016, receipt: LATE_RECEIPT });
        await dayRow({ day: TYPED, n: 2, charged: 0.048, effort: 'high' });
        await raw({ day: TYPED, id: 'typed-old', effort: 'high', charged: 0.016, receipt: OLD_RECEIPT });
        await raw({ day: TYPED, id: 'typed-late', effort: 'high', charged: 0.024, receipt: LATE_RECEIPT });
        await dayRow({ day: REFUSED, n: 1, charged: 0.016 });
        await raw({ day: REFUSED, id: 'refused-old', effort: 'high', charged: 0.016, receipt: OLD_RECEIPT });

        await dayRow({ day: MISMATCH, n: 1, charged: 0.048 });
        await raw({ day: MISMATCH, id: 'mismatch-old', effort: 'high', charged: 0.008, receipt: OLD_RECEIPT });
        await raw({ day: MISMATCH, id: 'mismatch-late', effort: 'low', charged: 0.016, receipt: LATE_RECEIPT });

        const owner = t.directUrl ? createDb({ url: t.directUrl, service: 'report-upgrade-test', max: 1 }) : db;
        const quiet = { info() {}, warn() {}, error() {}, log() {} };
        const withAdmin = async (work) => {
            const admin = t.directUrl ? createDb({ url: t.directUrl, service: 'report-constraint-test', max: 1 }) : db;
            try { return await work(admin); }
            finally { if (admin !== db) await admin.close(); }
        };
        try { await owner.migrate({ dir: MIGRATIONS, log: quiet }); }
        finally { if (owner !== db) await owner.close(); }

        await check('the upgrade distinguishes the snapshot inputs from late receipts, even for a typed bucket', async () => {
            assert.deepEqual(await rawStates(PARTIAL), [{ run_id: 'partial-late', rollup_state: 0 }, { run_id: 'partial-old', rollup_state: 1 }]);
            assert.deepEqual(await rawStates(TYPED), [{ run_id: 'typed-late', rollup_state: 0 }, { run_id: 'typed-old', rollup_state: 2 }]);
            assert.deepEqual(await rawStates(GONE), []);
        });

        await check('legacy bucket replacement is atomic: refusal preserves last good totals and both inputs for retry', async () => {
            await raw({ day: REFUSED, id: 'refused-late', effort: 'high', charged: 0.032 });
            assert.deepEqual(await read(REFUSED), [[A, 'own_key', '', 1, 0.016]]);
            // Constrain only this date so the real job can finish other days before the failure.
            await withAdmin(async (admin) => {
                await admin.exec(`ALTER TABLE report_ai_usage_days ADD CONSTRAINT fixture_refuses_typed
                    CHECK (day <> DATE '${REFUSED}' OR effort = '')`);
                const first = await job.runOnce();
                assert.ok(first.error, 'the roll-up insert was refused');
                assert.deepEqual(await read(REFUSED), [[A, 'own_key', '', 1, 0.016]]);
                assert.deepEqual(await rawStates(REFUSED), [{ run_id: 'refused-late', rollup_state: 0 }, { run_id: 'refused-old', rollup_state: 1 }]);
                await ledger.prune(store, { now: NOW });
                assert.equal((await rawStates(REFUSED)).length, 2, 'prune cannot delete either uncovered input');
                await admin.exec('ALTER TABLE report_ai_usage_days DROP CONSTRAINT fixture_refuses_typed');
                assert.ok(!(await job.runOnce()).error);
                assert.deepEqual(await read(REFUSED), [[A, 'own_key', 'high', 2, 0.048]]);
                assert.deepEqual(await rawStates(REFUSED), []);
            });
        });

        await check('partial and typed histories retain old totals, but a complete legacy bucket upgrades its effort', async () => {
            assert.deepEqual(await read(PARTIAL), [[A, 'own_key', '', 2, 0.048], [A, 'own_key', 'low', 1, 0.008], [B, 'org_key', '', 1, 0.8]]);
            assert.deepEqual(await read(COMPLETE), [[A, 'own_key', 'high', 2, 0.048], [A, 'own_key', 'low', 1, 0.008]]);
            assert.deepEqual(await read(TYPED), [[A, 'own_key', 'high', 3, 0.072]]);
            assert.deepEqual(await read(MISMATCH), [[A, 'own_key', '', 1, 0.048], [A, 'own_key', 'low', 1, 0.016]],
                'the same call count is not coverage when the money differs');
            const r = (await rows(TYPED))[0];
            assert.deepEqual(allMeasures.map((m) => ledger.money(r[m])), amount(0.072, 3).map(ledger.money), 'every retained and late measure was added');
        });

        await check('pruned history survives a new late call and exposes honest unknown vs known effort to the person', async () => {
            assert.equal(await raw({ day: GONE, id: 'gone-new', effort: 'low' }), 'usage:recorded');
            assert.equal(await raw({ day: GONE, id: 'gone-new', effort: 'low' }), 'usage:duplicate');
            await raw({ day: NEW, id: 'newest', effort: 'high' });
            const out = await job.runOnce();
            assert.ok(!out.error, out.error);
            assert.deepEqual(await read(GONE), [[A, 'own_key', '', 3, 0.096], [A, 'own_key', 'low', 1, 0.008]]);
            assert.deepEqual(await read(NEW), [[A, 'own_key', 'high', 1, 0.008]]);
            assert.deepEqual(await rawStates(GONE), []);
            const personal = await ledger.personUsage(store, { subject: A, group: 'effort', from: GONE, to: GONE, now: NOW });
            assert.equal(personal.source, 'rollups');
            assert.deepEqual(personal.rows.map((r) => [r.key, r.calls, r.charged_usd, r.cost_per_call]),
                [['low', 1, 0.008, 0.008], ['unknown', 3, 0.096, 0.032]]);
            assert.equal(personal.totals.charged_usd, 0.104);
        });

        await check('a past-cutoff arrival between roll-up and prune stays queued and then is added once by concurrent retries', async () => {
            await ledger.rollup(store, { days: 1 });
            await raw({ day: TYPED, id: 'between-passes', effort: 'high', charged: 0.008 });
            await ledger.prune(store, { now: NOW });
            assert.deepEqual(await rawStates(TYPED), [{ run_id: 'between-passes', rollup_state: 0 }]);
            const two = await Promise.all([ledger.rollupDay(store, TYPED), ledger.rollupDay(store, TYPED)]);
            assert.deepEqual(two.sort(), [0, 1]);
            assert.deepEqual(await read(TYPED), [[A, 'own_key', 'high', 4, 0.08]]);
            await ledger.prune(store, { now: NOW });
            assert.deepEqual(await rawStates(TYPED), []);
            assert.deepEqual(await ledger.rollup(store, { days: 1 }), { days: 0, rows: 0, backfilled_days: 0 });
        });

        await check('an unknown-effort late delta and a refused upsert do not replace either existing bucket', async () => {
            await raw({ day: GONE, id: 'gone-unlabeled-new', effort: null, charged: 0.008 });
            await withAdmin(async (admin) => {
                await admin.exec(`ALTER TABLE report_ai_usage_days ADD CONSTRAINT fixture_refuses_more_unknown
                    CHECK (day <> DATE '${GONE}' OR effort <> '' OR calls <= 3)`);
                const refused = await job.runOnce();
                assert.ok(refused.error, 'the upsert failed');
                assert.deepEqual(await read(GONE), [[A, 'own_key', '', 3, 0.096], [A, 'own_key', 'low', 1, 0.008]]);
                await ledger.prune(store, { now: NOW });
                assert.deepEqual(await rawStates(GONE), [{ run_id: 'gone-unlabeled-new', rollup_state: 0 }]);
                await admin.exec('ALTER TABLE report_ai_usage_days DROP CONSTRAINT fixture_refuses_more_unknown');
                const retried = await job.runOnce();
                assert.ok(!retried.error, retried.error);
                assert.deepEqual(await read(GONE), [[A, 'own_key', '', 4, 0.104], [A, 'own_key', 'low', 1, 0.008]]);
                assert.deepEqual(await rawStates(GONE), []);
            });
        });

        await check('account export does not expose roll-up bookkeeping', async () => {
            const exported = await ledger.exportFor(store, A);
            assert.ok(exported.records.some((r) => r.run_id === 'newest'));
            assert.ok(exported.records.every((r) => !Object.hasOwn(r, 'rollup_state')));
        });
    } finally {
        if (t) await t.close();
        fs.rmSync(existingMigrations, { recursive: true, force: true });
    }
    if (failed) process.exitCode = 1;
    else process.stdout.write('all passed\n');
})().catch((e) => { process.stderr.write((e.stack || String(e)) + '\n'); process.exitCode = 1; });
