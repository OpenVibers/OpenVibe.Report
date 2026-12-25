'use strict';
/**
 * Plan 109: what an account deletion does to a creator's stream facts, and the raw event log's time limit.
 *  - network.account.deleted erases A's report_streams rows (creator-streams, the rows A's export carries), the raw
 *    live.stream.* copies that name A or A's streams, and A's public dataset rows; B's stay, and the confirmation
 *    counts them.
 *  - REPORT_EVENTS_RETENTION_DAYS is off by default; set, every topic's raw copy older than it goes, a newer one stays.
 *   node test/raw-events.test.js
 */
const assert = require('assert');
const http = require('http');
const { ids } = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const { createNetworkSender } = require('openvibe-sdk/account-data');
const { signDeliveryHeaders } = require('openvibe-sdk/events');
const { recordEvent } = require('../server/analytics/ingest');
const rawEvents = require('../server/analytics/raw-events');
const { createAnalyticsJobs } = require('../server/jobs/analytics');
const configLib = require('../server/config');
const aiUsage = require('../server/analytics/ai-usage');
const { createAiUsageJobs } = require('../server/jobs/ai-usage');
const { markErased, isErased } = require('../server/identity/erased');

const A = ids.newId('user');
const B = ids.newId('user');
const DEL = `del_${ids.ulid()}`;
const SECRET = `fixture_${'rawevents'.repeat(5)}`;
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const DAY = 86_400_000;

function ended(streamId, subject, username, date = '2026-12-20') {
    return {
        event_id: `evt_RAW${streamId}`, event_type: 'live.stream.ended', source: 'live', visibility: 'public', occurred_at: `${date}T10:00:00.000Z`,
        payload: {
            stream_id: streamId, channel: { username, display_name: username, subject: { type: 'user', id: subject } },
            title: `${username} streams`, category: 'tech', is_nsfw: false, dataset_eligible: true,
            started_at: `${date}T09:00:00.000Z`, ended_at: `${date}T10:00:00.000Z`, duration_seconds: 3600,
            stats: { peak_viewers: 9, avg_viewers: 4, unique_chatters: 3, messages: 20, watch_minutes: 200 },
        },
    };
}

async function startNetworkStub() {
    const calls = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
            if (req.url === '/oauth/token') return json(200, { access_token: 'tok_report', token_type: 'Bearer', expires_in: 300 });
            calls.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') });
            return json(201, {});
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => server.close(r)) };
}

