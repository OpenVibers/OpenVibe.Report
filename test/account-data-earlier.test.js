'use strict';
/**
 * ADR-033: deletions the release before this one applied. That release erased a person's session reports, recorded the
 * deletion in account_data_events and confirmed it to Network, but left their AI meter records and day totals, the raw
 * ai.call.recorded copies and their stats snapshot, and wrote no tombstone. A redelivery of that deletion answers
 * "unchanged", so nothing would ever erase those rows. The AI meter's job erases every deletion that has no tombstone
 * yet, in both subject forms, records the tombstone, and leaves other people alone. The same holds for a deletion an
 * older release running beside this one applies after the deployment.
 *   node test/account-data-earlier.test.js
 */
const assert = require('assert');
const { ids } = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const aiUsage = require('../server/analytics/ai-usage');
const { createAiUsageJobs } = require('../server/jobs/ai-usage');

const C = ids.newId('user');   // deleted under the previous release
const B = ids.newId('user');   // still here
const D = ids.newId('user');   // deleted by an older release running beside this one, after the first pass
const RECENT = new Date(Date.now() - 2 * 86400000).toISOString();

(async () => {
    const t = await boot({ db: true });
    const db = t.ctx.store.db;
    const usage = (who, run) => t.ctx.store.tx((tx) => aiUsage.recordUsage(tx, { subject: who, system: 'ai', run_id: run, provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 10, output: 5, at: RECENT }));
    const seed = async (who, tag) => {
        assert.strictEqual(await usage(who, `run_${tag}`), 'usage:recorded');
        assert.strictEqual(await usage(`user:${who}`, `run_${tag}_u`), 'usage:recorded');
        await db.prepare("INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES (?, 'ai', 'ai.call.recorded', ?, ?::jsonb)").run(`evt_${tag}`, RECENT, JSON.stringify({ subject: who, system: 'ai', run_id: `run_${tag}` }));
        await db.prepare("INSERT INTO report_me_stats (subject, username, display_name, published, snapshot) VALUES (?, ?, 'Someone', '{\"sites\":true}'::jsonb, '{}'::jsonb)").run(who, `${tag}_name`);
    };
    // What the previous release left after confirming the deletion: the ledger row, sent, and no tombstone.
    const deletedBefore = (who) => db.exec("INSERT INTO account_data_events (id, kind, subject, outcome, sent_at) VALUES ($1, 'deletion', $2, '{}'::jsonb, now())", [`del_${ids.ulid()}`, who]);
    const left = async (who) => {
        const forms = [who, `user:${who}`];
        let n = 0;
        for (const table of ['report_ai_usage', 'report_ai_usage_days', 'report_me_stats']) {
            n += Number((await db.prepare(`SELECT COUNT(*)::int AS n FROM ${table} WHERE subject = ANY(?::text[])`).get(forms)).n);
        }
        n += Number((await db.prepare("SELECT COUNT(*)::int AS n FROM report_events WHERE topic = 'ai.call.recorded' AND payload->>'subject' = ANY(?::text[])").get(forms)).n);
        return n;
    };
    const jobs = createAiUsageJobs({ config: { jobs: {} }, store: t.ctx.store, log: { warn: () => {}, log: () => {} } });
    try {
        await seed(C, 'carol');
        await seed(B, 'bob');
        await aiUsage.rollup(t.ctx.store, { days: 14 });
        await deletedBefore(C);
        assert.ok(await left(C) > 0, 'the fixture holds what the previous release left of C');

        await check('the job erases what a deletion applied by the previous release left, and keeps B', async () => {
            const out = await jobs.runOnce();
            assert.ok(!out.error, `the job ran: ${out.error || ''}`);
            assert.strictEqual(await left(C), 0, 'nothing of C is left in either form');
            assert.strictEqual(out.earlier_erased, 1, 'one earlier deletion erased');
            assert.ok(await left(B) > 0, "B's rows stay");
        });

        await check('the erasure stays: a late call or snapshot for C is refused, and the next pass erases nothing again', async () => {
            assert.strictEqual(await usage(C, 'run_carol_late'), 'usage:erased');
            await db.prepare("INSERT INTO report_me_stats (subject, username, display_name, published, snapshot) VALUES (?, 'carol_late', 'Late', '{}'::jsonb, '{}'::jsonb)").run(C);
            assert.strictEqual(await left(C), 0, 'nothing of C was written again');
            assert.strictEqual((await jobs.runOnce()).earlier_erased, 0, 'an erased deletion is not erased twice');
            assert.strictEqual(await usage(B, 'run_bob_late'), 'usage:recorded', 'B still records');
        });

        await check('a deletion an older release beside this one applies later is erased on the next pass', async () => {
            await seed(D, 'dave');
            await deletedBefore(D);
            const out = await jobs.runOnce();
            assert.strictEqual(await left(D), 0, 'nothing of D is left');
            assert.strictEqual(out.earlier_erased, 1);
            assert.ok(await left(B) > 0, "B's rows stay");
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
