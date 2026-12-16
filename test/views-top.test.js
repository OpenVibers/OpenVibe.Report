'use strict';
// Report's site top items (Task 17, 12-16): GET /api/v1/views/top?site=<host>&days=7|28&limit=10.
// Media's aggregate has no by_item/site filter, so the list comes from the site's recent public items (Network's
// /api/v1/feed?site=) and Media's /counts?refs= (public views; real people with real=1 and Report's service token for
// the caller's own items or an admin). The rules under test: order by public views, limit clamped 1-50, 60 s public
// cache keyed by site/days/limit, private no-store when carrying real numbers, strangers see no people, owners and
// admins do.
const assert = require('assert');
const http = require('http');
const express = require('express');
const { createViewsClient } = require('../server/data/views');
const { createApi } = require('../server/http/api');
const { siteIdOf, clampLimit } = require('../server/data/views-top');

const NOW = Date.UTC(2026, 11, 16);
const DAY = 86_400_000;
const isoAgo = (days) => new Date(NOW - days * DAY).toISOString();
const CREATOR = 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7W';
const OTHER = 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7X';
const STRANGER = 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7Y';
const ADMIN = 'usr_01JQ8Z6K6M0V8Y2Q3R4S5T6V7Z';
const SERVICE_TOKEN = 'test-report-media-service-token';

const VIEWS = { 'live:clip:b': 900, 'media:vod:a': 500, 'blog:post:c': 300, 'community:post:d': 100, 'wiki:page:e': 0 };
const PEOPLE = { 'live:clip:b': 34, 'media:vod:a': 12, 'blog:post:c': 56, 'community:post:d': 78, 'wiki:page:e': 1 };

const FEED_ITEMS = {
    live: [
        { id: 'f:live:clip:b', title: 'Beta clip', subject: OTHER, at: isoAgo(2) },
        { id: 'g:live:bulk', title: '3 new streams', at: isoAgo(1) },
        { id: 'f:media:vod:a', title: '  Alpha   video  ', subject: CREATOR, at: isoAgo(1) },
        { id: 'f:blog:post:c', title: 'Gamma post', subject: CREATOR, at: isoAgo(3) },
        { id: 'f:community:post:d', title: 'Delta post', subject: null, at: isoAgo(20) },
        { id: 'f:wiki:page:e', title: 'Epsilon page', subject: OTHER, at: isoAgo(25) },
    ],
    community: [
        { id: 'f:community:post:z', title: 'Zed post', subject: CREATOR, at: isoAgo(1) },
    ],
};

const keyOfRef = (r) => `${r.service}:${r.kind}:${r.id}`;
const silent = { warn() {}, info() {}, log() {}, error() {} };

function fakeWorld(overrides = {}) {
    const itemsBySite = overrides.items || FEED_ITEMS;
    const views = overrides.views || VIEWS;
    const people = overrides.people || PEOPLE;
    const feedCalls = [];
    const mediaCalls = [];
    const network = {
        async feed({ site, limit, cursor }) {
            feedCalls.push({ site, limit, cursor: cursor || null });
            const all = itemsBySite[site] || [];
            const offset = cursor ? Number(cursor) : 0;
            const size = Math.min(40, Number(limit) || 40);
            const page = all.slice(offset, offset + size);
            return { items: page, next_cursor: offset + page.length < all.length ? String(offset + page.length) : null };
        },
    };
    const fetchImpl = async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.pathname !== '/api/v1/views/counts') return { ok: false, status: 404, json: async () => ({}) };
        const refs = JSON.parse(u.searchParams.get('refs') || '[]');
        const real = u.searchParams.get('real') === '1';
        const auth = String((init.headers && (init.headers.Authorization || init.headers.authorization)) || '');
        const entry = (r) => {
            const k = keyOfRef(r);
            const base = { views: views[k] || 0, peak_concurrent: null };
            if (!real) return base;
            return { ...base, real: { people: people[k] || 0, watched: 0, engaged: 0, watch_seconds: 0, by_site: [] } };
        };
        mediaCalls.push({ real, auth, keys: refs.map(keyOfRef).sort() });
        if (real && auth !== `Bearer ${SERVICE_TOKEN}`) return { ok: false, status: 403, json: async () => ({}) };
        return {
            ok: true,
            status: 200,
            json: async () => ({ counts: Object.fromEntries(refs.map((r) => [keyOfRef(r), entry(r)])) }),
        };
    };
    return { network, fetchImpl, feedCalls, mediaCalls };
}

