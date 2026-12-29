'use strict';
/**
 * ADR-033 (plan 7.10, 12-09): Report's part of an account export (a person's agent session reports and their default,
 * their AI meter rows and their private stats snapshot) and of a deletion, through /internal/account-events with a
 * stand-in Network. A deletion erases the person's rows, and any raw AI call copy naming them, and leaves other
 * people's alone; a bad signature is refused; every table with a person column is covered or exempted with a reason.
 * One cutoff: a raw AI record past the retention is not exported even before the prune runs. A confirmed erasure
 * stays erased: the account's aliases and its user: form go too, and a late AI call, the roll-up after it, a late
 * snapshot, consent row, default or session report never brings the person back. Timestamps are relative to the
 * clock, so the retention holds whenever the test runs.
 *   node test/account-data.test.js
 */
const assert = require('assert');
const http = require('http');
const { ids } = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const { createNetworkSender, uncovered } = require('openvibe-sdk/account-data');
const { TABLES, EXEMPT } = require('../server/identity/account-data');
const aiUsage = require('../server/analytics/ai-usage');
const { recordEvent } = require('../server/analytics/ingest');
const { lockingDb, AI_USAGE_FILE } = require('../server/identity/account-data');
const { ERASE_LOCK } = require('../server/identity/erased');

const { recordUsage } = aiUsage;
const { signDeliveryHeaders } = require('openvibe-sdk/events');

