'use strict';
// Report's creator analytics API (12-16): GET /api/v1/views/me, /views/item, /views/site and /views/admin read
// OpenVibe.Media's aggregate with real=1 as a first-party service (a Network service token for audience openvibe.media).
// The rules under test: who sees what (anonymous, another person, the creator, an admin), the derived numbers (the
// period before and its change %, the share of views by site, the funnel), private/no-store signed-in answers, the
// site's 60 s open cache, and Media down as a 503 with a plain message, never a crash.
const assert = require('assert');
const http = require('http');
const express = require('express');
const { createViewsClient } = require('../server/data/views');
const { createApi } = require('../server/http/api');

const CREATOR = 'usr_01JCREATOR0000000000000000';
const OTHER = 'usr_01JOTHER000000000000000000';
const ADMIN = 'usr_01JADMIN000000000000000000';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16);
const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);
function windowOf(days, offset) {
    const shift = Math.max(0, Number(offset) || 0);
    return { from: dayStr(NOW - (shift + days - 1) * DAY), to: dayStr(NOW - shift * DAY) };
}

const ZERO = { views: 0, peak_concurrent: null };
const TOTALS = {
    views: 500, peak_concurrent: 3, impressions: 1000, previews: 80, opens: 20, plays: 300, bot_views: 5,
    watched: 200, people: 150, engaged: 100, completed: 50, watch_seconds: 3600,
    avg_watch_seconds: 24, click_through: 0.2, real_share: 0.4, bot_share: 0.01, completion: 0.25,
};
const PREV_TOTALS = {
    views: 400, peak_concurrent: 2, impressions: 1000, previews: 60, opens: 10, plays: 200, bot_views: 4,
    watched: 100, people: 80, engaged: 50, completed: 20, watch_seconds: 1800,
    avg_watch_seconds: 22.5, click_through: 0.1, real_share: 0.25, bot_share: 0.01, completion: 0.25,
};
const OTHER_TOTALS = {
    views: 40, peak_concurrent: null, impressions: 60, previews: 2, opens: 1, plays: 20, bot_views: 0,
    watched: 12, people: 10, engaged: 5, completed: 2, watch_seconds: 200,
    avg_watch_seconds: 20, click_through: 0.2, real_share: 0.3, bot_share: 0, completion: 0.2,
};
const OTHER_PREV = {
    views: 50, peak_concurrent: null, impressions: 70, previews: 2, opens: 1, plays: 25, bot_views: 0,
    watched: 15, people: 12, engaged: 6, completed: 3, watch_seconds: 250,
    avg_watch_seconds: 20.8, click_through: 0.21, real_share: 0.3, bot_share: 0, completion: 0.25,
};
const ITEM_TOTALS = {
    views: 100, peak_concurrent: 1, impressions: 200, previews: 10, opens: 5, plays: 80, bot_views: 1,
    watched: 60, people: 50, engaged: 30, completed: 15, watch_seconds: 900,
    avg_watch_seconds: 18, click_through: 0.3, real_share: 0.6, bot_share: 0.01, completion: 0.3,
};
const ITEM_PREV = {
    views: 80, peak_concurrent: 1, impressions: 160, previews: 8, opens: 4, plays: 60, bot_views: 1,
    watched: 40, people: 35, engaged: 20, completed: 10, watch_seconds: 600,
    avg_watch_seconds: 17.1, click_through: 0.25, real_share: 0.5, bot_share: 0.01, completion: 0.29,
};
const SITE_TOTALS = {
    views: 900, peak_concurrent: null, impressions: 1500, previews: 100, opens: 50, plays: 500, bot_views: 8,
    watched: 400, people: 300, engaged: 200, completed: 100, watch_seconds: 7000,
    avg_watch_seconds: 23.3, click_through: 0.27, real_share: 0.44, bot_share: 0.01, completion: 0.33,
};
const SITE_PREV = {
    views: 800, peak_concurrent: null, impressions: 1400, previews: 90, opens: 40, plays: 450, bot_views: 7,
    watched: 350, people: 260, engaged: 170, completed: 80, watch_seconds: 6000,
    avg_watch_seconds: 23.1, click_through: 0.25, real_share: 0.44, bot_share: 0.01, completion: 0.31,
};
const NET_TOTALS = {
    views: 1500, peak_concurrent: null, impressions: 2500, previews: 160, opens: 70, plays: 800, bot_views: 9,
    watched: 600, people: 450, engaged: 300, completed: 150, watch_seconds: 10500,
    avg_watch_seconds: 23.3, click_through: 0.24, real_share: 0.4, bot_share: 0.01, completion: 0.33,
};
const NET_PREV = {
    views: 1200, peak_concurrent: null, impressions: 2100, previews: 140, opens: 60, plays: 650, bot_views: 8,
    watched: 480, people: 360, engaged: 240, completed: 120, watch_seconds: 8400,
    avg_watch_seconds: 23.3, click_through: 0.23, real_share: 0.4, bot_share: 0.01, completion: 0.33,
};

