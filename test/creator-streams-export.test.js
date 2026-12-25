'use strict';
/**
 * Plan 109: a creator's ended streams (report_streams) are in their account export, and the deletion erases exactly the
 * rows the export carried. Real ingest of live.stream.ended and the real account-data apply() on a migrated database,
 * with a stand-in for Network's two endpoints.
 *   node test/creator-streams-export.test.js
 */
const assert = require('assert');
const { ids } = require('openvibe-contracts');
const { testDb } = require('./helpers/db');
const { createStore } = require('../server/db');
const { recordEvent } = require('../server/analytics/ingest');
const accountData = require('../server/identity/account-data');
const { check, done } = require('./helpers/boot');
const { recordUsage } = require('../server/analytics/ai-usage');

const A = ids.newId('user');
const B = ids.newId('user');
const ended = (streamId, subject, { channel = 'alice_live', day = '2026-12-01' } = {}) => ({
    event_id: `evt_${ids.ulid()}`, event_type: 'live.stream.ended', source: 'live', visibility: 'public', occurred_at: `${day}T11:00:00.000Z`,
    payload: {
        stream_id: streamId, title: `Stream ${streamId}`, category: 'tech', started_at: `${day}T10:00:00.000Z`, ended_at: `${day}T11:00:00.000Z`,
        duration_seconds: 3600, stats: { peak_viewers: streamId, avg_viewers: 4, unique_chatters: 3, messages: 20, watch_minutes: 90 },
        channel: subject ? { username: channel, subject: { type: 'user', id: subject } } : { username: channel },
    },
});
const exportEvent = (subject) => ({ event_id: `evt_${ids.ulid()}`, event_type: 'network.account.export_requested', source: 'network', payload: { export_id: `exp_${ids.ulid()}`, subject } });
const deleteEvent = (subject) => ({ event_id: `evt_${ids.ulid()}`, event_type: 'network.account.deleted', source: 'network', payload: { deletion_id: `del_${ids.ulid()}`, subject, aliases: [] } });

function network() {
    const calls = [];
    const send = async (path, body) => { calls.push({ path, body }); return { ok: true, status: 201 }; };
    return { calls, send, parts: () => calls.filter((c) => c.path.includes('/account-exports/')), confirmations: () => calls.filter((c) => c.path.includes('/account-deletions/')) };
}
const quiet = { log() {}, warn() {}, error() {} };
const streamIds = async (db) => (await db.many('SELECT stream_id FROM report_streams ORDER BY stream_id')).map((r) => Number(r.stream_id));

