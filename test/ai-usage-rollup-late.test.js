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
const { create: createAccountData, AI_USAGE_FILE } = require('../server/identity/account-data');

const NOW = Date.parse('2026-07-01T10:00:00Z');
// The reconciliation checks keep the raw records a year, so the state of each receipt stays readable; the last check
// runs the real 90-day cutoff (rawFloor), which removes every raw record before it.
const KEEP = 365;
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
const OVERLAP = '2026-03-05';
const UNCERTAIN = '2026-03-06';
const BOUNDED = '2026-03-07';
const MIXED = '2026-03-08';
const EQUAL = '2026-03-09';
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
        if (/^\d{4}_/.test(file) && file < '0033_') fs.copyFileSync(path.join(MIGRATIONS, file), path.join(existingMigrations, file));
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
        const job = createAiUsageJobs({ store, now: () => NOW, config: { jobs: { aiUsageRollupDays: 1, aiUsageRetentionDays: KEEP } }, log: { warn() {} } });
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
        const dayRow = ({ day, n, charged, effort = '', who = A, paidBy = 'own_key', written = OLD_ROLL }) => db.prepare(
            `INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, effort, paid_by,
               ${allMeasures.join(', ')}, updated_at)
            VALUES (?::date, ?, 'site:report', 'ai', 'ai.generate', 'fixture', 'fixture-model', ?, ?,
                ${allMeasures.map(() => '?').join(', ')}, ?::timestamptz)`,
        ).run(day, who, effort, paidBy, ...amount(charged, n), written);
        const rows = (day) => db.prepare(`SELECT subject, paid_by, effort, ${allMeasures.join(', ')}
             FROM report_ai_usage_days WHERE day = ?::date ORDER BY subject, paid_by, effort`).all(day);
        const compact = (r) => [r.subject, r.paid_by, r.effort, Number(r.calls), ledger.money(r.charged_usd)];
        const read = async (day) => (await rows(day)).map(compact);
        // The receipts not accounted yet: an accounted one (state 2) is counted in its day and only waits for the cutoff.
        const rawStates = (day) => db.prepare(
            'SELECT run_id, rollup_state FROM report_ai_usage WHERE day = ?::date AND rollup_state <> 2 ORDER BY run_id',
        ).all(day);
        // Simulate a deployed old meter: wholly pruned history, a partially retained bucket, an aggregate matching every surviving measure,
        // and an already typed legacy bucket. Some pending arrivals predate this migration.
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

        // The old job selected the first row, then the second row arrived before its roll-up write.
        // received_at is before that write for both, but only one can be in the saved total.
        await raw({ day: OVERLAP, id: 'overlap-read', effort: 'low', charged: 0.016, receipt: OLD_RECEIPT });
        const readBeforeWrite = await db.prepare('SELECT COUNT(*) AS n, SUM(charged_usd) AS charged FROM report_ai_usage WHERE day = ?::date').get(OVERLAP);
        assert.deepEqual([Number(readBeforeWrite.n), Number(readBeforeWrite.charged)], [1, 0.016]);
        await raw({ day: OVERLAP, id: 'overlap-held', effort: 'high', charged: 0.032, receipt: '2026-04-01T01:30:00Z' });
        await dayRow({ day: OVERLAP, n: Number(readBeforeWrite.n), charged: Number(readBeforeWrite.charged) });
        await raw({ day: OVERLAP, id: 'overlap-after', effort: 'high', charged: 0.008, receipt: LATE_RECEIPT });
        await dayRow({ day: UNCERTAIN, n: 1, charged: 0.016 });
        await raw({ day: UNCERTAIN, id: 'same-cost-first', effort: 'low', charged: 0.016, receipt: OLD_RECEIPT });
        await raw({ day: UNCERTAIN, id: 'same-cost-second', effort: 'high', charged: 0.016, receipt: '2026-04-01T01:30:00Z' });
        await raw({ day: UNCERTAIN, id: 'certain-after', effort: 'high', charged: 0.008, receipt: LATE_RECEIPT });
        // Exact typed aggregates still do not prove membership; an independently excluded receipt
        // can cost less than the bucket but exceed its entire input count.
        await dayRow({ day: BOUNDED, n: 2, charged: 0.04, effort: 'high' });
        await raw({ day: BOUNDED, id: 'typed-keep-a', effort: 'high', charged: 0.016, receipt: OLD_RECEIPT });
        await raw({ day: BOUNDED, id: 'typed-keep-b', effort: 'high', charged: 0.024, receipt: OLD_RECEIPT });
        await raw({ day: BOUNDED, id: 'typed-late-large-input', effort: 'high', charged: 0.008, receipt: '2026-04-01T01:30:00Z' });
        await db.prepare('UPDATE report_ai_usage SET tokens_input = 21 WHERE run_id = ?').run('typed-late-large-input');

        await dayRow({ day: MIXED, n: 1, charged: 0.048 });
        await dayRow({ day: MIXED, n: 1, charged: 0.016, effort: 'high', written: '2026-04-01T02:00:00.000002Z' });
        await raw({ day: MIXED, id: 'between-mixed-writes', effort: 'high', charged: 0.032, receipt: '2026-04-01T02:00:00.000001Z' });

        // The old snapshot contains a different call already pruned from raw. The surviving receipt was
        // accepted before that snapshot was written, after its read, and happens to match every measure.
        await dayRow({ day: EQUAL, n: 1, charged: 0.016 });
        await raw({ day: EQUAL, id: 'equal-independent-survivor', effort: 'high', charged: 0.016, receipt: '2026-04-01T01:30:00Z' });
        await raw({ day: EQUAL, id: 'equal-definitely-new', effort: 'low', charged: 0.008, receipt: LATE_RECEIPT });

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
            assert.deepEqual(await rawStates(TYPED), [{ run_id: 'typed-late', rollup_state: 0 }, { run_id: 'typed-old', rollup_state: 1 }]);
            assert.deepEqual(await rawStates(GONE), []);
        });

        await check('a refused independent delta preserves the baseline and both receipts for retry', async () => {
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
                // The 90-day cutoff first adds what is pending on an expiring day: refused, the whole prune rolls back.
                await assert.rejects(ledger.prune(store, { now: NOW }));
                assert.equal((await rawStates(REFUSED)).length, 2, 'prune cannot delete either uncovered input');
                assert.deepEqual(await read(REFUSED), [[A, 'own_key', '', 1, 0.016]]);
                await admin.exec('ALTER TABLE report_ai_usage_days DROP CONSTRAINT fixture_refuses_typed');
                assert.ok(!(await job.runOnce()).error);
                assert.deepEqual(await read(REFUSED), [[A, 'own_key', '', 1, 0.016], [A, 'own_key', 'high', 1, 0.032]]);
                assert.deepEqual(await rawStates(REFUSED), [{ run_id: 'refused-old', rollup_state: 3 }]);
            });
        });

        await check('partial, typed and equal-measure histories all preserve the original totals', async () => {
            assert.deepEqual(await read(PARTIAL), [[A, 'own_key', '', 2, 0.048], [A, 'own_key', 'low', 1, 0.008], [B, 'org_key', '', 1, 0.8]]);
            assert.deepEqual(await read(COMPLETE), [[A, 'own_key', '', 2, 0.04], [A, 'own_key', 'high', 1, 0.016]]);
            assert.deepEqual(await rawStates(COMPLETE), [
                { run_id: 'complete-high', rollup_state: 3 }, { run_id: 'complete-low', rollup_state: 3 },
            ], 'aggregate equality is not membership proof even for several survivors');
            assert.deepEqual(await read(TYPED), [[A, 'own_key', 'high', 3, 0.072]]);
            assert.deepEqual(await read(MISMATCH), [[A, 'own_key', '', 1, 0.048], [A, 'own_key', 'low', 1, 0.016]],
                'the same call count is not coverage when the money differs');
            const r = (await rows(TYPED))[0];
            assert.deepEqual(allMeasures.map((m) => ledger.money(r[m])), amount(0.072, 3).map(ledger.money), 'every retained and late measure was added');
        });

        await check('roll-up write timestamp cannot swallow an intervening receipt; indistinguishable inputs are retained', async () => {
            assert.deepEqual(await read(OVERLAP), [[A, 'own_key', '', 1, 0.016], [A, 'own_key', 'high', 2, 0.04]]);
            assert.deepEqual(await rawStates(OVERLAP), [{ run_id: 'overlap-read', rollup_state: 3 }],
                'only independently excluded receipts may age out');
            assert.deepEqual(await read(UNCERTAIN), [[A, 'own_key', '', 1, 0.016], [A, 'own_key', 'high', 1, 0.008]]);
            assert.deepEqual(await rawStates(UNCERTAIN), [
                { run_id: 'same-cost-first', rollup_state: 3 },
                { run_id: 'same-cost-second', rollup_state: 3 },
            ], 'neither guess, double count, nor prune unresolved membership');
            assert.deepEqual(await read(BOUNDED), [[A, 'own_key', 'high', 3, 0.048]]);
            assert.equal(Number((await rows(BOUNDED))[0].tokens_input), 41);
            assert.deepEqual(await rawStates(BOUNDED), [
                { run_id: 'typed-keep-a', rollup_state: 3 }, { run_id: 'typed-keep-b', rollup_state: 3 },
            ], 'matching receipts stay unresolved even when the bucket is already typed');
            assert.deepEqual(await read(MIXED), [[A, 'own_key', '', 1, 0.048], [A, 'own_key', 'high', 2, 0.048]]);
            assert.deepEqual(await rawStates(MIXED), [], 'a different bucket written one microsecond earlier cannot include this receipt');
        });

        await check('an equal-metric survivor cannot replace a different pruned call', async () => {
            const expected = [[A, 'own_key', '', 1, 0.016], [A, 'own_key', 'low', 1, 0.008]];
            const retained = [{ run_id: 'equal-independent-survivor', rollup_state: 3 }];
            assert.deepEqual(await read(EQUAL), expected, 'baseline retains its original key and proven-new delta is separate');
            assert.deepEqual(await rawStates(EQUAL), retained, 'the independent call that matches the old totals remains available');
            assert.ok(!(await job.runOnce()).error);
            assert.deepEqual(await read(EQUAL), expected, 'repeating roll-up does not re-add or reattribute a receipt');
            assert.deepEqual(await rawStates(EQUAL), retained, 'repeating prune still retains the unresolved evidence');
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

        await check('an arrival between roll-up and prune stays queued and then is added once by concurrent retries', async () => {
            await ledger.rollup(store, { days: 1 });
            await raw({ day: TYPED, id: 'between-passes', effort: 'high', charged: 0.008 });
            await ledger.prune(store, { now: NOW, days: KEEP });
            assert.deepEqual(await rawStates(TYPED), [
                { run_id: 'between-passes', rollup_state: 0 },
                { run_id: 'typed-old', rollup_state: 3 },
            ]);
            const two = await Promise.all([ledger.rollupDay(store, TYPED), ledger.rollupDay(store, TYPED)]);
            assert.deepEqual(two.sort(), [0, 1]);
            assert.deepEqual(await read(TYPED), [[A, 'own_key', 'high', 4, 0.08]]);
            await ledger.prune(store, { now: NOW, days: KEEP });
            assert.deepEqual(await rawStates(TYPED), [{ run_id: 'typed-old', rollup_state: 3 }]);
            assert.deepEqual(await ledger.rollup(store, { days: 1 }), { days: 0, rows: 0, backfilled_days: 0 });
        });

        await check('receipts after the pending read wait for the next pass, even if they arrive before this write', async () => {
            const day = '2026-02-15';
            const insert = (tx, id, charged) => ledger.recordUsage(tx, {
                system: 'ai', run_id: id, subject: A, attribution: 'site:report', surface: 'ai.generate', provider: 'fixture',
                model: 'fixture-model', effort: 'low', paid_by: 'own_key', at: day + 'T10:00:00.000Z', charged_usd: charged,
            });
            assert.equal(await store.tx((tx) => insert(tx, 'before-claim', 0.016)), 'usage:recorded');
            let injected = false;
            const interleaved = { tx: (fn) => store.tx((tx) => fn({
                prepare(sql) {
                    const stmt = tx.prepare(sql);
                    if (!sql.startsWith('WITH claimed AS')) return stmt;
                    return { all: async (...args) => {
                        const selected = await stmt.all(...args);
                        assert.equal(Number(selected[0].calls), 1);
                        assert.equal(await insert(tx, 'after-claim-before-write', 0.032), 'usage:recorded');
                        injected = true;
                        return selected;
                    } };
                },
            })) };
            assert.equal(await ledger.rollupDay(interleaved, day), 1);
            assert.equal(injected, true);
            assert.deepEqual(await read(day), [[A, 'own_key', 'low', 1, 0.016]]);
            assert.equal(await store.tx((tx) => insert(tx, 'after-write', 0.008)), 'usage:recorded');
            await ledger.prune(store, { now: NOW, days: KEEP });
            assert.deepEqual(await rawStates(day), [
                { run_id: 'after-claim-before-write', rollup_state: 0 }, { run_id: 'after-write', rollup_state: 0 },
            ]);
            assert.deepEqual((await Promise.all([ledger.rollupDay(store, day), ledger.rollupDay(store, day)])).sort(), [0, 1]);
            assert.deepEqual(await read(day), [[A, 'own_key', 'low', 3, 0.056]]);
            await ledger.prune(store, { now: NOW, days: KEEP });
            assert.deepEqual(await rawStates(day), []);
            assert.equal(await ledger.rollupDay(store, day), 0);
            assert.deepEqual(await rawStates(UNCERTAIN), [
                { run_id: 'same-cost-first', rollup_state: 3 }, { run_id: 'same-cost-second', rollup_state: 3 },
            ], 'repeated passes leave genuinely uncertain history intact');
        });

        await check('an unknown-effort late delta and a refused upsert do not replace either existing bucket', async () => {
            await raw({ day: GONE, id: 'gone-unlabeled-new', effort: null, charged: 0.008 });
            await withAdmin(async (admin) => {
                await admin.exec(`ALTER TABLE report_ai_usage_days ADD CONSTRAINT fixture_refuses_more_unknown
                    CHECK (day <> DATE '${GONE}' OR effort <> '' OR calls <= 3)`);
                const refused = await job.runOnce();
                assert.ok(refused.error, 'the upsert failed');
                assert.deepEqual(await read(GONE), [[A, 'own_key', '', 3, 0.096], [A, 'own_key', 'low', 1, 0.008]]);
                await ledger.prune(store, { now: NOW, days: KEEP });
                assert.deepEqual(await rawStates(GONE), [{ run_id: 'gone-unlabeled-new', rollup_state: 0 }]);
                await admin.exec('ALTER TABLE report_ai_usage_days DROP CONSTRAINT fixture_refuses_more_unknown');
                const retried = await job.runOnce();
                assert.ok(!retried.error, retried.error);
                assert.deepEqual(await read(GONE), [[A, 'own_key', '', 4, 0.104], [A, 'own_key', 'low', 1, 0.008]]);
                assert.deepEqual(await rawStates(GONE), []);
            });
        });

        await check('one cutoff: the 90-day prune adds a pending expiring call once, then leaves no raw record before the floor', async () => {
            const floor = ledger.rawFloor(NOW);
            await raw({ day: TYPED, id: 'cutoff-pending', effort: 'high', charged: 0.008 });
            assert.ok((await rawStates(UNCERTAIN)).some((r) => r.rollup_state === 3), 'an unresolved receipt waits before the cutoff');
            const kept = [GONE, PARTIAL, COMPLETE, REFUSED, MISMATCH, OVERLAP, UNCERTAIN, BOUNDED, MIXED, EQUAL];
            const before = await Promise.all(kept.map(read));
            // What the meter across everyone may leave out: before the cutoff the unresolved receipts are raw records at
            // state 3, after it they sit in the roll-ups' unresolved_* columns. The same answer either side of the move.
            const everywhere = { from: GONE, to: EQUAL };
            const leftOutBefore = await ledger.unresolvedUsage(store, everywhere);
            assert.equal(leftOutBefore.calls, Number((await db.prepare('SELECT COUNT(*)::int AS n FROM report_ai_usage WHERE rollup_state = 3').get()).n));
            assert.ok(leftOutBefore.calls > 0, 'unresolved receipts wait in the raw records before the cutoff');
            const out = await ledger.prune(store, { now: NOW });
            assert.deepEqual(await ledger.unresolvedUsage(store, everywhere), leftOutBefore, 'the cutoff moves them, never drops or doubles them');
            const byDay = ledger.totalsOf(await ledger.usage(store, { ...everywhere, group: 'day' }));
            const byEffort = ledger.totalsOf(await ledger.usage(store, { ...everywhere, group: 'effort' }));
            assert.deepEqual([byEffort.calls, byEffort.charged_usd], [byDay.calls, byDay.charged_usd], 'every group sums to the same confirmed total');
            assert.equal(out.floor, floor);
            assert.equal(out.rolled, 1, 'the pending call is added in the prune itself');
            assert.deepEqual(await read(TYPED), [[A, 'own_key', 'high', 5, 0.088]], 'added once');
            assert.deepEqual(await Promise.all(kept.map(read)), before, 'the roll-ups stay; an uncertain receipt is never added');
            const left = await db.prepare('SELECT COUNT(*)::int AS n FROM report_ai_usage WHERE day < ?::date').get(floor);
            assert.equal(Number(left.n), 0, 'no raw record before the cutoff, unresolved ones included');
            assert.equal((await ledger.prune(store, { now: NOW })).raw, 0);
            assert.deepEqual(await ledger.rollup(store, { days: 1 }), { days: 0, rows: 0, backfilled_days: 0 });
        });

        // The review's case: the saved bucket holds one pruned $0.016 call, a different surviving $0.016 call matches it on
        // every measure and a fresh $0.008 call is added. The confirmed total is 2 calls / $0.024; the survivor's raw record
        // still goes at the cutoff, but what it says stays on the bucket it may belong to, and the person is told.
        await check('equal-metric-survivor-after-cutoff: the unresolved call is kept as evidence and disclosed, never lost or added', async () => {
            const unresolvedOf = async (day) => (await db.prepare(`SELECT effort, unresolved_calls, unresolved_unpriced_calls,
                    unresolved_list_cost_usd, unresolved_charged_usd, unresolved_fee_usd
                 FROM report_ai_usage_days WHERE day = ?::date AND unresolved_calls > 0 ORDER BY subject, paid_by, effort`).all(day))
                .map((r) => [r.effort, Number(r.unresolved_calls), Number(r.unresolved_unpriced_calls), ledger.money(r.unresolved_list_cost_usd),
                    ledger.money(r.unresolved_charged_usd), ledger.money(r.unresolved_fee_usd)]);
            assert.deepEqual(await read(EQUAL), [[A, 'own_key', '', 1, 0.016], [A, 'own_key', 'low', 1, 0.008]], 'the confirmed total is unchanged');
            assert.deepEqual(await unresolvedOf(EQUAL), [['', 1, 0, 0.032, 0.016, 0.004]], 'the survivor is kept on its legacy baseline');
            assert.deepEqual(await unresolvedOf(UNCERTAIN), [['', 2, 0, 0.064, 0.032, 0.008]]);
            assert.deepEqual(await unresolvedOf(BOUNDED), [['high', 2, 0, 0.08, 0.04, 0.01]], 'a typed baseline keeps it on its own rung');
            assert.deepEqual(await unresolvedOf(MIXED), [], 'an accounted call is never also unresolved');
            const mine = await ledger.personUsage(store, { subject: A, group: 'effort', from: EQUAL, to: EQUAL, now: NOW });
            assert.equal(mine.source, 'rollups');
            assert.deepEqual(mine.rows.map((r) => [r.key, r.calls, r.charged_usd]), [['low', 1, 0.008], ['unknown', 1, 0.016]]);
            assert.deepEqual([mine.totals.calls, mine.totals.charged_usd], [2, 0.024]);
            assert.deepEqual(mine.evidence.unresolved, { calls: 1, unpriced_calls: 0, list_cost_usd: 0.032, charged_usd: 0.016, fee_usd: 0.004 },
                'every unresolved_* column is read: the list cost and the fee too');
            assert.ok(mine.insights.some((l) => /may be short by up to 1 call \(charged \$0\.016\)/.test(l)), 'the missing money as recorded, never rounded up: ' + mine.insights.join(' | '));
            assert.deepEqual(await ledger.unresolvedUsage(store, { from: EQUAL, to: EQUAL, subject: A }),
                { calls: 1, unpriced_calls: 0, list_cost_usd: 0.032, charged_usd: 0.016, fee_usd: 0.004 }, 'the operator meter reads the same evidence');
            assert.ok(ledger.contractBody(mine).insights.length === mine.insights.length, 'the disclosure travels in the published body');
            const later = await ledger.prune(store, { now: NOW });
            assert.deepEqual([later.raw, later.unresolved], [0, 0], 'a second prune folds nothing twice');
            assert.deepEqual(await unresolvedOf(EQUAL), [['', 1, 0, 0.032, 0.016, 0.004]]);
            const clean = await ledger.personUsage(store, { subject: A, group: 'effort', from: NEW, to: NEW, now: NOW });
            assert.ok(clean.insights.every((l) => !/may be short/.test(l)), 'a window without unresolved calls says nothing of them');
        });

        await check('a call written for an expired day while the prune runs is not deleted uncounted', async () => {
            const day = '2026-02-20';
            const insert = (tx, id, charged) => ledger.recordUsage(tx, {
                system: 'ai', run_id: id, subject: A, attribution: 'site:report', surface: 'ai.generate', provider: 'fixture',
                model: 'fixture-model', effort: 'low', paid_by: 'own_key', at: day + 'T10:00:00.000Z', charged_usd: charged,
            });
            assert.equal(await store.tx((tx) => insert(tx, 'cutoff-before', 0.016)), 'usage:recorded');
            let injected = false;
            const interleaved = { tx: (fn) => store.tx((tx) => fn({
                prepare(sql) {
                    const stmt = tx.prepare(sql);
                    if (!sql.startsWith('DELETE FROM report_ai_usage WHERE day <')) return stmt;
                    return { run: async (...args) => {
                        assert.equal(await insert(tx, 'cutoff-during', 0.032), 'usage:recorded');
                        injected = true;
                        return stmt.run(...args);
                    } };
                },
            })) };
            await ledger.prune(interleaved, { now: NOW });
            assert.equal(injected, true);
            assert.deepEqual(await read(day), [[A, 'own_key', 'low', 1, 0.016]]);
            assert.deepEqual(await rawStates(day), [{ run_id: 'cutoff-during', rollup_state: 0 }], 'it waits for the next pass');
            await ledger.prune(store, { now: NOW });
            assert.deepEqual(await read(day), [[A, 'own_key', 'low', 2, 0.048]], 'the next cutoff adds it once');
            assert.equal(Number((await db.prepare('SELECT COUNT(*)::int AS n FROM report_ai_usage WHERE day = ?::date').get(day)).n), 0);
        });

        // The account export a person gets (ADR-033, server/identity/account-data.js), not only the ledger's own exportFor:
        // the raw records' file carries what each call said without the roll-up's state; the day totals carry the
        // unresolved_* evidence, which is about the person's own calls and theirs to read.
        await check('account export does not expose roll-up bookkeeping', async () => {
            const exported = await ledger.exportFor(store, A, { now: NOW });
            assert.ok(exported.records.some((r) => r.run_id === 'newest'));
            assert.ok(exported.records.every((r) => !Object.hasOwn(r, 'rollup_state')));
            const part = await createAccountData({ db, now: () => NOW, retentionDays: KEEP, log: { info() {}, warn() {}, error() {} } }).exportPart(A);
            const file = (name) => part.files.find((f) => f.name === name);
            const records = file(AI_USAGE_FILE).content;
            assert.ok(records.some((r) => r.run_id === 'newest'), 'the account copy carries the records');
            assert.ok(records.every((r) => !Object.hasOwn(r, 'rollup_state')), 'and not the roll-up state of any of them');
            const days = file('ai_usage_days.json').content;
            const dayOf = (r) => (r.day instanceof Date ? r.day.toISOString() : String(r.day)).slice(0, 10);
            assert.ok(days.some((r) => dayOf(r) === EQUAL && Number(r.unresolved_calls) === 1),
                'the calls a day total may leave out are in the person\'s copy');
            assert.ok(days.every((r) => r.subject === A), 'only their own day totals');
        });
    } finally {
        if (t) await t.close();
        fs.rmSync(existingMigrations, { recursive: true, force: true });
    }
    if (failed) process.exitCode = 1;
    else process.stdout.write('all passed\n');
})().catch((e) => { process.stderr.write((e.stack || String(e)) + '\n'); process.exitCode = 1; });
