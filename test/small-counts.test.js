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
