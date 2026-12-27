'use strict';

const assert = require('node:assert/strict');
const { periodOf, siteTrafficOf } = require('../server/analytics/overview');
const { boot } = require('./helpers/boot');

const now = Date.parse('2026-12-27T12:00:00Z');
const range = periodOf({ period: 'today' }, now);
const calls = [];
const store = { db: { prepare(sql) { return { async all(...args) {
    calls.push({ sql, args });
    if (sql.includes('GROUP BY day, who, kind')) return [
        { day: '2026-12-27', who: 'person', kind: 'page', requests: 8, errors: 0, ms: 80 },
        { day: '2026-12-27', who: 'search', kind: 'page', requests: 3, errors: 1, ms: 60 },
        { day: '2026-12-27', who: 'own', kind: 'api', requests: 2, errors: 0, ms: 20 },
    ];
    if (sql.includes('report_traffic_sources')) return [{ source: 'Search', requests: 5 }];
    if (sql.includes('GROUP BY path')) return [{ path: '/watch/*', requests: 7 }];
    if (sql.includes('report_traffic_countries')) return [
        { country: 'US', people: true, requests: 6 }, { country: 'US', people: false, requests: 3 },
    ];
    return [{ device: 'mobile', requests: 4 }, { device: 'desktop', requests: 4 }];
} }; } } };

(async () => {
    const data = await siteTrafficOf(store, range, 'openvibe.video');
    assert.equal(data.people_requests, 8);
    assert.equal(data.bot_requests, 3, 'own service calls are not visitors or bots');
    assert.equal(data.avg_ms, 12, 'response time includes all request classes');
    assert.deepEqual(data.countries, [{ country: 'US', requests: 6 }], 'country table keeps bots apart');
    assert.equal(data.pages[0].path, '/watch/*');
    assert.equal(calls.length, 5);
    assert.ok(calls.every((call) => call.args[2] === 'openvibe.video'), 'all aggregates are scoped to the selected host');

    const days = Array.from({ length: 28 }, (_, i) => ({ day: new Date(now - (27 - i) * 86400000).toISOString().slice(0, 10), n: 4 }));
    const stats = { window_days: 28, generated_at: new Date(now).toISOString(), totals: { pageviews: 112 },
        sites: [{ id: 'media-hub', name: 'OpenVibe.Video', host: 'openvibe.video', url: 'https://openvibe.video/', icon: 'video',
            pageviews: 112, pageviews_prev: 88, change_pct: 27, unique_visitors: 56, visitors_prev: 42,
            daily: days, visitors_daily: days.map((point) => ({ day: point.day, n: 2 })) }],
        pageviews_daily: days, accounts: { new: 1, prev: 1, daily: [] } };
    const app = await boot({ now: () => now, data: { stats } });
    try {
        const page = await app.get('/stats/sites/media-hub?period=month&compare=1');
        assert.equal(page.status, 200);
        assert.match(page.text, /OpenVibe.Video analytics/);
        assert.match(page.text, /Site visitor-days/);
        assert.match(page.text, /Where they came from/);
        assert.match(page.text, /page-to-page journeys, sign-ups begun here, or time on this site/);
        assert.match(page.text, /site-views-chart/);
        assert.match(page.text, /December 26 has a page-counter gap/);
        assert.equal((await app.get('/stats/sites/unknown?period=month')).status, 404);
        const overview = await app.get('/stats?period=month');
        assert.match(overview.text, /href="\/stats\/sites\/media-hub\?period=month&amp;compare=1"/);
    } finally { await app.close(); }
    console.log('site-detail: scoped aggregate requests and per-site page');
})().catch((err) => { console.error(err); process.exitCode = 1; });
