'use strict';
// Day by day on the real calendar (plan card 60, DATA-01): Media answers only the days that have a row, so the chart
// must keep a missing day as a blank slot in its UTC window, never close the gap by spacing the surviving days evenly,
// and never draw or describe the missing day as a counted zero. The reader's time zone (Los Angeles here, across the
// November DST change) must not move a day.
//   node test/views-day-calendar.test.js
process.env.TZ = 'America/Los_Angeles';
const assert = require('assert');
const { publicViewsSection, viewsPage, viewsItemPage } = require('../server/views/creator-views');

const chart = (html) => html.match(/<figure class="rp-vw-days">[\s\S]*?<\/figure>/)?.[0] || '';
const xOf = (fig, day) => Number(fig.match(new RegExp(`<g data-date="${day}">[\\s\\S]*?<rect class="rp-vw-d-all[^"]*"[^>]* x="([\\d.]+)%"`))?.[1]);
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

const undatedOne = render({ from: '2026-12-15', to: '2026-12-21', by_day: [{ day: 'first', views: 1 }] }, Date.parse('2026-12-22T00:00:00Z'));
assert.strictEqual(undatedOne, '', 'one undated row has no calendar to sit on, so no chart');

// The three pages that draw Day by day: /u (opted in), /views and /views/i.
const TOTALS = { views: 60, watched: 6, people: 3, watch_seconds: 60 };
const pages = {
    '/u': (doc, chartNow) => publicViewsSection({ totals: TOTALS, ...doc }, { chartNow, username: 'maker' }),
    '/views': (doc, chartNow) => viewsPage({ chartNow, user: { username: 'maker' }, doc: { totals: TOTALS, ...doc } }),
    '/views/i': (doc, chartNow) => viewsItemPage({ chartNow, user: { subject_id: 'usr_1' }, doc: { totals: TOTALS, service: 'live', kind: 'clip', id: '12', creator: 'usr_1', ...doc } }),
};
const dayAt = (t) => new Date(t).toISOString().slice(0, 10);
const DAY = 86400000;
const slotsOf = (fig) => {
    const [first, last] = [caption(fig)[0], caption(fig).at(-1)].map((d) => Date.parse(`${d}T00:00:00Z`));
    return (last - first) / DAY + 1;
};

