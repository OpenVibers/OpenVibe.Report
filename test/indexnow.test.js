'use strict';
// Task AQ: IndexNow key file and pings when a new public report is published.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const KEY = ['abcdef01', '23456789'].join('');
const OWNER = 'usr_01JAN2C3D4E5F6G7H8J9K0MNPS';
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
    const t = await boot({ db: true, verifyServiceToken, now: () => Date.parse('2026-12-17T10:00:00Z'), env: { INDEXNOW_KEY: KEY }, indexnowFetch });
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
            const flushed = await t.ctx.indexnow.client.flush();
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
            assert.deepStrictEqual(await t.ctx.indexnow.client.flush(), { sent: 0, status: 0, skipped: 'empty' });
            assert.strictEqual(calls.length, 1, 'nonpublic reports are never pinged');

            const again = await t.get('/internal/session-reports', { method: 'POST', json: report(), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(again.status, 200);
            assert.strictEqual(again.json().created, false);
            await t.ctx.indexnow.client.flush();
            assert.strictEqual(calls.length, 1, 'an idempotent repeat does not ping again');
        });
    } finally { await t.close(); }

    const offCalls = [];
    const off = await boot({ db: true, verifyServiceToken, env: { INDEXNOW_KEY: '' }, indexnowFetch: async (url, init) => { offCalls.push(url); return { status: 200, headers: { get: () => null } }; } });
    try {
        await check('unset INDEXNOW_KEY leaves the key file off and sends nothing', async () => {
            assert.strictEqual((await off.get(`/${KEY}.txt`)).status, 404);
            const pub = await off.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'No key', ref: 'tsk_indexnow_off' } }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(pub.status, 201);
            assert.deepStrictEqual(await off.ctx.indexnow.client.flush(), { sent: 0, status: 0, skipped: 'empty' });
            assert.strictEqual(offCalls.length, 0);
            assert.strictEqual(off.ctx.indexnow.enabled, false);
        });
    } finally { await off.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
