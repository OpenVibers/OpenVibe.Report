'use strict';
// Task AQ: IndexNow key file and pings when a new public report is published.
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');

const KEY = ['abcdef01', '23456789'].join('');
const OWNER = 'usr_01JAN2C3D4E5F6G7H8J9K0MNPS';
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
const cookie = (t) => ({ cookie: `ov_token=${t}` });
const shareNetwork = {
    async json({ path: p, query, json }) {
        if (p === '/internal/identity/resolve') {
            const found = String((query && query.username) || '').toLowerCase() === 'goosely'
                ? { subject: { type: 'user', id: OWNER }, username: 'goosely', display_name: 'goosely', banned: false, deleted: false } : null;
            if (!found) throw Object.assign(new Error('not found'), { status: 404 });
            return found;
        }
        if (p === '/internal/identity/resolve-batch') {
            const results = {};
            for (const id of (json && json.subject_ids) || []) results[id] = id === OWNER ? { subject: { type: 'user', id: OWNER }, username: 'goosely', display_name: 'goosely', banned: false, deleted: false } : null;
            return { results };
        }
        throw Object.assign(new Error('no such route ' + p), { status: 404 });
    },
};
function report(over = {}) {
    return {
        owner: OWNER,
        source: 'codes',
        task: { title: 'Ship the checkout page', ref: 'tsk_indexnow_public' },
        started_at: '2026-12-17T09:00:00.000Z',
        ended_at: '2026-12-17T09:42:00.000Z',
        worked_seconds: 2520,
        outcome: 'done',
        summary: 'Asked for a checkout page; the agent built it and ran the tests.',
        timeline: [],
        outputs: [],
        proof: { tests: { passed: 12, failed: 0 }, screenshots: [], review: null },
        visibility: 'public',
        ...over,
    };
}

