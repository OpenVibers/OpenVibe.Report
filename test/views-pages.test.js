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
const DAILY = [{ day: '2026-12-14', views: 100, watched: 20, bot_views: 4 }, { day: '2026-12-15', views: 150, watched: 30, bot_views: 6 }, { day: '2026-12-16', views: 250, watched: 50, bot_views: 8 }];
const HOURS = Array.from({ length: 48 }, (_, i) => {
    const hour = new Date(Date.UTC(2026, 11, 15, 0) + i * 3600000).toISOString().slice(0, 13);
    return { hour, views: i === 47 ? 250 : i === 46 ? 125 : i === 40 ? 5 : 0, engaged: i === 47 ? 50 : 0 };
});
const PEOPLE = { total: 80, new: 50, returning: 30 };

function fakeViews({ down = false, hiddenPeople = false, totals: fixtureTotals = TOTALS, daily: fixtureDaily = DAILY } = {}) {
    const asked = [];
    const state = { hiddenPeople, noBotDays: false, noImpressions: false, noPeople: false, noWatched: false, noCompleted: false, zeroWatched: false, zeroCompleted: false, noKinds: false, bigTotal: false };
    return {
        asked, state,
        async aggregate(q, opts) {
            const extra = (opts && opts.extra) || {};
            const merged = { ...q, ...extra };
            asked.push({ ...merged, real: !!(opts && opts.real) });
            if (down) return null;
            const { watched: _withheld, completed: _withheldDone, ...withoutCounts } = fixtureTotals;
            const totals = state.bigTotal ? { ...fixtureTotals, views: 1000 }
                : state.noImpressions ? { ...fixtureTotals, impressions: 0 }
                : state.noPeople ? { ...fixtureTotals, people: 0 }
                : state.noWatched ? { ...withoutCounts, completed: fixtureTotals.completed, completion: 0.125, click_through: 0.1 }
                : state.noCompleted ? { ...withoutCounts, watched: fixtureTotals.watched, completion: 0.125 }
                : state.zeroWatched ? { ...fixtureTotals, watched: 0 }
                : state.zeroCompleted ? { ...fixtureTotals, completed: 0 }
                : fixtureTotals;
            const window = { from: '2026-12-10', to: '2026-12-16', real: true };
            const split = {
                ...(merged.by_hour ? { hours: HOURS } : {}),
                ...(merged.people ? { people: state.hiddenPeople ? { total: 3, hidden: true } : PEOPLE } : {}),
                ...(merged.by_kind ? { by_kind: state.noKinds ? [] : [{ service: 'live', kind: 'clip', views: 300, people: 50, watched: 60 }, { service: 'media', kind: 'vod', views: 200, people: 30, watched: 40 }] } : {}),
            };
            const daily = state.noBotDays ? fixtureDaily.map(({ bot_views, ...r }) => r) : fixtureDaily;
            if (q.offset_days) return { ...window, rows: [{ id: 'x', creator: CREATOR }], totals: PREV };
            if (q.scope === 'creator') return { ...window, rows: [{ id: q.id }], totals, daily, ...(q.by_agent ? { bots: [{ agent: 'Googlebot', views: 14 }, { agent: 'GPTBot', views: 4 }] } : {}), ...split };
            if (q.scope === 'site') return { ...window, rows: [{ id: 'live', site: 'openvibe.live', views: 300, people: 50 }, { id: 'video', site: 'openvibe.video', views: 200, people: 30 }], totals };
            if (q.scope === 'item' && q.id) {
                if (q.id === '404') return { ...window, rows: [], totals: {} };
                const owner = q.id === 'theirs' ? OTHER : CREATOR;
                return { ...window, rows: [{ id: `live:clip:${q.id}`, service: 'live', kind: 'clip', item_id: q.id, creator: owner }], totals, daily, ...(q.by_agent ? { bots: [{ agent: 'Googlebot', views: 14 }, { agent: 'GPTBot', views: 4 }] } : {}), ...split };
            }
            if (q.scope === 'item') return { ...window, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', creator: CREATOR, views: 300, people: 50, watched: 60 }, { id: 'media:vod:9', service: 'media', kind: 'vod', item_id: '9', creator: CREATOR, views: 200, people: 30, watched: 40 }], totals };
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
    const now = () => Date.parse('2026-12-17T12:00:00Z');
    const t = await boot({ sso, viewsData, now });
    const down = await boot({ sso, viewsData: fakeViews({ down: true }), now });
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
            assert.ok(viewsData.asked.some((q) => q.scope === 'creator' && q.id === CREATOR && q.by_hour === 1 && q.people === 1), 'by_hour and people were asked for');
            assert.ok(html.includes('Which crawlers looked') && html.includes('<span class="rp-vw-bot">GPTBot</span><span class="rp-vw-bn">4 looks</span>'), 'each crawler by name');
            assert.ok(html.includes('18 looks from the crawlers listed below'), 'and the listed subtotal');
            assert.ok(!html.includes('rp-vw-botspark'), 'the creator page keeps its crawler list without the item page sparkline');
            assert.ok(html.includes('<h2 id="rp-vw-inflation-h">Public views vs real watchers</h2>'));
            assert.ok(html.includes('<b>5 public views per watch</b> <small>(500 public views; 100 watched)</small>'), 'the comparison shows both Media totals and their ratio');
            assert.ok(html.includes('A ratio comparison, not a conversion rate'), 'the ratio is labelled as a comparison, not a conversion');
            assert.ok(!html.includes('became a watch') && !html.includes('% of public views'), 'never a conversion percentage');
        });

        await check('a late watch never displaces a crawler or disappears on a day with no public views', async () => {
            const totals = { views: 1, watched: 1, bot_views: 1, people: 1 };
            const daily = [{ day: '2026-12-15', views: 1, watched: 0 }, { day: '2026-12-16', views: 0, watched: 1 }];
            const app = await boot({ sso, viewsData: fakeViews({ totals, daily }), now });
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
                // The same independent bars survive the current-day chart refresh from main.
                daily.push({ day: '2026-12-17', views: 1, watched: 3 });
                for (const path of ['/views', '/views/i?service=live&kind=clip&id=12']) {
                    const { text, status } = await app.get(path, as(creator));
                    assert.strictEqual(status, 200);
                    const today = text.match(/<g data-date="2026-12-17">([\s\S]*?)<\/g>/)?.[1];
                    assert.ok(today, 'the current UTC day has an on-pace group');
                    assert.match(today, /1 views, 3 watched so far; on pace for 2 views, 6 watched/);
                    const bars = [...today.matchAll(/<rect class="rp-vw-d-(all|real) rp-chart-pace" stroke-dasharray="4 3"[^>]* x="([^"]+)"[^>]* height="([^"]+)"/g)];
                    assert.deepStrictEqual(bars.map((m) => [m[1], Number(m[3])]), [['all', 48], ['real', 144]], 'unclipped projections use the same scale');
                    assert.notStrictEqual(bars[0][2], bars[1][2], 'public and watched bars are adjacent, not stacked');
                    assert.match(text, /Dashed: current UTC day at its pace/);
                }
                totals.views = 0;
                totals.bot_views = 0;
                const r = await app.get('/views', as(creator));
                assert.ok(r.text.includes('<b>Watched</b><span class="rp-vw-step-n">1</span>'));
                assert.doesNotMatch(r.text, /Nothing of yours was counted/);
            } finally { await app.close(); }
        });

        await check('Day by day over HTTP: one reported day is drawn in its window; a reported zero is marked apart from a blank', async () => {
            const daily = [{ day: '2026-12-14', views: 500, watched: 100 }];
            const app = await boot({ sso, viewsData: fakeViews({ daily }), now });
            try {
                for (const path of ['/views?days=7', '/views/i?service=live&kind=clip&id=12&days=7']) {
                    daily.length = 1;
                    let { text, status } = await app.get(path, as(creator));
                    assert.strictEqual(status, 200);
                    assert.match(text, /<h2 id="rp-vw-day-h">Day by day<\/h2>/, `${path}: one day still draws the chart`);
                    assert.match(text, /<figcaption><span>2026-12-10<\/span>[\s\S]*?<span>2026-12-16<\/span><\/figcaption>/, `${path}: on Media's 7-day window`);
                    assert.match(text, /Blank: 6 days with no count from Media\./);
                    daily.push({ day: '2026-12-15', views: 0, watched: 0 });
                    ({ text } = await app.get(path, as(creator)));
                    assert.match(text, /<g data-date="2026-12-15"><title>2026-12-15: 0 views, 0 watched<\/title><line class="rp-vw-d-zero"/, `${path}: the zero day is drawn as zero`);
                    assert.match(text, /Blank: 5 days with no count from Media\. Dotted baseline: a count Media reported as 0\./, `${path}: and is not a gap`);
                }
            } finally { await app.close(); }
        });

        await check('the last 48 hours: 48 bars, the tallest 100%, zero hours, an accessible table; people split and under-5 floor', async () => {
            const r = await t.get('/views?days=7', as(creator));
            const html = r.text;
            const bars = [...html.matchAll(/<span class="rp-vw-h(?: is-zero)?" data-hour="[^"]+" style="height:([0-9.]+)%"/g)].map((m) => Number(m[1]));
            assert.strictEqual(bars.length, 48, 'one bar per hour');
            assert.strictEqual(Math.max(...bars), 100, 'the tallest bar is 100%');
            assert.strictEqual(bars.filter((h) => h === 0).length, 45, 'zero hours are in the strip as zero');
            assert.ok(html.includes('<div class="rp-vw-hbars"') && html.includes('Last 48 hours'));
            assert.ok(html.includes('<table class="rp-vw-hours-table">') && html.includes('<caption>') && html.includes('scope="col"'), 'a table under the bars');
            assert.strictEqual((html.match(/<th scope="row">/g) || []).length, 48, 'one table row per hour');
            assert.ok(html.includes('Dec 15, 0:00 UTC') && html.includes('Dec 16, 23:00 UTC'), 'hours labelled in UTC');
            assert.ok(html.includes('80 people: 50 new, 30 came back within 30 days'), 'the people line says came back within 30 days');
            viewsData.state.hiddenPeople = true;
            const hidden = await t.get('/views?days=7', as(creator));
            assert.ok(hidden.text.includes('Fewer than 5 people, so the split is not shown'), 'the under-5 floor');
            assert.ok(!hidden.text.includes('came back within 30 days'));
            viewsData.state.hiddenPeople = false;
        });

        await check('watched per impression and completion are honest rates, omitted with no base and never invent a withheld count', async () => {
            const creatorPage = await t.get('/views?days=7', as(creator));
            assert.ok(creatorPage.text.includes('<h2 id="rp-vw-rates-h">Watched per impression and completion</h2>'));
            assert.ok(creatorPage.text.includes('<b>Watched per impression</b> 10% — ratio of aggregate counts (watched ÷ impressions; Media calls this click-through), not watches attributed to impressions <small>(100 watched, 1,000 impressions)</small>'), '100 watched of 1,000 impressions is 10%, labelled as a ratio of aggregate counts');
            assert.ok(creatorPage.text.includes('<b>Completion</b> 12.5% of people watched to the end <small>(10 of 80 people)</small>'), '10 of 80 people finished');
            const itemPage = await t.get('/views/i?service=live&kind=clip&id=12', as(creator));
            assert.ok(itemPage.text.includes('<b>Watched per impression</b> 10%') && itemPage.text.includes('<b>Completion</b> 12.5% of people watched to the end'), 'the item page shows the same rates');
            viewsData.state.noImpressions = true;
            const noImpr = await t.get('/views?days=7', as(creator));
            assert.ok(!noImpr.text.includes('<b>Watched per impression</b>') && noImpr.text.includes('<b>Completion</b> 12.5%'), 'no impressions: no rate, completion still shown');
            viewsData.state.noImpressions = false; viewsData.state.noPeople = true;
            const noPeople = await t.get('/views?days=7', as(creator));
            assert.ok(noPeople.text.includes('<b>Watched per impression</b> 10%') && !noPeople.text.includes('<b>Completion</b>'), 'no people: no completion rate, the other rate still shown');
            viewsData.state.noPeople = false; viewsData.state.noWatched = true;
            const noWatched = await t.get('/views?days=7', as(creator));
            assert.ok(noWatched.text.includes('<b>Watched per impression</b> 10%') && noWatched.text.includes('1,000 impressions (watched count not provided)'), 'a withheld watched count is not shown as 0');
            assert.ok(!/\b0 watched\b/.test(noWatched.text) && !noWatched.text.includes('<b>0</b> watched') && !noWatched.text.includes('No one has stayed'), 'no invented 0 watched');
            assert.ok(!noWatched.text.includes('public views was someone who really watched'), 'the split is omitted when the watched count is withheld');
            assert.ok(!noWatched.text.includes('Public views vs real watchers') && !noWatched.text.includes('public views per watch'), 'no inflation ratio with a withheld watched count');
            viewsData.state.noWatched = false; viewsData.state.noCompleted = true;
            const noCompleted = await t.get('/views?days=7', as(creator));
            assert.ok(noCompleted.text.includes('<b>Completion</b> 12.5% of people watched to the end <small>(80 people (completed count not provided))</small>'), 'a withheld completed count is not shown as 0');
            assert.ok(!/\b0 completed\b/.test(noCompleted.text) && !noCompleted.text.includes('0 of 80 people'), 'no invented 0 completed');
            viewsData.state.noCompleted = false; viewsData.state.zeroWatched = true;
            const zeroWatched = await t.get('/views?days=7', as(creator));
            assert.ok(zeroWatched.text.includes('<b>Watched per impression</b> 0%') && zeroWatched.text.includes('<small>(0 watched, 1,000 impressions)</small>'), 'a real zero watched count is preserved');
            assert.ok(zeroWatched.text.includes('<b>Watched</b><span class="rp-vw-step-n">0</span>'), 'a real zero is shown independently');
            assert.ok(zeroWatched.text.includes('<b>No qualifying watches yet</b> <small>(500 public views; 0 watched)</small>'), 'a real zero knows no watches qualify, never a fabricated ratio');
            viewsData.state.zeroWatched = false; viewsData.state.zeroCompleted = true;
            const zeroCompleted = await t.get('/views?days=7', as(creator));
            assert.ok(zeroCompleted.text.includes('<b>Completion</b> 0% of people watched to the end <small>(0 of 80 people)</small>'), 'a real zero completed count is preserved');
            viewsData.state.zeroCompleted = false;
        });

        await check('public views and qualifying watches stay independent: both totals show, 0 views with watches is not hidden', async () => {
            const few = { views: 2, watched: 7, people: 7 };
            const app2 = await boot({ sso, viewsData: fakeViews({ totals: few }), now });
            try {
                for (const path of ['/views', '/views/i?service=live&kind=clip&id=12']) {
                    const { text, status } = await app2.get(path, as(creator));
                    assert.strictEqual(status, 200);
                    assert.ok(text.includes('Public views vs real watchers'), 'the comparison section is present');
                    assert.ok(text.includes('<b>0.29 public views per watch</b> <small>(2 public views; 7 watched)</small>'), 'more watches than views shows both totals and an unclamped comparison ratio');
                    const section = text.match(/<section class="rp-vw-sec rp-vw-inflation"[\s\S]*?<\/section>/)?.[0] || '';
                    assert.ok(section && !/100%|became a watch|% of public views/.test(section), 'never a clamped conversion percentage');
                }
            } finally { await app2.close(); }
            const none = { views: 0, watched: 7, people: 7 };
            const app0 = await boot({ sso, viewsData: fakeViews({ totals: none }), now });
            try {
                for (const path of ['/views', '/views/i?service=live&kind=clip&id=12']) {
                    const { text, status } = await app0.get(path, as(creator));
                    assert.strictEqual(status, 200);
                    assert.ok(text.includes('<b>No public views yet</b> <small>(0 public views; 7 watched)</small>'), '0 views with qualifying watches stays visible with both totals');
                    assert.ok(text.includes('A ratio comparison, not a conversion rate'), 'the independent-counts explanation is present');
                }
            } finally { await app0.close(); }
        });

        await check('by kind: views and real watchers split by service and kind, omitted when none', async () => {
            const r = await t.get('/views?days=7', as(creator));
            assert.ok(viewsData.asked.some((q) => q.scope === 'creator' && q.id === CREATOR && q.by_kind === 1), 'Report asks Media for by_kind');
            assert.ok(r.text.includes('<h2 id="rp-vw-kind-h">By kind</h2>'));
            assert.ok(r.text.includes('Clip <small>OpenVibe.Live</small>') && r.text.includes('Recording <small>OpenVibe.Media</small>'), 'each kind names its service');
            assert.ok(r.text.includes('<b>300</b> views · 50 people · 60 watched'), 'views plus the real watchers for that kind');
            assert.ok(r.text.includes('<b>200</b> views · 30 people · 40 watched'));
            assert.ok(r.text.includes('style="width:60.0%"') && r.text.includes('style="width:40.0%"'), 'shares of the creator total');
            viewsData.state.bigTotal = true;
            const truncated = await t.get('/views?days=7', as(creator));
            assert.ok(truncated.text.includes('style="width:30.0%"') && truncated.text.includes('style="width:20.0%"'), 'a capped 50-row response uses doc.totals.views as the denominator');
            assert.ok(!truncated.text.includes('style="width:60.0%"'), 'never the sum of the returned rows');
            viewsData.state.bigTotal = false;
            viewsData.state.noKinds = true;
            const none = await t.get('/views?days=7', as(creator));
            assert.ok(!none.text.includes('rp-vw-kind-h'), 'no by_kind rows: no empty section');
            viewsData.state.noKinds = false;
        });

        await check('an item of theirs: the same, plus how far people watched', async () => {
            const r = await t.get('/views/i?service=live&kind=clip&id=12&days=30', as(creator));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.ok(viewsData.asked.some((q) => q.retention && q.retention.id === '12'), 'the retention was read');
            assert.ok(r.text.includes('How far people watched · all time') && r.text.includes('class="rp-vw-c-line"'));
            assert.ok(r.text.includes('Half had left by <b>5%</b>'), '20 of 40 left in the first stretch');
            assert.ok(r.text.includes('<b>25%</b> reached the last stretch.'));
            assert.ok(r.text.includes('Last 48 hours') && r.text.includes('class="rp-vw-hbars"'), 'the last 48 hours section is on the item page too');
            assert.ok(r.text.includes('80 people: 50 new, 30 came back within 30 days'), 'the people line is on the item page too');
            assert.ok(r.text.includes('Public views vs real watchers') && r.text.includes('5 public views per watch'), 'the inflation ratio is on the item page too');
            assert.ok(viewsData.asked.some((q) => q.scope === 'item' && q.id === '12' && q.by_hour === 1 && q.people === 1), 'by_hour and people were asked for the item');
            assert.ok(r.text.includes('class="rp-vw-botrow"') && r.text.includes('class="rp-vw-botspark"'), 'the item page has a Bots sparkline by day beside the crawler names');
            assert.ok(r.text.includes('<b>Bots</b>') && r.text.includes('18 looks by day'), 'and says how many crawler looks in the window');
            assert.ok(r.text.includes('aria-label="Bots by day: 2026-12-14: 4 looks, 2026-12-15: 6 looks, 2026-12-16: 8 looks. Blank: 4 days with no count from Media."'), 'each day’s bot looks are labelled for readers, and the window’s unanswered days are named');
            viewsData.state.noBotDays = true;
            const noDays = await t.get('/views/i?service=live&kind=clip&id=12&days=30', as(creator));
            assert.ok(!noDays.text.includes('rp-vw-botspark') && !noDays.text.includes('Bots by day'), 'no sparkline, no invented bot days, when Media does not answer bot_views by day');
            viewsData.state.noBotDays = false;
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
