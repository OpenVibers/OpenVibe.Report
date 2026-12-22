'use strict';
// Day by day on the real calendar (plan card 60, DATA-01): Media answers only the days that have a row, so the chart
// must keep a missing day as a blank slot in its UTC window, never close the gap by spacing the surviving days evenly,
// and never draw or describe the missing day as a counted zero. The reader's time zone (Los Angeles here, across the
// November DST change) must not move a day.
//   node test/views-day-calendar.test.js
process.env.TZ = 'America/Los_Angeles';
const assert = require('assert');
const { publicViewsSection } = require('../server/views/creator-views');

const chart = (html) => html.match(/<figure class="rp-vw-days">[\s\S]*?<\/figure>/)?.[0] || '';
const xOf = (fig, day) => Number(fig.match(new RegExp(`<g data-date="${day}">[\\s\\S]*?<rect class="rp-vw-d-all"[^>]* x="([\\d.]+)%"`))?.[1]);
const caption = (fig) => [...fig.match(/<figcaption>([\s\S]*?)<\/figcaption>/)[1].matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1]);
const render = (doc, chartNow) => chart(publicViewsSection({ totals: { views: 60, watched: 6 }, ...doc }, { chartNow, username: 'maker' }));

// A 30-day window with views on three days only: Dec 1, Dec 2 and Dec 20.
const sparse = render({
    from: '2026-11-22', to: '2026-12-21',
    by_day: [{ day: '2026-12-01', views: 10, watched: 1 }, { day: '2026-12-02', views: 20, watched: 2 }, { day: '2026-12-20', views: 30, watched: 3 }],
}, Date.parse('2026-12-22T06:00:00Z'));
assert.ok(sparse, 'the day chart is drawn');
const slot = 100 / 30;
assert.ok(Math.abs(xOf(sparse, '2026-12-01') - (9 + 0.1) * slot) < 0.01, 'Dec 1 sits at its own day of the window');
assert.ok(Math.abs(xOf(sparse, '2026-12-20') - xOf(sparse, '2026-12-02') - 18 * slot) < 0.01, 'the 17 missing days between Dec 2 and Dec 20 stay as a gap');
assert.deepStrictEqual([caption(sparse)[0], caption(sparse).at(-1)], ['2026-11-22', '2026-12-21'], 'the axis names the whole window, not the first and last counted day');
assert.doesNotMatch(sparse, /data-date="2026-12-10"/, 'a missing day gets no bar, so it is not drawn as a zero');
assert.match(sparse, /<p class="rp-pace-note rp-vw-gaps">Blank: 27 days with no count from Media\.<\/p>/);
assert.match(sparse, /aria-label="[^"]*2026-12-20: 30 views, 3 watched\. Blank: 27 days with no count from Media\."/, 'screen readers hear the gaps too');
assert.doesNotMatch(sparse, /2026-12-10: 0/, 'a missing day is never described as zero');

// A day reported after the window's end (Media's clock a little ahead) widens the calendar instead of being dropped.
const late = render({
    from: '2026-12-15', to: '2026-12-16',
    by_day: [{ day: '2026-12-15', views: 1, watched: 0 }, { day: '2026-12-17', views: 2, watched: 1 }],
}, Date.parse('2026-12-18T00:00:00Z'));
assert.deepStrictEqual([caption(late)[0], caption(late).at(-1)], ['2026-12-15', '2026-12-17']);
assert.match(late, /Blank: 1 day with no count from Media\./);

// Across the US DST change the window is 14 UTC days, each its own slot, whatever the reader's zone.
const dense = Array.from({ length: 14 }, (_, i) => ({ day: new Date(Date.UTC(2026, 9, 25 + i)).toISOString().slice(0, 10), views: i + 1, watched: 0 }));
const full = render({ from: '2026-10-25', to: '2026-11-07', by_day: dense }, Date.parse('2026-11-09T00:00:00Z'));
assert.strictEqual((full.match(/<g data-date=/g) || []).length, 14);
assert.ok(Math.abs(xOf(full, '2026-11-07') - (13 + 0.1) * (100 / 14)) < 0.01, 'the last day is the 14th slot');
assert.doesNotMatch(full, /Blank:/, 'a full window has no blank note');

// Undated rows cannot be placed: they keep their order and no gap is claimed.
const undated = render({ from: '2026-12-15', to: '2026-12-21', by_day: [{ day: 'first', views: 1 }, { day: 'second', views: 2 }] }, Date.parse('2026-12-22T00:00:00Z'));
assert.deepStrictEqual([caption(undated)[0], caption(undated).at(-1)], ['first', 'second']);
assert.doesNotMatch(undated, /Blank:/);

console.log('views day calendar: gaps kept on the UTC calendar, blank never zero, DST-proof, undated untouched');
