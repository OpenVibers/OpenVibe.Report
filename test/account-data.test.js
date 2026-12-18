'use strict';
/**
 * ADR-033 (plan 7.10, 12-09): Report's part of an account export (a person's agent session reports and their default)
 * and of a deletion, through /internal/account-events with a stand-in Network. A deletion erases the person's reports
 * and leaves other people's alone; a bad signature is refused.
 *   node test/account-data.test.js
 */
const assert = require('assert');
const http = require('http');
const { ids } = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const { createNetworkSender } = require('openvibe-sdk/account-data');
const { signDeliveryHeaders } = require('openvibe-sdk/events');

const A = ids.newId('user');
const B = ids.newId('user');
const EXP = `exp_${ids.ulid()}`;
const DEL = `del_${ids.ulid()}`;
const SECRET = `fixture_${'account'.repeat(6)}`;
const WRONG = `fixture_${'mismatch'.repeat(6)}`;
const exportEvent = { event_id: `evt_${ids.ulid()}`, event_type: 'network.account.export_requested', source: 'network', payload: { export_id: EXP, subject: A } };
const deleteEvent = { event_id: `evt_${ids.ulid()}`, event_type: 'network.account.deleted', source: 'network', payload: { deletion_id: DEL, subject: A, aliases: [] } };
const bodyOf = (ev) => JSON.stringify({ event: ev, seq: 1 });
const report = (owner, title) => ({
    owner, source: 'codes', task: { title, ref: `tsk_${ids.ulid()}` }, started_at: '2026-11-06T18:00:00.000Z', ended_at: '2026-11-06T18:42:00.000Z',
    worked_seconds: 60, outcome: 'done', summary: `${title}: done.`, timeline: [], outputs: [], proof: {}, models: [], highlights: [], visibility: 'private',
});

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
    const t = await boot({ db: true, env: { REPORT_EVENTS_SECRET: SECRET }, accountSend: createNetworkSender({ networkInternalUrl: stub.url, clientId: 'report', clientSecret: 'report-secret' }) });
    try {
        await t.ctx.sessionReports.write(report(A, 'A builds a page'));
        await t.ctx.sessionReports.write(report(B, 'B fixes a bug'));
        await t.ctx.store.db.prepare('INSERT INTO report_view_visibility (subject, username, display_name, show_real) VALUES (?, ?, ?, true)').run(A, 'alice_vis', 'Alice');
        await t.ctx.store.db.prepare('INSERT INTO report_view_visibility (subject, username, display_name, show_real) VALUES (?, ?, ?, true)').run(B, 'bob_vis', 'Bob');
        const send = (ev, secret = SECRET) => t.get('/internal/account-events', { method: 'POST', body: bodyOf(ev), headers: { 'Content-Type': 'application/json', ...signDeliveryHeaders(bodyOf(ev), secret) } });

        await check('a bad signature is refused', async () => {
            const res = await send(exportEvent, WRONG);
            assert.ok(res.status >= 400, `refused (${res.status})`);
        });

        await check("an export carries only A's session reports", async () => {
            const res = await send(exportEvent);
            assert.strictEqual(res.status, 200, res.text);
            const part = stub.calls.find((c) => c.url === `/internal/account-exports/${EXP}/parts`);
            assert.ok(part, JSON.stringify(stub.calls.map((c) => c.url)));
            const text = JSON.stringify(part.body);
            assert.ok(text.includes('A builds a page'), "A's report is in it");
            assert.ok(!text.includes('B fixes a bug'), "B's is not");
            assert.ok(text.includes('view_visibility.json') && text.includes('alice_vis') && !text.includes('bob_vis'), "A's Show my real numbers consent is exported, B's is not");
        });

        await check("a deletion erases A's reports and keeps B's", async () => {
            const res = await send(deleteEvent);
            assert.strictEqual(res.status, 200, res.text);
            const left = await t.ctx.store.db.prepare('SELECT owner FROM report_sessions').all();
            assert.deepStrictEqual(left.map((r) => r.owner), [B]);
            const consent = await t.ctx.store.db.prepare('SELECT subject FROM report_view_visibility').all();
            assert.deepStrictEqual(consent.map((r) => r.subject), [B], "A's consent row is erased and B's remains");
            assert.ok(stub.calls.some((c) => c.url === `/internal/account-deletions/${DEL}/confirmations`), 'the deletion is confirmed to Network');
        });
    } finally {
        if (t.close) await t.close();
        await stub.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
