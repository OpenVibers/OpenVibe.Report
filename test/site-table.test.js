'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const views = require('../server/views');

const html = views.stats({
    days: 30,
    stats: { window_days: 30, totals: {}, sites: [
        { id: 'media-hub', name: 'OpenVibe.Video', host: 'openvibe.video', url: 'https://openvibe.video/', icon: 'video',
            pageviews: 100, change_pct: 10, unique_visitors: 30, daily: [
                { day: '2026-12-24', n: 8 }, { day: '2026-12-25', n: 10 }, { day: '2026-12-26', n: 2 },
            ] },
        { id: 'other', name: 'OpenVibe.Other', host: 'openvibe.other', pageviews: 8 },
    ] },
    views: { sites: { rows: [{ site: 'video', engaged: 22, views: 40 }] } },
});
const match = /<script id="rp-site-data" type="application\/json">([^<]+)<\/script>/.exec(html);
assert.ok(match, 'site data is available to the shared table');
const sites = JSON.parse(match[1]);
assert.strictEqual(sites[0].name, 'OpenVibe.Video');
assert.strictEqual(sites[0].people, 30);
assert.strictEqual(sites[0].engaged, 22, 'Media video engagement joins Network media-hub');
assert.strictEqual(sites[0].videoViews, 40, 'Media video views stay separate from Network page views');
assert.ok(html.includes('Video views') && html.includes('Page views'), 'the two counters have distinct table labels');
assert.deepStrictEqual(sites[0].trend, [8, 10], 'the December 26 counting gap is not connected as a fall');
assert.strictEqual(sites[0].gap, true);
assert.strictEqual(sites[0].change, null, 'an incomplete day makes the site comparison unknown');
assert.strictEqual(sites[1].engaged, null, 'missing Media answer stays unknown');
assert.ok(html.includes('stats-sites.js') && html.includes('ov-metrics.js'), 'site table uses the shared metric parts');
assert.ok(html.includes('css/analytics.css'), 'the site table loads its own styles');
assert.ok(fs.statSync(path.join(__dirname, '..', 'public/css/app.css')).size <= 64 * 1024,
    'the shared home stylesheet stays within its size budget');
console.log('site-table: names, source join, and counting gap');
