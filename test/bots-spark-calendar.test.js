'use strict';
// Bots by day on the window calendar (plan card 60, DATA-01): Media answers only the days that have a row, so the item
// page's Bots sparkline must place each day on the UTC calendar of Media's window, break the line at a missing day,
// name the whole window on its axis and say how many days are blank, never closing the gap by even spacing or drawing
// a missing day as zero. The reader's time zone (Los Angeles here, across the November DST change) must not move a day.
//   node test/bots-spark-calendar.test.js
process.env.TZ = 'America/Los_Angeles';
const assert = require('assert');
const { viewsItemPage } = require('../server/views/creator-views');

const W = 240;
const figure = (html) => html.match(/<figure class="rp-vw-botspark">[\s\S]*?<\/figure>/)?.[0] || '';
const render = (doc, chartNow) => figure(viewsItemPage({
    chartNow, user: { subject_id: 'usr_1' },
    doc: { totals: { views: 60, watched: 6, bot_views: 30 }, service: 'live', kind: 'clip', id: '12', creator: 'usr_1', bots: [{ agent: 'Googlebot', views: 30 }], ...doc },
}));
const lines = (fig) => [...fig.matchAll(/<path class="rp-spark-line" d="([^"]*)"/g)]
    .map((m) => [...m[1].matchAll(/[ML]([\d.]+) [\d.]+/g)].map((p) => Number(p[1])));
const dots = (fig) => [...fig.matchAll(/<circle class="rp-spark-dot" cx="([\d.]+)"/g)].map((m) => Number(m[1]));
const axis = (fig) => [...fig.match(/<div class="rp-vw-botspark-days"[^>]*>([\s\S]*?)<\/div>/)[1].matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1]);
const near = (a, b) => Math.abs(a - b) < 0.11;
const dayAt = (t) => new Date(t).toISOString().slice(0, 10);
const DAY = 86400000;

// A 30-day window with crawler looks on Dec 1, Dec 2 and Dec 20 only.
const sparse = render({
    from: '2026-11-22', to: '2026-12-21',
    by_day: [{ day: '2026-12-01', bot_views: 4 }, { day: '2026-12-02', bot_views: 6 }, { day: '2026-12-20', bot_views: 8 }],
}, Date.parse('2026-12-22T06:00:00Z'));
assert.ok(sparse, 'the sparkline is drawn');
assert.deepStrictEqual(lines(sparse).length, 1, 'Dec 1 to Dec 2 is one line; the 17 missing days end it');
assert.ok(near(lines(sparse)[0][0], (9 / 29) * W) && near(lines(sparse)[0][1], (10 / 29) * W), 'Dec 1 and Dec 2 sit on their own days of the window');
assert.deepStrictEqual(dots(sparse).length, 1, 'Dec 20 stands alone after the gap');
assert.ok(near(dots(sparse)[0], (28 / 29) * W), 'Dec 20 sits on its own day, not evenly spaced after Dec 2');
assert.deepStrictEqual(axis(sparse), ['2026-11-22', '2026-12-21'], 'the axis names the whole window, not the first and last answered day');
assert.match(sparse, /<p class="rp-pace-note rp-vw-gaps">Blank: 27 days with no count from Media\.<\/p>/);
assert.match(sparse, /aria-label="Bots by day: 2026-12-01: 4 looks, 2026-12-02: 6 looks, 2026-12-20: 8 looks\. Blank: 27 days with no count from Media\."/, 'screen readers hear the gaps too');
assert.doesNotMatch(sparse, /2026-12-10: 0/, 'a missing day is never described as zero');

// Out of order and a day past the window's end (Media's clock a little ahead): sorted, and the calendar widens.
const late = render({
    from: '2026-12-15', to: '2026-12-16',
    by_day: [{ day: '2026-12-17', bot_views: 2 }, { day: '2026-12-15', bot_views: 1 }],
}, Date.parse('2026-12-18T00:00:00Z'));
assert.deepStrictEqual(axis(late), ['2026-12-15', '2026-12-17']);
assert.deepStrictEqual(dots(late).map(Math.round), [2, 238], 'two days with a blank between are two dots at the ends');
assert.match(late, /Blank: 1 day with no count from Media\./);

// A full window across the US DST change: 14 UTC days, one unbroken line, evenly spaced because the days are.
const dense = Array.from({ length: 14 }, (_, i) => ({ day: dayAt(Date.UTC(2026, 9, 25) + i * DAY), bot_views: i }));
const full = render({ from: '2026-10-25', to: '2026-11-07', by_day: dense }, Date.parse('2026-11-09T00:00:00Z'));
assert.strictEqual(lines(full).length, 1);
assert.strictEqual(lines(full)[0].length, 14);
lines(full)[0].forEach((x, i) => assert.ok(near(x, (i / 13) * W), `day ${i} in its slot`));
assert.doesNotMatch(full, /Blank:/, 'a full window has no blank note');
assert.match(full, /2026-11-01: 7 looks/, 'the DST Sunday is its own UTC day');

