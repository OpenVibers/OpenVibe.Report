'use strict';
// Network-wide views for admins (views plan step 4): /views/admin renders Media's admin aggregates with real
// numbers only for admins/owners, private and never cached; signed-out visitors get a sign-in, other people get
// a 403 without any read, and a Media outage is a 503 with no invented numbers.
//   node test/views-admin-page.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: now, exp: now + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const CREATOR = 'usr_01JTESTCREATOR00000000000000';
const OTHER = 'usr_01JTESTOTHER0000000000000000';
const ADMIN = 'usr_01JTESTADMIN0000000000000000';
const user = token({ sub: '7', subject_id: CREATOR, username: 'maker', display_name: 'Maker', role: 'user' });
const admin = token({ sub: '9', subject_id: ADMIN, username: 'admin', display_name: 'Admin', role: 'admin' });
const owner = token({ sub: '10', subject_id: OTHER, username: 'owner', display_name: 'Owner', role: 'owner' });

const TOTALS = { views: 500, impressions: 1000, previews: 80, opens: 20, plays: 300, bot_views: 25, watched: 100, people: 80, engaged: 40, completed: 10, watch_seconds: 7260, avg_watch_seconds: 72.6 };
const PREV = { views: 400, impressions: 900, previews: 60, opens: 10, plays: 200, bot_views: 20, watched: 50, people: 40, engaged: 20, completed: 5, watch_seconds: 3600, avg_watch_seconds: 72 };
const DAILY = [{ day: '2026-12-13', views: 200, watched: 40, bot_views: 9 }, { day: '2026-12-14', views: 300, watched: 60, bot_views: 16 }];

