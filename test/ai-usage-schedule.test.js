'use strict';

// When the AI meter adds up (server/jobs/ai-usage.js), on a fake clock: a minute after a start, then every ten
// minutes; never in a drill; and a pass that meets another process's roll-up lock leaves the day alone.
const assert = require('node:assert/strict');
const { createTestDb } = require('openvibe-sdk/testing');
const { createStore, MIGRATIONS } = require('../server/db');
const ledger = require('../server/analytics/ai-usage');
const { createAiUsageJobs, FIRST_PASS_MS, INTERVAL_MS } = require('../server/jobs/ai-usage');
const configLib = require('../server/config');

const NOW = Date.parse('2026-12-30T12:00:00Z');
const quiet = { warn() {}, log() {} };

/** A clock that only moves when told to; advance() awaits every pass the timers it fired started. */
function fakeClock() {
    let at = 0;
    let seq = 0;
    const due = new Map();
    const add = (fn, ms, every) => { const id = ++seq; due.set(id, { fn, when: at + ms, every }); return id; };
    const clear = (id) => { due.delete(id); };
    return {
        timers: { setTimeout: (fn, ms) => add(fn, ms, 0), setInterval: (fn, ms) => add(fn, ms, ms), clearTimeout: clear, clearInterval: clear },
        pending: () => due.size,
        async advance(ms) {
            const end = at + ms;
            for (;;) {
                const next = [...due.entries()].filter(([, t]) => t.when <= end).sort((a, b) => a[1].when - b[1].when)[0];
                if (!next) break;
                const [id, t] = next;
                at = t.when;
                if (t.every) t.when += t.every; else due.delete(id);
                await t.fn();
            }
            at = end;
        },
    };
}