(async () => {
    const testdatabase = await testDb();
    const store = createStore(testdatabase.db);
    const db = store.db;
    try {
        // A streamed three times: two under the bare id Live sends and one stored in the `user:` form. B streamed once,
        // and one stream's event named no creator at all.
        await recordEvent(store, ended(901, A, { day: '2026-12-01' }));
        await recordEvent(store, ended(902, A, { channel: 'alice_renamed', day: '2026-12-03' }));
        await recordEvent(store, ended(903, `user:${A}`, { day: '2026-12-02' }));
        await recordEvent(store, ended(904, B, { channel: 'bob_live' }));
        await recordEvent(store, ended(905, null, { channel: 'nobody_live' }));
        assert.deepStrictEqual(await streamIds(db), [901, 902, 903, 904, 905], 'the ingest wrote every stream');

        let exported = [];
        await check("A's export carries streams.json with A's three streams, newest first, and no one else's", async () => {
            const net = network();
            const outcome = await accountData.create({ db, log: quiet }).apply(exportEvent(A), { send: net.send });
            assert.strictEqual(outcome, 'exported');
            const [part] = net.parts();
            assert.ok(part, 'a part reached Network');
            const file = part.body.files.find((f) => f.name === 'streams.json');
            assert.ok(file, `streams.json is in the copy: ${part.body.files.map((f) => f.name).join(', ')}`);
            exported = file.content.map((r) => Number(r.stream_id));
            assert.deepStrictEqual(exported, [902, 903, 901], 'newest first, both stored forms of the id');
            const row = file.content[0];
            assert.strictEqual(row.channel, 'alice_renamed');
            assert.strictEqual(row.title, 'Stream 902');
            assert.strictEqual(Number(row.peak_viewers), 902);
            assert.strictEqual(Number(row.duration_seconds), 3600);
            assert.ok(!('creator_subject' in row), 'the account id column is not repeated in every row');
            assert.ok(!JSON.stringify(part.body).includes(B), "B is nowhere in A's copy");
            assert.ok(!JSON.stringify(part.body).includes('nobody_live'), 'a stream with no named creator is nobody\'s');
            assert.deepStrictEqual(part.body.truncated, [], 'nothing was cut');
            assert.match(String(part.body.note), /the numbers of your ended streams\./, 'the note names the file');
        });

        await check("B's export carries only B's stream; a person with no streams gets no streams.json", async () => {
            const net = network();
            await accountData.create({ db, log: quiet }).apply(exportEvent(B), { send: net.send });
            const file = net.parts()[0].body.files.find((f) => f.name === 'streams.json');
            assert.deepStrictEqual(file.content.map((r) => Number(r.stream_id)), [904]);
            const none = network();
            await accountData.create({ db, log: quiet }).apply(exportEvent(ids.newId('user')), { send: none.send });
            assert.ok(!none.parts()[0].body.files.some((f) => f.name === 'streams.json'), 'no empty file');
        });

        await check('a copy cut at the row limit says streams.json was cut', async () => {
            const net = network();
            await accountData.create({ db, log: quiet, rowLimit: 2 }).apply(exportEvent(A), { send: net.send });
            const part = net.parts()[0].body;
            assert.deepStrictEqual(part.files.find((f) => f.name === 'streams.json').content.map((r) => Number(r.stream_id)), [902, 903]);
            assert.deepStrictEqual(part.truncated, ['streams.json']);
        });

        await check('a failed read of the streams sends no part, so the export is retried instead of sent without them', async () => {
            const net = network();
            const failing = Object.create(db);
            failing.many = (sql, params) => (/FROM report_streams/.test(sql) ? Promise.reject(new Error('connection lost')) : db.many(sql, params));
            const ev = exportEvent(A);
            await assert.rejects(() => accountData.create({ db: failing, log: quiet }).apply(ev, { send: net.send }), /connection lost/);
            assert.strictEqual(net.parts().length, 0, 'nothing was sent');
            const retried = network();
            assert.strictEqual(await accountData.create({ db, log: quiet }).apply(ev, { send: retried.send }), 'exported', 'the redelivery exports');
            assert.ok(retried.parts()[0].body.files.some((f) => f.name === 'streams.json'));
        });

        await check("A's deletion erases exactly the streams A's export carried, counts them, and leaves the rest", async () => {
            const net = network();
            const del = deleteEvent(A);
            assert.strictEqual(await accountData.create({ db, log: quiet }).apply(del, { send: net.send }), 'erased');
            const left = await streamIds(db);
            assert.deepStrictEqual(left, [904, 905], "B's stream and the unnamed one stay");
            assert.deepStrictEqual([901, 902, 903].filter((id) => !left.includes(id)).sort(), [...exported].sort(), 'erased = exported');
            const [confirmation] = net.confirmations();
            assert.strictEqual(confirmation.body.erased.report_streams, 3, JSON.stringify(confirmation.body));
            assert.strictEqual(await accountData.create({ db, log: quiet }).apply(del, { send: network().send }), 'unchanged', 'a redelivery erases nothing more');
        });

        await check("after the deletion A's export has no streams left", async () => {
            const net = network();
            await accountData.create({ db, log: quiet }).apply(exportEvent(A), { send: net.send });
            assert.ok(!net.parts()[0].body.files.some((f) => f.name === 'streams.json'));
        });

        await check("a confirmed erasure stays erased for streams: a late or corrected live.stream.ended naming A leaves no row; B's still writes", async () => {
            const guarded = await db.many("SELECT 1 FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE g.tgname = 'report_refuse_erased' AND c.relname = 'report_streams' AND NOT g.tgisinternal");
            assert.strictEqual(guarded.length, 1, 'report_streams has the report_refuse_erased trigger');
            await recordEvent(store, ended(902, A, { channel: 'alice_renamed', day: '2026-12-03' }));   // a corrected copy of an erased stream
            await recordEvent(store, ended(906, A, { day: '2026-12-05' }));                             // a stream delivered late
            await recordEvent(store, ended(907, `user:${A}`, { day: '2026-12-06' }));                   // the user: form
            await recordEvent(store, ended(908, B, { channel: 'bob_live', day: '2026-12-06' }));
            await recordEvent(store, ended(909, null, { channel: 'nobody_live', day: '2026-12-06' }));
            assert.deepStrictEqual(await streamIds(db), [904, 905, 908, 909], "no row names A in either form; B's and the unnamed one are written");
        });

        await check('a deletion an earlier release applied (no tombstone) has its streams erased too', async () => {
            const C = ids.newId('user');
            await recordEvent(store, ended(920, C, { channel: 'carol_live' }));
            await recordEvent(store, ended(921, `user:${C}`, { channel: 'carol_live', day: '2026-12-02' }));
            await db.exec("INSERT INTO account_data_events (id, kind, subject, outcome, sent_at) VALUES ($1, 'deletion', $2, '{}'::jsonb, now())", [`del_${ids.ulid()}`, C]);
            assert.ok((await accountData.eraseEarlier(db)) >= 1, 'the earlier deletion is erased');
            assert.deepStrictEqual(await streamIds(db), [904, 905, 908, 909], "C's streams in both forms are gone, the rest stay");
            await recordEvent(store, ended(922, C, { channel: 'carol_live', day: '2026-12-07' }));
            assert.ok(!(await streamIds(db)).includes(922), "and C's late stream is refused afterwards");
        });

        await check("one copy carries the creator's AI records and streams; a row limit cuts and marks each", async () => {
            const D = ids.newId('user');
            const at = new Date(Date.now() - 2 * 86400000).toISOString();
            for (const run of ['run_d1', 'run_d2', 'run_d3']) {
                await store.tx((tx) => recordUsage(tx, { subject: D, system: 'ai', run_id: run, provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 1, output: 1, at }));
            }
            for (const [n, day] of [[930, '2026-12-01'], [931, '2026-12-02'], [932, '2026-12-03']]) await recordEvent(store, ended(n, D, { channel: 'dan_live', day }));
            const net = network();
            await accountData.create({ db, log: quiet, rowLimit: 2 }).apply(exportEvent(D), { send: net.send });
            const part = net.parts()[0].body;
            const names = part.files.map((f) => f.name);
            for (const name of ['ai_usage.json', 'streams.json']) assert.ok(names.includes(name), `${name} is in the copy: ${names.join(', ')}`);
            assert.strictEqual(part.files.find((f) => f.name === 'ai_usage.json').content.length, 2, 'the AI records are cut at the part row limit');
            assert.deepStrictEqual(part.files.find((f) => f.name === 'streams.json').content.map((r) => Number(r.stream_id)), [932, 931]);
            assert.deepStrictEqual([...part.truncated].sort(), ['ai_usage.json', 'streams.json'], 'both cut files are named');
            assert.match(String(part.note), /your AI usage records, .* and the numbers of your ended streams\./, 'the note names both, AI first');
        });
    } finally {
        await testdatabase.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
