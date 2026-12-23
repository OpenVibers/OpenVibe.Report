'use strict';

/**
 * Plan 109: a deleted creator's per-channel day counts (report_metric_days, scope 'channel', stored under the
 * username of the time) go with the account, through the same erase the account-events consumer runs. A name someone
 * else holds now is not touched, and neither is a day another person also streamed on under the name.
 *   node test/channel-days-erase.test.js
 */
const assert = require('assert');
const { ids } = require('openvibe-contracts');
const { testDb } = require('./helpers/db');
const { createStore } = require('../server/db');
const { recordEvent } = require('../server/analytics/ingest');
const accountData = require('../server/identity/account-data');
const { check, done } = require('./helpers/boot');

const A = ids.newId('user');
const A_OLD = ids.newId('user');    // an account merged into A (an alias in the deletion)
const B = ids.newId('user');
const C = ids.newId('user');
let seq = 0;
function ended(streamId, channel, subject, startedAt, { eventId, messages = 10 } = {}) {
    const endedAt = new Date(Date.parse(startedAt) + 3_600_000).toISOString();
    return {
        event_id: eventId || `evt_CHDAYS${++seq}`, event_type: 'live.stream.ended', source: 'live', visibility: 'public', occurred_at: endedAt,
        payload: {
            stream_id: streamId, started_at: startedAt, ended_at: endedAt, duration_seconds: 3600,
            channel: { username: channel, display_name: channel, subject: subject ? { type: 'user', id: subject } : undefined },
            stats: { peak_viewers: 5, avg_viewers: 2, unique_chatters: 3, messages, watch_minutes: 60 },
        },
    };
}

(async () => {
    const testdatabase = await testDb();
    const store = createStore(testdatabase.db);
    const db = store.db;
    const rows = (name) => db.many(`SELECT day::text AS day, COUNT(*)::int AS n FROM report_metric_days WHERE scope = 'channel' AND lower(scope_id) = $1 GROUP BY day ORDER BY day`, [name])
        .then((r) => r.map((x) => `${x.day}:${x.n}`));
    try {
        // only_a: every stream under it is A's (one by the merged account) → all of it goes.
        await recordEvent(store, ended(1, 'only_a', A, '2026-11-01T10:00:00.000Z'));
        await recordEvent(store, ended(2, 'only_a', A_OLD, '2026-11-02T10:00:00.000Z'));
        // first_name: A's stream 3 was first counted under this name; a corrected copy moved it to only_a.
        await recordEvent(store, ended(3, 'first_name', A, '2026-11-03T10:00:00.000Z'));
        await recordEvent(store, ended(3, 'only_a', A, '2026-11-03T10:00:00.000Z', { eventId: 'evt_CHDAYS_CORRECTED' }));
        // taken: A streamed under it, then B took the name and streamed later → B holds it now.
        await recordEvent(store, ended(4, 'taken', A, '2026-11-01T12:00:00.000Z'));
        await recordEvent(store, ended(5, 'taken', B, '2026-11-20T12:00:00.000Z'));
        // shared_day: B used the name first; A streamed later on B's last day and on a day of its own → only A's own day goes.
        await recordEvent(store, ended(6, 'shared_day', B, '2026-11-05T08:00:00.000Z'));
        await recordEvent(store, ended(7, 'shared_day', A, '2026-11-05T20:00:00.000Z'));
        await recordEvent(store, ended(8, 'shared_day', A, '2026-11-06T20:00:00.000Z'));
        // claimed: only A ever streamed under it, but C's own stats page carries the name now.
        await recordEvent(store, ended(9, 'Claimed', A, '2026-11-07T10:00:00.000Z'));
        await db.prepare(`INSERT INTO report_me_stats (subject, username, display_name) VALUES (?, 'claimed', 'C')`).run(C);
        // unknown: a stream with no owner is newer than A's → someone else's, untouched.
        await recordEvent(store, ended(10, 'unknown_after', A, '2026-11-08T10:00:00.000Z'));
        await recordEvent(store, ended(11, 'unknown_after', null, '2026-11-09T10:00:00.000Z'));
        // bob: B's own channel.
        await recordEvent(store, ended(12, 'bob', B, '2026-11-02T10:00:00.000Z'));

        const before = {};
        for (const n of ['only_a', 'first_name', 'taken', 'shared_day', 'claimed', 'unknown_after', 'bob']) before[n] = await rows(n);
        assert.deepStrictEqual(before.only_a, ['2026-11-01:7', '2026-11-02:7'], 'the corrected copy added nothing');
        assert.deepStrictEqual(before.first_name, ['2026-11-03:7']);

        const data = accountData.create({ db, log: { log() {}, warn() {} } });
        let counts;
        await check("a deletion erases the day counts of the names only A held, A's and the merged account's", async () => {
            counts = await data.erase([A, A_OLD]);
            assert.deepStrictEqual(await rows('only_a'), []);
            assert.deepStrictEqual(await rows('first_name'), [], 'the name of the first copy, where the stream was counted, goes too');
        });

        await check('a name someone else holds now is not touched', async () => {
            assert.deepStrictEqual(await rows('taken'), before.taken, 'B streamed under it after A');
            assert.deepStrictEqual(await rows('claimed'), before.claimed, "C's own page carries the name");
            assert.deepStrictEqual(await rows('unknown_after'), before.unknown_after, 'a newer stream with no owner is not A');
            assert.deepStrictEqual(await rows('bob'), before.bob, "B's own channel");
        });

        await check('on a name no one else holds, a day another person also streamed on stays and A\'s own day goes', async () => {
            assert.deepStrictEqual(await rows('shared_day'), ['2026-11-05:7']);
        });

        await check('the confirmation counts what went and what was kept', async () => {
            assert.strictEqual(counts.erased.channel_days, 7 * 4, JSON.stringify(counts));
            // taken (1 day), shared_day (1), Claimed (1), unknown_after (1), 7 rows each.
            assert.strictEqual(counts.retained.channel_days_shared, 7 * 4, JSON.stringify(counts));
        });

        await check('the same deletion again erases nothing more', async () => {
            const again = await data.erase([A, A_OLD]);
            assert.strictEqual(again.erased.channel_days || 0, 0);
            assert.deepStrictEqual(await rows('shared_day'), ['2026-11-05:7']);
            assert.deepStrictEqual(await rows('taken'), before.taken);
        });

        await check('the user: form of the id finds the same rows', async () => {
            const D = ids.newId('user');
            await recordEvent(store, ended(13, 'dee', D, '2026-11-10T10:00:00.000Z'));
            await data.erase([`user:${D}`]);
            assert.deepStrictEqual(await rows('dee'), []);
        });

        await check('a failed read rolls the whole erase back instead of counting as no one', async () => {
            const E = ids.newId('user');
            await recordEvent(store, ended(14, 'eve', E, '2026-11-11T10:00:00.000Z'));
            await db.exec('ALTER TABLE report_view_visibility RENAME TO report_view_visibility_gone');
            try {
                await assert.rejects(() => data.erase([E]));
            } finally {
                await db.exec('ALTER TABLE report_view_visibility_gone RENAME TO report_view_visibility');
            }
            assert.strictEqual((await rows('eve')).length, 1, 'nothing was erased');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = $1', [E]), 1);
        });
    } finally {
        await testdatabase.close?.();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
