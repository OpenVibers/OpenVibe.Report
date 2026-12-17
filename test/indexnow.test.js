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