(async () => {
    const stub = await startNetworkStub();
    const t = await boot({ db: true, env: { REPORT_EVENTS_SECRET: SECRET },
        accountSend: createNetworkSender({ networkInternalUrl: stub.url, clientId: 'report', clientSecret: 'report-secret' }) });
    const store = t.ctx.store;
    const db = store.db;
    const count = (sql, params = []) => db.value(sql, params);
    try {
        await recordEvent(store, ended(501, A, 'alice_live'));
        await recordEvent(store, ended(502, A, 'alice_live', '2026-12-21'));
        await recordEvent(store, ended(601, B, 'bob_live'));
        // A copy about A's stream that does not name A (a started event) still goes with the stream.
        await recordEvent(store, { event_id: 'evt_RAWSTART501', event_type: 'live.stream.started', source: 'live', occurred_at: '2026-12-20T09:00:00.000Z', payload: { stream_id: 501 } });

        await check('before the deletion each creator has their streams, raw copies and public rows', async () => {
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = $1', [A]), 2);
            assert.strictEqual(await count("SELECT COUNT(*)::int AS n FROM report_events WHERE topic LIKE 'live.stream.%'"), 4);
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_public_live_streams'), 3);
        });

        await check("a deletion erases A's streams, A's raw copies and A's public rows, keeps B's, and counts them", async () => {
            const ev = { event_id: `evt_${ids.ulid()}`, event_type: 'network.account.deleted', source: 'network', payload: { deletion_id: DEL, subject: A, aliases: [] } };
            const body = JSON.stringify({ event: ev, seq: 1 });
            const res = await t.get('/internal/account-events', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signDeliveryHeaders(body, SECRET) } });
            assert.strictEqual(res.status, 200, res.text);
            const streams = await db.prepare('SELECT stream_id::int AS id, creator_subject FROM report_streams ORDER BY stream_id').all();
            assert.deepStrictEqual(streams.map((r) => [r.id, r.creator_subject]), [[601, B]], "only B's stream is left");
            const copies = await db.prepare("SELECT event_id FROM report_events WHERE topic LIKE 'live.stream.%' ORDER BY event_id").all();
            assert.deepStrictEqual(copies.map((r) => r.event_id), ['evt_RAW601'], "no raw copy names A or is about A's streams");
            assert.ok(!JSON.stringify(await db.prepare('SELECT payload FROM report_events').all()).includes(A), "A's id is nowhere in the raw log");
            const pub = await db.prepare('SELECT stream_id::int AS id, creator_key FROM report_public_live_streams').all();
            assert.deepStrictEqual(pub.map((r) => r.id), [601], "A's public dataset rows are gone");
            assert.strictEqual(pub[0].creator_key, rawEvents.creatorKeyOf(B), 'the public key is the hash ingest writes');
            const confirm = stub.calls.find((c) => c.url === `/internal/account-deletions/${DEL}/confirmations`);
            assert.ok(confirm, JSON.stringify(stub.calls.map((c) => c.url)));
            const text = JSON.stringify(confirm.body);
            assert.match(text, /"report_streams":2/, text);
            assert.match(text, /"report_events":3/, text);
            assert.match(text, /"report_public_live_streams":2/, text);
        });

        await check('the export note and the home page name the streams as in the copy (main #521), never as left out', async () => {
            const { NOTE, EXTRA } = require('../server/identity/account-data');
            assert.ok(EXTRA.some((x) => x.file === 'streams.json'), 'the streams are a file of the copy');
            assert.ok(NOTE.includes('the numbers of your ended streams'), NOTE);
            assert.ok(!/streams are not in the copy/i.test(NOTE), NOTE);
            assert.ok(NOTE.length <= 500, 'the note fits the export part');
            const home = await t.get('/');
            assert.ok(home.text.includes('the numbers of your ended streams to the copy'), 'the home page names them');
            assert.ok(!/streams are not in the copy/i.test(home.text), 'the home page does not say they are left out');
        });

        await check('the time limit is off by default: the config is 0 and the job prunes nothing', async () => {
            const cfg = configLib.load({});
            assert.strictEqual(cfg.jobs.eventsRetentionDays, 0);
            await db.exec('INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES ($1, $2, $3, $4, $5::jsonb)',
                ['evt_OLDFRAME', 'network', 'network.frame.hit', new Date(NOW - 400 * DAY).toISOString(), '{}']);
            const jobs = createAnalyticsJobs({ config: cfg, analytics: t.ctx.analytics, log: { log() {}, warn() {} } });
            assert.strictEqual(await jobs.runPrune(), null);
            assert.deepStrictEqual(await rawEvents.pruneEvents(store, { days: 0, now: NOW }), { off: true, pruned: 0 });
            assert.strictEqual(await count("SELECT COUNT(*)::int AS n FROM report_events WHERE event_id = 'evt_OLDFRAME'"), 1);
        });

        await check('set, every topic older than the limit goes and newer copies stay; the floor is 7 days', async () => {
            const put = (id, topic, occurred, received) => db.exec('INSERT INTO report_events (event_id, source, topic, occurred_at, payload, received_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)',
                [id, 'test', topic, occurred, '{}', received]);
            const ago = (d) => new Date(NOW - d * DAY).toISOString();
            await put('evt_OLDAI', 'ai.call.recorded', ago(120), ago(120));
            await put('evt_OLDSTART', 'live.stream.started', ago(91), ago(91));
            await put('evt_LATE', 'live.stream.ended', ago(200), ago(1));      // arrived yesterday, happened long ago
            await put('evt_NOTIME', 'frame.hit', null, ago(95));
            await put('evt_NEWAI', 'ai.call.recorded', ago(10), ago(10));
            assert.strictEqual(rawEvents.retentionDays(3), rawEvents.MIN_RETENTION_DAYS);
            const out = await rawEvents.pruneEvents(store, { days: 90, now: NOW });
            assert.strictEqual(out.pruned, 5, JSON.stringify(out));
            const left = (await db.prepare('SELECT event_id FROM report_events ORDER BY event_id').all()).map((r) => r.event_id);
            assert.deepStrictEqual(left, ['evt_NEWAI', 'evt_RAW601'], 'only copies inside the 90 days are left');
            const again = await rawEvents.pruneEvents(store, { days: 90, now: NOW });
            assert.strictEqual(again.pruned, 0, 'a second pass changes nothing');
            // The job runs the same prune once the switch is set.
            await put('evt_OLDJOB', 'network.frame.day', ago(30), ago(30));
            const jobs = createAnalyticsJobs({ config: { jobs: { eventsRetentionDays: 20 } }, analytics: t.ctx.analytics, now: () => NOW, log: { log() {}, warn() {} } });
            const ran = await jobs.runPrune();
            assert.strictEqual(ran.pruned, 1, JSON.stringify(ran));
        });

        const deleteAccount = async (subject, aliases = []) => {
            const ev = { event_id: `evt_${ids.ulid()}`, event_type: 'network.account.deleted', source: 'network', payload: { deletion_id: `del_${ids.ulid()}`, subject, aliases } };
            const body = JSON.stringify({ event: ev, seq: 1 });
            const res = await t.get('/internal/account-events', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signDeliveryHeaders(body, SECRET) } });
            assert.strictEqual(res.status, 200, res.text);
        };
        const named = (id) => count('SELECT COUNT(*)::int AS n FROM report_events WHERE payload::text LIKE $1', [`%${id}%`]);

        await check('the erasure stays: a stream event naming an erased creator or alias, arriving later, writes nothing', async () => {
            // A was erased above. A corrected copy of A's stream 501, a new stream 503 and a started copy, all new event ids.
            const late = [
                { ...ended(501, A, 'alice_live'), event_id: 'evt_LATE501' },
                ended(503, A, 'alice_live', '2026-12-22'),
                { event_id: 'evt_LATESTART', event_type: 'live.stream.started', source: 'live', occurred_at: '2026-12-22T09:00:00.000Z',
                    payload: { stream_id: 504, channel: { username: 'alice_live', display_name: 'alice_live', subject: { type: 'user', id: `user:${A}` } } } },
            ];
            for (const ev of late) assert.strictEqual((await recordEvent(store, ev)).outcome, 'ignored:erased', ev.event_id);
            assert.strictEqual((await recordEvent(store, late[0])).duplicate, true, 'a redelivery is acknowledged once');
            // An account merged into C (C2) is fenced with it.
            const C = ids.newId('user');
            const C2 = ids.newId('user');
            await deleteAccount(C, [C2]);
            assert.strictEqual((await recordEvent(store, ended(701, C2, 'carol_live'))).outcome, 'ignored:erased');
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = ANY($1::text[])', [[A, C2]]), 0);
            assert.strictEqual(await named(A), 0, "no raw copy names A again");
            assert.strictEqual(await named(C2), 0, 'no raw copy names the alias');
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_public_live_streams WHERE stream_id IN (501, 503, 701)'), 0);
            // Another creator's events still go through.
            assert.strictEqual((await recordEvent(store, ended(602, B, 'bob_live', '2026-12-22'))).outcome, 'stream:recorded');
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = $1', [B]), 2);
        });

        await check("the erased streams stay erased: a later copy about one of A's streams that does not name A writes nothing", async () => {
            // Live leaves channel.subject out when it cannot tell the creator: a started copy whose first try failed
            // (so report_inbox never saw it) and a corrected ended copy, both about A's erased streams.
            const anon = { username: 'alice_live', display_name: 'Alice' };
            const late = [
                { event_id: 'evt_RETRYSTART502', event_type: 'live.stream.started', source: 'live', occurred_at: '2026-12-21T09:00:00.000Z',
                    payload: { stream_id: 502, channel: anon, title: 'alice_live streams' } },
                { ...ended(501, A, 'alice_live'), event_id: 'evt_ANON501', payload: { ...ended(501, A, 'alice_live').payload, channel: anon } },
            ];
            for (const ev of late) assert.strictEqual((await recordEvent(store, ev)).outcome, 'ignored:erased', ev.event_id);
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE stream_id IN (501, 502)'), 0, 'no stream row comes back');
            assert.strictEqual(await count("SELECT COUNT(*)::int AS n FROM report_events WHERE event_id IN ('evt_RETRYSTART502', 'evt_ANON501')"), 0, 'no raw copy comes back');
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_public_live_streams WHERE stream_id IN (501, 502)'), 0);
            // A stream nobody erased that does not name its creator is still recorded.
            const other = { ...ended(901, B, 'bob_live', '2026-12-22'), payload: { ...ended(901, B, 'bob_live', '2026-12-22').payload, channel: { username: 'bob_live' } } };
            assert.strictEqual((await recordEvent(store, other)).outcome, 'stream:recorded');
        });

        await check('deletions applied before this release: the migration erases their stream facts and fences their streams, and the AI meter job still erases the rest (main #485)', async () => {
            // D: deleted by the release before #485 (no tombstone), its stream facts and an AI meter record untouched.
            const D = ids.newId('user');
            await recordEvent(store, ended(801, D, 'dora_live'));
            await recordEvent(store, { event_id: 'evt_RAWSTART801', event_type: 'live.stream.started', source: 'live', occurred_at: '2026-12-20T09:00:00.000Z', payload: { stream_id: 801 } });
            assert.strictEqual(await store.tx((tx) => aiUsage.recordUsage(tx, { subject: D, system: 'ai', run_id: 'run_dora', provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 10, output: 5, at: new Date(Date.now() - 2 * DAY).toISOString() })), 'usage:recorded');
            await db.exec("INSERT INTO account_data_events (id, kind, subject, outcome, sent_at) VALUES ($1, 'deletion', $2, '{}'::jsonb, now())", [`del_${ids.ulid()}`, D]);
            // E: deleted by #485's release, which wrote the tombstone and erased the stream row but kept the raw
            // copies (one does not name E) and the public row.
            const E = ids.newId('user');
            await recordEvent(store, ended(851, E, 'erin_live'));
            await recordEvent(store, { event_id: 'evt_RAWSTART851', event_type: 'live.stream.started', source: 'live', occurred_at: '2026-12-20T09:00:00.000Z', payload: { stream_id: 851 } });
            await db.exec("INSERT INTO account_data_events (id, kind, subject, outcome, sent_at) VALUES ($1, 'deletion', $2, '{}'::jsonb, now())", [`del_${ids.ulid()}`, `user:${E}`]);
            await store.tx(async (tx) => { await markErased(tx, [E]); await tx.exec('DELETE FROM report_streams WHERE creator_subject = $1', [E]); });
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = $1', [D]), 1);
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_public_live_streams WHERE stream_id = 851'), 1);

            const sql = require('fs').readFileSync(require('path').join(__dirname, '..', 'migrations', '0025_erased_creators.sql'), 'utf8');
            for (const stmt of sql.split(/;\s*\n/).map((x) => x.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean)) await db.exec(stmt);
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = $1', [D]), 0);
            assert.strictEqual(await count("SELECT COUNT(*)::int AS n FROM report_events WHERE event_id IN ('evt_RAW801', 'evt_RAWSTART801', 'evt_RAW851', 'evt_RAWSTART851')"), 0);
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_public_live_streams WHERE stream_id IN (801, 851)'), 0);
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE creator_subject = $1', [B]), 2, "B's streams stay");
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_public_live_streams WHERE stream_id = 601'), 1, "B's public row stays");
            const anon = (id, who, name) => ({ ...ended(id, who, name), event_id: `evt_ANON${id}`, payload: { ...ended(id, who, name).payload, channel: { username: name } } });
            assert.strictEqual((await recordEvent(store, anon(801, D, 'dora_live'))).outcome, 'ignored:erased', "a copy about D's stream that does not name D");
            assert.strictEqual((await recordEvent(store, anon(851, E, 'erin_live'))).outcome, 'ignored:erased', "a copy about E's stream, found through its raw copy");
            assert.strictEqual((await recordEvent(store, ended(852, E, 'erin_live'))).outcome, 'ignored:erased', 'E keeps its tombstone');

            // The migration writes no tombstone, so main's eraseEarlier still finds D and erases the rest of it.
            assert.ok(!(await isErased(db, D)), 'no tombstone for D before the AI meter job');
            const jobs = createAiUsageJobs({ config: { jobs: {} }, store, log: { warn() {}, log() {} } });
            const out = await jobs.runOnce();
            assert.ok(!out.error, out.error);
            assert.strictEqual(out.earlier_erased, 1, 'D is erased by the job, E was already');
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_ai_usage WHERE subject = $1', [D]), 0, "D's AI meter record is gone too");
            assert.strictEqual((await recordEvent(store, ended(802, D, 'dora_live'))).outcome, 'ignored:erased');
            assert.strictEqual(await count('SELECT COUNT(*)::int AS n FROM report_streams WHERE stream_id IN (801, 802, 851, 852)'), 0);
        });
    } finally {
        if (t.close) await t.close();
        await stub.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
