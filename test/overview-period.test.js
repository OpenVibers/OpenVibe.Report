'use strict';

const assert = require('node:assert/strict');
const { periodOf, networkOf, trafficOf } = require('../server/analytics/overview');
const views = require('../server/views');
const { boot } = require('./helpers/boot');

const now = Date.parse('2026-12-27T12:00:00Z');
assert.deepEqual(['today', 'week', 'month', 'quarter', 'year'].map((period) => periodOf({ period }, now).days),
    [1, 7, 28, 90, 365]);
const week = periodOf({ period: 'week' }, now);
assert.deepEqual([week.from, week.to, week.previous.from, week.previous.to],
    ['2026-12-21', '2026-12-27', '2026-12-14', '2026-12-20']);
assert.equal(periodOf({ period: 'week', compare: '0' }, now).compare, false);
const own = periodOf({ period: 'custom', from: '2026-12-23', to: '2026-12-25' }, now);
assert.equal(own.days, 3);
assert.deepEqual(own.previous, { from: '2026-12-20', to: '2026-12-22' });
assert.throws(() => periodOf({ period: 'custom', from: '2026-12-25', to: '2026-12-23' }, now), RangeError);

const source = {
    generated_at: '2026-12-27T12:00:00Z', window_days: 7,
    totals: { pageviews: 120, pageviews_prev: 170 },
    sites: [{ id: 'video', name: 'OpenVibe.Video', host: 'openvibe.video',
        pageviews: 120, pageviews_prev: 170, change_pct: -29, unique_visitors: 40, visitors_prev: 30,
        visitors_daily: [{ day: '2026-12-21', n: 5 }, { day: '2026-12-26', n: 6 }, { day: '2026-12-27', n: 7 }],
        daily: [{ day: '2026-12-21', n: 8 }, { day: '2026-12-26', n: 2 }, { day: '2026-12-27', n: 9 }] }],
    pageviews_daily: [{ day: '2026-12-21', n: 8 }, { day: '2026-12-26', n: 2 }, { day: '2026-12-27', n: 9 }],
    accounts: { new: 4, prev: 2, daily: [{ day: '2026-12-27', n: 4 }] },
};
const net = networkOf(source, week);
assert.equal(net.visitors, 40, 'the source supplies daily distinct site visitor totals');
assert.equal(net.visitors_prev, 30);
assert.equal(net.pageviews_prev, null, 'a comparison spanning the counter gap is unavailable');
assert.equal(net.sites[0].change_pct, null, 'the site table also suppresses the comparison');
assert.equal(net.pageviews_daily[1].n, null, 'the incomplete counter day is a gap in the chart');
assert.equal(net.visitors_daily[1].n, null, 'an unobserved visitor day stays a gap');
assert.equal(source.pageviews_daily[1].n, 2, 'the measured source row is not changed');
const html = views.stats({ stats: source, days: 7, chartNow: now,
    overview: { range: week, network: net, traffic: null, trafficPrevious: null } });
assert.match(html, /period=week&amp;compare=1/);
assert.match(html, /Site visitor-days/);
assert.match(html, /Counting gap on Dec 26; comparison unavailable/);
assert.doesNotMatch(html, /-29%/);
assert.match(html, /href="#visitor-chart"/);
assert.match(html, /We do not count this yet/);

