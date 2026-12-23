'use strict';
// Small-count suppression on OpenVibe.Report's public numbers (plan 109): one shared rule for the open stats JSON,
// the downloads and the public HTML, so a one-to-four page-view count is never disclosed on any surface.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { MIN_PUBLISHED, publishCount, hideSmallCounts } = require('../server/analytics/small-counts');
const { networkDaily } = require('../server/datasets');

const STATS = {
    generated_at: '2026-10-28T12:00:00.000Z',
    window_days: 7,
    totals: { pageviews: 3, pageviews_prev: 2, change_pct: 50, sites_open: 2, requests_24h: 100 },
    pageviews_daily: [
        { day: '2026-10-26', n: 3 },
        { day: '2026-10-27', n: 40 },
        { day: '2026-10-28', n: 0 },
    ],
    accounts: { total: 20, new: 7, prev: 9, daily: [{ day: '2026-10-27', n: 7 }] },
    coins: { earned: 500, spent: 100, holders: 10, transactions: 20, earned_window: 70, earned_prev: 50 },
    live: {
        live_now: 2, watching: 9, streamers: 5, streams: 6, visitors: 7, messages: 80, chatted_7d: 4,
        vods: 3, clips: 2, hours_watched: 11, hours_archived: 12, ai_moments: 1, pastes: 0, follows: 13,
    },
    sites: [
        {
            id: 'small', name: 'Small Site', short: 'Small', host: 'small.example', url: 'https://small.example/',
            pageviews: 3, pageviews_prev: 2, change_pct: 50,
            daily: [{ day: '2026-10-26', n: 3 }, { day: '2026-10-27', n: 40 }],
            traffic_24h: { requests: 3, p95_ms: 100 },
        },
        {
            id: 'big', name: 'Big Site', short: 'Big', host: 'big.example', url: 'https://big.example/',
            pageviews: 40, pageviews_prev: 30, change_pct: 33,
            daily: [{ day: '2026-10-27', n: 40 }],
            traffic_24h: { requests: 100, p95_ms: 100 },
        },
    ],
    tools: [{
        id: 't1', name: 'Tool one', host: 'tool.example',
        opens_24h: 2, opens_7d: 3, opens_prev_7d: 4,
        daily: [{ day: '2026-10-26', n: 3 }, { day: '2026-10-27', n: 40 }],
    }],
    busiest_pages_24h: [],
};

