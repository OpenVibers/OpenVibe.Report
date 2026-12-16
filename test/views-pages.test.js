'use strict';
// Your views (12-16, the owner: "two viewer counts kinda like YouTube … Only show real view counts to the creators and
// admins"): /views draws the signed-in creator's public views beside the people who really watched, separate counts, day by day, by site and their top things; /views/i draws one item with how far people
// watched. The rules under test: signed out reads nothing and offers a sign-in; every answer is private, no-store and not
// indexed; a stranger's item looks exactly like one that was never counted; the watch-through curve is drawn only with
// enough people; Media down is a plain 503 page.
//   node test/views-pages.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const { curveOf } = require('../server/views-docs');
const { watchTime } = require('../server/views/creator-views');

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
const creator = token({ sub: '7', subject_id: CREATOR, username: 'maker', display_name: 'Maker' });
const other = token({ sub: '8', subject_id: OTHER, username: 'someone', display_name: 'Someone' });

const TOTALS = { views: 500, impressions: 1000, previews: 80, opens: 20, plays: 300, bot_views: 25, watched: 100, people: 80, engaged: 40, completed: 10, watch_seconds: 7260, avg_watch_seconds: 72.6 };
const PREV = { views: 400, impressions: 900, previews: 60, opens: 10, plays: 200, bot_views: 20, watched: 50, people: 40, engaged: 20, completed: 5, watch_seconds: 3600, avg_watch_seconds: 72 };
const DAILY = [{ day: '2026-12-14', views: 100, watched: 20 }, { day: '2026-12-15', views: 150, watched: 30 }, { day: '2026-12-16', views: 250, watched: 50 }];