/** A stand-in for OpenVibe.Media's GET /api/v1/views/aggregate: real numbers only with real=1 and the service token. */
function fakeAnswer(q, authorized) {
    const scope = q.get('scope');
    const id = q.get('id');
    const creator = q.get('creator');
    const service = q.get('service');
    const kind = q.get('kind');
    const itemId = q.get('item_id');
    const limit = Number(q.get('limit') || 100);
    const days = Number(q.get('days') || 30);
    const offset = Number(q.get('offset_days') || 0);
    const byDay = q.get('by_day') === '1';
    const byHour = q.get('by_hour') === '1';
    const people = q.get('people') === '1';
    const win = windowOf(days, offset);
    const base = (scopeName, rows, totals) => {
        const agg = { scope: scopeName, id: id || null, days, from: win.from, to: win.to, real: authorized, rows, totals };
        if (byDay) {
            const half = Math.round((totals.views || 0) / 2);
            agg.daily = [{ day: win.from, views: half }, { day: win.to, views: (totals.views || 0) - half }];
        }
        if (byHour) agg.hours = [{ hour: `${win.to}T12`, views: 7, engaged: 2 }];
        if (people) agg.people = { total: totals.people || 0, ...(Number(totals.people) >= 5 ? { new: Math.max(0, (totals.people || 0) - 10), returning: Math.min(10, totals.people || 0) } : { hidden: true }) };
        return agg;
    };
    if (scope === 'creator' && id) {
        const totals = id === CREATOR ? (offset ? PREV_TOTALS : TOTALS) : id === OTHER ? (offset ? OTHER_PREV : OTHER_TOTALS) : ZERO;
        return base('creator', [{ id, site: null, creator: id, ...totals }], totals);
    }
    if (scope === 'creator') {
        return base('creator', [
            { id: CREATOR, site: null, creator: CREATOR, ...TOTALS },
            { id: OTHER, site: null, creator: OTHER, ...OTHER_TOTALS },
        ].slice(0, limit), NET_TOTALS);
    }
    if (scope === 'item' && creator) {
        const totals = creator === CREATOR ? TOTALS : OTHER_TOTALS;
        const all = creator === CREATOR
            ? [{ id: 'media:vod:1', service: 'media', kind: 'vod', item_id: '1', site: 'media', creator: CREATOR, views: 300, watched: 150 },
                { id: 'live:clip:9', service: 'live', kind: 'clip', item_id: '9', site: 'live', creator: CREATOR, views: 200, watched: 50 }]
            : [{ id: 'media:vod:2', service: 'media', kind: 'vod', item_id: '2', site: 'media', creator: OTHER, views: 40, watched: 12 }];
        return base('item', all.slice(0, limit), totals);
    }
    if (scope === 'item') {
        if (id === 'vod-1') {
            const totals = offset ? ITEM_PREV : ITEM_TOTALS;
            return base('item', [{ id: `media:vod:${id}`, service, kind, item_id: id, site: 'media', creator: CREATOR, ...totals }], totals);
        }
        if (id === 'other-vod') {
            return base('item', [{ id: `media:vod:${id}`, service, kind, item_id: id, site: 'media', creator: OTHER, ...OTHER_TOTALS }], OTHER_TOTALS);
        }
        return base('item', [], ZERO);
    }
    if (scope === 'site' && id) {
        const totals = id === 'live' ? (offset ? SITE_PREV : SITE_TOTALS) : ZERO;
        return base('site', id === 'live' ? [{ id: 'live', site: 'live', creator: null, ...totals }] : [], totals);
    }
    if (scope === 'site' && creator) {
        const rows = creator === CREATOR
            ? [{ id: 'live', site: 'live', creator: CREATOR, views: 300, watched: 120 }, { id: 'media', site: 'media', creator: CREATOR, views: 200, watched: 80 }]
            : [{ id: 'live', site: 'live', creator: OTHER, views: 40, watched: 12 }];
        return base('site', rows, creator === CREATOR ? TOTALS : OTHER_TOTALS);
    }
    if (scope === 'site' && service && kind && itemId) {
        const totals = offset ? ITEM_PREV : ITEM_TOTALS;
        return base('site', [{ id: 'media', site: 'media', views: 80, watched: 40 }, { id: 'live', site: 'live', views: 20, watched: 20 }], totals);
    }
    if (scope === 'site') {
        const totals = offset ? NET_PREV : NET_TOTALS;
        return base('site', [{ id: 'live', site: 'live', views: 900, watched: 400 }, { id: 'media', site: 'media', views: 600, watched: 200 }].slice(0, limit), totals);
    }
    return base(scope || 'item', [], ZERO);
}

