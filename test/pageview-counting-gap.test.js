'use strict';

const assert = require('node:assert/strict');
const views = require('../server/views');

const stats = {
    generated_at: '2026-12-27T08:00:00Z', window_days: 7,
    totals: { pageviews: 120, pageviews_prev: 170, change_pct: -28 },
    pageviews_daily: [
        { day: '2026-12-25', n: 50 }, { day: '2026-12-26', n: 5 }, { day: '2026-12-27', n: 10 },
    ], sites: [],
};
const html = views.stats({ stats, days: 7, chartNow: Date.parse('2026-12-27T08:00:00Z') });
assert.match(html, /Comparison unknown: counting gap Dec 26/);
assert.doesNotMatch(html, /-28%/, 'a comparison across the counting gap is not a verdict');
assert.match(html, /data-date="2026-12-26" class="rp-chart-gap"/, 'the chart has a visible gap marker');
assert.doesNotMatch(html, /Dec 26: 5[^0-9]/, 'the incomplete count is not drawn as a fall');
assert.equal(stats.pageviews_daily[1].n, 5, 'the measured count is retained in source data');
console.log('pageview-counting-gap: a silent counter day is a gap, not a fall');