// custom-complete-and-duplicate: a custom range sums its own days and compares with the same number of days before it.
{
    const dense = [{ day: '2026-12-21', n: 2 }, { day: '2026-12-22', n: 3 }, { day: '2026-12-23', n: 4 }, { day: '2026-12-24', n: 5 }];
    const range = periodOf({ period: 'custom', from: '2026-12-23', to: '2026-12-24' }, now);
    const site = (daily) => ({ id: 'video', name: 'OpenVibe.Video', host: 'openvibe.video', pageviews: 99, pageviews_prev: 1,
        change_pct: 7, unique_visitors: 99, visitors_prev: 1, daily, visitors_daily: daily });
    const full = networkOf({ generated_at: '2026-12-27T12:00:00Z', window_days: 365, sites: [site(dense)], pageviews_daily: dense,
        accounts: { new: 99, prev: 1, daily: dense } }, range);
    assert.deepEqual([full.sites[0].pageviews, full.sites[0].pageviews_prev, full.sites[0].change_pct], [9, 5, 80],
        'custom-complete: the site counts its own days and the two days before them');
    assert.deepEqual([full.pageviews, full.pageviews_prev], [9, 5], 'custom-complete: the page view totals');
    assert.deepEqual([full.visitors, full.visitors_prev], [9, 5], 'custom-complete: the visitor-day totals');
    assert.deepEqual([full.accounts.new, full.accounts.prev], [9, 5], 'custom-complete: the new accounts');
    const page = views.stats({ stats: { generated_at: '2026-12-27T12:00:00Z', window_days: 365 }, days: 365, chartNow: now,
        overview: { range, network: full, traffic: null, trafficPrevious: null } });
    assert.match(page, /\+80% vs the period before/, 'custom-complete: the tile compares');
    const twice = [{ day: '2026-12-21', n: 2 }, { day: '2026-12-22', n: 3 }, { day: '2026-12-23', n: 4 }, { day: '2026-12-23', n: 4 }];
    const dup = networkOf({ generated_at: '2026-12-27T12:00:00Z', window_days: 365, sites: [site(twice)], pageviews_daily: twice,
        accounts: { daily: twice } }, range);
    assert.equal(dup.sites[0].pageviews, null, 'custom-duplicate: a day twice and a day missing is unknown, not 8');
    assert.equal(dup.sites[0].unique_visitors, null, 'custom-duplicate: visitors too');
    assert.equal(dup.sites[0].change_pct, null);
    assert.equal(dup.pageviews, null);
    assert.equal(dup.accounts.new, null, 'custom-duplicate: accounts too');
}

// compare-off-site-table: with the comparison off, the site table has no Change column, also in its script data.
{
    const later = Date.parse('2027-02-10T12:00:00Z');
    const stats = { generated_at: '2027-02-10T12:00:00Z', window_days: 7, totals: { pageviews: 30, pageviews_prev: 20 },
        sites: [{ id: 'video', name: 'OpenVibe.Video', host: 'openvibe.video', pageviews: 30, pageviews_prev: 20, change_pct: 50,
            daily: [{ day: '2027-02-08', n: 1 }, { day: '2027-02-09', n: 2 }] }] };
    const render = (query) => {
        const range = periodOf(query, later);
        return views.stats({ stats, days: 7, chartNow: later,
            overview: { range, network: networkOf(stats, range), traffic: null, trafficPrevious: null } });
    };
    const off = render({ period: 'week', compare: '0' });
    assert.match(off, /id="rp-sites-h"/, 'compare-off: the site table is there');
    assert.doesNotMatch(off, /<th scope="col">Change<\/th>/, 'compare-off: no Change header');
    assert.doesNotMatch(off, /\+50%/, 'compare-off: no change cell');
    assert.doesNotMatch(off, /"change":50/, 'compare-off: the script data has no change either');
    const on = render({ period: 'week' });
    assert.match(on, /<th scope="col">Change<\/th>/, 'compare-on control: the Change column stays');
    assert.match(on, /\+50%/);
    assert.match(on, /"change":50/);
}

// midnight-stale-source: a copy Network made on Dec 26 is not the 7 days to Dec 27.
{
    const range = periodOf({ period: 'week' }, Date.parse('2026-12-27T00:01:00Z'));
    const stale = { generated_at: '2026-12-26T23:59:00Z', window_days: 7, totals: { pageviews: 10, pageviews_prev: 18 },
        sites: [{ id: 'video', name: 'OpenVibe.Video', host: 'openvibe.video', pageviews: 10, pageviews_prev: 18, change_pct: -44,
            unique_visitors: 4, visitors_prev: 3 }], accounts: { new: 2, prev: 1, daily: [] } };
    const old = networkOf(stale, range);
    assert.deepEqual([old.pageviews, old.pageviews_prev], [null, null], 'midnight-stale: totals of another window are unknown');
    assert.deepEqual([old.sites[0].pageviews, old.sites[0].pageviews_prev, old.sites[0].change_pct, old.sites[0].unique_visitors],
        [null, null, null, null], 'midnight-stale: the site rows too');
    assert.deepEqual([old.visitors, old.visitors_prev, old.accounts.new, old.accounts.prev], [null, null, null, null]);
    const fresh = networkOf({ ...stale, generated_at: '2026-12-27T00:00:30Z' }, range);
    assert.deepEqual([fresh.pageviews, fresh.sites[0].pageviews], [10, 10], 'midnight-stale control: a copy of the same day counts');
}