function fakeViews({ down = false, mutate = null } = {}) {
    const asked = [];
    const window = { from: '2026-12-08', to: '2026-12-14' };
    return {
        asked,
        async aggregate(q, opts) {
            asked.push({ ...q, real: !!(opts && opts.real) });
            if (down) return null;
            let out = null;
            if (q.offset_days) out = { ...window, from: '2026-12-01', to: '2026-12-07', rows: [{ id: 'x', creator: CREATOR }], totals: PREV };
            else if (q.scope === 'site') out = {
                ...window, totals: TOTALS, daily: DAILY,
                rows: [{ id: 'live', site: 'openvibe.live', views: 300, people: 50, watched: 60 }, { id: 'video', site: 'openvibe.video', views: 200, people: 30, watched: 40 }],
            };
            else if (q.scope === 'creator') out = {
                ...window, totals: TOTALS,
                rows: [{ id: CREATOR, creator: CREATOR, views: 320, people: 60, watched: 80 }, { id: OTHER, creator: OTHER, views: 180, people: 20, watched: 20 }],
            };
            if (!out) return null;
            return mutate ? (mutate(out, q) || out) : out;
        },
        async retention() { return null; },
        async top() { return null; }, async creator() { return null; }, async site() { return null; }, async counts() { return {}; },
    };
}

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const viewsData = fakeViews();
    const now = () => Date.parse('2026-12-17T12:00:00Z');
    const t = await boot({ sso, viewsData, now });
    const down = await boot({ sso, viewsData: fakeViews({ down: true }), now });
    const as = (tok) => ({ headers: { cookie: `ov_token=${tok}` } });
    try {
        await check('signed out: a sign-in to /views/admin and no data read', async () => {
            const r = await t.get('/views/admin');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            assert.ok(r.text.includes('href="/auth/login?next=%2Fviews%2Fadmin"'));
            assert.strictEqual(viewsData.asked.length, 0, 'nothing is read for nobody');
        });

        await check('a non-admin person gets 403 Admins only and no numbers are read', async () => {
            const r = await t.get('/views/admin', as(user));
            assert.strictEqual(r.status, 403);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            assert.ok(r.text.includes('Admins only'));
            assert.ok(r.text.includes('href="/views"'), 'a pointer to their own views');
            assert.strictEqual(viewsData.asked.length, 0, 'a denial reads no aggregate');
        });

        await check('an admin sees the network suite: tiles, funnel, inflation, days, sites and creators', async () => {
            const r = await t.get('/views/admin?days=7', as(admin));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            const html = r.text;
            assert.ok(viewsData.asked.some((q) => q.scope === 'site' && q.days === 7 && q.by_day === 1 && q.real), 'site totals + days, real, the asked window');
            assert.ok(viewsData.asked.some((q) => q.scope === 'creator' && q.days === 7 && q.limit === 100 && q.real), 'creators, real');
            assert.ok(viewsData.asked.some((q) => q.scope === 'site' && q.days === 7 && q.offset_days === 7 && q.real), 'the period before');
            assert.ok(html.includes('Network views') && html.includes('Views · admin'));
            assert.ok(html.includes('Public views') && html.includes('People') && html.includes('Watched') && html.includes('Watch time'));
            assert.ok(html.includes('2 h 1 m'), 'watch time formatted');
            assert.ok(html.includes('▲ 25%'), 'change against the period before');
            assert.ok(html.includes('The funnel') && html.includes('Seen in feeds') && html.includes('Engaged') && html.includes('Finished'), 'the five-stage funnel');
            assert.ok(html.includes('Public views vs real watchers') && html.includes('<b>5 public views per watch</b>') && html.includes('(500 public views; 100 watched)'), 'the inflation ratio');
            assert.ok(html.includes('openvibe.live') && html.includes('60%') && html.includes('300 public views'), 'site share');
            assert.ok(html.includes(CREATOR) && html.includes('64%') && html.includes('320 public views'), 'creator share');
            assert.ok(html.includes('2026-12-14') && html.includes('<th scope="row">2026-12-14</th>'), 'day rows');
            assert.ok(html.includes('href="/views/admin?days=7" aria-current="page"'), 'range tab');
            assert.ok(html.includes('/api/v1/views/admin?days=7'));
        });

        await check('an owner can see it too; an invalid range falls back to 30 days', async () => {
            const before = viewsData.asked.length;
            const r = await t.get('/views/admin?days=12', as(owner));
            assert.strictEqual(r.status, 200);
            const latest = viewsData.asked.slice(before);
            assert.ok(latest.some((q) => q.scope === 'site' && q.days === 30 && q.real), 'owner role is allowed and the invalid days uses 30');
            assert.ok(r.text.includes('/api/v1/views/admin?days=30'));
        });

        await check('null-zero-invalid-aggregates: unknown stays unknown, true zero stays 0%, invalid aggregates 503 page and API', async () => {
            const nullApp = await boot({
                sso, now,
                viewsData: fakeViews({ mutate: (out, q) => {
                    if (q.scope === 'site' && !q.offset_days) {
                        out.totals = { ...TOTALS, watched: null };
                        out.rows = [{ id: 'live', site: 'openvibe.live', views: 0, people: 0, watched: 0 }];
                        out.daily = [{ day: '2026-12-14', views: 0, watched: 0, bot_views: 0 }];
                    } else if (q.scope === 'site') {
                        out.totals = { ...PREV, watched: null };
                    } else if (q.scope === 'creator') {
                        out.totals = { ...TOTALS, watched: null };
                        out.rows = [{ id: CREATOR, creator: CREATOR, views: 0, people: 0, watched: 0 }];
                    }
                } }),
            });
            try {
                const page = await nullApp.get('/views/admin?days=7', as(admin));
                assert.strictEqual(page.status, 200);
                assert.ok(page.text.includes('<span class="rp-tile-l">Watched</span><b class="rp-tile-v">—</b>'), 'a null watched count renders unknown, not 0%');
                assert.ok(page.text.includes('<li><b>Watched</b> —</li>'), 'the null funnel stage stays unknown with no fabricated rate or change');
                assert.ok(!page.text.includes('Public views vs real watchers'), 'the inflation ratio is omitted when watched is unknown');
                assert.ok(page.text.includes('0% · 0 public views · 0 people · 0 watched'), 'a true zero row keeps its 0% share and zero counts');
                assert.ok(!/NaN|undefined/.test(page.text), 'no NaN or undefined numbers leak into the page');

                const api = await nullApp.get('/api/v1/views/admin?days=7', as(admin));
                assert.strictEqual(api.status, 200);
                const body = api.json();
                assert.strictEqual(body.totals.watched, null, 'the API keeps a null total null');
                const watched = body.funnel.find((step) => step.stage === 'watched');
                assert.strictEqual(watched.value, null);
                assert.strictEqual(watched.rate_pct, null, 'a null funnel value has a null rate');
                assert.strictEqual(watched.change_pct, null, 'a null funnel value has a null change');
                assert.strictEqual(body.by_site[0].share_pct, 0, 'a true zero row has a 0% share');
            } finally { await nullApp.close(); }

            const badCases = [
                ['negative total', (out) => { out.totals = { ...out.totals, views: -1 }; }],
                ['string total', (out) => { out.totals = { ...out.totals, views: '500' }; }],
                ['negative row count', (out) => { out.rows = [{ id: 'bad', site: 'bad', views: -1 }]; }],
                ['string row count', (out) => { out.rows = [{ id: 'bad', site: 'bad', views: '500' }]; }],
            ];
            for (const [label, corrupt] of badCases) {
                const badApp = await boot({
                    sso, now,
                    viewsData: fakeViews({ mutate: (out, q) => { if (q.scope === 'site' && !q.offset_days) corrupt(out); } }),
                });
                try {
                    const page = await badApp.get('/views/admin?days=7', as(admin));
                    assert.strictEqual(page.status, 503, `${label} page is 503`);
                    assert.ok(page.text.includes('did not answer just now'), `${label} page says unavailable`);
                    assert.ok(!page.text.includes('rp-tile-v') && !page.text.includes('Public views vs real watchers'), `${label} page shows no numbers`);
                    const api = await badApp.get('/api/v1/views/admin?days=7', as(admin));
                    assert.strictEqual(api.status, 503, `${label} API is 503`);
                    const problem = api.json();
                    assert.strictEqual(problem.code, 'report.views_unavailable', `${label} API problem code`);
                    assert.strictEqual(problem.totals, undefined, `${label} API carries no totals`);
                } finally { await badApp.close(); }
            }

            const { pctOf } = require('../server/views-numbers');
            assert.strictEqual(pctOf(null, 500), null);
            assert.strictEqual(pctOf(0, 500), 0);
            assert.strictEqual(pctOf([], 500), null, 'arrays are not coerced to zero');
            assert.strictEqual(pctOf(-1, 500), null, 'negative parts are not percentages');
            assert.strictEqual(pctOf(500, null), null);
        });

        await check('Media down: 503 with a plain message and no invented numbers', async () => {
            const r = await down.get('/views/admin?days=7', as(admin));
            assert.strictEqual(r.status, 503);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.ok(r.text.includes('did not answer just now'));
            assert.ok(!r.text.includes('Public views vs real watchers'), 'no ratio is drawn from missing numbers');
            assert.ok(!r.text.includes('Network views</h1>') || !r.text.includes('Public views</span>'));
        });

        done();
    } finally { await t.close(); await down.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