/** Media's public answer: views and peak_concurrent only, never the real numbers. */
function stripReal(agg) {
    if (agg.real) return agg;
    return {
        ...agg,
        real: false,
        rows: agg.rows.map((r) => ({
            id: r.id, ...(r.service ? { service: r.service, kind: r.kind, item_id: r.item_id } : {}),
            site: r.site ?? null, creator: null, views: r.views, peak_concurrent: r.peak_concurrent ?? null,
        })),
        totals: { views: agg.totals.views, peak_concurrent: agg.totals.peak_concurrent ?? null },
    };
}

function fakeMedia() {
    const calls = [];
    const SERVICE_TOKEN = 'test-report-media-token';
    const fetchImpl = async (url, opts = {}) => {
        const u = new URL(String(url));
        const q = u.searchParams;
        const auth = String((opts.headers && (opts.headers.Authorization || opts.headers.authorization)) || '');
        const wantsReal = q.get('real') === '1' || q.get('real') === 'true';
        const isService = auth === `Bearer ${SERVICE_TOKEN}`;
        const allowed = wantsReal && (isService || (q.get('scope') === 'site' && !q.get('creator')));
        calls.push({ url: String(url), query: Object.fromEntries(q.entries()), real: wantsReal, auth });
        const body = stripReal(fakeAnswer(q, allowed));
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    return { calls, fetchImpl, tokenProvider: async () => SERVICE_TOKEN };
}

function makeApp({ fetchImpl, tokenProvider }) {
    const viewsData = createViewsClient({
        config: { mediaUrl: 'http://media.test' }, fetchImpl, tokenProvider,
        log: { warn() {}, info() {}, log() {}, error() {} },
    });
    const app = express();
    app.use((req, res, next) => {
        const raw = req.headers['x-test-user'];
        if (raw) { try { req.user = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8')); } catch { /* anonymous */ } }
        next();
    });
    app.use('/api/v1', createApi({ viewsData, network: null, live: null, config: {} }));
    return app;
}

const asUser = (subject_id, role = 'user') => Buffer.from(JSON.stringify({ subject_id, username: 'person', display_name: 'Person', role })).toString('base64url');

let failures = 0;
const check = async (name, fn) => {
    try { await fn(); console.log(`  ok - ${name}`); }
    catch (e) { failures++; console.log(`  FAIL - ${name}: ${e.stack || e.message}`); }
};
async function serve(app) {
    const server = await new Promise((resolve) => { const s = http.createServer(app); s.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path, headers = {}) => {
        const res = await fetch(base + path, { headers });
        const text = await res.text();
        return { status: res.status, headers: res.headers, text, json() { return JSON.parse(text); } };
    };
    return { get, close: () => new Promise((resolve) => server.close(resolve)) };
}

(async () => {
    const media = fakeMedia();
    const t = await serve(makeApp(media));
    try {
        await check('a creator sees their own numbers, read from Media with real=1 and the service token', async () => {
            media.calls.length = 0;
            const r = await t.get('/api/v1/views/me?days=7', { 'x-test-user': asUser(CREATOR) });
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
            const b = r.json();
            assert.strictEqual(b.subject, CREATOR);
            assert.strictEqual(b.days, 7);
            assert.deepStrictEqual(b.totals, TOTALS);
            assert.deepStrictEqual(b.previous.totals, PREV_TOTALS);
            assert.ok(b.previous.from < b.from && b.previous.to < b.from, 'the period before ends the day before this one starts');
            assert.strictEqual(b.change_pct.views, 25, '(500 - 400) / 400');
            assert.strictEqual(b.change_pct.watched, 100);
            assert.strictEqual(b.change_pct.people, 87.5);
            assert.strictEqual(b.change_pct.impressions, 0);
            assert.deepStrictEqual(b.by_site.map((s) => [s.id, s.views, s.share_pct]), [['live', 300, 60], ['media', 200, 40]]);
            assert.strictEqual(b.by_day.length, 2);
            assert.strictEqual(b.top_items.length, 2);
            assert.ok(media.calls.length >= 4, 'the creator reads totals, by site, top items and the period before');
            assert.ok(media.calls.every((c) => c.real && c.auth === 'Bearer test-report-media-token'), 'real=1 with the service token');
            assert.ok(media.calls.every((c) => c.url.startsWith('http://media.test/api/v1/views/aggregate?')));
            assert.ok(media.calls.some((c) => c.query.scope === 'site' && c.query.creator === CREATOR));
            assert.ok(media.calls.some((c) => c.query.scope === 'item' && c.query.creator === CREATOR && c.query.limit === '20'));
            assert.ok(media.calls.some((c) => c.query.offset_days === '7'));
            assert.ok(media.calls.some((c) => c.query.by_agent === '1'), 'by_agent reaches Media for the crawler names');
            assert.ok(media.calls.some((c) => c.query.scope === 'creator' && c.query.id === CREATOR && c.query.by_hour === '1' && c.query.people === '1'), 'by_hour and people reach Media through the pinned SDK via extra');
            assert.ok(Array.isArray(b.hours) && b.hours[0].views === 7 && b.people.total === TOTALS.people && b.people.new === TOTALS.people - 10 && b.people.returning === 10);

            const querySubject = await t.get(`/api/v1/views/me?days=7&subject=${OTHER}`, { 'x-test-user': asUser(CREATOR) });
            assert.strictEqual(querySubject.json().subject, CREATOR, 'the subject is the session, never the query');
            assert.deepStrictEqual(querySubject.json().totals, TOTALS);
        });

        await check('the funnel is Media\'s five stages with each share and the change from the period before', async () => {
            const b = (await t.get('/api/v1/views/me?days=7', { 'x-test-user': asUser(CREATOR) })).json();
            assert.deepStrictEqual(b.funnel.map((s) => s.stage), ['impressions', 'views', 'watched', 'engaged', 'completed']);
            assert.deepStrictEqual(b.funnel.map((s) => s.value), [1000, 500, 200, 100, 50]);
            assert.deepStrictEqual(b.funnel.map((s) => s.rate_pct), [undefined, 50, 40, 50, 50]);
            assert.deepStrictEqual(b.funnel.map((s) => s.previous), [1000, 400, 100, 50, 20]);
            assert.deepStrictEqual(b.funnel.map((s) => s.change_pct), [0, 25, 100, 100, 150]);
        });

        await check('another person sees only their own numbers', async () => {
            const r = await t.get('/api/v1/views/me?days=30', { 'x-test-user': asUser(OTHER) });
            assert.strictEqual(r.status, 200);
            const b = r.json();
            assert.strictEqual(b.subject, OTHER);
            assert.deepStrictEqual(b.totals, OTHER_TOTALS);
            assert.deepStrictEqual(b.by_site.map((s) => [s.id, s.share_pct]), [['live', 100]]);
            assert.strictEqual(b.change_pct.views, -20);
        });

        await check('one item: its creator and an admin only; a missing item is a 404', async () => {
            const q = '/api/v1/views/item?service=media&kind=vod&id=vod-1&days=7';
            const anon = await t.get(q);
            assert.strictEqual(anon.status, 401);
            assert.strictEqual(anon.headers.get('cache-control'), 'private, no-store');
            assert.match(anon.headers.get('content-type'), /problem\+json/);
            assert.strictEqual((await t.get(q, { 'x-test-user': asUser(OTHER) })).status, 403);
            const own = await t.get(q, { 'x-test-user': asUser(CREATOR) });
            assert.strictEqual(own.status, 200, own.text);
            const b = own.json();
            assert.strictEqual(b.creator, CREATOR);
            assert.deepStrictEqual(b.totals, ITEM_TOTALS);
            assert.deepStrictEqual(b.previous.totals, ITEM_PREV);
            assert.strictEqual(b.change_pct.views, 25);
            assert.ok(Array.isArray(b.hours) && b.people.total === ITEM_TOTALS.people, 'the item doc has hours and people too');
            assert.deepStrictEqual(b.by_site.map((s) => [s.id, s.share_pct]), [['media', 80], ['live', 20]]);
            assert.deepStrictEqual(b.funnel.map((s) => s.rate_pct), [undefined, 50, 60, 50, 50]);
            const admin = await t.get(q, { 'x-test-user': asUser(ADMIN, 'admin') });
            assert.strictEqual(admin.status, 200);
            assert.strictEqual(admin.headers.get('cache-control'), 'private, no-store');
            const missing = await t.get('/api/v1/views/item?service=media&kind=vod&id=nope&days=7', { 'x-test-user': asUser(ADMIN, 'admin') });
            assert.strictEqual(missing.status, 404);
            assert.match(missing.headers.get('content-type'), /problem\+json/);
            const bad = await t.get('/api/v1/views/item?service=media&kind=vod&days=7', { 'x-test-user': asUser(CREATOR) });
            assert.strictEqual(bad.status, 404);
            assert.strictEqual(bad.json().code, 'report.views_ref');
        });

        await check('a site\'s totals are open to anyone and cached 60 s', async () => {
            const r = await t.get('/api/v1/views/site?id=live&days=30');
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=60');
            assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
            const b = r.json();
            assert.strictEqual(b.site, 'live');
            assert.deepStrictEqual(b.totals, SITE_TOTALS);
            assert.deepStrictEqual(b.previous.totals, SITE_PREV);
            assert.strictEqual(b.change_pct.views, 12.5);
            assert.deepStrictEqual(b.funnel.map((s) => s.value), [1500, 900, 400, 200, 100]);
            assert.deepStrictEqual(b.funnel.map((s) => s.rate_pct), [undefined, 60, 44.4, 50, 50]);
            assert.strictEqual(b.by_day.length, 2);
            assert.strictEqual((await t.get('/api/v1/views/site?days=7')).status, 404);
        });

        await check('everything by site and by creator: admins only', async () => {
            assert.strictEqual((await t.get('/api/v1/views/admin?days=7')).status, 401);
            assert.strictEqual((await t.get('/api/v1/views/admin?days=7', { 'x-test-user': asUser(OTHER) })).status, 403);
            const admin = await t.get('/api/v1/views/admin?days=7', { 'x-test-user': asUser(ADMIN, 'admin') });
            assert.strictEqual(admin.status, 200, admin.text);
            assert.strictEqual(admin.headers.get('cache-control'), 'private, no-store');
            const b = admin.json();
            assert.deepStrictEqual(b.totals, NET_TOTALS);
            assert.deepStrictEqual(b.previous.totals, NET_PREV);
            assert.strictEqual(b.change_pct.views, 25);
            assert.deepStrictEqual(b.by_site.map((s) => [s.id, s.share_pct]), [['live', 60], ['media', 40]]);
            assert.deepStrictEqual(b.by_creator.map((c) => [c.id, c.share_pct]), [[CREATOR, 33.3], [OTHER, 2.7]]);
            assert.strictEqual(b.by_day.length, 2);
            const owner = await t.get('/api/v1/views/admin?days=7', { 'x-test-user': asUser(ADMIN, 'owner') });
            assert.strictEqual(owner.status, 200);
        });

        await check('days must be 7, 30 or 90', async () => {
            assert.strictEqual((await t.get('/api/v1/views/me?days=14', { 'x-test-user': asUser(CREATOR) })).status, 422);
            assert.strictEqual((await t.get('/api/v1/views/item?days=14&service=media&kind=vod&id=vod-1', { 'x-test-user': asUser(CREATOR) })).status, 422);
            assert.strictEqual((await t.get('/api/v1/views/site?id=live&days=14')).status, 422);
            assert.strictEqual((await t.get('/api/v1/views/admin?days=14', { 'x-test-user': asUser(ADMIN, 'admin') })).status, 422);
        });

        await check('the public /views route stays public: no real numbers are asked for or returned', async () => {
            media.calls.length = 0;
            const r = await t.get(`/api/v1/views?scope=creator&id=${CREATOR}&days=7`);
            assert.strictEqual(r.status, 200, r.text);
            const b = r.json();
            assert.strictEqual(b.totals.watched, undefined);
            assert.strictEqual(b.rows[0].watched, undefined);
            assert.ok(media.calls.length >= 1 && media.calls.every((c) => !c.real && !c.auth), 'public reads do not ask for real');
        });
    } finally { await t.close(); }

    await check('Media down is a 503 with a plain message, never a crash', async () => {
        const down = await serve(makeApp({
            fetchImpl: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:4100'); },
            tokenProvider: async () => 'test-report-media-token',
        }));
        try {
            for (const [path, user] of [
                ['/api/v1/views/me?days=7', asUser(CREATOR)],
                ['/api/v1/views/site?id=live&days=7', null],
                ['/api/v1/views/admin?days=7', asUser(ADMIN, 'admin')],
            ]) {
                const r = await down.get(path, user ? { 'x-test-user': user } : {});
                assert.strictEqual(r.status, 503, path);
                assert.match(r.headers.get('content-type'), /problem\+json/);
                const b = r.json();
                assert.strictEqual(b.status, 503);
                assert.strictEqual(b.code, 'report.views_unavailable');
                assert.match(b.detail, /view store did not answer/i);
            }
            assert.strictEqual((await down.get('/api/v1/views/site?id=live')).status, 503, 'the server still answers');
        } finally { await down.close(); }
    });

    await check('without the service token, public counts are never presented as real', async () => {
        const media2 = fakeMedia();
        const noToken = await serve(makeApp({ fetchImpl: media2.fetchImpl, tokenProvider: async () => null }));
        try {
            const r = await noToken.get('/api/v1/views/me?days=7', { 'x-test-user': asUser(CREATOR) });
            assert.strictEqual(r.status, 503);
            assert.strictEqual(r.json().code, 'report.views_unavailable');
        } finally { await noToken.close(); }
    });

    if (failures) { console.error(`${failures} views API check(s) failed`); process.exit(1); }
    console.log('report views API: ok');
})().catch((error) => { console.error(error); process.exit(1); });