// Consistent numbers, built the way OpenVibe.Network builds them (server/stats/open.js): a site's pageviews is the sum
// of its days, opens_24h is today's day, opens_7d the last seven; the network's day is the sum of the site days and
// its total the sum of the site totals (Live counts its own visits: a total without days). Tools stand apart.
const DAYS = ['2026-10-26', '2026-10-27', '2026-10-28'];
const series = (values) => values.map((n, i) => ({ day: DAYS[i], n }));
const CONSISTENT = {
    generated_at: '2026-10-28T12:00:00.000Z',
    window_days: 7,
    totals: { pageviews: 363, pageviews_prev: 270, change_pct: 34, sites_open: 3 },
    pageviews_daily: series([13, 90, 60]),
    sites: [
        {
            id: 'big', name: 'Big Site', short: 'Big', host: 'big.example', url: 'https://big.example/',
            pageviews: 120, pageviews_prev: 100, change_pct: 20, opens_24h: 60, opens_7d: 120, opens_prev_7d: 100, growth_7d_pct: 20,
            daily: series([10, 50, 60]),
        },
        {
            id: 'small', name: 'Small Site', short: 'Small', host: 'small.example', url: 'https://small.example/',
            pageviews: 43, pageviews_prev: 20, change_pct: 115, opens_24h: 0, opens_7d: 43, opens_prev_7d: 20, growth_7d_pct: 115,
            daily: series([3, 40, 0]),
        },
        { id: 'live', name: 'Live Site', short: 'Live', host: 'live.example', url: 'https://live.example/', pageviews: 200, pageviews_prev: 150, change_pct: 33, daily: null },
    ],
    tools: [{
        id: 'tiny', name: 'Tiny tool', host: 'tiny.example', url: 'https://tiny.example/',
        opens_24h: 7, opens_7d: 39, opens_prev_7d: 10, growth_7d_pct: 290, daily: series([2, 30, 7]),
    }],
};
// Every sum the answer holds, as paths into it: [total, ...parts].
const SUMS = [
    ['sites.0.pageviews', 'sites.0.daily.0.n', 'sites.0.daily.1.n', 'sites.0.daily.2.n'],
    ['sites.1.pageviews', 'sites.1.daily.0.n', 'sites.1.daily.1.n', 'sites.1.daily.2.n'],
    ['sites.0.opens_7d', 'sites.0.daily.0.n', 'sites.0.daily.1.n', 'sites.0.daily.2.n'],
    ['sites.1.opens_7d', 'sites.1.daily.0.n', 'sites.1.daily.1.n', 'sites.1.daily.2.n'],
    ['sites.0.opens_24h', 'sites.0.daily.2.n'],
    ['sites.1.opens_24h', 'sites.1.daily.2.n'],
    ['tools.0.opens_7d', 'tools.0.daily.0.n', 'tools.0.daily.1.n', 'tools.0.daily.2.n'],
    ['tools.0.opens_24h', 'tools.0.daily.2.n'],
    ...DAYS.map((_, i) => [`pageviews_daily.${i}.n`, `sites.0.daily.${i}.n`, `sites.1.daily.${i}.n`]),
    ['totals.pageviews', 'sites.0.pageviews', 'sites.1.pageviews', 'sites.2.pageviews'],
    ['totals.pageviews', 'pageviews_daily.0.n', 'pageviews_daily.1.n', 'pageviews_daily.2.n', 'sites.2.pageviews'],
    ['totals.pageviews_prev', 'sites.0.pageviews_prev', 'sites.1.pageviews_prev', 'sites.2.pageviews_prev'],
];
// [change, now, before]: now = before * (1 + change / 100), rounded the way the sources round it.
const CHANGES = [
    ['totals.change_pct', 'totals.pageviews', 'totals.pageviews_prev'],
    ...[0, 1, 2].map((i) => [`sites.${i}.change_pct`, `sites.${i}.pageviews`, `sites.${i}.pageviews_prev`]),
    ...[0, 1].map((i) => [`sites.${i}.growth_7d_pct`, `sites.${i}.opens_7d`, `sites.${i}.opens_prev_7d`]),
    ['tools.0.growth_7d_pct', 'tools.0.opens_7d', 'tools.0.opens_prev_7d'],
];
const at = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/** What a reader can work out from a published answer: every sum and change solved until nothing new comes out. */
function rebuild(answer) {
    const known = new Map();
    for (const path of [...SUMS.flat(), ...CHANGES.flat()]) {
        const v = at(answer, path);
        if (v != null) known.set(path, v);
    }
    for (let changed = true; changed;) {
        changed = false;
        for (const [total, ...parts] of SUMS) {
            const unknown = [total, ...parts].filter((p) => !known.has(p));
            if (unknown.length !== 1) continue;
            const partsSum = parts.filter((p) => known.has(p)).reduce((a, p) => a + known.get(p), 0);
            known.set(unknown[0], unknown[0] === total ? partsSum : known.get(total) - partsSum);
            changed = true;
        }
        for (const [pct, now, before] of CHANGES) {
            if (!known.has(pct)) continue;
            if (known.has(now) && !known.has(before) && known.get(pct) !== -100) {
                known.set(before, Math.round(known.get(now) / (1 + known.get(pct) / 100))); changed = true;
            } else if (!known.has(now) && known.has(before)) {
                known.set(now, Math.round(known.get(before) * (1 + known.get(pct) / 100))); changed = true;
            }
        }
    }
    return known;
}

