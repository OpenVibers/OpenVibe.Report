'use strict';

const assert = require('node:assert/strict');
const { createNowWindow } = require('../server/traffic/now');
const { csv } = require('../server/analytics/export');
const { boot } = require('./helpers/boot');

(async () => {
    let now = Date.parse('2026-12-27T12:00:00Z');
    const recent = createNowWindow({ now: () => now });
    recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'search' });
    assert.deepEqual(recent.activity().pages, [], 'small page groups stay private');
    for (let i = 0; i < 3; i += 1) recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    assert.deepEqual(recent.activity().pages, [{ host: 'openvibe.video', path: '/watch/*', requests: 5 }]);
    assert.equal(recent.activity().people_here_now, null, 'request counts never claim current presence');
    now += 11 * 60 * 1000;
    assert.deepEqual(recent.activity().pages, [], 'expired requests leave the moving window');
    assert.equal(csv([{ path: '/a,"b', requests: null }], ['path', 'requests']), 'path,requests\n"/a,""b",\n');

    const today = Date.parse('2026-12-27T12:00:00Z');
    const daily = Array.from({ length: 28 }, (_, i) => ({ day: new Date(today - (27 - i) * 86400000).toISOString().slice(0, 10), n: 100 }));
    const stats = { window_days: 28, generated_at: new Date(today).toISOString(),
        totals: { pageviews: 2800, pageviews_prev: 2600 }, pageviews_daily: daily,
        accounts: { new: 80, prev: 60, daily: daily.map((p) => ({ day: p.day, n: 3 })) },
        sites: [{ id: 'media-hub', name: 'OpenVibe.Video', host: 'openvibe.video', pageviews: 2800,
            pageviews_prev: 2600, change_pct: 8, unique_visitors: 1400, visitors_prev: 1300,
            daily, visitors_daily: daily.map((p) => ({ day: p.day, n: 50 })) }] };
    const app = await boot({ now: () => today, data: { stats } });
    try {
        const overview = await app.get('/api/v1/analytics/overview?period=month');
        assert.equal(overview.status, 200);
        assert.equal(overview.json().metrics.visitor_days, 1400);
        assert.deepEqual(overview.json().tables.media_items, [], 'the visible item table has an export even when Media has no rows');
        assert.equal(overview.json().tables.page_views.find((p) => p.day === '2026-12-26').n, null,
            'the API chart retains the same Dec 26 gap as the page');
        const site = await app.get('/api/v1/analytics/sites/media-hub?period=month');
        assert.equal(site.status, 200);
        assert.equal(site.json().site.name, 'OpenVibe.Video');
        const rows = await app.get('/api/v1/analytics/overview?period=month&table=sites&format=csv');
        assert.equal(rows.status, 200);
        assert.match(rows.text, /^id,name,visitor_days,page_views,video_views,change_pct,engaged\n/);
        assert.match(rows.text, /"OpenVibe.Video","1400","2800"/);
        assert.equal((await app.get('/api/v1/analytics/overview?table=absent&format=csv')).status, 400);
        assert.equal((await app.get('/api/v1/analytics/sites/absent')).status, 404);
        const live = await app.get('/stats/live');
        assert.equal(live.status, 200);
        assert.match(live.text, /A request is not a person/);
        assert.equal((await app.get('/api/v1/analytics/live?format=csv')).status, 200);
        const bots = await app.get('/api/v1/analytics/live?table=bots&format=csv');
        assert.equal(bots.status, 200);
        assert.match(bots.text, /^host,who,requests\n/);
        assert.equal((await app.get('/api/v1/analytics/live?table=unknown')).status, 400);
    } finally { await app.close(); }
    console.log('analytics-live-export: bounded aggregate activity and matching JSON/CSV');
})().catch((err) => { console.error(err); process.exitCode = 1; });
