'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
// Shared's own dependency (openvibe-shared/package.json "linkedom"), so it is installed wherever Report's tests run.
const { parseHTML } = require('linkedom');
const { periodOf, networkOf, siteTrafficOf } = require('../server/analytics/overview');
const views = require('../server/views');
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
    await midnightAndCustomRanges();
    await distinctSiteLinks();
    console.log('site-detail: scoped aggregate requests and per-site page; midnight and custom ranges; distinct site links');
})().catch((err) => { console.error(err); process.exitCode = 1; });

// midnight-and-custom-ranges: a fixed period reads the source's window totals only when that window ends on the
// period's last day; an own date range is summed from complete daily points, with its period before when those are too.
async function midnightAndCustomRanges() {
    const midnight = Date.parse('2026-12-27T00:01:00Z');
    const lateCopy = { window_days: 1, generated_at: '2026-12-26T23:59:00Z', totals: { pageviews: 18, pageviews_prev: 12 },
        sites: [{ id: 'media-hub', name: 'OpenVibe.Video', host: 'openvibe.video', icon: 'video',
            pageviews: 18, pageviews_prev: 12, change_pct: 50, unique_visitors: 10, visitors_prev: 8,
            daily: [{ day: '2026-12-26', n: 18 }], visitors_daily: [{ day: '2026-12-26', n: 10 }] }],
        pageviews_daily: [{ day: '2026-12-26', n: 18 }], accounts: { new: 6, prev: 5, daily: [{ day: '2026-12-26', n: 6 }] } };
    const today = periodOf({ period: 'today' }, midnight);
    const stale = networkOf(lateCopy, today);
    assert.deepEqual([stale.sites[0].pageviews, stale.sites[0].unique_visitors, stale.pageviews, stale.visitors, stale.accounts.new],
        [null, null, null, null, null], 'yesterday\'s window read at 23:59 is not today\'s count after midnight');
    const fresh = networkOf({ ...lateCopy, generated_at: '2026-12-27T00:00:30Z' }, today);
    assert.deepEqual([fresh.sites[0].pageviews, fresh.sites[0].unique_visitors, fresh.pageviews, fresh.visitors],
        [18, 10, 18, 10], 'a window that ends today is read as the source sent it');

    const app = await boot({ now: () => midnight, data: { stats: lateCopy } });
    try {
        const page = await app.get('/stats/sites/media-hub?period=today');
        assert.equal(page.status, 200);
        assert.doesNotMatch(page.text, /rp-tile-v">(18|10)</, 'the site page shows no stale window as today');
        assert.match(page.text, /Page views<\/span><b class="rp-tile-v">We do not count this yet/);
        assert.match(page.text, /Site visitor-days<\/span><b class="rp-tile-v">No complete count for this period/);
        const overview = await app.get('/stats?period=today');
        assert.equal(overview.status, 200);
        assert.doesNotMatch(overview.text, /rp-tile-v">(18|10)</, 'the overview shows no stale window as today');
        const rows = JSON.parse(/<script id="rp-site-data" type="application\/json">([^<]+)<\/script>/.exec(overview.text)[1]);
        assert.deepEqual([rows[0].views, rows[0].people], [null, null], 'the site table shows no stale window as today');
    } finally { await app.close(); }

    const noon = Date.parse('2026-12-27T12:00:00Z');
    const days = (values) => values.map(([d, n]) => ({ day: `2026-12-${d}`, n }));
    const year = (site) => ({ window_days: 365, generated_at: new Date(noon).toISOString(), totals: {}, sites: [site],
        pageviews_daily: site.daily, accounts: { daily: days([[21, 1], [22, 1], [23, 2], [24, 2]]) } });
    const own = periodOf({ period: 'custom', from: '2026-12-23', to: '2026-12-24' }, noon);
    const site = { id: 'media-hub', name: 'OpenVibe.Video', host: 'openvibe.video', icon: 'video',
        daily: days([[21, 2], [22, 3], [23, 4], [24, 5]]), visitors_daily: days([[21, 1], [22, 1], [23, 2], [24, 2]]) };
    const complete = networkOf(year(site), own);
    assert.deepEqual([complete.sites[0].pageviews, complete.sites[0].pageviews_prev, complete.sites[0].change_pct],
        [9, 5, 80], 'a complete own range and its complete period before compare');
    assert.deepEqual([complete.pageviews, complete.pageviews_prev, complete.visitors, complete.visitors_prev, complete.accounts.new, complete.accounts.prev],
        [9, 5, 4, 2, 4, 2]);
    const sitePage = views.statsSite({ site: complete.sites[0], range: own, traffic: null, trafficPrevious: null, chartNow: noon,
        sourceAt: new Date(noon).toISOString() });
    assert.match(sitePage, /Page views<\/span><b class="rp-tile-v">9<\/b><span class="rp-tile-s">\+80% vs the period before/);
    const overviewPage = views.stats({ stats: year(site), days: 365, chartNow: noon,
        overview: { range: own, network: complete, traffic: null, trafficPrevious: null } });
    assert.match(overviewPage, /Page views<\/span><b class="rp-tile-v">9<\/b>\s*<span class="rp-tile-s">\+80% vs the period before/);

    const twice = networkOf(year({ ...site, daily: days([[21, 2], [22, 3], [23, 4], [23, 4]]),
        visitors_daily: days([[23, 2], [23, 2]]) }), own);
    assert.deepEqual([twice.sites[0].pageviews, twice.sites[0].unique_visitors, twice.pageviews, twice.visitors],
        [null, null, null, null], 'a day sent twice does not stand in for a missing day');

    const week = periodOf({ period: 'week' }, noon);
    const partly = networkOf({ window_days: 7, generated_at: new Date(noon).toISOString(), totals: {}, sites: [
        { id: 'a', name: 'A', unique_visitors: 40, visitors_prev: 30, visitors_daily: [] },
        { id: 'b', name: 'B', unique_visitors: 20, visitors_daily: [] },
    ] }, week);
    assert.deepEqual([partly.visitors, partly.visitors_prev, partly.visitor_change_pct], [60, null, null],
        'a site counted now but not before leaves the comparison unknown');
}

// distinct-site-links: two sites can share a name; each row links the site it shows, after a search and a sort too.
async function distinctSiteLinks() {
    const html = views.stats({ days: 30, stats: { window_days: 30, totals: {}, sites: [
        { id: 'alpha', name: 'OpenVibe.Twin', host: 'alpha.example', pageviews: 100 },
        { id: 'beta', name: 'OpenVibe.Twin', host: 'beta.example', pageviews: 50 },
        { name: 'OpenVibe.Nameless', host: 'nameless.example', pageviews: 20 },
    ] } });
    const { document, window } = parseHTML(html);
    const fallback = [...document.querySelectorAll('#rp-site-table tbody tr')].map((row) => row.querySelector('.rp-site-link').getAttribute('href'));
    assert.deepEqual(fallback, ['/stats/sites/alpha?period=month&compare=1', '/stats/sites/beta?period=month&compare=1', null],
        'the page without scripts links each site by its own id, and a site without one to no page');
    // linkedom has no HTMLTableRowElement.cells; the browser's own getter is the row's td/th children.
    const row = document.createElement('tr');
    if (!('cells' in row)) Object.defineProperty(Object.getPrototypeOf(row), 'cells', { configurable: true,
        get() { return [...this.children].filter((cell) => cell.localName === 'td' || cell.localName === 'th'); } });
    const context = vm.createContext({ window, document, queueMicrotask, console });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../node_modules/openvibe-shared/ov-metrics.js'), 'utf8'), context);
    window.OVMetrics = context.OVMetrics;
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/stats-sites.js'), 'utf8'), context);
    document.dispatchEvent(new window.Event('DOMContentLoaded'));
    const shown = () => [...document.querySelectorAll('#rp-site-table tbody tr')].map((tr) => {
        const link = tr.querySelector('.rp-site-link');
        return `${tr.querySelectorAll('td')[1].textContent} ${link.localName === 'a' ? link.getAttribute('href').split('?')[0] : 'none'}`;
    });
    assert.deepEqual(shown(), ['100 /stats/sites/alpha', '50 /stats/sites/beta', '20 none'], 'each same-named row links its own site');
    const search = document.getElementById('rp-site-search');
    search.value = 'beta';
    search.dispatchEvent(new window.Event('input'));
    assert.deepEqual(shown(), ['50 /stats/sites/beta'], 'a search for the second site links the second site');
    search.value = '';
    search.dispatchEvent(new window.Event('input'));
    const viewsButton = [...document.querySelectorAll('#rp-site-table th button')].find((b) => b.textContent.startsWith('Page views'));
    viewsButton.dispatchEvent(new window.Event('click'));
    await new Promise((resolve) => queueMicrotask(resolve));
    assert.deepEqual(shown(), ['20 none', '50 /stats/sites/beta', '100 /stats/sites/alpha'], 'a reversed sort keeps each row on its own site');
}