(async () => {
    await check('publishCount: zero and five-and-up stay, one to four hide', () => {
        assert.strictEqual(MIN_PUBLISHED, 5);
        assert.strictEqual(publishCount(0), 0);
        assert.strictEqual(publishCount(1), null);
        assert.strictEqual(publishCount(4), null);
        assert.strictEqual(publishCount(5), 5);
        assert.strictEqual(publishCount(40), 40);
        assert.strictEqual(publishCount(null), null);
        const hidden = hideSmallCounts(STATS);
        assert.strictEqual(hidden.totals.pageviews, null);
        assert.strictEqual(hidden.totals.pageviews_prev, null);
        assert.strictEqual(hidden.totals.change_pct, null);
        assert.strictEqual(hidden.sites[0].pageviews, null);
        assert.strictEqual(hidden.sites[0].daily[0].n, null);
        assert.strictEqual(hidden.sites[1].pageviews, 40);
        assert.strictEqual(hidden.tools[0].opens_7d, null);
        assert.strictEqual(hidden.tools[0].daily[1].n, 40);
    });

    await check('a total that holds a withheld count is withheld too: the hidden count cannot be rebuilt', () => {
        // The attack works: with only the small cells blanked, 43 - 40 gives the 3 back, and the tool's 39 - 30 - 7 the 2.
        const cellsOnly = JSON.parse(JSON.stringify(CONSISTENT));
        cellsOnly.sites[1].daily[0].n = null;
        cellsOnly.tools[0].daily[0].n = null;
        assert.strictEqual(rebuild(cellsOnly).get('sites.1.daily.0.n'), 3);
        assert.strictEqual(rebuild(cellsOnly).get('tools.0.daily.0.n'), 2);

        const hidden = hideSmallCounts(CONSISTENT);
        const known = rebuild(hidden);
        for (const path of ['sites.1.daily.0.n', 'tools.0.daily.0.n']) {
            assert.strictEqual(at(hidden, path), null, `${path} is withheld`);
            assert.ok(!known.has(path), `${path} cannot be rebuilt from the published numbers (got ${known.get(path)})`);
        }
        // Everything a reader can work out is a published count or a sum of them: no one-to-four number appears.
        for (const [path, v] of known) {
            if (!/pct$/.test(path)) assert.ok(v === 0 || v >= 5, `${path} rebuilds to ${v}`);
        }
        // What holds the small cells is withheld: the site's window, its seven days, the network's day and total.
        assert.strictEqual(hidden.sites[1].pageviews, null);
        assert.strictEqual(hidden.sites[1].opens_7d, null);
        assert.strictEqual(hidden.sites[1].change_pct, null);
        assert.strictEqual(hidden.sites[1].growth_7d_pct, null);
        assert.deepStrictEqual(hidden.pageviews_daily.map((p) => p.n), [null, 90, 60]);
        assert.strictEqual(hidden.totals.pageviews, null);
        assert.strictEqual(hidden.totals.change_pct, null);
        assert.strictEqual(hidden.tools[0].opens_7d, null);
        assert.strictEqual(hidden.tools[0].growth_7d_pct, null);
        // What does not hold one stays: today's zero, the week before, the other sites, the network's other days.
        assert.strictEqual(hidden.sites[1].opens_24h, 0);
        assert.strictEqual(hidden.sites[1].opens_prev_7d, 20);
        assert.strictEqual(hidden.sites[1].pageviews_prev, 20);
        assert.strictEqual(hidden.totals.pageviews_prev, 270);
        assert.deepStrictEqual(hidden.sites[0], CONSISTENT.sites[0]);
        assert.deepStrictEqual(hidden.sites[2], CONSISTENT.sites[2]);
        assert.strictEqual(hidden.tools[0].opens_24h, 7);
        assert.strictEqual(hidden.tools[0].opens_prev_7d, 10);
        // Running the rule again changes nothing.
        assert.deepStrictEqual(hideSmallCounts(hidden), hidden);
    });

    await check('a change beside one missing side is withheld: it would give the other side back', () => {
        const hidden = hideSmallCounts({ totals: { pageviews: 40, change_pct: 900 }, sites: [{ id: 's', pageviews: 40, change_pct: 900 }] });
        assert.strictEqual(hidden.totals.change_pct, null, '40 / (1 + 9) would be the 4 views before');
        assert.strictEqual(hidden.sites[0].change_pct, null);
    });

    await check('a change beside a side the answer leaves out stays unless it gives a small count back', () => {
        const hidden = hideSmallCounts({
            totals: { pageviews: 77408, change_pct: -25 },
            sites: [
                { id: 'big', pageviews: 32000, change_pct: 4 },           // 32000 / 1.04: about 30769 before, not small
                { id: 'three', pageviews: 7, change_pct: 133 },           // 7 / 2.33: the 3 before, rounded to a whole percent
                { id: 'five', pageviews: 10, change_pct: 100 },           // 10 / 2: 5 before, published
                { id: 'gone', pageviews: 0, change_pct: -100 },           // nothing now gives no number before
                { id: 'withheld', pageviews: 40, pageviews_prev: null, change_pct: 33 },
            ],
        });
        assert.strictEqual(hidden.totals.change_pct, -25);
        assert.deepStrictEqual(hidden.sites.map((s) => s.change_pct), [4, null, 100, -100, null]);
        assert.deepStrictEqual(hideSmallCounts(hidden), hidden);
    });

    const c = await boot({ data: { stats: CONSISTENT } });
    try {
        await check('the stats JSON, the downloads and the page with consistent totals give no hidden count back', async () => {
            const r = await c.get('/api/v1/stats?days=7');
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            const known = rebuild(body);
            assert.ok(!known.has('sites.1.daily.0.n'), 'the small site day cannot be rebuilt from the JSON');
            assert.ok(!known.has('tools.0.daily.0.n'), 'the small tool day cannot be rebuilt from the JSON');
            assert.strictEqual(body.totals.pageviews, null);
            assert.strictEqual(body.sites.find((s) => s.id === 'small').pageviews, null);
            assert.ok(!r.text.includes('363') && !r.text.includes('"pageviews":43'), 'neither total that holds the 3 is published');

            const j = await c.get('/datasets/network-daily.json?days=7');
            assert.strictEqual(j.status, 200, j.text);
            assert.deepStrictEqual(JSON.parse(j.text).rows.map((x) => [x.date, x.page_views]), [['2026-10-27', 90], ['2026-10-28', 60]]);
            const csv = await c.get('/datasets/network-daily.csv?days=7');
            assert.ok(!csv.text.includes('2026-10-26') && !csv.text.includes(',13,'), 'the network day holding the 3 is not exported');

            const page = await c.get('/stats?days=7');
            assert.strictEqual(page.status, 200, page.text);
            assert.ok(!page.text.includes('363'), 'the network total is not on the page');
            assert.ok(!page.text.includes('data-l="Page views">43'), 'the small site total is not on the page');
            assert.ok(page.text.includes('data-l="Page views">120'), 'a site without a hidden day keeps its total');
        });
    } finally {
        await c.close();
    }

    const t = await boot({ data: { stats: STATS } });
    try {
        await check('the open stats JSON hides small page-view and tool counts', async () => {
            const r = await t.get('/api/v1/stats?days=7');
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            assert.strictEqual(body.totals.pageviews, null);
            assert.strictEqual(body.totals.pageviews_prev, null);
            assert.strictEqual(body.totals.change_pct, null);
            assert.deepStrictEqual(body.pageviews_daily.map((p) => p.n), [null, 40, 0]);
            const small = body.sites.find((s) => s.id === 'small');
            const big = body.sites.find((s) => s.id === 'big');
            assert.strictEqual(small.pageviews, null);
            assert.deepStrictEqual(small.daily.map((p) => p.n), [null, 40]);
            assert.strictEqual(big.pageviews, 40);
            assert.strictEqual(body.tools[0].opens_24h, null);
            assert.strictEqual(body.tools[0].opens_7d, null);
            assert.strictEqual(body.tools[0].opens_prev_7d, null);
            assert.deepStrictEqual(body.tools[0].daily.map((p) => p.n), [null, 40]);
            assert.ok(!r.text.includes('"pageviews":3'), 'no raw small count in the JSON');
            assert.ok(!r.text.includes('"n":3'), 'no raw small day count in the JSON');
            assert.ok(!r.text.includes('"opens_7d":3'), 'no raw small tool count in the JSON');
        });

        await check('the JSON and CSV downloads hide small page views too', async () => {
            const j = await t.get('/datasets/network-daily.json?days=7');
            assert.strictEqual(j.status, 200, j.text);
            const ds = JSON.parse(j.text);
            assert.deepStrictEqual(ds.rows, [
                { date: '2026-10-27', page_views: 40, new_accounts: 7 },
                { date: '2026-10-28', page_views: 0, new_accounts: null },
            ]);
            assert.ok(!j.text.includes('2026-10-26'), 'the small day is not in the JSON export');
            const c = await t.get('/datasets/network-daily.csv?days=7');
            assert.strictEqual(c.status, 200, c.text);
            assert.strictEqual(c.text, 'date,page_views,new_accounts\r\n2026-10-27,40,7\r\n2026-10-28,0,\r\n');
            const direct = networkDaily(STATS, { days: 7 });
            assert.deepStrictEqual(direct.rows.map((r) => [r.date, r.page_views]), [['2026-10-27', 40], ['2026-10-28', 0]]);
        });

        await check('the public HTML does not show a hidden small site count', async () => {
            const r = await t.get('/stats?days=7');
            assert.strictEqual(r.status, 200, r.text);
            assert.ok(!r.text.includes('data-l="Page views">3'), 'small site page views stay hidden');
            assert.ok(r.text.includes('data-l="Page views">40'), 'the big site count is shown');
            assert.ok(!r.text.includes('4 page views') && !r.text.includes('3 page views'), 'no small total wording');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