for (const [page, draw] of Object.entries(pages)) {
    // (1) One reported day with views is drawn in its real 30-day window, the other 29 days blank.
    const one = chart(draw({ from: '2026-11-22', to: '2026-12-21', by_day: [{ day: '2026-12-01', views: 60, watched: 6 }] }, Date.parse('2026-12-22T06:00:00Z')));
    assert.ok(one, `${page}: one reported day still draws Day by day`);
    assert.deepStrictEqual([caption(one)[0], caption(one).at(-1)], ['2026-11-22', '2026-12-21'], `${page}: one day on the whole window`);
    assert.ok(Math.abs(xOf(one, '2026-12-01') - (9 + 0.1) * slot) < 0.01, `${page}: the one day sits on its own date`);
    assert.match(one, /Blank: 29 days with no count from Media\./, `${page}: the other days are counted as gaps`);
    assert.match(one, /aria-label="2026-12-01: 60 views, 6 watched\. Blank: 29 days/);

    // Empty: Media reported no day at all, so the chart is absent, never 30 drawn zeros.
    assert.strictEqual(chart(draw({ from: '2026-11-22', to: '2026-12-21', by_day: [] }, Date.parse('2026-12-22T06:00:00Z'))), '', `${page}: no reported day, no chart`);

    // (2) Zero versus unknown: Dec 1 reported 0/0 gets a dotted baseline and its own title; Dec 2 reported neither
    // count and is blank like a missing day; no zero ever grows a bar.
    const zu = chart(draw({
        from: '2026-11-29', to: '2026-12-05',
        by_day: [{ day: '2026-12-01', views: 0, watched: 0 }, { day: '2026-12-02', views: null, watched: null }, { day: '2026-12-03', views: 5, watched: 0 }],
    }, Date.parse('2026-12-06T06:00:00Z')));
    const zero = zu.match(/<g data-date="2026-12-01">([\s\S]*?)<\/g>/)?.[1];
    assert.ok(zero, `${page}: a reported zero day is drawn, unlike a missing one`);
    assert.match(zero, /<title>2026-12-01: 0 views, 0 watched<\/title>/);
    assert.strictEqual((zero.match(/<line class="rp-vw-d-zero"/g) || []).length, 2, `${page}: both zero counts get a baseline mark`);
    assert.doesNotMatch(zero, /<rect/, `${page}: a zero never becomes a bar`);
    assert.doesNotMatch(zu, /data-date="2026-12-02"/, `${page}: an unknown day is not drawn`);
    assert.doesNotMatch(zu, /data-date="2026-11-30"/, `${page}: a missing day is not drawn`);
    const mixed = zu.match(/<g data-date="2026-12-03">([\s\S]*?)<\/g>/)?.[1];
    assert.match(mixed, /<rect class="rp-vw-d-all"/);
    assert.match(mixed, /<line class="rp-vw-d-zero"/, `${page}: a zero watched beside real views is marked too`);
    assert.match(zu, /<p class="rp-pace-note rp-vw-gaps">Blank: 5 days with no count from Media\. Dotted baseline: a count Media reported as 0\.<\/p>/,
        `${page}: the unknown day is a gap (5 = 4 missing + 1 unknown), the zero day is not`);

    // Window edges: days on from and to land in the first and last slot.
    const edges = chart(draw({ from: '2026-12-15', to: '2026-12-21', by_day: [{ day: '2026-12-15', views: 1 }, { day: '2026-12-21', views: 2 }] }, Date.parse('2026-12-22T00:00:00Z')));
    assert.ok(Math.abs(xOf(edges, '2026-12-15') - 0.1 * (100 / 7)) < 0.01 && Math.abs(xOf(edges, '2026-12-21') - 6.1 * (100 / 7)) < 0.01, `${page}: edges`);
    assert.match(edges, /Blank: 5 days with no count/);

    // A window that ends after now (Media's clock ahead): the day not yet begun is not called a gap.
    const ahead = chart(draw({ from: '2026-12-16', to: '2026-12-22', by_day: [{ day: '2026-12-20', views: 1 }] }, Date.parse('2026-12-21T12:00:00Z')));
    assert.strictEqual(slotsOf(ahead), 7);
    assert.match(ahead, /Blank: 5 days with no count/, `${page}: the 22nd has not begun, so 5 blanks, not 6`);

    for (const days of [7, 30, 90]) {
        const today = Date.parse('2026-12-21T00:00:00Z');
        const win = { from: dayAt(today - (days - 1) * DAY), to: dayAt(today) };
        // The current UTC day alone, at pace: its dashed bar is the window's last slot.
        const pace = chart(draw({ ...win, by_day: [{ day: '2026-12-21', views: 10, watched: 1 }] }, Date.parse('2026-12-21T12:00:00Z')));
        assert.strictEqual(slotsOf(pace), days, `${page} ${days}d: the whole window`);
        assert.match(pace, /<g data-date="2026-12-21"><title>2026-12-21: 10 views, 1 watched so far; on pace for 20 views, 2 watched<\/title><rect class="rp-vw-d-all rp-chart-pace"/);
        assert.ok(Math.abs(xOf(pace, '2026-12-21') - (days - 1 + 0.1) * (100 / days)) < 0.01, `${page} ${days}d: today is the last slot`);
        assert.match(pace, new RegExp(`Blank: ${days - 1} ${days - 1 === 1 ? 'day' : 'days'} with no count`));
        assert.match(pace, /Dashed: current UTC day at its pace/);
        // Early today (before its first quarter) with only yesterday reported: today is waiting, not a gap.
        const early = chart(draw({ ...win, by_day: [{ day: '2026-12-20', views: 4, watched: 1 }] }, Date.parse('2026-12-21T03:00:00Z')));
        assert.strictEqual(slotsOf(early), days);
        assert.match(early, new RegExp(`Blank: ${days - 2} days with no count`), `${page} ${days}d: today waiting is not a gap`);
    }
}

// Review of 5af7046f, (1): a sole reported 0/0 day, with every total a real 0, still draws Day by day on every page:
// the zero on the baseline and the 29 days around it blank. /views used to show only "Nothing counted".
const ZERO_TOTALS = { views: 0, impressions: 0, previews: 0, opens: 0, plays: 0, bot_views: 0, watched: 0, people: 0, engaged: 0, completed: 0, watch_seconds: 0 };
for (const [page, draw] of Object.entries({
    '/u': (doc, chartNow) => publicViewsSection({ ...doc, totals: ZERO_TOTALS }, { chartNow, username: 'maker' }),
    '/views': (doc, chartNow) => viewsPage({ chartNow, user: { username: 'maker' }, doc: { ...doc, totals: ZERO_TOTALS } }),
    '/views/i': (doc, chartNow) => viewsItemPage({ chartNow, user: { subject_id: 'usr_1' }, doc: { service: 'live', kind: 'clip', id: '12', creator: 'usr_1', ...doc, totals: ZERO_TOTALS } }),
})) {
    const html = draw({ from: '2026-11-22', to: '2026-12-21', by_day: [{ day: '2026-12-01', views: 0, watched: 0 }] }, Date.parse('2026-12-22T06:00:00Z'));
    const fig = chart(html);
    assert.ok(fig, `${page}: a sole 0/0 day still draws Day by day`);
    assert.deepStrictEqual([caption(fig)[0], caption(fig).at(-1)], ['2026-11-22', '2026-12-21'], `${page}: on its whole window`);
    const g = fig.match(/<g data-date="2026-12-01">([\s\S]*?)<\/g>/)?.[1];
    assert.strictEqual((g.match(/<line class="rp-vw-d-zero"/g) || []).length, 2, `${page}: both zeros on the baseline`);
    assert.doesNotMatch(g, /<rect/, `${page}: no bar for a zero`);
    assert.match(fig, /Blank: 29 days with no count from Media\. Dotted baseline: a count Media reported as 0\./, `${page}: the surrounding gaps are counted`);
    if (page === '/views') assert.match(html, /Nothing of yours was counted in this window yet\./, '/views: the plain notice stays beside the chart');
    // No reported day at all: still no chart, never a window of drawn zeros.
    assert.strictEqual(chart(draw({ from: '2026-11-22', to: '2026-12-21', by_day: [] }, Date.parse('2026-12-22T06:00:00Z'))), '', `${page}: no day, no chart`);
}

for (const [page, draw] of Object.entries(pages)) {
    // Review (2): at noon today (on pace) 6 views and 0 watched: the views bar is dashed at its pace, the watched 0
    // stays on the baseline like any other zero, and the dotted-baseline note explains it.
    const noon = chart(draw({ from: '2026-12-15', to: '2026-12-21', by_day: [{ day: '2026-12-21', views: 6, watched: 0 }] }, Date.parse('2026-12-21T12:00:00Z')));
    const g = noon.match(/<g data-date="2026-12-21">([\s\S]*?)<\/g>/)?.[1];
    assert.match(g, /<title>2026-12-21: 6 views, 0 watched so far; on pace for 12 views, 0 watched<\/title>/);
    assert.match(g, /<rect class="rp-vw-d-all rp-chart-pace"/, `${page}: the views bar is dashed at pace`);
    assert.doesNotMatch(g, /rp-vw-d-real/, `${page}: a watched 0 at noon draws no watched bar`);
    assert.strictEqual((g.match(/<line class="rp-vw-d-zero"/g) || []).length, 1, `${page}: the watched 0 sits on the baseline`);
    assert.match(noon, /Dotted baseline: a count Media reported as 0\./, `${page}: and the note says what the dots are`);

    // Review (3): a 90-day window at 03:00 today; today has a row whose counts are unknown and yesterday is reported.
    // Today is still waiting (before its first quarter), so it is not a gap: 88 blanks, not 89. The same for a day
    // not yet begun that Media sent a row for.
    const today = Date.parse('2026-12-21T00:00:00Z');
    const win = { from: dayAt(today - 89 * DAY), to: dayAt(today) };
    const early = chart(draw({ ...win, by_day: [{ day: '2026-12-20', views: 4, watched: 1 }, { day: '2026-12-21', views: null, watched: null }] }, Date.parse('2026-12-21T03:00:00Z')));
    assert.strictEqual(slotsOf(early), 90);
    assert.match(early, /Blank: 88 days with no count/, `${page}: unknown today, still waiting, is not a gap`);
    const ahead = chart(draw({ from: '2026-12-16', to: '2026-12-22', by_day: [{ day: '2026-12-20', views: 1 }, { day: '2026-12-22', views: null, watched: null }] }, Date.parse('2026-12-21T12:00:00Z')));
    assert.match(ahead, /Blank: 5 days with no count/, `${page}: an unknown row for a day not yet begun is not a gap`);
    // Once today is past its first quarter an unknown row is a gap like any other.
    const later = chart(draw({ ...win, by_day: [{ day: '2026-12-20', views: 4, watched: 1 }, { day: '2026-12-21', views: null, watched: null }] }, Date.parse('2026-12-21T12:00:00Z')));
    assert.match(later, /Blank: 89 days with no count/, `${page}: unknown today on pace is a gap`);
}

console.log('views day calendar: gaps kept on the UTC calendar, one day drawn in its window, zero marked apart from unknown, blank never zero, DST-proof, undated untouched');