(async () => {
    const queries = [];
    const store = { db: { prepare(sql) { queries.push(sql); return { async all() {
        if (sql.includes('GROUP BY day, who, kind')) return [
            { day: '2026-12-27', who: 'person', kind: 'page', requests: 8, errors: 0, ms: 80 },
            { day: '2026-12-27', who: 'person', kind: 'api', requests: 9, errors: 1, ms: 90 },
            { day: '2026-12-27', who: 'search', kind: 'page', requests: 4, errors: 1, ms: 40 },
        ];
        if (sql.includes('report_traffic_sources')) return [{ source: 'Search', requests: 5 }];
        if (sql.includes('GROUP BY host, path')) return [{ host: 'openvibe.video', path: '/watch', requests: 7 }];
        return [{ host: 'openvibe.video', requests: 21, errors: 2, ms: 210 }];
    } }; } } };
    const traffic = await trafficOf(store, periodOf({ period: 'today' }, now));
    assert.equal(traffic.people_requests, 8, 'people page requests exclude API requests');
    assert.equal(traffic.bot_requests, 4, 'bots stay separate');
    assert.deepEqual(traffic.people_daily, [{ day: '2026-12-27', n: 8 }]);
    assert.equal(traffic.errors_daily[0].n, 2, 'health includes every request kind');
    assert.equal(queries.length, 4);
    const app = await boot({ now: () => now, data: { stats: { ...source, window_days: 28 } } });
    try {
        const current = await app.get('/stats?period=month&compare=0');
        assert.equal(current.status, 200);
        assert.match(current.text, /What happened on OpenVibe/);
        assert.match(current.text, /28 days/);
        assert.ok(app.fetchImpl.calls.some((url) => url.endsWith('/api/v1/stats?days=28')));
        const old = await app.get('/stats?days=30');
        assert.equal(old.status, 200);
        assert.match(old.text, /Every OpenVibe site's numbers/);
        assert.ok(app.fetchImpl.calls.some((url) => url.endsWith('/api/v1/stats?days=30')),
            'an existing 30-day link keeps the same source window');
        const bad = await app.get('/stats?period=custom&from=2026-12-29&to=2026-12-30');
        assert.equal(bad.status, 400);
        // midnight-stale-source over HTTP: the cached copy was read on Dec 26, the page asks for the week to Dec 27.
        const tiles = (text) => (text.match(/<b class="rp-tile-v">[^<]*<\/b>/g) || []).map((b) => b.replace(/<[^>]+>/g, ''));
        const at = Date.parse('2026-12-27T00:01:00Z');
        const late = await boot({ now: () => at, data: { stats: { ...source, generated_at: '2026-12-26T23:59:00Z',
            totals: { pageviews: 10, pageviews_prev: 18 } } } });
        const sameDay = await boot({ now: () => at, data: { stats: { ...source, generated_at: '2026-12-27T00:00:30Z',
            totals: { pageviews: 10, pageviews_prev: 18 } } } });
        try {
            const page = await late.get('/stats?period=week');
            assert.equal(page.status, 200);
            assert.ok(tiles(page.text).length >= 5 && tiles(page.text).every((v) => v === 'We do not count this yet'),
                `midnight-stale over HTTP: the misdated totals are unknown (${tiles(page.text).join(', ')})`);
            const control = tiles((await sameDay.get('/stats?period=week')).text);
            assert.ok(control.includes('40'), `midnight-stale control over HTTP: the same day's copy counts (${control.join(', ')})`);
        } finally { await late.close(); await sameDay.close(); }
        assert.equal(bad.status, 400);
    } finally { await app.close(); }
    console.log('overview-period: ranges, gap, request kinds, and chart links');
})().catch((err) => { console.error(err); process.exitCode = 1; });