function makeApp({ network, fetchImpl, now = () => NOW }) {
    const viewsData = createViewsClient({
        config: { mediaUrl: 'http://media.test' }, fetchImpl, now, log: silent,
        tokenProvider: async () => SERVICE_TOKEN,
    });
    const app = express();
    app.use((req, res, next) => {
        const raw = req.headers['x-test-user'];
        if (raw) { try { req.user = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8')); } catch { /* anonymous */ } }
        next();
    });
    app.use('/api/v1', createApi({ viewsData, network, live: null, config: {}, now, log: silent }));
    return app;
}

const asUser = (subject_id, role = 'user') => Buffer.from(JSON.stringify({ subject_id, username: 'person', display_name: 'Person', role })).toString('base64url');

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

const itemIds = (body) => body.items.map((it) => keyOfRef(it.ref));

let failures = 0;
const check = async (name, fn) => {
    try { await fn(); console.log(`  ok - ${name}`); }
    catch (e) { failures++; console.log(`  FAIL - ${name}: ${e.stack || e.message}`); }
};

(async () => {
    await check('siteIdOf maps hosts and ids; limit defaults to 10 and clamps to 1-50', async () => {
        assert.strictEqual(siteIdOf('openvibe.live'), 'live');
        assert.strictEqual(siteIdOf('live'), 'live');
        assert.strictEqual(siteIdOf('https://www.openvibe.community/x'), 'community');
        assert.strictEqual(siteIdOf('search.openvibe.network'), 'search');
        assert.strictEqual(siteIdOf('openre.stream'), 'openre');
        assert.strictEqual(siteIdOf('not a site'), null);
        assert.strictEqual(clampLimit(undefined), 10);
        assert.strictEqual(clampLimit(''), 10);
        assert.strictEqual(clampLimit('5'), 5);
        assert.strictEqual(clampLimit('0'), 1);
        assert.strictEqual(clampLimit('999'), 50);
        assert.strictEqual(clampLimit('abc'), 10);
    });

    await check('ordered by public views; days window and limit clamp; public cache keyed by site, days and limit', async () => {
        const world = fakeWorld();
        const t = await serve(makeApp(world));
        try {
            const first = await t.get('/api/v1/views/top?site=openvibe.live&days=7&limit=10');
            assert.strictEqual(first.status, 200);
            assert.strictEqual(first.headers.get('cache-control'), 'public, max-age=60');
            const body = first.json();
            assert.strictEqual(body.site, 'live');
            assert.strictEqual(body.days, 7);
            assert.strictEqual(body.limit, 10);
            assert.deepStrictEqual(itemIds(body), ['live:clip:b', 'media:vod:a', 'blog:post:c']);
            assert.deepStrictEqual(body.items.map((it) => it.views), [900, 500, 300]);
            assert.deepStrictEqual(body.items.map((it) => it.title), ['Beta clip', 'Alpha video', 'Gamma post']);
            assert.deepStrictEqual(body.items.map((it) => it.creator), [OTHER, CREATOR, CREATOR]);
            assert.ok(body.items.every((it) => !('people' in it)), 'public items never carry people');
            assert.strictEqual(world.feedCalls.length, 1);
            assert.strictEqual(world.feedCalls[0].site, 'live');
            assert.strictEqual(world.mediaCalls.filter((c) => !c.real).length, 1);
            assert.strictEqual(world.mediaCalls.filter((c) => c.real).length, 0);

            // Same key (host or id) is a cache hit.
            const again = await t.get('/api/v1/views/top?site=live&days=7&limit=10');
            assert.strictEqual(again.status, 200);
            assert.deepStrictEqual(itemIds(again.json()), ['live:clip:b', 'media:vod:a', 'blog:post:c']);
            assert.strictEqual(world.feedCalls.length, 1, 'same site/days/limit is cached');
            assert.strictEqual(world.mediaCalls.length, 1);

            // limit is part of the key and clamps to 1-50 (limit=999 and limit=50 share the 50 key).
            const two = await t.get('/api/v1/views/top?site=live&days=7&limit=2');
            assert.deepStrictEqual(itemIds(two.json()), ['live:clip:b', 'media:vod:a']);
            assert.strictEqual(two.json().limit, 2);
            assert.strictEqual(world.feedCalls.length, 2);
            const big = await t.get('/api/v1/views/top?site=live&days=7&limit=999');
            assert.strictEqual(big.json().limit, 50);
            assert.strictEqual(world.feedCalls.length, 3);
            await t.get('/api/v1/views/top?site=live&days=7&limit=50');
            assert.strictEqual(world.feedCalls.length, 3, 'clamped limits share a cache key');
            const zero = await t.get('/api/v1/views/top?site=live&days=7&limit=0');
            assert.strictEqual(zero.json().limit, 1);
            assert.deepStrictEqual(itemIds(zero.json()), ['live:clip:b']);

            // days is part of the key and filters the site's recent items by occurred_at.
            const month = await t.get('/api/v1/views/top?site=live&days=28&limit=10');
            assert.deepStrictEqual(itemIds(month.json()), ['live:clip:b', 'media:vod:a', 'blog:post:c', 'community:post:d', 'wiki:page:e']);
            assert.strictEqual(world.feedCalls.length, 5);
            // site is part of the key.
            const community = await t.get('/api/v1/views/top?site=community&days=7&limit=10');
            assert.deepStrictEqual(itemIds(community.json()), ['community:post:z']);
            assert.strictEqual(world.feedCalls.length, 6);
        } finally { await t.close(); }
    });

    await check('a public answer lasts 60 s and then asks again', async () => {
        let clock = NOW;
        const world = fakeWorld();
        const t = await serve(makeApp({ ...world, now: () => clock }));
        try {
            const url = '/api/v1/views/top?site=live&days=7&limit=10';
            await t.get(url);
            assert.strictEqual(world.feedCalls.length, 1);
            clock += 59_000;
            await t.get(url);
            assert.strictEqual(world.feedCalls.length, 1, 'still inside the 60 s');
            clock += 2_000;
            await t.get(url);
            assert.strictEqual(world.feedCalls.length, 2, 'past 60 s asks again');
        } finally { await t.close(); }
    });

    await check('strangers see no people; the owner sees their own items\' people; an admin sees all; private no-store', async () => {
        const world = fakeWorld();
        const t = await serve(makeApp(world));
        try {
            const url = '/api/v1/views/top?site=live&days=7&limit=10';

            const anon = await t.get(url);
            assert.strictEqual(anon.headers.get('cache-control'), 'public, max-age=60');
            assert.ok(anon.json().items.every((it) => !('people' in it)));
            assert.strictEqual(world.mediaCalls.filter((c) => c.real).length, 0);

            // A signed-in stranger with no own item in the top gets the public answer, no real read.
            const stranger = await t.get('/api/v1/views/top?site=live&days=7&limit=9', { 'x-test-user': asUser(STRANGER) });
            assert.strictEqual(stranger.status, 200);
            assert.strictEqual(stranger.headers.get('cache-control'), 'public, max-age=60');
            assert.ok(stranger.json().items.every((it) => !('people' in it)));
            assert.strictEqual(world.mediaCalls.filter((c) => c.real).length, 0, 'a stranger never asks Media for real');

            // The creator sees people only on their own two items, and does not ask Media for the others.
            const owner = await t.get(url, { 'x-test-user': asUser(CREATOR) });
            assert.strictEqual(owner.status, 200);
            assert.strictEqual(owner.headers.get('cache-control'), 'private, no-store');
            const own = owner.json();
            assert.deepStrictEqual(itemIds(own), ['live:clip:b', 'media:vod:a', 'blog:post:c']);
            const byId = Object.fromEntries(own.items.map((it) => [keyOfRef(it.ref), it]));
            assert.ok(!('people' in byId['live:clip:b']), 'someone else\'s item has no people');
            assert.strictEqual(byId['media:vod:a'].people, 12);
            assert.strictEqual(byId['blog:post:c'].people, 56);
            const realOwner = world.mediaCalls.filter((c) => c.real);
            assert.strictEqual(realOwner.length, 1);
            assert.strictEqual(realOwner[0].auth, `Bearer ${SERVICE_TOKEN}`);
            assert.deepStrictEqual(realOwner[0].keys, ['blog:post:c', 'media:vod:a'], 'only the owner\'s own refs are read real');

            // An admin sees people on every top item.
            const admin = await t.get(url, { 'x-test-user': asUser(ADMIN, 'admin') });
            assert.strictEqual(admin.status, 200);
            assert.strictEqual(admin.headers.get('cache-control'), 'private, no-store');
            const all = Object.fromEntries(admin.json().items.map((it) => [keyOfRef(it.ref), it]));
            assert.deepStrictEqual([all['live:clip:b'].people, all['media:vod:a'].people, all['blog:post:c'].people], [34, 12, 56]);
            const realAdmin = world.mediaCalls.filter((c) => c.real);
            assert.strictEqual(realAdmin.length, 2);
            assert.strictEqual(realAdmin[1].auth, `Bearer ${SERVICE_TOKEN}`);
            assert.deepStrictEqual(realAdmin[1].keys, ['blog:post:c', 'live:clip:b', 'media:vod:a'], 'an admin reads real for the top items');

            // The public cache was never polluted by the owner/admin answers.
            const publicAgain = await t.get(url);
            assert.strictEqual(publicAgain.headers.get('cache-control'), 'public, max-age=60');
            assert.ok(publicAgain.json().items.every((it) => !('people' in it)));
        } finally { await t.close(); }
    });

    await check('the most-viewed item is the 60th newest and still ranks first; scanned 60, complete, counts batched 50', async () => {
        const items = [];
        const views = {};
        for (let i = 0; i < 60; i++) {
            const id = `m${String(i).padStart(2, '0')}`;
            items.push({ id: `f:media:vod:${id}`, title: `Item ${i}`, subject: CREATOR, at: new Date(NOW - (i + 1) * 60_000).toISOString() });
            views[`media:vod:${id}`] = i === 59 ? 9999 : 100 + i;
        }
        const world = fakeWorld({ items: { live: items }, views });
        const t = await serve(makeApp(world));
        try {
            const r = await t.get('/api/v1/views/top?site=live&days=7&limit=10');
            assert.strictEqual(r.status, 200);
            const body = r.json();
            assert.strictEqual(body.items[0].ref.id, 'm59', 'the 60th newest item ranks first');
            assert.strictEqual(body.items[0].views, 9999);
            assert.strictEqual(body.scanned, 60, 'all 60 items of the window were ranked');
            assert.strictEqual(body.complete, true);
            assert.strictEqual(world.feedCalls.length, 2, 'paged through both feed pages');
            const publicCalls = world.mediaCalls.filter((c) => !c.real);
            assert.strictEqual(publicCalls.length, 2, '60 refs read in two batches');
            assert.ok(publicCalls.every((c) => c.keys.length <= 50), 'Media counts takes at most 50 refs a call');
        } finally { await t.close(); }
    });

    await check('MAX_PAGES cuts the scan at 240 items and says complete: false', async () => {
        const items = [];
        const views = {};
        for (let i = 0; i < 250; i++) {
            const id = `x${String(i).padStart(3, '0')}`;
            items.push({ id: `f:media:vod:${id}`, title: `Item ${i}`, subject: CREATOR, at: new Date(NOW - (i + 1) * 60_000).toISOString() });
            views[`media:vod:${id}`] = i === 239 ? 50000 : 1 + i;
        }
        const world = fakeWorld({ items: { live: items }, views });
        const t = await serve(makeApp(world));
        try {
            const r = await t.get('/api/v1/views/top?site=live&days=7&limit=10');
            const body = r.json();
            assert.strictEqual(body.scanned, 240);
            assert.strictEqual(body.complete, false);
            assert.strictEqual(body.items[0].ref.id, 'x239');
            assert.strictEqual(world.feedCalls.length, 6);
        } finally { await t.close(); }
    });

    await check('Media down is a 503 with a plain message', async () => {
        const world = fakeWorld();
        const t = await serve(makeApp({
            network: world.network,
            fetchImpl: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:4100'); },
        }));
        try {
            const r = await t.get('/api/v1/views/top?site=live&days=7&limit=10');
            assert.strictEqual(r.status, 503);
            assert.match(r.headers.get('content-type'), /problem\+json/);
            assert.strictEqual(r.json().code, 'report.views_unavailable');
            assert.match(r.json().detail, /view store did not answer/i);
        } finally { await t.close(); }
    });

    if (failures) { console.error(`${failures} views top check(s) failed`); process.exit(1); }
    console.log('report views top: ok');
})().catch((error) => { console.error(error); process.exit(1); });
