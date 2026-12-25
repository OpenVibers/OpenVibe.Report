'use strict';
// Plan card 56 (W3-USAGE-01): /views, /views/i and /u say "Updated <time>" with the time Media computed the numbers
// (its computed_at, Media #823), not the moment Report read them. The oldest answer on the page decides. A Media from
// before #823, or a computed_at that is not a plain UTC time, keeps Report's read time; a Media clock running ahead
// never makes the numbers look fresher than they arrived. Media is a stub behind the real views client and SDK.
//   node test/views-computed-at.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done, stubFetch } = require('./helpers/boot');
const { createViewsClient } = require('../server/data/views');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: now, exp: now + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const CREATOR = 'usr_01J0000000000000000000000C';
const OTHER = 'usr_01J0000000000000000000000D';
const creator = token({ sub: '8', subject_id: CREATOR, username: 'maker', display_name: 'Maker' });
const other = token({ sub: '9', subject_id: OTHER, username: 'other', display_name: 'Other' });
const as = (tok) => ({ headers: { cookie: `ov_token=${tok}` } });
const form = (tok, body) => ({ method: 'POST', body, headers: { cookie: `ov_token=${tok}`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: 'https://openvibe.report' } });

const READ = '2026-12-17T12:00:00.000Z';
const TOTALS = { views: 500, impressions: 40, previews: 80, opens: 20, plays: 300, bot_views: 25, watched: 90, people: 80, engaged: 40, completed: 10, watch_seconds: 7260 };
const SERVICE_TOKEN = 'test-report-media-token';

/** Which answer a Media aggregate URL is: the counts, the previous window, the sites or the items. */
function partOf(q) {
    if (q.get('offset_days')) return 'previous';
    if (q.get('scope') === 'site') return 'sites';
    if (q.get('scope') === 'item' && !q.get('id')) return 'items';
    return 'counts';
}

/**
 * Media's aggregate as a stub upstream. `computed(part, q)` is what each answer says in computed_at (undefined: the
 * field is left out, as Media before #823 did). Real numbers only with the service token.
 */