function fakeViews({ down = false, totals = TOTALS, daily = DAILY } = {}) {
    const asked = [];
    return {
        asked,
        async aggregate(q, opts) {
            asked.push({ ...q, real: !!(opts && opts.real) });
            if (down) return null;
            const window = { from: '2026-12-10', to: '2026-12-16', real: true };
            if (q.offset_days) return { ...window, rows: [{ id: 'x', creator: CREATOR }], totals: PREV };
            if (q.scope === 'creator') return { ...window, rows: [{ id: q.id }], totals, daily, ...(q.by_agent ? { bots: [{ agent: 'Googlebot', views: 14 }, { agent: 'GPTBot', views: 4 }] } : {}) };
            if (q.scope === 'site') return { ...window, rows: [{ id: 'live', site: 'openvibe.live', views: 300, people: 50 }, { id: 'video', site: 'openvibe.video', views: 200, people: 30 }], totals: TOTALS };
            if (q.scope === 'item' && q.id) {
                if (q.id === '404') return { ...window, rows: [], totals: {} };
                const owner = q.id === 'theirs' ? OTHER : CREATOR;
                return { ...window, rows: [{ id: `live:clip:${q.id}`, service: 'live', kind: 'clip', item_id: q.id, creator: owner }], totals, daily };
            }
            if (q.scope === 'item') return { ...window, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', creator: CREATOR, views: 300, people: 50, watched: 60 }, { id: 'media:vod:9', service: 'media', kind: 'vod', item_id: '9', creator: CREATOR, views: 200, people: 30, watched: 40 }], totals: TOTALS };
            return null;
        },
        async retention(ref) {
            asked.push({ retention: ref });
            // 40 people: 20 left in the first 5 %, 10 by half way, 10 reached the end.
            const b = new Array(20).fill(0); b[0] = 20; b[9] = 10; b[19] = 10;
            return b;
        },
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}),
    };
}

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const viewsData = fakeViews();
    const t = await boot({ sso, viewsData });
    const down = await boot({ sso, viewsData: fakeViews({ down: true }) });
    const as = (tok) => ({ headers: { cookie: `ov_token=${tok}` } });
    try {
        await check('signed out: what it is and a sign-in back to /views; nothing is read', async () => {
            const before = viewsData.asked.length;
            const r = await t.get('/views');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            assert.ok(r.text.includes('href="/auth/login?next=%2Fviews"'));
            assert.strictEqual(viewsData.asked.length, before, 'nothing is read for nobody');
        });

        await check('signed in: the four tiles, separate activity counts, the days, the sites and the top things', async () => {
            const r = await t.get('/views?days=7', as(creator));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            const html = r.text;
            assert.ok(viewsData.asked.some((q) => q.scope === 'creator' && q.id === CREATOR && q.days === 7 && q.real), 'their own subject, real numbers, the asked window');
            assert.ok(html.includes('Public views') && html.includes('New viewers by item') && html.includes('Watched') && html.includes('Watch time'));
            assert.ok(html.includes('2 h 1 m'), 'watch time in hours and minutes');
            assert.ok(html.includes('One viewer can count once on each item'));
            assert.ok(html.includes('Seen in feeds') && html.includes('Finished') && html.includes('Crawler views'));
            assert.ok(html.includes('class="rp-vw-d-real"'), 'watched drawn alongside public views');
            assert.doesNotMatch(html, /of the step before|seen without staying|% watched|1 in 5/);
            assert.ok(html.includes('openvibe.live') && html.includes('60%'), 'the delivering sites with their share');
            assert.ok(html.includes('href="/views/i?service=live&amp;kind=clip&amp;id=12&amp;days=7"'), 'each top thing opens its own page');
            assert.ok(html.includes('▲ 25%'), 'against the period before');
            assert.ok(viewsData.asked.some((q) => q.scope === 'creator' && q.by_agent === 1), 'the crawler names were asked for');
            assert.ok(html.includes('Which crawlers looked') && html.includes('<span class="rp-vw-bot">GPTBot</span><span class="rp-vw-bn">4 looks</span>'), 'each crawler by name');
            assert.ok(html.includes('18 looks from the crawlers listed below'), 'and the listed subtotal');
        });

        await check('a late watch never displaces a crawler or disappears on a day with no public views', async () => {
            const totals = { views: 1, watched: 1, bot_views: 1, people: 1 };
            const daily = [{ day: '2026-12-15', views: 1, watched: 0 }, { day: '2026-12-16', views: 0, watched: 1 }];
            const app = await boot({ sso, viewsData: fakeViews({ totals, daily }) });
            try {
                for (const path of ['/views', '/views/i?service=live&kind=clip&id=12']) {
                    const { text, status } = await app.get(path, as(creator));
                    assert.strictEqual(status, 200);
                    for (const label of ['Crawler views', 'Watched', 'Public views']) {
                        assert.ok(text.includes(`<b>${label}</b><span class="rp-vw-step-n">1</span>`), label);
                    }
                    assert.strictEqual((text.match(/class="rp-vw-d-real"/g) || []).length, 1);
                    assert.doesNotMatch(text, /of the step before|seen without staying|% watched|1 in 1/);
                }
                totals.views = 0;
                totals.bot_views = 0;
                const r = await app.get('/views', as(creator));
                assert.ok(r.text.includes('<b>Watched</b><span class="rp-vw-step-n">1</span>'));
                assert.doesNotMatch(r.text, /Nothing of yours was counted/);
            } finally { await app.close(); }
        });

        await check('an item of theirs: the same, plus how far people watched', async () => {
            const r = await t.get('/views/i?service=live&kind=clip&id=12&days=30', as(creator));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.ok(viewsData.asked.some((q) => q.retention && q.retention.id === '12'), 'the retention was read');
            assert.ok(r.text.includes('How far people watched · all time') && r.text.includes('class="rp-vw-c-line"'));
            assert.ok(r.text.includes('Half had left by <b>5%</b>'), '20 of 40 left in the first stretch');
            assert.ok(r.text.includes('<b>25%</b> reached the last stretch.'));
        });

        await check('someone else\'s item looks exactly like an item that was never counted', async () => {
            const theirs = await t.get('/views/i?service=live&kind=clip&id=theirs', as(creator));
            const never = await t.get('/views/i?service=live&kind=clip&id=404', as(creator));
            assert.strictEqual(theirs.status, 404);
            assert.strictEqual(never.status, 404);
            const body = (x) => x.text.replace(/<meta name="ov-boost"[^>]*>/g, '');
            assert.strictEqual(body(theirs), body(never), 'the same page, word for word');
            assert.ok(!viewsData.asked.some((q) => q.retention && q.retention.id === 'theirs'), 'nothing more is read about it');
        });

        await check('a bad ref is a 404; signed out on an item signs in back to it', async () => {
            assert.strictEqual((await t.get('/views/i?service=Live!&kind=clip&id=1', as(creator))).status, 404);
            const r = await t.get('/views/i?service=live&kind=clip&id=12');
            assert.ok(r.text.includes('href="/auth/login?next=%2Fviews%2Fi%3Fservice%3Dlive%26kind%3Dclip%26id%3D12"'));
            void other;
        });

        await check('Media down: a plain 503 page, never a crash', async () => {
            const r = await down.get('/views', as(creator));
            assert.strictEqual(r.status, 503);
            assert.ok(r.text.includes('did not answer just now'));
        });

        await check('the curve needs a few people; watch time reads like a clock', async () => {
            const few = new Array(20).fill(0); few[3] = 2;
            assert.strictEqual(curveOf(few), null, 'two people draw no curve');
            assert.strictEqual(curveOf([1, 2]), null, 'not 20 buckets');
            const c = curveOf([10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10]);
            assert.strictEqual(c.points[0].share_pct, 100);
            assert.strictEqual(c.points[1].share_pct, 50);
            assert.strictEqual(c.half_at_pct, 5, 'exactly half gone counts as half');
            assert.strictEqual(curveOf([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8]).half_at_pct, null, 'everyone finished: no half point');
            assert.strictEqual(watchTime(48), '48 s');
            assert.strictEqual(watchTime(35 * 60), '35 m');
            assert.strictEqual(watchTime(3 * 3600 + 12 * 60), '3 h 12 m');
        });
    } finally {
        await t.close();
        await down.close();
    }
    done('views pages');
})();
