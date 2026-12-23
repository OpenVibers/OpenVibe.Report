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
    // REPORT_SESSION_REVISIONS on here only so both people can have a dated revision (plan 106): the copy must carry
    // every file the note names, and the revisions file is one of them.
    const t = await boot({ db: true, env: { REPORT_EVENTS_SECRET: SECRET, REPORT_SESSION_REVISIONS: '1' }, accountSend: createNetworkSender({ networkInternalUrl: stub.url, clientId: 'report', clientSecret: 'report-secret' }) });
    try {
        const aFirst = report(A, 'A builds a page');
        const bFirst = report(B, 'B fixes a bug');
        await t.ctx.sessionReports.write(aFirst);
        await t.ctx.sessionReports.write(bFirst);
        await t.ctx.store.db.prepare('INSERT INTO report_view_visibility (subject, username, display_name, show_real) VALUES (?, ?, ?, true)').run(A, 'alice_vis', 'Alice');
        await t.ctx.store.db.prepare('INSERT INTO report_view_visibility (subject, username, display_name, show_real) VALUES (?, ?, ?, true)').run(B, 'bob_vis', 'Bob');
        // A shares their report with Specific people (B) and starts new reports at that audience: the sharing scope the
        // export does not carry, which the note must not claim.
        const aReport = await t.ctx.store.db.prepare('SELECT id FROM report_sessions WHERE owner = ?').get(A);
        await t.ctx.store.db.prepare(`INSERT INTO shares (service, kind, resource_id, owner_subject, audience) VALUES ('report', 'session-report', ?, ?::jsonb, 'people')
            ON CONFLICT (service, kind, resource_id) DO UPDATE SET audience = 'people'`).run(aReport.id, JSON.stringify({ type: 'user', id: A }));
        await t.ctx.store.db.prepare(`INSERT INTO share_members (service, kind, resource_id, subject, role, added_by, added_at) VALUES ('report', 'session-report', ?, ?::jsonb, 'viewer', ?::jsonb, now())`)
            .run(aReport.id, JSON.stringify({ type: 'user', id: B }), JSON.stringify({ type: 'user', id: A }));
        await t.ctx.store.db.prepare("INSERT INTO report_session_defaults (owner_subject, audience) VALUES (?, 'people')").run(A);
        // Each owner opts in and their tool sends a newer version: one dated revision each, through the real path.
        for (const [owner, first] of [[A, aFirst], [B, bFirst]]) {
            await t.ctx.sessionReports.setRefreshOnSource(owner, true);
            const again = await t.ctx.sessionReports.write({ ...first, ended_at: '2026-11-06T19:00:00.000Z', summary: `${first.task.title}: done, then tidied.` });
            assert.strictEqual(again.revision, 1, `the newer version of ${owner}'s report left revision 1`);
        }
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

        await check('sharing-scope: the note names exactly the files in the copy and does not claim who a report is shared with', async () => {
            const part = stub.calls.find((c) => c.url === `/internal/account-exports/${EXP}/parts`);
            assert.ok(part, 'the export part reached Network');
            const { TABLES } = require('../server/identity/account-data');
            const names = part.body.files.map((f) => f.name).sort();
            assert.deepStrictEqual(names, TABLES.map((x) => x.file).sort(), 'the copy is one file per table, no share rows');
            const revs = part.body.files.find((f) => f.name === 'session_report_revisions.json');
            assert.deepStrictEqual(revs.content.map((r) => r.owner), [A], "A's copy carries A's one revision and not B's");
            assert.ok(!JSON.stringify(revs.content).includes('then tidied'), 'a revision names what changed, never the text');
            assert.ok(!JSON.stringify(part.body.files).includes(B), "the people A shared a report with are not in A's copy");
            const note = String(part.body.note || '');
            assert.ok(!/how you share/i.test(note), `the note does not claim the sharing is exported: ${note}`);
            for (const x of TABLES) assert.ok(note.toLowerCase().includes(String(x.says || '').toLowerCase()) && x.says, `the note names ${x.file}`);
            assert.match(note, /Who each report is shared with is not in the copy; it is erased with the account\./);
            const defaults = part.body.files.find((f) => f.name === 'session_report_defaults.json');
            assert.strictEqual(defaults.content[0].audience, 'people', 'the default audience is in the copy, as the note says');
        });

        await check("a deletion erases A's reports and keeps B's", async () => {
            const res = await send(deleteEvent);
            assert.strictEqual(res.status, 200, res.text);
            const left = await t.ctx.store.db.prepare('SELECT owner FROM report_sessions').all();
            assert.deepStrictEqual(left.map((r) => r.owner), [B]);
            const revisions = await t.ctx.store.db.prepare('SELECT owner FROM report_session_revisions').all();
            assert.deepStrictEqual(revisions.map((r) => r.owner), [B], "A's revisions are erased and B's remain");
            const consent = await t.ctx.store.db.prepare('SELECT subject FROM report_view_visibility').all();
            assert.deepStrictEqual(consent.map((r) => r.subject), [B], "A's consent row is erased and B's remains");
            const shares = await t.ctx.store.db.prepare("SELECT COUNT(*)::int AS n FROM shares WHERE service = 'report' AND owner_subject->>'id' = ?").get(A);
            const members = await t.ctx.store.db.prepare("SELECT COUNT(*)::int AS n FROM share_members WHERE service = 'report'").get();
            assert.deepStrictEqual([shares.n, members.n], [0, 0], "A's share row and its member list are erased, as the note says");
            assert.ok(stub.calls.some((c) => c.url === `/internal/account-deletions/${DEL}/confirmations`), 'the deletion is confirmed to Network');
        });
    } finally {
        if (t.close) await t.close();
        await stub.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