(async () => {
    let failed = 0;
    const check = async (name, fn) => {
        try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
        catch (e) { failed++; process.stderr.write(`  ✗ ${name}\n      ${e.stack || e}\n`); }
    };
    const t = await createTestDb({ migrations: MIGRATIONS, store: process.env.REPORT_TEST_STORE || 'pglite', max: 4, service: 'report' });
    try {
        const store = createStore(t.db, { now: () => NOW });
        let n = 0;
        const call = () => store.tx((tx) => ledger.recordUsage(tx, {
            system: 'ai', run_id: 'run_schedule_' + (++n), subject: null, attribution: 'site:report', surface: 'ai.generate',
            provider: 'fixture', model: 'fixture-model', effort: 'low', paid_by: 'openvibe_key', at: '2026-12-30T11:00:00.000Z',
            input: 10, output: 2, charged_usd: 0.001, price_source: 'models', outcome: 'succeeded',
        }));
        const counted = async () => (await ledger.openTotals(store)).calls;

        await check('the default is every ten minutes', async () => {
            assert.strictEqual(configLib.load({}).jobs.aiUsageIntervalMs, 10 * 60_000);
            assert.strictEqual(INTERVAL_MS, 10 * 60_000);
            assert.strictEqual(FIRST_PASS_MS, 60_000);
        });

        await check('the open totals count the calls a minute after a start, then every ten minutes', async () => {
            const clock = fakeClock();
            const jobs = createAiUsageJobs({ config: configLib.load({}), store, now: () => NOW, log: quiet, timers: clock.timers });
            await call(); await call();
            jobs.start();
            await clock.advance(FIRST_PASS_MS - 1);
            assert.strictEqual(await counted(), 0, 'nothing before the first minute');
            await clock.advance(1);
            assert.strictEqual(await counted(), 2, 'a minute after the start, the calls are in the totals');
            await call();
            await clock.advance(INTERVAL_MS - FIRST_PASS_MS - 1);
            assert.strictEqual(await counted(), 2, 'the next pass waits for ten minutes after the start');
            await clock.advance(1);
            assert.strictEqual(await counted(), 3, 'ten minutes on, the new call is counted');
            await call();
            await clock.advance(INTERVAL_MS);
            assert.strictEqual(await counted(), 4, 'and every ten minutes after');
            await jobs.stop();
            assert.strictEqual(clock.pending(), 0, 'a stop clears both timers');
        });

        await check('with REPORT_JOBS_ON_BOOT=0 only the ten-minute pass runs', async () => {
            const clock = fakeClock();
            const jobs = createAiUsageJobs({ config: configLib.load({ REPORT_JOBS_ON_BOOT: '0' }), store, now: () => NOW, log: quiet, timers: clock.timers });
            await call();
            jobs.start();
            await clock.advance(FIRST_PASS_MS);
            assert.strictEqual(await counted(), 4, 'no pass after a minute');
            await clock.advance(INTERVAL_MS - FIRST_PASS_MS);
            assert.strictEqual(await counted(), 5);
            await jobs.stop();
        });

        await check('a drill starts no timer and changes no number', async () => {
            const clock = fakeClock();
            const jobs = createAiUsageJobs({ config: configLib.load({ REPORT_DRILL: '1' }), store, now: () => NOW, log: quiet, timers: clock.timers });
            await call();
            assert.strictEqual(jobs.start(), null);
            assert.strictEqual(clock.pending(), 0);
            await clock.advance(2 * INTERVAL_MS);
            assert.strictEqual(await counted(), 5, 'the drill left the call uncounted');
            assert.strictEqual((await jobs.runOnce()).skipped, 'drill');
        });

        await check('a stopping process leaves the days it has not reached', async () => {
            const out = await ledger.rollup(store, { shouldStop: () => true });
            assert.strictEqual(out.rows, 0);
            assert.strictEqual(await counted(), 5);
            await createAiUsageJobs({ config: configLib.load({}), store, now: () => NOW, log: quiet }).runOnce();
            assert.strictEqual(await counted(), 6, 'the next pass counts it');
        });

        await check('a pass that meets another process holding the roll-up lock rewrites nothing and says so', async () => {
            // Another process's transaction holds ROLLUP_LOCK: pg_try_advisory_xact_lock answers false to this one.
            const seen = [];
            const held = {
                db: { prepare: (sql) => ({ all: async () => (/rollup_state < 2/.test(sql) ? [{ day: '2026-12-30' }] : []) }), many: async () => [] },
                tx: async (fn) => fn({
                    prepare: (sql) => {
                        seen.push(sql);
                        return { get: async (key) => ({ ok: !(/pg_try_advisory_xact_lock/.test(sql) && Number(key) === ledger.ROLLUP_LOCK) }), all: async () => [], run: async () => ({ changes: 0 }) };
                    },
                    exec: async () => {},
                }),
            };
            const out = await createAiUsageJobs({ config: configLib.load({}), store: held, now: () => NOW, log: quiet }).runOnce();
            assert.deepStrictEqual(out, { skipped: 'locked', rows: 0 });
            assert.ok(seen.length >= 1 && seen.every((sql) => /pg_try_advisory_xact_lock/.test(sql)), 'nothing but the lock was asked: ' + seen.join(' | '));
            const pruned = await ledger.prune(held, { now: NOW, wait: false });
            assert.strictEqual(pruned.busy, true, 'the prune also leaves it to the next pass');
        });

        // Two connections only exist on PostgreSQL (npm run test:pg): PGlite runs one transaction at a time.
        if (t.store === 'postgresql') {
            await check('PostgreSQL: while another connection holds the roll-up lock, the pass counts nothing', async () => {
                const job = createAiUsageJobs({ config: configLib.load({}), store, now: () => NOW, log: quiet });
                await call();
                let locked, release;
                const isLocked = new Promise((r) => { locked = r; });
                const gate = new Promise((r) => { release = r; });
                const holder = t.db.tx(async (tx) => {
                    await tx.prepare('SELECT pg_advisory_xact_lock(?::bigint)').get(ledger.ROLLUP_LOCK);
                    locked();
                    await gate;
                });
                await isLocked;
                try {
                    assert.strictEqual((await job.runOnce()).skipped, 'locked');
                    assert.strictEqual(await counted(), 6, 'the held lock kept the day as it was');
                } finally { release(); await holder; }
                assert.strictEqual((await job.runOnce()).rows, 1);
                assert.strictEqual(await counted(), 7, 'the next pass counts it');
            });
        }
    } finally {
        await t.close();
    }
    if (failed) { process.stderr.write(`${failed} failed\n`); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
