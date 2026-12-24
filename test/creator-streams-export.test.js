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
    } finally {
        await testdatabase.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