// Today at pace after a missing yesterday: the dashed mark sits in the last slot and is not joined across the gap;
// the reported zero on Dec 18 is a drawn point (a count), not a blank.
const pace = render({
    from: '2026-12-15', to: '2026-12-21',
    by_day: [{ day: '2026-12-15', bot_views: 3 }, { day: '2026-12-16', bot_views: 0 }, { day: '2026-12-18', bot_views: 2 }, { day: '2026-12-21', bot_views: 5 }],
}, Date.parse('2026-12-21T12:00:00Z'));
assert.strictEqual(lines(pace).length, 1, 'Dec 15-16 is a line; no dashed connector reaches today across Dec 19-20');
assert.match(pace, /<g class="rp-spark-pace" data-date="2026-12-21"><title>2026-12-21: 5 looks so far; on pace for 10<\/title><circle cx="237\.0"/);
assert.ok(near(dots(pace)[0], (3 / 6) * W), 'Dec 18 sits mid-window');
assert.match(pace, /2026-12-16: 0 looks/, 'a reported zero is read as zero');
assert.match(pace, /Blank: 3 days with no count from Media\./, 'Dec 17, 19 and 20; not the zero day, not today');
assert.match(pace, /no count from Media\. Dashed: current UTC day/, 'the blank note and the pace note read as two sentences');

// Early today (before its first quarter): today is waiting, not a gap.
const early = render({
    from: '2026-12-15', to: '2026-12-21',
    by_day: [{ day: '2026-12-15', bot_views: 3 }, { day: '2026-12-20', bot_views: 4 }],
}, Date.parse('2026-12-21T03:00:00Z'));
assert.match(early, /Blank: 4 days with no count/, '16-19 are blank; the 21st has not been counted yet');
assert.deepStrictEqual(axis(early), ['2026-12-15', '2026-12-21']);

// Undated or repeated days cannot be placed: the old even spacing, the answered days on the axis, no gap claimed.
for (const by_day of [[{ day: 'first', bot_views: 1 }, { day: 'second', bot_views: 2 }], [{ day: '2026-12-16', bot_views: 1 }, { day: '2026-12-16', bot_views: 2 }]]) {
    const odd = render({ from: '2026-12-10', to: '2026-12-21', by_day }, Date.parse('2026-12-22T00:00:00Z'));
    assert.deepStrictEqual(lines(odd)[0].map(Math.round), [0, W]);
    assert.deepStrictEqual(axis(odd), [by_day[0].day, by_day[1].day]);
    assert.doesNotMatch(odd, /Blank:/);
}

// absent-day-fallback: a row Media sent with no day at all is undated too. It cannot be placed, so the dated rows keep
// the answered order and even spacing, the axis names the answered days and no blank is claimed (Dec 15-23 window).
for (const extra of [{ bot_views: 2 }, { day: '', bot_views: 2 }, { day: null, bot_views: 2 }]) {
    const absent = render({
        from: '2026-12-15', to: '2026-12-23',
        by_day: [{ day: '2026-12-19', bot_views: 4 }, { day: '2026-12-20', bot_views: 0 }, extra],
    }, Date.parse('2026-12-24T00:00:00Z'));
    assert.ok(absent, 'the dated rows are still drawn');
    assert.deepStrictEqual(lines(absent)[0].map(Math.round), [0, W], 'evenly spaced, not placed on the calendar');
    assert.deepStrictEqual(axis(absent), ['2026-12-19', '2026-12-20'], 'the axis names the answered days, not the window');
    assert.doesNotMatch(absent, /Blank:/, 'no gap is claimed when a row could not be placed');
}

// A day with no bot count still hides the whole sparkline: never a made-up zero.
assert.strictEqual(render({ from: '2026-12-15', to: '2026-12-21', by_day: [{ day: '2026-12-15', bot_views: 1 }, { day: '2026-12-16' }] }, Date.parse('2026-12-22T00:00:00Z')), '');

// An implausible span (more than 400 days) is not placed: even spacing, no gap claimed. A reversed window is ignored and
// the answered days make the calendar.
const wide = render({ by_day: [{ day: '2020-01-01', bot_views: 1 }, { day: '2026-01-01', bot_views: 2 }] }, Date.parse('2026-12-22T00:00:00Z'));
assert.deepStrictEqual(lines(wide)[0].map(Math.round), [0, W]);
assert.doesNotMatch(wide, /Blank:/);
const reversed = render({ from: '2026-12-21', to: '2026-12-01', by_day: [{ day: '2026-12-03', bot_views: 1 }, { day: '2026-12-06', bot_views: 2 }] }, Date.parse('2026-12-22T00:00:00Z'));
assert.deepStrictEqual(axis(reversed), ['2026-12-03', '2026-12-06']);
assert.deepStrictEqual(dots(reversed).map(Math.round), [2, 238]);
assert.match(reversed, /Blank: 2 days with no count from Media\./);

// A document from before Media named its window (no from/to): the answered days still keep their gaps between them.
const older = render({ by_day: [{ day: '2026-12-10', bot_views: 1 }, { day: '2026-12-11', bot_views: 2 }, { day: '2026-12-14', bot_views: 3 }] }, Date.parse('2026-12-22T00:00:00Z'));
assert.deepStrictEqual(axis(older), ['2026-12-10', '2026-12-14']);
assert.strictEqual(lines(older).length, 1);
assert.ok(near(dots(older)[0], W - 2) && near(lines(older)[0][1], W / 4), 'Dec 11 a quarter in, Dec 14 at the end');
assert.match(older, /Blank: 2 days with no count from Media\./);

console.log('bots spark calendar: days on the window calendar, gaps kept and counted, zero apart from blank, DST-proof, undated untouched');
