'use strict';
/**
 * Session report refresh (plan 106): an owner opts in, the tool that wrote a report sends a newer version, and the
 * report is updated in place with a dated revision that says what changed, while its audience stays what it was.
 *
 *   node test/session-report-revisions.test.js
 *
 * What this proves:
 *   - off by default twice: REPORT_SESSION_REVISIONS is off in config, and with it on an owner who did not opt in
 *     gets the old behaviour (a repeat write changes nothing);
 *   - the switch on /you, a plain same-origin form post, and a cross-site post refused;
 *   - opted in: the content changes, one dated revision lists the changes without the old text, the audience (share
 *     row and old column) is kept, a stranger still gets the 404, and an identical repeat adds nothing;
 *   - a write naming another owner never revises someone's report.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const configLib = require('../server/config');

const OWNER = 'usr_7M1EV8N2FW9P3GXAQ4HYBR5JZC';
const STRANGER = 'usr_N2FW9P3GXAQ4HYBR5JZCS6K0DT';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const at = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: at, exp: at + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const asOwner = token({ sub: '7', subject_id: OWNER, username: 'goosely', display_name: 'goosely' });
const asStranger = token({ sub: '9', subject_id: STRANGER, username: 'stranger', display_name: 'stranger' });
const cookie = (t) => ({ cookie: `ov_token=${t}` });
const sameOrigin = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' };

function body(over = {}) {
    return {
        owner: OWNER,
        source: 'codes',
        task: { title: 'Ship the checkout page', ref: 'tsk_revisions' },
        started_at: '2026-11-06T18:00:00.000Z',
        ended_at: '2026-11-06T18:42:00.000Z',
        worked_seconds: 2520,
        outcome: 'done',
        summary: 'The first words about the checkout page.',
        timeline: [{ at: '2026-11-06T18:20:00.000Z', title: 'Run the tests', status: 'passed', tests: { passed: 12, failed: 0 } }],
        outputs: [{ kind: 'pr', url: 'https://forgejo.example/openvibe/site/pulls/7', title: 'Checkout page', state: 'open' }],
        proof: { tests: { passed: 12, failed: 0 }, screenshots: [], review: null },
        cost_usd: 0.31,
        models: ['claude-sonnet-4'],
        highlights: [],
        visibility: 'private',
        ...over,
    };
}

(async () => {
    await check('the switch is off unless REPORT_SESSION_REVISIONS turns it on', async () => {
        assert.strictEqual(configLib.load({}).sessionRevisions, false);
        assert.strictEqual(configLib.load({ REPORT_SESSION_REVISIONS: '1' }).sessionRevisions, true);
    });

    const verifyServiceToken = async () => ({ ok: true, claims: { sub: 'svc:codes', cap: ['report.session.write'], aud: ['openvibe.report'] } });
    const sso = createSsoClient({
        site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
        networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        log: { warn() {}, info() {}, log() {}, error() {} },
    });

    const off = await boot({ db: true, sso, verifyServiceToken });
    try {
        await check('switched off: no route, no control on /you, and a repeat write changes nothing', async () => {
            const r = await off.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: { ...cookie(asOwner), ...sameOrigin } });
            assert.strictEqual(r.status, 404);
            assert.ok(!(await off.get('/you', { headers: cookie(asOwner) })).text.includes('Updates from the tool'));
            const first = await off.get('/internal/session-reports', { json: body(), headers: { authorization: 'Bearer good' } });
            const again = await off.get('/internal/session-reports', { json: body({ outcome: 'failed' }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(again.status, 200);
            assert.strictEqual(again.json().revision, undefined);
            const row = await off.ctx.store.db.maybe('SELECT outcome FROM report_sessions WHERE id = $1', [first.json().id]);
            assert.strictEqual(row.outcome, 'done');
        });
    } finally {
        await off.close();
    }

    const t = await boot({ db: true, sso, verifyServiceToken, env: { REPORT_SESSION_REVISIONS: '1' }, now: () => Date.parse('2026-11-06T20:00:00Z') });
    const db = t.ctx.store.db;
    const write = async (over) => t.get('/internal/session-reports', { json: body(over), headers: { authorization: 'Bearer good' } });
    const audienceOf = (id) => db.maybe('SELECT audience FROM shares WHERE service = $1 AND kind = $2 AND resource_id = $3', ['report', 'session-report', id]).then((r) => r && r.audience);
    const revisionsOf = (id) => db.many('SELECT revision, changes FROM report_session_revisions WHERE report_id = $1 ORDER BY revision', [id]);

    try {
        const first = await write({});
        assert.strictEqual(first.status, 201, first.text.slice(0, 200));
        const id = first.json().id;

        await check('an owner who did not opt in keeps the old behaviour', async () => {
            const r = await write({ outcome: 'failed' });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.json().revision, undefined);
            assert.strictEqual((await revisionsOf(id)).length, 0);
            assert.strictEqual((await db.maybe('SELECT outcome FROM report_sessions WHERE id = $1', [id])).outcome, 'done');
        });

        await check('/you shows the switch Off, a cross-site post is refused, a same-origin form turns it on', async () => {
            const you = await t.get('/you', { headers: cookie(asOwner) });
            assert.ok(you.text.includes('Updates from the tool: <b>Off</b>'), 'the switch shows Off');
            const cross = await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: { ...cookie(asOwner), 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' } });
            assert.strictEqual(cross.status, 403);
            const signedOut = await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: sameOrigin });
            assert.strictEqual(signedOut.status, 401);
            const r = await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: { ...cookie(asOwner), ...sameOrigin } });
            assert.strictEqual(r.status, 303);
            assert.ok((await t.get('/you', { headers: cookie(asOwner) })).text.includes('Updates from the tool: <b>On</b>'));
            const def = await db.maybe('SELECT audience FROM report_session_defaults WHERE owner_subject = $1', [OWNER]);
            assert.strictEqual(def.audience, 'private', 'turning it on leaves the default audience at Only me');
        });

        await check('opted in: a newer version updates the report and leaves one dated revision', async () => {
            const r = await write({
                outcome: 'failed', summary: 'The newer words.', proof: { tests: { passed: 12, failed: 2 }, screenshots: [], review: null },
                outputs: [...body().outputs, { kind: 'page', url: 'https://openvibe.example/checkout', title: 'The page' }],
            });
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.strictEqual(r.json().revision, 1);
            const row = await db.maybe('SELECT outcome, summary, visibility FROM report_sessions WHERE id = $1', [id]);
            assert.strictEqual(row.outcome, 'failed');
            assert.strictEqual(row.summary, 'The newer words.');
            const [rev] = await revisionsOf(id);
            const fields = rev.changes.map((c) => c.field);
            assert.deepStrictEqual(fields, ['summary', 'outcome', 'outputs', 'tests']);
            assert.ok(!JSON.stringify(rev.changes).includes('first words'), 'the old text is never kept');
            assert.strictEqual(row.visibility, 'private', 'the old column still says Only me');
            assert.strictEqual(await audienceOf(id), 'private', 'the share row still says Only me');
        });

        await check('the page lists the update for the owner; a stranger still gets the 404', async () => {
            const page = await t.get('/s/' + id, { headers: cookie(asOwner) });
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('Update 1'), 'the revision is on the page');
            assert.ok(page.text.includes('Outcome: Done → Failed'));
            assert.ok(page.text.includes('Tests: 12 passed, 0 failed → 12 passed, 2 failed'));
            assert.ok(page.text.includes('Outputs: 1 → 2'));
            assert.ok(page.text.includes('<time datetime='), 'the revision is dated');
            assert.strictEqual((await t.get('/s/' + id, { headers: cookie(asStranger) })).status, 404);
            assert.strictEqual((await t.get('/api/v1/session-reports/' + id, { headers: cookie(asStranger) })).status, 404);
            const api = await t.get('/api/v1/session-reports/' + id, { headers: cookie(asOwner) });
            assert.strictEqual(api.json().revisions.length, 1);
            assert.strictEqual(api.json().audience, 'private');
        });

        await check('an identical repeat adds no revision', async () => {
            const r = await write({
                outcome: 'failed', summary: 'The newer words.', proof: { tests: { passed: 12, failed: 2 }, screenshots: [], review: null },
                outputs: [...body().outputs, { kind: 'page', url: 'https://openvibe.example/checkout', title: 'The page' }],
            });
            assert.strictEqual(r.json().revision, undefined);
            assert.strictEqual((await revisionsOf(id)).length, 1);
        });

        await check('a link report stays a link report after an update and is never listed', async () => {
            const linked = await write({ task: { title: 'A link one', ref: 'tsk_link' }, visibility: 'unlisted' });
            const lid = linked.json().id;
            const r = await write({ task: { title: 'A link one', ref: 'tsk_link' }, visibility: 'public', outcome: 'stopped' });
            assert.strictEqual(r.json().revision, 1);
            assert.strictEqual(await audienceOf(lid), 'link', 'a write naming Everyone does not widen it');
            assert.strictEqual((await db.maybe('SELECT visibility FROM report_sessions WHERE id = $1', [lid])).visibility, 'unlisted');
            const list = (await t.get('/api/v1/session-reports')).json().reports.map((x) => x.id);
            assert.ok(!list.includes(lid));
        });

        await check('a write naming another owner never revises the report', async () => {
            const r = await write({ owner: STRANGER, outcome: 'done', summary: 'Someone else.' });
            assert.strictEqual(r.json().revision, undefined);
            assert.strictEqual((await db.maybe('SELECT summary FROM report_sessions WHERE id = $1', [id])).summary, 'The newer words.');
        });
    } finally {
        await t.close();
    }
    done();
})();