(async () => {
    const verifyServiceToken = async () => ({ ok: true, claims: { sub: 'svc:codes', cap: ['report.session.write'], aud: ['openvibe.report'] } });
    const calls = [];
    const indexnowFetch = async (url, init) => {
        calls.push({ url, method: init.method, body: JSON.parse(init.body) });
        return { status: 200, headers: { get: () => null } };
    };
    const sso = createSsoClient({
        site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
        networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        log: { warn() {}, info() {}, log() {}, error() {} },
    });
    const t = await boot({ db: true, sso, verifyServiceToken, shareNetwork, now: () => Date.parse('2026-12-17T10:00:00Z'), env: { INDEXNOW_KEY: KEY }, indexnowFetch });
    const setShare = async (id, input) => {
        const r = await t.get(`/api/v1/session-report/${id}/share`, { method: 'PUT', json: input, headers: { ...cookie(asOwner), 'x-requested-with': 'ov-share' } });
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        return r.json();
    };
    try {
        await check('key file is served at /<INDEXNOW_KEY>.txt', async () => {
            const r = await t.get(`/${KEY}.txt`);
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type') || '', /^text\/plain/);
            assert.strictEqual(r.text, KEY);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=3600');
            assert.strictEqual((await t.get('/somethingelse.txt')).status, 404);
        });

        await check('a new public report queues one ping; private and unlisted reports do not', async () => {
            const pub = await t.get('/internal/session-reports', { method: 'POST', json: report(), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(pub.status, 201, pub.text);
            const pubId = pub.json().id;
            const flushed = await t.ctx.indexnow.flush();
            assert.deepStrictEqual(flushed, { sent: 1, status: 200 });
            assert.strictEqual(calls.length, 1);
            assert.strictEqual(calls[0].method, 'POST');
            assert.deepStrictEqual(calls[0].body, {
                host: 'openvibe.report', key: KEY,
                keyLocation: `https://openvibe.report/${KEY}.txt`,
                urlList: [`https://openvibe.report/s/${pubId}`],
            });

            const priv = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Private', ref: 'tsk_indexnow_private' }, visibility: 'private' }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(priv.status, 201);
            const link = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Link', ref: 'tsk_indexnow_link' }, visibility: 'unlisted' }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(link.status, 201);
            assert.deepStrictEqual(await t.ctx.indexnow.flush(), { sent: 0, status: 0, skipped: 'empty' });
            assert.strictEqual(calls.length, 1, 'nonpublic reports are never pinged');

            const again = await t.get('/internal/session-reports', { method: 'POST', json: report(), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(again.status, 200);
            assert.strictEqual(again.json().created, false);
            await t.ctx.indexnow.flush();
            assert.strictEqual(calls.length, 1, 'an idempotent repeat does not ping again');
        });

        await check('the authenticated share route publishes and revokes through the after-commit hook', async () => {
            const before = calls.length;
            const priv = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Shared by owner', ref: 'tsk_indexnow_share_pub' }, visibility: 'private' }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(priv.status, 201);
            const privId = priv.json().id;
            assert.deepStrictEqual(await t.ctx.indexnow.flush(), { sent: 0, status: 0, skipped: 'empty' }, 'private write does not ping');

            const opened = await setShare(privId, { audience: 'public' });
            assert.strictEqual(opened.audience, 'public');
            const sent = await t.ctx.indexnow.flush();
            assert.deepStrictEqual(sent, { sent: 1, status: 200 });
            assert.strictEqual(calls.length, before + 1, 'share route public publish queues exactly one ping');
            assert.deepStrictEqual(calls.at(-1).body.urlList, [`https://openvibe.report/s/${privId}`]);

            const priv2 = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Revoked by owner', ref: 'tsk_indexnow_share_revoke' }, visibility: 'private' }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(priv2.status, 201);
            const priv2Id = priv2.json().id;
            const opened2 = await setShare(priv2Id, { audience: 'public' });
            assert.strictEqual(opened2.audience, 'public');
            const revoked = await setShare(priv2Id, { audience: 'private' });
            assert.strictEqual(revoked.audience, 'private');
            assert.deepStrictEqual(await t.ctx.indexnow.flush(), { sent: 0, status: 0, skipped: 'not-public' });
            assert.strictEqual(calls.length, before + 1, 'revoke through the share route before flush sends no ping');
        });

        await check('a rolled-back publish queues nothing and a revoked report is rechecked at dispatch', async () => {
            const before = calls.length;
            let failed = false;
            try {
                await t.ctx.store.db.tx(async () => {
                    await t.ctx.sessionReports.write(report({ task: { title: 'Rolled back', ref: 'tsk_indexnow_rollback' }, visibility: 'public' }));
                    throw new Error('rollback');
                });
            } catch { failed = true; }
            assert.strictEqual(failed, true);
            assert.deepStrictEqual(await t.ctx.indexnow.flush(), { sent: 0, status: 0, skipped: 'empty' });
            assert.strictEqual(calls.length, before, 'rolled-back publish never queues');

            const pub2 = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Made private before send', ref: 'tsk_indexnow_revoke' } }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(pub2.status, 201);
            await t.ctx.store.db.prepare("UPDATE shares SET audience = 'private' WHERE service = 'report' AND kind = 'session-report' AND resource_id = ?").run(pub2.json().id);
            assert.deepStrictEqual(await t.ctx.indexnow.flush(), { sent: 0, status: 0, skipped: 'not-public' });
            assert.strictEqual(calls.length, before, 'public-to-private before dispatch sends nothing');
        });
    } finally { await t.close(); }

    const offCalls = [];
    const off = await boot({ db: true, verifyServiceToken, env: { INDEXNOW_KEY: '' }, indexnowFetch: async (url, init) => { offCalls.push(url); return { status: 200, headers: { get: () => null } }; } });
    try {
        await check('unset INDEXNOW_KEY leaves the key file off and sends nothing', async () => {
            assert.strictEqual((await off.get(`/${KEY}.txt`)).status, 404);
            const pub = await off.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'No key', ref: 'tsk_indexnow_off' } }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(pub.status, 201);
            assert.deepStrictEqual(await off.ctx.indexnow.flush(), { sent: 0, status: 0, skipped: 'empty' });
            assert.strictEqual(offCalls.length, 0);
            assert.strictEqual(off.ctx.indexnow.enabled, false);
        });
    } finally { await off.close(); }

    const drillCalls = [];
    const drilled = await boot({ db: true, verifyServiceToken, env: { INDEXNOW_KEY: KEY, REPORT_DRILL: '1' }, indexnowFetch: async (url, init) => { drillCalls.push(url); return { status: 200, headers: { get: () => null } }; } });
    try {
        await check('Report drill mode sends no IndexNow pings even with a key and fetch', async () => {
            assert.strictEqual(drilled.ctx.indexnow.enabled, false);
            const pub = await drilled.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Drilled', ref: 'tsk_indexnow_drill' } }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(pub.status, 201);
            assert.deepStrictEqual(await drilled.ctx.indexnow.flush(), { sent: 0, status: 0, skipped: 'empty' });
            assert.strictEqual(drillCalls.length, 0);
        });
    } finally { await drilled.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
