'use strict';

/**
 * Plan 109: a deleted creator's per-channel day counts (report_metric_days, scope 'channel', stored under the
 * username of the time) go with the account, through the same erase the account-events consumer runs. Every day only
 * the creator streamed on goes, whoever holds the name now; a day another person also streamed on under the name
 * stays. A stream that ends after the deletion adds nothing back (main's fence), and deletions the previous release
 * applied are backfilled by migration 0027, after 0026 erased their streams; it leaves the tombstone to eraseEarlier so
 * that pass still erases the rest.
 *   node test/channel-days-erase.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ids } = require('openvibe-contracts');
const { createTestDb } = require('openvibe-sdk/testing');
const { testDb } = require('./helpers/db');
const { createStore } = require('../server/db');
const { recordEvent } = require('../server/analytics/ingest');
const { metrics } = require('../server/analytics/query');
const accountData = require('../server/identity/account-data');
const { markErased } = require('../server/identity/erased');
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
        // taken: A streamed under it, then B took the name and streamed later → B holds it now; A's own day still goes.
        await recordEvent(store, ended(4, 'taken', A, '2026-11-01T12:00:00.000Z'));
        await recordEvent(store, ended(5, 'taken', B, '2026-11-20T12:00:00.000Z'));
        // shared_day: B used the name first; A streamed later on B's last day and on a day of its own → only A's own day goes.
        await recordEvent(store, ended(6, 'shared_day', B, '2026-11-05T08:00:00.000Z'));
        await recordEvent(store, ended(7, 'shared_day', A, '2026-11-05T20:00:00.000Z'));
        await recordEvent(store, ended(8, 'shared_day', A, '2026-11-06T20:00:00.000Z'));
        // claimed: only A ever streamed under it, but C's own stats page carries the name now; A's day still goes.
        await recordEvent(store, ended(9, 'Claimed', A, '2026-11-07T10:00:00.000Z'));
        await db.prepare(`INSERT INTO report_me_stats (subject, username, display_name) VALUES (?, 'claimed', 'C')`).run(C);
        // unknown: a stream with no owner, newer than A's, on another day → its day stays, A's goes.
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

        await check("on a name someone else holds now, A's own days go and the holder's stay", async () => {
            assert.deepStrictEqual(before.taken, ['2026-11-01:7', '2026-11-20:7']);
            assert.deepStrictEqual(await rows('taken'), ['2026-11-20:7'], 'B streamed under it after A: only B\'s day stays');
            assert.deepStrictEqual(await rows('claimed'), [], "C's page carries the name, but only A ever streamed under it");
            assert.deepStrictEqual(await rows('unknown_after'), ['2026-11-09:7'], 'the ownerless stream\'s day stays');
            assert.deepStrictEqual(await rows('bob'), before.bob, "B's own channel");
            // The holder's channel no longer shows A's stream as theirs.
            const m = await metrics(store, { scope: 'channel', scopeId: 'Claimed', days: 90, now: () => Date.parse('2026-11-30T00:00:00.000Z') });
            assert.deepStrictEqual(m.metrics, []);
        });

        await check('on a name no one else holds, a day another person also streamed on stays and A\'s own day goes', async () => {
            assert.deepStrictEqual(await rows('shared_day'), ['2026-11-05:7']);
        });

        await check('the confirmation counts what went and what was kept', async () => {
            // only_a (2 days), first_name (1), taken (1), shared_day (1), Claimed (1), unknown_after (1), 7 rows each.
            assert.strictEqual(counts.erased.channel_days, 7 * 7, JSON.stringify(counts));
            // shared_day's 2026-11-05, the one day of mixed numbers.
            assert.strictEqual(counts.retained.channel_days_shared, 7, JSON.stringify(counts));
        });

        await check('the same deletion again erases nothing more', async () => {
            const again = await data.erase([A, A_OLD]);
            assert.strictEqual(again.erased.channel_days || 0, 0);
            assert.deepStrictEqual(await rows('shared_day'), ['2026-11-05:7']);
            assert.deepStrictEqual(await rows('taken'), ['2026-11-20:7']);
        });

        await check('a stream that ends after the deletion adds nothing back, under any name, for the account or an alias', async () => {
            const late = await recordEvent(store, ended(20, 'only_a', A, '2026-11-12T10:00:00.000Z'));
            assert.strictEqual(late.outcome, 'ignored:erased');
            const alias = await recordEvent(store, ended(21, 'renamed', `user:${A_OLD}`, '2026-11-12T12:00:00.000Z'));
            assert.strictEqual(alias.outcome, 'ignored:erased');
            assert.deepStrictEqual(await rows('only_a'), []);
            assert.deepStrictEqual(await rows('renamed'), []);
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_streams WHERE stream_id IN (20, 21)'), 0);
            assert.strictEqual(await db.value(`SELECT COUNT(*)::int AS n FROM report_events WHERE payload->>'stream_id' IN ('20', '21')`), 0, 'no raw copy either');
            // Another person's stream still counts, under the very name A left.
            assert.strictEqual((await recordEvent(store, ended(22, 'only_a', B, '2026-11-13T10:00:00.000Z'))).outcome, 'stream:recorded');
            assert.deepStrictEqual(await rows('only_a'), ['2026-11-13:7']);
        });

        await check('the tombstone keeps no id', async () => {
            const stored = JSON.stringify(await db.many('SELECT * FROM report_erased_subjects'));
            assert.ok(!stored.includes(A) && !stored.includes(A_OLD), stored);
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_erased_subjects'), 2);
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
            // Only the channel-day erase reads the raw copies: the table map's own deletes still work.
            await db.exec('ALTER TABLE report_events RENAME TO report_events_gone');
            try {
                await assert.rejects(() => data.erase([E]), /report_events/);
            } finally {
                await db.exec('ALTER TABLE report_events_gone RENAME TO report_events');
            }
            assert.strictEqual((await rows('eve')).length, 1, 'nothing was erased');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = $1', [E]), 1);
            assert.strictEqual((await recordEvent(store, ended(15, 'eve', E, '2026-11-14T10:00:00.000Z'))).outcome, 'stream:recorded', 'no tombstone either');
        });

        await check("a stream whose row an anonymous correction left with no creator is still A's: its day goes (main #502's creatorStreamIds)", async () => {
            const F = ids.newId('user');
            await recordEvent(store, ended(50, 'anon_fix', F, '2026-11-15T10:00:00.000Z'));
            // Live left channel.subject out of the corrected copy: the row now names no creator, only the first copy names F.
            await recordEvent(store, ended(50, 'anon_fix', null, '2026-11-15T10:00:00.000Z', { eventId: 'evt_CHDAYS_ANONFIX' }));
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_streams WHERE stream_id = 50 AND creator_subject IS NULL'), 1);
            const c = await data.erase([F]);
            assert.deepStrictEqual(await rows('anon_fix'), [], 'the unnamed row is not "someone else\'s" stream');
            assert.strictEqual(c.erased.channel_days, 7, JSON.stringify(c));
            assert.strictEqual(c.retained.channel_days_shared || 0, 0, JSON.stringify(c));
        });
    } finally {
        await testdatabase.close?.();
    }

    // Deletions applied before this release, in the order a deploy runs: the rows are there, migration 0026 (main #502)
    // erases the streams and raw copies of every earlier deletion, then 0027 erases the day counts they left. The
    // database is built from the migrations numbered below 0027 only, so a later migration changes nothing here.
    const MIGRATIONS = path.join(__dirname, '..', 'migrations');
    const MINE = '0027_channel_days_erased.sql';
    const below = fs.mkdtempSync(path.join(require('os').tmpdir(), 'report-0027-'));
    for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n < MINE)) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(below, f));
    const old = await createTestDb({ migrations: below, store: process.env.REPORT_TEST_STORE || 'pglite', service: 'report', max: 4 });
    const ostore = createStore(old.db);
    const odb = ostore.db;
    const orows = (name) => odb.many(`SELECT day::text AS day, COUNT(*)::int AS n FROM report_metric_days WHERE scope = 'channel' AND lower(scope_id) = $1 GROUP BY day ORDER BY day`, [name])
        .then((r) => r.map((x) => `${x.day}:${x.n}`));
    const sql0026 = fs.readFileSync(path.join(MIGRATIONS, '0026_erased_creators.sql'), 'utf8');
    const sql = fs.readFileSync(path.join(MIGRATIONS, MINE), 'utf8');
    const X = ids.newId('user');
    const Y = ids.newId('user');
    const Z = ids.newId('user');
    try {
        await check('a deletion the previous release applied is backfilled once by migration 0027, after 0026 erased its streams', async () => {
            // X deleted under a release before the erasure fences: the SDK erased its table map and recorded the
            // deletion, the channel day counts and X's stats snapshot stayed and no tombstone was written. B also
            // streamed under X's name on one of X's days, and Y never was deleted.
            await recordEvent(ostore, ended(30, 'Old_X', X, '2026-10-01T10:00:00.000Z'));
            await recordEvent(ostore, ended(31, 'old_x', X, '2026-10-02T23:30:00.000Z'));
            await recordEvent(ostore, ended(32, 'old_x', B, '2026-10-02T08:00:00.000Z'));
            await recordEvent(ostore, ended(33, 'x_first', X, '2026-10-03T10:00:00.000Z'));
            await recordEvent(ostore, ended(33, 'old_x', X, '2026-10-03T10:00:00.000Z', { eventId: 'evt_CHDAYS_OLD_CORRECTED' }));
            await recordEvent(ostore, ended(34, 'old_x', Y, '2026-10-04T10:00:00.000Z'));
            // B's own stream, corrected to another name: its count stays under the first name, which its first copy keeps.
            await recordEvent(ostore, ended(37, 'b_first', B, '2026-10-05T10:00:00.000Z'));
            await recordEvent(ostore, ended(37, 'bob', B, '2026-10-05T10:00:00.000Z', { eventId: 'evt_CHDAYS_B_CORRECTED' }));
            // A raw copy whose start time does not read as a time falls back to its event time and stops nothing.
            await odb.exec(`INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES ('evt_CHDAYS_BADTIME', 'live', 'live.stream.ended', '2026-10-05T10:00:00Z',
                jsonb_build_object('stream_id', 35, 'started_at', 'not a time', 'channel', jsonb_build_object('username', 'yy', 'subject', jsonb_build_object('type', 'user', 'id', '${Y}'))))`);
            await odb.exec(`INSERT INTO report_metric_days (metric, scope, scope_id, day, value, unit, source) VALUES ('streams', 'channel', 'yy', '2026-10-05', 1, 'count', 'live')`);
            await odb.prepare(`INSERT INTO report_me_stats (subject, username, display_name) VALUES (?, 'old_x', 'X')`).run(X);
            await odb.exec(`INSERT INTO account_data_events (id, kind, subject, outcome) VALUES ('del_${X.slice(4)}', 'deletion', '${X}', '{}'::jsonb)`);
            // Z deleted under the release with tombstones but without the stream erasure: its stream rows went, its raw copies stayed.
            await recordEvent(ostore, ended(40, 'zed', Z, '2026-10-07T10:00:00.000Z'));
            await recordEvent(ostore, ended(41, 'zed', B, '2026-10-08T10:00:00.000Z'));
            await odb.tx(async (t) => {
                await markErased(t, [Z]);
                await t.exec('DELETE FROM report_streams WHERE creator_subject = $1', [Z]);
                await t.exec(`INSERT INTO account_data_events (id, kind, subject, outcome) VALUES ('del_${Z.slice(4)}', 'deletion', '${Z}', '{}'::jsonb)`);
            });
            const bob = await orows('bob');

            await odb.exec(sql0026);
            assert.strictEqual(await odb.value('SELECT COUNT(*)::int AS n FROM report_streams WHERE stream_id IN (30, 31, 33, 40)'), 0, "0026 erased X's and Z's streams");
            assert.strictEqual(await odb.value(`SELECT COUNT(*)::int AS n FROM report_events WHERE payload->>'stream_id' IN ('30', '31', '33', '40')`), 0, 'and their raw copies');
            assert.deepStrictEqual(await orows('old_x'), ['2026-10-01:7', '2026-10-02:7', '2026-10-04:7'], 'the day counts were still there');

            await odb.exec(sql);
            assert.deepStrictEqual(await orows('old_x'), ['2026-10-02:7', '2026-10-04:7'], "X's own days go; B's mixed day and Y's day stay");
            assert.deepStrictEqual(await orows('x_first'), [], 'the name of the first copy goes too');
            assert.deepStrictEqual(await orows('zed'), ['2026-10-08:7'], "Z's day goes, B's stays");
            assert.deepStrictEqual(await orows('b_first'), ['2026-10-05:7'], "a living person's corrected stream keeps its first count");
            assert.deepStrictEqual(await orows('bob'), bob, "B's own channel");
            assert.deepStrictEqual(await orows('yy'), ['2026-10-05:1'], 'a copy with an unreadable start time still accounts for its event day');
            // Run again: nothing more goes.
            await odb.exec(sql);
            assert.deepStrictEqual(await orows('old_x'), ['2026-10-02:7', '2026-10-04:7']);
        });

        await check('the backfill writes no tombstone, so eraseEarlier still erases the rest of that deletion and fences it', async () => {
            const tombstones = await odb.value('SELECT COUNT(*)::int AS n FROM report_erased_subjects');
            assert.strictEqual(await accountData.eraseEarlier(odb), 1, 'X is still to be erased in full');
            assert.strictEqual(await odb.value('SELECT COUNT(*)::int AS n FROM report_me_stats WHERE subject = $1', [X]), 0, "X's stats snapshot goes");
            assert.strictEqual(await odb.value('SELECT COUNT(*)::int AS n FROM report_erased_subjects'), tombstones + 1);
            assert.strictEqual((await recordEvent(ostore, ended(36, 'old_x', X, '2026-10-06T10:00:00.000Z'))).outcome, 'ignored:erased', 'and X is fenced from now on');
            assert.deepStrictEqual(await orows('old_x'), ['2026-10-02:7', '2026-10-04:7']);
            assert.strictEqual(await accountData.eraseEarlier(odb), 0, 'once');
        });
    } finally {
        await old.close?.();
        fs.rmSync(below, { recursive: true, force: true });
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