function media(computed) {
    return async (url, opts = {}) => {
        const u = new URL(String(url));
        if (!u.pathname.endsWith('/api/v1/views/aggregate')) return new Response(null, { status: 404 });
        const q = u.searchParams;
        const auth = String((opts.headers && (opts.headers.Authorization || opts.headers.authorization)) || '');
        const real = q.get('real') === '1' && auth === `Bearer ${SERVICE_TOKEN}`;
        const part = partOf(q);
        const who = q.get('id') && q.get('scope') === 'creator' ? q.get('id') : (q.get('creator') || CREATOR);
        const rows = part === 'items' || q.get('scope') === 'item'
            ? [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', creator: who, views: 300 }]
            : part === 'sites' ? [{ id: 'openvibe.live', site: 'openvibe.live', views: 500 }] : [{ id: who }];
        const at = computed(part, q);
        const body = { scope: q.get('scope'), days: Number(q.get('days')), from: '2026-12-11', to: '2026-12-17', real, rows, totals: TOTALS, daily: [], ...(at === undefined ? {} : { computed_at: at }) };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
}

/** Network resolves /u/maker to the creator's subject; anything else is the usual stub. */
function namesFetch() {
    const fallback = stubFetch();
    return async (url, options) => {
        const m = /^\/api\/v1\/users\/names\/([^/]+)$/.exec(new URL(String(url)).pathname);
        if (m) return decodeURIComponent(m[1]).toLowerCase() === 'maker' ? Response.json({ subject_id: CREATOR, current: 'maker', display_name: 'Maker' }) : new Response(null, { status: 404 });
        return fallback(url, options);
    };
}

const quiet = { warn() {}, info() {}, log() {}, error() {} };
const updated = (iso) => new RegExp(`Updated <time datetime="${iso.replace(/\./g, '\\.')}" data-ov-time="day">[^<]+</time> from OpenVibe\\.Media\\.`);
const updatedAt = (html) => { const m = /Updated <time datetime="([^"]+)"/.exec(html); return m ? m[1] : null; };

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    let clock = Date.parse(READ);
    const now = () => clock;
    const apps = [];
    const start = async (computed, extra = {}) => {
        const viewsData = createViewsClient({ config: { mediaUrl: 'http://media.test' }, fetchImpl: media(computed), tokenProvider: async () => SERVICE_TOKEN, log: quiet, now });
        const app = await boot({ sso, viewsData, now, ...extra });
        apps.push(app);
        return app;
    };
    const page = async (app, path, tok = creator) => {
        const r = await app.get(path, as(tok));
        assert.strictEqual(r.status, 200, `${path} answers`);
        assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
        return r.text;
    };
    try {
        // Each answer computed at its own time; the counts are the oldest.
        const stamps = { counts: '2026-12-17T11:58:30.000Z', sites: '2026-12-17T11:59:10.000Z', items: '2026-12-17T11:59:20.000Z', previous: '2026-12-17T11:59:40.000Z' };

        await check('/views: Updated is when Media computed the oldest answer, not when Report read it', async () => {
            clock = Date.parse(READ);
            const app = await start((part) => stamps[part]);
            const html = await page(app, '/views?days=7');
            assert.match(html, updated('2026-12-17T11:58:30.000Z'));
            assert.ok(!html.includes(`datetime="${READ}"`), 'not Report\'s own read time');
        });

        await check('/views/i: the item\'s page says the same', async () => {
            clock = Date.parse(READ);
            const app = await start((part, q) => (q.get('scope') === 'item' && q.get('id') && !q.get('offset_days') ? '2026-12-17T11:57:05.250Z' : '2026-12-17T11:59:00.000Z'));
            const html = await page(app, '/views/i?service=live&kind=clip&id=12&days=7');
            assert.match(html, updated('2026-12-17T11:57:05.250Z'));
        });

        await check('/u/<name>: the shared numbers say when Media computed them', async () => {
            clock = Date.parse(READ);
            const app = await start((part) => stamps[part], { db: true, fetchImpl: namesFetch() });
            const on = await app.get('/views/show-real', form(creator, 'days=30&show_real=false&show_real=true'));
            assert.strictEqual(on.status, 303, 'the creator turned sharing on');
            const r = await app.get('/u/maker');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('id="rp-u-views"'));
            assert.match(r.text, updated('2026-12-17T11:58:30.000Z'));
        });

        await check('a Media from before #823 (no computed_at) keeps Report\'s read time', async () => {
            clock = Date.parse(READ);
            const app = await start(() => undefined);
            assert.match(await page(app, '/views?days=7'), updated(READ));
            assert.match(await page(app, '/views/i?service=live&kind=clip&id=12&days=7'), updated(READ));
        });

        await check('one answer without computed_at beside others with it: the oldest of all still decides', async () => {
            clock = Date.parse(READ);
            const app = await start((part) => (part === 'sites' ? '2026-12-17T11:58:00.000Z' : undefined));
            assert.match(await page(app, '/views?days=7'), updated('2026-12-17T11:58:00.000Z'));
            const fresh = await start((part) => (part === 'counts' ? undefined : '2026-12-17T12:00:30.000Z'));
            assert.match(await page(fresh, '/views?days=7'), updated(READ), 'an answer without a time is as old as its read');
        });

        await check('a Media clock running ahead never makes the numbers fresher than they arrived', async () => {
            clock = Date.parse(READ);
            const app = await start(() => '2026-12-17T12:05:00.000Z');
            assert.match(await page(app, '/views?days=7'), updated(READ));
            assert.match(await page(app, '/views/i?service=live&kind=clip&id=12&days=7'), updated(READ));
        });

        await check('a computed_at that is not a plain UTC time is read as not sent', async () => {
            for (const bad of ['1', 'yesterday', '', '2026-12-17 11:58:30', '2026-12-17T11:58:30+01:00', '2026-13-45T99:99:99Z', '1970-01-01T00:00:00Z', 1766000000000, null, true, { at: '2026-12-17T11:58:30.000Z' }]) {
                clock = Date.parse(READ);
                const app = await start((part) => (part === 'counts' ? bad : undefined));
                const html = await page(app, '/views?days=7');
                assert.strictEqual(updatedAt(html), READ, `computed_at ${JSON.stringify(bad)} falls back to the read time`);
            }
        });

        await check('the clock moves on: the next read shows the next computed time, never the old one again', async () => {
            clock = Date.parse(READ);
            let at = '2026-12-17T11:59:30.000Z';
            const app = await start(() => at);
            assert.match(await page(app, '/views?days=7'), updated('2026-12-17T11:59:30.000Z'));
            clock = Date.parse('2026-12-17T12:10:00.000Z');
            at = '2026-12-17T12:09:58.000Z';
            assert.match(await page(app, '/views?days=7'), updated('2026-12-17T12:09:58.000Z'), 'real numbers are never kept');
        });

        await check('two creators at once: each page says its own Media time', async () => {
            clock = Date.parse(READ);
            const app = await start((part, q) => ((q.get('id') || q.get('creator')) === OTHER ? '2026-12-17T11:50:00.000Z' : '2026-12-17T11:55:00.000Z'));
            const [mine, theirs] = await Promise.all([page(app, '/views?days=7', creator), page(app, '/views?days=7', other)]);
            assert.match(mine, updated('2026-12-17T11:55:00.000Z'));
            assert.match(theirs, updated('2026-12-17T11:50:00.000Z'));
        });
    } finally {
        for (const app of apps) await app.close();
    }
    done();
})();
