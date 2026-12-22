'use strict';
/**
 * DESK-04 (plan card 24): the Dock's row for a finished session reaches its report by the same session id, and the
 * report is one unread item for its owner until they open it.
 *
 *   node test/session-report-dock-link.test.js
 *
 * What this proves:
 *   - /s/<source>/<task id> opens the report the tool wrote for that task, for its owner and for whoever its audience
 *     lets in, and is the same 404 a missing report gets for anyone else (so it never says a session has a report);
 *   - a new report is unread for its owner, and GET /api/v1/me/session-reports/unread names the newest one;
 *   - another person opening a shared report does not clear it; the owner opening it, through the Dock's link or the
 *     report's own address, does;
 *   - the unread answer is the owner's alone and never cached.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');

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
const cookie = (t) => ({ cookie: `ov_token=${t}` });
const asOwner = cookie(token({ sub: '7', subject_id: OWNER, username: 'goosely', display_name: 'goosely' }));
const asStranger = cookie(token({ sub: '9', subject_id: STRANGER, username: 'stranger', display_name: 'stranger' }));

function body(over = {}) {
    return {
        owner: OWNER,
        source: 'codes',
        task: { title: 'Ship the checkout page', ref: 'tsk_01JAN2C3D4E5F6G7H8J9K0MNPS' },
        started_at: '2026-11-06T18:00:00.000Z',
        ended_at: '2026-11-06T18:42:00.000Z',
        worked_seconds: 2520,
        outcome: 'done',
        summary: 'Asked for a checkout page; the agent built it and ran the tests.',
        timeline: [],
        outputs: [],
        proof: { tests: null, screenshots: [], review: null },
        visibility: 'private',
        ...over,
    };
}

(async () => {
    const verifyServiceToken = async () => ({ ok: true, claims: { sub: 'svc:codes', cap: ['report.session.write'], aud: ['openvibe.report'] } });
    const sso = createSsoClient({
        site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
        networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        log: { warn() {}, info() {}, log() {}, error() {} },
    });
    const t = await boot({ db: true, sso, verifyServiceToken, now: () => Date.parse('2026-11-06T20:00:00Z') });
    const write = async (over) => {
        const r = await t.get('/internal/session-reports', { json: body(over), headers: { authorization: 'Bearer good' } });
        assert.strictEqual(r.status, 201, r.text.slice(0, 200));
        return r.json().id;
    };
    const unread = async (headers = asOwner) => t.get('/api/v1/me/session-reports/unread', { headers });

    try {
        const older = await write({ task: { title: 'Fix the login page', ref: 'tsk_older' } });
        const id = await write({});

        await check('the Dock\'s link by the session id opens the owner\'s report', async () => {
            const r = await t.get('/s/codes/tsk_01JAN2C3D4E5F6G7H8J9K0MNPS', { headers: asOwner });
            assert.strictEqual(r.status, 302);
            assert.strictEqual(r.headers.get('location'), '/s/' + id, 'the same report the tool wrote');
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
        });

        await check('a private report\'s link is the plain 404 for anyone else, and an unknown session is the same', async () => {
            for (const headers of [asStranger, {}]) {
                const r = await t.get('/s/codes/tsk_01JAN2C3D4E5F6G7H8J9K0MNPS', { headers });
                assert.strictEqual(r.status, 404);
                assert.ok(!r.text.includes(id), 'the report id is never named');
            }
            assert.strictEqual((await t.get('/s/codes/tsk_nothing', { headers: asOwner })).status, 404, 'no report for that task');
            assert.strictEqual((await t.get('/s/other/tsk_01JAN2C3D4E5F6G7H8J9K0MNPS', { headers: asOwner })).status, 404, 'an unknown source');
        });

        await check('a new report is one unread item for its owner, newest first, and never cached', async () => {
            const r = await unread();
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            const doc = r.json();
            assert.strictEqual(doc.unread, 2);
            assert.strictEqual(doc.report.id, id);
            assert.strictEqual(doc.report.url, 'https://openvibe.report/s/' + id);
            assert.strictEqual(doc.report.title, 'Ship the checkout page');
            assert.strictEqual(doc.report.source, 'codes');
            assert.strictEqual(doc.report.task_ref, 'tsk_01JAN2C3D4E5F6G7H8J9K0MNPS');
            assert.strictEqual((await unread({})).status, 401, 'signed out has no unread list');
            const theirs = (await unread(asStranger)).json();
            assert.deepStrictEqual(theirs, { unread: 0, report: null }, 'someone else has none of the owner\'s');
        });

        await check('another person opening a shared report leaves the owner\'s mark alone', async () => {
            const linkId = await write({ task: { title: 'Shared by link', ref: 'tsk_link' }, visibility: 'unlisted' });
            assert.strictEqual((await t.get('/s/' + linkId, { headers: asStranger })).status, 200);
            assert.strictEqual((await t.get('/s/' + linkId)).status, 200);
            const doc = (await unread()).json();
            assert.strictEqual(doc.unread, 3, 'still unread');
            assert.strictEqual(doc.report.id, linkId);
            const viaDock = await t.get('/s/codes/tsk_link', { headers: asStranger });
            assert.strictEqual(viaDock.status, 302, 'a link report opens by its session id for anyone, as by its own id');
            assert.strictEqual((await t.get(viaDock.headers.get('location'), { headers: asOwner })).status, 200, 'the owner opens it');
        });

        await check('the owner opening the report clears it, through the Dock\'s link or the report itself', async () => {
            let doc = (await unread()).json();
            assert.strictEqual(doc.unread, 2, 'the one the owner opened is read');
            assert.strictEqual(doc.report.id, id, 'the next newest is the item now');
            const viaDock = await t.get('/s/codes/tsk_01JAN2C3D4E5F6G7H8J9K0MNPS', { headers: asOwner });
            assert.strictEqual((await t.get(viaDock.headers.get('location'), { headers: asOwner })).status, 200);
            doc = (await unread()).json();
            assert.strictEqual(doc.unread, 1);
            assert.strictEqual(doc.report.id, older);
            assert.strictEqual((await t.get('/s/' + older, { headers: asOwner })).status, 200);
            assert.deepStrictEqual((await unread()).json(), { unread: 0, report: null }, 'nothing left unread');
            await t.get('/s/' + older, { headers: asOwner });
            assert.strictEqual((await unread()).json().unread, 0, 'opening it again changes nothing');
        });

        await check('a repeat write of a read report does not make it unread again', async () => {
            const again = await t.get('/internal/session-reports', { json: body(), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(again.status, 200);
            assert.strictEqual(again.json().id, id);
            assert.strictEqual((await unread()).json().unread, 0);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
