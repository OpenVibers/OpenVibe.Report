'use strict';

const assert = require('node:assert/strict');
const views = require('../server/views');

const TREND = /[▲▼•] 28%|[-+]28%/;
const site = { name: 'OpenVibe.Live', short: 'Live', host: 'openvibe.live', url: 'https://openvibe.live', pageviews: 60, pageviews_prev: 83, change_pct: -28 };
const answer = (generatedAt, daily) => ({
    generated_at: generatedAt, window_days: 7,
    totals: { pageviews: 120, pageviews_prev: 170, change_pct: -28 },
    pageviews_daily: daily, sites: [site],
});
const render = (d) => views.stats({ stats: d, days: 7, chartNow: Date.parse(d.generated_at) });

// Dec 26 in the current window: the chart has a gap, no trend on the tile or any site.
const current = answer('2026-12-27T08:00:00Z', [{ day: '2026-12-25', n: 50 }, { day: '2026-12-26', n: 5 }, { day: '2026-12-27', n: 10 }]);
let html = render(current);
assert.match(html, /Comparison unknown: counting gap Dec 26/);
assert.doesNotMatch(html, TREND, 'a comparison across the counting gap is not a verdict, on the tile or a site');
assert.match(html, /data-date="2026-12-26" class="rp-chart-gap"/, 'the chart has a visible gap marker');
assert.doesNotMatch(html, /Dec 26: 5[^0-9]/, 'the incomplete count is not drawn as a fall');
assert.match(html, /data-l="Page views">60 </, 'the site keeps its raw count');
assert.equal(current.pageviews_daily[1].n, 5, 'the measured count is retained in source data');

// Jan 1-7: Dec 26 is only in the preceding window; its daily points do not show it, the comparison still holds it.
const preceding = answer('2027-01-07T08:00:00Z', ['01', '02', '03', '04', '05', '06', '07'].map((x) => ({ day: `2027-01-${x}`, n: 17 })));
html = render(preceding);
assert.match(html, /Comparison unknown: counting gap Dec 26/, 'the network tile names the gap of the preceding window');
assert.doesNotMatch(html, TREND, 'no tile or site trend across a preceding window that holds the gap');
assert.match(html, /data-l="Page views">60 </, 'the site keeps its raw count');
assert.match(views.home({ stats: preceding, chartNow: Date.parse(preceding.generated_at) }), /Comparison unknown: counting gap Dec 26/);
assert.doesNotMatch(views.home({ stats: preceding, chartNow: Date.parse(preceding.generated_at) }), TREND, 'the home tile withholds the trend too');
const state = views.state({ stats: preceding });
assert.match(state, /Comparison unknown: counting gap Dec 26/);
assert.doesNotMatch(state, TREND, 'the weekly state withholds the trend too');
const home = views.home({ stats: current, chartNow: Date.parse(current.generated_at) });
assert.doesNotMatch(home, TREND);
assert.doesNotMatch(home, /Dec 26: 5[^0-9]/, 'the home spark does not draw the silent day as a fall');

// Once both windows are past the gap, the trend is shown again.
const later = answer('2027-01-20T08:00:00Z', ['14', '15', '16', '17', '18', '19', '20'].map((x) => ({ day: `2027-01-${x}`, n: 17 })));
html = render(later);
assert.doesNotMatch(html, /counting gap/);
assert.equal((html.match(/▼ 28%/g) || []).length, 2, 'tile and site trends are back');
assert.match(views.state({ stats: later }), /-28% vs the period before/);
console.log('pageview-counting-gap: a silent counter day is a gap, not a fall, in either window');