const A = ids.newId('user');
const B = ids.newId('user');
const A2 = ids.newId('user');   // an account merged into A: Network names it among the deletion's aliases
const DAY_MS = 86400000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY_MS).toISOString();
const RECENT = iso(2);
const RECENT_DAY = RECENT.slice(0, 10);
const EXPIRED = iso(aiUsage.RAW_RETENTION_DAYS + 30);
const EXP = `exp_${ids.ulid()}`;
const DEL = `del_${ids.ulid()}`;
const SECRET = `fixture_${'account'.repeat(6)}`;
const WRONG = `fixture_${'mismatch'.repeat(6)}`;
const exportEvent = { event_id: `evt_${ids.ulid()}`, event_type: 'network.account.export_requested', source: 'network', payload: { export_id: EXP, subject: A } };
const deleteEvent = { event_id: `evt_${ids.ulid()}`, event_type: 'network.account.deleted', source: 'network', payload: { deletion_id: DEL, subject: A, aliases: [A2] } };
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
        // A writing service that names the owner in the user: form: the report carries that form.
        await t.ctx.sessionReports.write(report(`user:${A}`, 'A writes in the user form'));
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
        const db = t.ctx.store.db;
        const usage = (who, run, at = RECENT) => t.ctx.store.tx((tx) => recordUsage(tx, { subject: who, system: 'ai', run_id: run, provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 10, output: 5, at }));
        for (const [who, run] of [[A, 'run_alice_call'], [B, 'run_bob_call'], [A2, 'run_alias_call'], [`user:${A}`, 'run_alice_prefixed']]) {
            await usage(who, run);
            await db.prepare("INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, paid_by, calls) VALUES (?::date, ?, '', 'ai', '', 'anthropic', 'claude-sonnet-4-5', 'own_key', 1)").run(RECENT_DAY, who);
            await db.prepare("INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES (?, 'ai', 'ai.call.recorded', ?, ?::jsonb)").run(`evt_${run}`, RECENT, JSON.stringify({ subject: who, system: 'ai', run_id: run }));
            await db.prepare("INSERT INTO report_me_stats (subject, username, display_name, published, snapshot) VALUES (?, ?, ?, '{}'::jsonb, ?::jsonb)").run(who, `${run}_name`, 'Someone', JSON.stringify({ note: `${run}_snapshot` }));
        }
        // A's call from past the retention, which the prune has not reached yet.
        await usage(A, 'run_alice_expired', EXPIRED);
        const ALL_A = [A, `user:${A}`, A2, `user:${A2}`];
        const sharesNaming = (who) => db.value("SELECT COUNT(*)::int AS n FROM shares WHERE owner_subject->>'id' = ANY($1::text[])", [who]);
        // Today's SDK refuses that form in a share, so its share row is one an earlier write left: seeded here as stored.
        const prefixed = await db.prepare('SELECT id FROM report_sessions WHERE owner = ?').get(`user:${A}`);
        await db.prepare(`INSERT INTO shares (service, kind, resource_id, owner_subject, audience) VALUES ('report', 'session-report', ?, ?::jsonb, 'private') ON CONFLICT DO NOTHING`)
            .run(prefixed.id, JSON.stringify({ type: 'user', id: `user:${A}` }));
        assert.strictEqual(await sharesNaming([`user:${A}`]), 1, 'the user: form report has its share row before the deletion');
        // Each person saved a Report view, A once more in the user: form, and A shared theirs: A's views are in A's copy
        // and go with the account (their share row too); B's stays.
        await db.prepare("INSERT INTO report_views (id, owner, name, sections, days) VALUES (?, ?, 'Alice weekly view', 'live', 7)").run(`rpv_${ids.ulid()}`, A);
        await db.prepare("INSERT INTO report_views (id, owner, name, sections, days) VALUES (?, ?, 'Alice prefixed view', 'live', 7)").run(`rpv_${ids.ulid()}`, `user:${A}`);
        await db.prepare("INSERT INTO report_views (id, owner, name, sections, days) VALUES (?, ?, 'Bob monthly view', 'live', 30)").run(`rpv_${ids.ulid()}`, B);
        const aView = await db.prepare('SELECT id FROM report_views WHERE owner = ?').get(A);
        await db.prepare(`INSERT INTO shares (service, kind, resource_id, owner_subject, audience) VALUES ('report', 'report-view', ?, ?::jsonb, 'link')
            ON CONFLICT (service, kind, resource_id) DO UPDATE SET audience = 'link'`).run(aView.id, JSON.stringify({ type: 'user', id: A }));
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
            assert.ok(text.includes('report_views.json') && text.includes('Alice weekly view') && text.includes('Alice prefixed view') && !text.includes('Bob monthly view'), "A's saved Report view is exported, B's is not");
            for (const file of ['ai_usage.json', 'ai_usage_days.json', 'my_stats.json']) assert.ok(text.includes(file), `${file} is in the export`);
            assert.ok(text.includes('run_alice_call') && text.includes('run_alice_call_snapshot'), "A's AI calls and own stats are exported");
            assert.ok(!text.includes('run_bob_call'), "B's are not");
            const aiFile = part.body.files.find((f) => f.name === 'ai_usage.json');
            assert.deepStrictEqual(aiFile.content.map((r) => r.run_id).sort(), ['run_alice_call', 'run_alice_prefixed'],
                'only the raw AI records inside the retention are exported: the expired one is out before the prune runs');
            assert.ok(aiFile.content.every((r) => !Object.hasOwn(r, 'rollup_state')), 'the raw records carry what each call said, not the roll-up\'s own state');
            assert.ok(!text.includes('run_alice_expired'), 'the expired raw record is nowhere in the export');
        });

        await check('sharing-scope: the note names exactly the files in the copy and does not claim who a report is shared with', async () => {
            const part = stub.calls.find((c) => c.url === `/internal/account-exports/${EXP}/parts`);
            assert.ok(part, 'the export part reached Network');
            const { TABLES } = require('../server/identity/account-data');
            const names = part.body.files.map((f) => f.name).sort();
            assert.deepStrictEqual(names, [...TABLES.map((x) => x.file).filter(Boolean), AI_USAGE_FILE].sort(), 'the copy is the table files and the raw AI records, no share rows');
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
            const views = await db.prepare('SELECT owner FROM report_views').all();
            assert.deepStrictEqual(views.map((r) => r.owner), [B], "A's saved views, the user: form's too, are erased and B's remains");
            for (const table of ['report_ai_usage', 'report_ai_usage_days', 'report_me_stats']) {
                const rows = await db.prepare(`SELECT subject FROM ${table}`).all();
                assert.deepStrictEqual(rows.map((r) => r.subject), [B], `${table}: A's rows, its alias's and its user: form's are erased and B's remain`);
            }
            const raw = await db.prepare("SELECT payload->>'subject' AS subject FROM report_events WHERE topic = 'ai.call.recorded'").all();
            assert.deepStrictEqual(raw.map((r) => r.subject), [B], "A's raw AI call copies (every form, the alias's too) are erased and B's remains");
            const shares = await db.prepare("SELECT COUNT(*)::int AS n FROM shares WHERE service = 'report' AND owner_subject->>'id' = ?").get(A);
            const members = await db.prepare("SELECT COUNT(*)::int AS n FROM share_members WHERE service = 'report'").get();
            assert.deepStrictEqual([shares.n, members.n], [0, 0], "A's share row and its member list are erased, as the note says");
            assert.strictEqual(await sharesNaming(ALL_A), 0, "no share row names A or its alias in either form");
            assert.ok(stub.calls.some((c) => c.url === `/internal/account-deletions/${DEL}/confirmations`), 'the deletion is confirmed to Network');
        });

        await check('a confirmed erasure stays erased: late AI calls, the roll-up and late writes never bring A back', async () => {
            const late = (subject, n) => recordEvent(t.ctx.store, {
                event_id: `evt_late_${n}`, event_type: 'ai.call.recorded', source: 'ai', occurred_at: RECENT,
                payload: { subject, system: 'ai', run_id: `run_late_${n}`, provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'own_key', input: 3, output: 1, at: RECENT },
            });
            const outcomes = [];
            for (const [n, who] of [A, A2, `user:${A}`, `user:${A2}`].entries()) outcomes.push((await late(who, n)).outcome);
            assert.deepStrictEqual(outcomes, ['usage:erased', 'usage:erased', 'usage:erased', 'usage:erased'], 'a late call of A, its alias or either form is refused');
            assert.strictEqual((await late(B, 9)).outcome, 'usage:recorded', "B's late call is recorded as ever");
            await aiUsage.rollup(t.ctx.store, { days: 14 });
            for (const table of ['report_ai_usage', 'report_ai_usage_days']) {
                const rows = await db.prepare(`SELECT DISTINCT subject FROM ${table} ORDER BY subject`).all();
                assert.deepStrictEqual(rows.map((r) => r.subject), [B], `${table}: the roll-up after the late calls names B only`);
            }
            // Writes that were in flight when the deletion ran, or that another service sends after it.
            await db.prepare("INSERT INTO report_me_stats (subject, username, display_name, published, snapshot) VALUES (?, 'late_name', 'Late', '{}'::jsonb, '{}'::jsonb) ON CONFLICT (subject) DO NOTHING").run(A);
            await db.prepare("INSERT INTO report_ai_usage_days (day, subject, attribution, system, surface, provider, model, paid_by, calls) VALUES (?::date, ?, '', 'ai', '', 'x', 'y', 'own_key', 1)").run(RECENT_DAY, `user:${A2}`);
            await db.prepare('INSERT INTO report_view_visibility (subject, username, display_name, show_real) VALUES (?, ?, ?, true)').run(A2, 'alias_vis', 'Alias');
            await db.prepare("INSERT INTO report_session_defaults (owner_subject, audience, updated_at) VALUES (?, 'public', now())").run(A);
            await db.prepare("INSERT INTO report_views (id, owner, name, sections, days) VALUES (?, ?, 'A late view', 'visits', 7)").run(`rpv_${ids.ulid()}`, `user:${A}`);
            const out = await t.ctx.sessionReports.write(report(A, 'A late report'));
            assert.strictEqual(out.erased, true, JSON.stringify(out));
            for (const [table, column] of [['report_me_stats', 'subject'], ['report_ai_usage_days', 'subject'], ['report_view_visibility', 'subject'], ['report_session_defaults', 'owner_subject'], ['report_sessions', 'owner'], ['report_views', 'owner']]) {
                const rows = await db.prepare(`SELECT ${column} AS who FROM ${table}`).all();
                assert.ok(rows.every((r) => ![A, A2, `user:${A}`, `user:${A2}`].includes(r.who)), `${table} names nobody erased`);
            }
            assert.strictEqual(await db.value("SELECT COUNT(*)::int AS n FROM shares WHERE owner_subject->>'id' = $1", [A]), 0, 'a late report gets no share row');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_erased_subjects'), 2, 'the account and its alias, hashed');
            const stored = JSON.stringify(await db.prepare('SELECT * FROM report_erased_subjects').all());
            assert.ok(!stored.includes(A) && !stored.includes(A2), 'the tombstone keeps no id');
        });

        await check('both completion orders: the share half of a report write never lands after the deletion; B still writes', async () => {
            const sharing = require('../server/sharing');
            // Order 1, the whole write after the deletion, is above (erased: true, no share row). Order 2: the report
            // row was in before the deletion and its share registration finishes after it.
            for (const who of ALL_A) await sharing.register(`rps_${ids.ulid()}`, who, 'public');
            assert.strictEqual(await sharesNaming(ALL_A), 0, 'a share registration that finishes after the deletion is refused, in every form');
            // And write() leaves no gap for that order: the share row is registered inside the report's own transaction.
            const probes = [];
            const probing = { ...sharing, register: async (id, owner, visibility) => {
                probes.push(await db.value('SELECT (xmin::text = (pg_current_xact_id()::xid)::text) AS same FROM report_sessions WHERE id = $1', [id]));
                return sharing.register(id, owner, visibility);
            } };
            const { createSessionReports } = require('../server/session-reports');
            const reports = createSessionReports({ store: t.ctx.store, config: t.config, sharing: probing });
            const out = await reports.write(report(B, 'B writes after A is gone'));
            assert.strictEqual(out.created, true, JSON.stringify(out));
            assert.deepStrictEqual(probes, [true], "the share row is registered in the transaction that wrote the report");
            const row = await db.maybe("SELECT owner_subject->>'id' AS owner FROM shares WHERE resource_id = $1", [out.id]);
            assert.strictEqual(row && row.owner, B, "B's report and its share row are written as ever");
            const late = await reports.write(report(`user:${A2}`, 'the alias writes late'));
            assert.strictEqual(late.erased, true, JSON.stringify(late));
        });

        await check('mixed versions: an older release writing straight to the tables cannot bring A back either', async () => {
            // The release before this one still kept a raw ai.call.recorded copy in report_events, and registered a
            // report's share row on its own after the report.
            const copy = (who, n) => db.exec("INSERT INTO report_events (event_id, source, topic, occurred_at, payload) VALUES ($1, 'ai', 'ai.call.recorded', $2, $3::jsonb) ON CONFLICT (event_id) DO NOTHING",
                [`evt_n1_${n}`, RECENT, JSON.stringify({ subject: who, system: 'ai', run_id: `run_n1_${n}` })]);
            for (const [n, who] of [...ALL_A, B].entries()) await copy(who, n);
            const copies = await db.many("SELECT DISTINCT payload->>'subject' AS who FROM report_events WHERE topic = 'ai.call.recorded' ORDER BY 1");
            assert.deepStrictEqual(copies.map((r) => r.who), [B], "an older release's raw copy of A's late call is refused, B's is kept");
            for (const who of ALL_A) {
                await db.exec("INSERT INTO shares (service, kind, resource_id, owner_subject, audience) VALUES ('report', 'session-report', $1, $2::jsonb, 'public') ON CONFLICT DO NOTHING",
                    [`rps_${ids.ulid()}`, JSON.stringify({ type: 'user', id: who })]);
            }
            assert.strictEqual(await sharesNaming(ALL_A), 0, "an older release's share registration for A is refused");
            // B's own share: adding A as a member or moving it onto A is skipped; adding someone else still works.
            const bShare = await db.maybe("SELECT kind, resource_id FROM shares WHERE owner_subject->>'id' = $1 LIMIT 1", [B]);
            assert.ok(bShare, "B has a share row");
            const C = ids.newId('user');
            for (const who of [A, `user:${A2}`, C]) {
                await db.exec(`INSERT INTO share_members (service, kind, resource_id, subject, role, added_by, added_at) VALUES ('report', $1, $2, $3::jsonb, 'viewer', $4::jsonb, now())`,
                    [bShare.kind, bShare.resource_id, JSON.stringify({ type: 'user', id: who }), JSON.stringify({ type: 'user', id: B })]);
            }
            const members = await db.many("SELECT subject->>'id' AS who FROM share_members WHERE resource_id = $1", [bShare.resource_id]);
            assert.deepStrictEqual(members.map((r) => r.who), [C], "A is not added to B's report; the person B added is");
            await db.exec("UPDATE shares SET owner_subject = $1::jsonb WHERE resource_id = $2", [JSON.stringify({ type: 'user', id: A }), bShare.resource_id]);
            assert.strictEqual(await db.value("SELECT owner_subject->>'id' FROM shares WHERE resource_id = $1", [bShare.resource_id]), B, 'a share is not moved onto A');
        });

        await check("an access request A sends after the deletion (a session or request still open) is not kept; C's is", async () => {
            // The share sheet's "Ask for access" (openvibe-sdk/share requestAccess) on B's Specific-people report.
            const { createShares } = require('openvibe-sdk/share');
            const shares = createShares({ db, network: { json: async () => ({}) }, events: { publish: async () => {} }, notify: async () => {} });
            const bShare = await db.maybe("SELECT kind, resource_id FROM shares WHERE owner_subject->>'id' = $1 LIMIT 1", [B]);
            await db.exec("UPDATE shares SET audience = 'people' WHERE resource_id = $1", [bShare.resource_id]);
            const ref = { service: 'report', kind: bShare.kind, id: bShare.resource_id };
            const C = ids.newId('user');
            for (const who of [A, A2]) await shares.requestAccess({ subject: { type: 'user', id: who } }, ref).catch(() => null);
            await shares.requestAccess({ subject: { type: 'user', id: C } }, ref);
            const asked = await db.many("SELECT subject->>'id' AS who FROM share_access_requests WHERE resource_id = $1", [bShare.resource_id]);
            assert.deepStrictEqual(asked.map((r) => r.who), [C], "A's late request names no erased subject; C's is kept");
            // share_log is the sharing system's append-only audit (openvibe-sdk/share); the refused request adds nothing to it.
            const logged = await db.value("SELECT COUNT(*)::int FROM share_log WHERE action = 'access.requested' AND actor->>'id' = ANY($1::text[])", [ALL_A]);
            assert.strictEqual(logged, 0, 'the refused request leaves no share log entry either');
        });

        await check('every table of the account map refuses an erased subject, and the deletion holds the erase lock first', async () => {
            const guarded = await db.prepare("SELECT c.relname AS name FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE g.tgname = 'report_refuse_erased' AND NOT g.tgisinternal").all();
            const names = new Set(guarded.map((r) => r.name));
            for (const entry of TABLES) assert.ok(names.has(entry.table), `${entry.table} has the report_refuse_erased trigger`);
            for (const table of ['shares', 'share_members', 'share_access_requests', 'share_transfers', 'report_events']) assert.ok(names.has(table), `${table} has the report_refuse_erased trigger`);
            const seen = [];
            const fake = { tx: (fn) => fn({ exec: async (sql, params) => { seen.push([sql, params]); return 0; } }) };
            await lockingDb(fake).tx(async (tx) => { await tx.exec('DELETE FROM report_me_stats WHERE false'); });
            assert.ok(/pg_advisory_xact_lock\(/.test(seen[0][0]) && seen[0][1][0] === ERASE_LOCK, 'the erase lock is the first statement');
        });

        await check('every table with a person column is erased or exempted with a reason', async () => {
            assert.deepStrictEqual(await uncovered(db, { tables: TABLES, exempt: EXEMPT }), []);
        });
    } finally {
        if (t.close) await t.close();
        await stub.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
