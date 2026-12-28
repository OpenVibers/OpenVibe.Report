'use strict';

/**
 * A creator's views pages (12-16, the owner: "two viewer counts kinda like YouTube … Only show real view counts to the
 * creators and admins"; plan step 4, ~/Claude/Notes/creator-analytics-research-1216.md):
 *   /views      the signed-in creator's own numbers: the public views beside the people who really watched, activity counts, day by day, by site and their top items;
 *   /views/i    one item: the same, plus how far people watched (Media's 20 furthest-point buckets as a curve).
 * Server-drawn, private and never cached; every number is Media's own (server/views-docs.js builds the documents).
 * Phone first: the four tiles, the range tabs and one chart a screen; desktop puts the tables beside the charts.
 */
const chartPace = require('./chart-pace');
const { spark: daySpark } = require('./index');
const kit = require('openvibe-shared/kit');
const { layout, exact, fmt, whenTag } = require('./index');
const { curveOf } = require('../views-docs');

const esc = kit.esc;
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
// A count Media did not send says so in words: a dash reads like zero, and a real 0 is its own answer.
const NOT_REPORTED = '<span class="rp-vw-nr">Not reported</span>';
const fmtOr = (v) => (num(v) == null ? NOT_REPORTED : fmt(v));
const exactOr = (v) => (num(v) == null ? NOT_REPORTED : exact(v));

const KIND_WORDS = {
    vod: 'Recording', clip: 'Clip', stream: 'Live stream', room: 'Chat room', thread: 'Thread', paste: 'Paste',
    post: 'Post', object: 'File', channel: 'Channel page', picture: 'Picture', item: 'Item',
};
const SERVICE_WORDS = { live: 'OpenVibe.Live', media: 'OpenVibe.Media', chat: 'OpenVibe.Chat', community: 'OpenVibe.Community', video: 'OpenVibe.Video', network: 'OpenVibe.Network' };
const kindWord = (k) => KIND_WORDS[String(k || '')] || 'Item';
const serviceWord = (s) => SERVICE_WORDS[String(s || '')] || `OpenVibe.${String(s || '').replace(/^./, (c) => c.toUpperCase())}`;

/** "▲ 12%" in the house pill (green up, red down), or '' with no earlier number to compare with. */
function change(v) {
    const x = num(v);
    if (x == null) return '';
    const cls = x > 0 ? 'is-up' : x < 0 ? 'is-down' : 'is-flat';
    const mark = x > 0 ? '▲' : x < 0 ? '▼' : '•';
    return `<span class="rp-pill ${cls}" title="Against the period before">${mark} ${Math.abs(x).toLocaleString('en-US')}%</span>`;
}

/** 3 h 12 m, 35 m, 48 s. */
function watchTime(seconds) {
    const s = num(seconds);
    if (s == null) return '—';
    if (s < 60) return `${Math.round(s)} s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} m`;
    const h = Math.floor(m / 60);
    return h >= 100 ? `${fmt(h)} h` : `${h} h ${m % 60} m`;
}

function tabs(path, days, extra = '') {
    return `<nav class="rp-tabs" aria-label="Time range">${[7, 30, 90].map((d) => `<a href="${esc(path)}?days=${d}${extra}"${Number(days) === d ? ' aria-current="page"' : ''}>${d} days</a>`).join('')}</nav>`;
}

/** The four tiles: public views, people, watched, watch time, each against the period before. */
function headline(doc, item = false) {
    const t = doc.totals || {};
    const c = doc.change_pct || {};
    const tile = (label, value, sub, ch, hint) => `<div class="rp-tile rp-vw-tile"><span class="rp-tile-l">${esc(label)}</span><b class="rp-tile-v">${value}</b><span class="rp-vw-sub">${sub}${change(ch)}</span>${hint ? `<span class="rp-vw-hint">${esc(hint)}</span>` : ''}</div>`;
    return `<div class="rp-tiles rp-vw-tiles">
${tile('Public views', fmtOr(t.views), '', c.views, 'What everyone sees')}
${tile(item ? 'New viewers' : 'New viewers by item', fmtOr(t.people), '', c.people, item ? 'First counted on this item in this period' : 'One viewer can count once on each item')}
${tile('Watched', fmtOr(t.watched), '', c.watched, 'Views where someone stayed')}
${tile('Watch time', num(t.watch_seconds) == null ? NOT_REPORTED : esc(watchTime(t.watch_seconds)), '', c.watch_seconds, num(t.avg_watch_seconds) != null ? `About ${watchTime(t.avg_watch_seconds)} a view` : '')}
</div>`;
}

// Media records each event independently. A watch can qualify in a different
// UTC window from its first public view, so these are not conversion steps.
const COUNTS = [
    ['views', 'Public views'],
    ['bot_views', 'Crawler views'],
    ['impressions', 'Seen in feeds'],
    ['previews', 'Previews'],
    ['opens', 'Opens'],
    ['plays', 'Plays'],
    ['watched', 'Watched'],
    ['engaged', 'Engaged'],
    ['completed', 'Finished'],
];

// Existing public opt-in covered the funnel counts and crawler count, not the other
// Media breakdowns or the crawler's previous-period change.
const SHARED_ACTIVITY_COUNTS = new Set(['views', 'bot_views', 'impressions', 'watched', 'engaged', 'completed']);

function activity(doc, { shared = false } = {}) {
    const t = doc.totals || {};
    const changes = doc.change_pct || {};
    // A count Media did not send reads Not reported on every page. The shared /u section names only the counts the
    // creator chose to share, so a count outside that set never shows there, not even as Not reported.
    const keys = COUNTS.filter(([key]) => (!shared || SHARED_ACTIVITY_COUNTS.has(key)));
    if (!keys.some(([key]) => num(t[key]) != null)) return '';
    const rows = keys
        .map(([key, label]) => {
            const trend = shared && key === 'bot_views' ? '' : change(changes[key]);
            return `<li class="rp-vw-step"><div class="rp-vw-step-h"><b>${esc(label)}</b><span class="rp-vw-step-n">${exactOr(t[key])}</span>${trend}</div></li>`;
        });
    const periodNote = shared ? 'Any change shown compares with the previous period. The creator chose to share this side with everyone.'
        : 'Changes compare each count with the previous period.';
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-activity-h"><h2 id="rp-vw-activity-h">Activity in this period</h2>
<p class="rp-fine">Public views include crawler visits. A watch can qualify later, even on another day. These counts overlap and do not add up to a total. ${periodNote}</p>
<ul class="rp-vw-funnel">${rows.join('')}</ul></section>`;
}

/**
 * The two rates that turn the totals into a story: real views per impression (Media's click_through — not literal
 * clicks on a link) and completion (people who watched to the end). Media sends both as 0–1 fractions; derive the
 * same fractions from its own totals when an older answer lacks them. A withheld count is never shown as 0.
 */
function rates(doc) {
    const t = doc.totals || {};
    const impressions = num(t.impressions);
    const watched = num(t.watched);
    const people = num(t.people);
    const completed = num(t.completed);
    let click = num(t.click_through);
    if (click == null && impressions != null && impressions > 0 && watched != null) click = watched / impressions;
    let completion = num(t.completion);
    if (completion == null && people != null && people > 0 && completed != null) completion = completed / people;
    const pct = (x) => Math.round(Math.max(0, Math.min(1, x)) * 1000) / 10;
    const rows = [];
    if (click != null && impressions != null && impressions > 0) {
        const counts = watched != null ? `${exact(watched)} watched, ${exact(impressions)} impressions` : `${exact(impressions)} impressions (watched count not provided)`;
        rows.push(`<li><b>Watched per impression</b> ${esc(pct(click))}% — ratio of aggregate counts (watched ÷ impressions; Media calls this click-through), not watches attributed to impressions <small>(${counts})</small></li>`);
    }
    if (completion != null && people != null && people > 0) {
        const counts = completed != null ? `${exact(completed)} of ${exact(people)} people` : `${exact(people)} people (completed count not provided)`;
        rows.push(`<li><b>Completion</b> ${esc(pct(completion))}% of people watched to the end <small>(${counts})</small></li>`);
    }
    if (!rows.length) return '';
    return `<section class="rp-vw-sec rp-vw-rates" aria-labelledby="rp-vw-rates-h"><h2 id="rp-vw-rates-h">Watched per impression and completion</h2><ul class="rp-vw-facts">${rows.join('')}</ul></section>`;
}

/**
 * Public views vs real watchers: two independent Media totals shown together with their comparison ratio.
 * Qualifying watches can land in a different window or day from a public view, so this is never a conversion rate:
 * 0 public views with watches is a real state (not hidden), and more watches than views is not clamped to 100 %.
 */
function publicVsReal(doc) {
    const t = doc.totals || {};
    const views = num(t.views);
    const watched = num(t.watched);
    if (views == null || watched == null) return '';
    // The document carries the same ratio (views-docs.js), so the page and the API never say different things; a
    // document without it falls back to the same rounding from the totals.
    const carried = doc.inflation && typeof doc.inflation.ratio === 'number' ? doc.inflation.ratio : null;
    const ratio = carried != null ? carried : (views >= 100 * watched ? Math.round(views / watched) : Math.round((views / watched) * 100) / 100);
    const ratioText = views === 0 && watched === 0 ? 'No public views or qualifying watches yet'
        : views === 0 ? 'No public views yet'
        : watched === 0 ? 'No qualifying watches yet'
        : `${ratio.toLocaleString('en-US')} public views per watch`;
    const detail = `${exact(views)} public views; ${exact(watched)} watched`;
    return `<section class="rp-vw-sec rp-vw-inflation" aria-labelledby="rp-vw-inflation-h"><h2 id="rp-vw-inflation-h">Public views vs real watchers</h2>
<p class="rp-vw-people-line"><b>${esc(ratioText)}</b> <small>(${esc(detail)})</small></p>
<p class="rp-fine">A ratio comparison, not a conversion rate: public views and qualifying watches are independent Media totals for this window and can overlap across days.</p></section>`;
}

/** Active watchers right now: Media's live heartbeats in the last 90 seconds (now=1), counts only, never who.
 * Shown only when Media answered a verified safe integer live_now count; a missing/malformed count is left out, never 0 guessed.
 * Creator, own-item and admin views say whose item they mean. Public pages never call this. */
function activeWatchers(doc, { scope = 'creator', admin = false } = {}) {
    const raw = doc && doc.live_now;
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) return '';
    const live = raw;
    let line;
    if (scope === 'item') {
        const base = live === 0 ? 'No active viewers are watching this item right now'
            : `${exact(live)} ${live === 1 ? 'active viewer is' : 'active viewers are'} watching this item right now`;
        line = admin ? `${base} (admin view)` : base;
    } else {
        line = live === 0 ? 'No active viewers are watching any of your items right now'
            : `${exact(live)} ${live === 1 ? 'active viewer is' : 'active viewers are'} watching one of your items right now`;
    }
    return `<section class="rp-vw-sec rp-vw-live" aria-labelledby="rp-vw-live-h"><h2 id="rp-vw-live-h">Watching now</h2>
<p class="rp-vw-people-line"><b>${esc(line)}</b> <small>(active viewers from live heartbeats in the last 90 seconds, including anonymous sessions; counts only, never who)</small></p></section>`;
}

// Media answers only the days that have a row (GROUP BY day), so a quiet or pruned day is missing, not zero. Lay the
// reported days on the real UTC calendar of the window: a gap stays a blank slot, never closed up by even spacing and
// never drawn as a counted zero. Undated or repeated days give null (nothing to place them by): the caller keeps their
// order.
const DAY_MS = 86400000;
function calendar(rows, doc) {
    const at = (key) => chartPace.bucketStart(key, 'day');
    const own = rows.map((r) => at(r.day));
    const from = at(doc.from), to = at(doc.to);
    const times = own.concat(Number.isFinite(from) && Number.isFinite(to) && from <= to ? [from, to] : []);
    const first = Math.min(...times), span = (Math.max(...times) - first) / DAY_MS + 1;
    if (own.some((t) => !Number.isFinite(t)) || new Set(own).size !== own.length || span > 400) return null;
    const byTime = new Map(rows.map((row, i) => [own[i], row]));
    return Array.from({ length: span }, (_, i) => {
        const t = first + i * DAY_MS;
        return { day: new Date(t).toISOString().slice(0, 10), row: byTime.get(t) || null };
    });
}

// Both independently reported counts share one scale, including their current UTC pace. One reported day is drawn in
// its window like any other; a count Media reported as 0 gets a dotted mark on the baseline (never a bar, never a view),
// while a day with no row, or a row with neither count, stays blank and is counted in the note.
function daily(doc, chartNow) {
    const rows = (doc.by_day || []).filter((r) => r && r.day).map((r) => ({ ...r, b: chartPace.bucket(r.day, { chartNow }) }));
    const slots = calendar(rows, doc) || (rows.length > 1 ? rows.map((row) => ({ day: row.day, row })) : null);
    if (!rows.length || !slots) return '';
    const unknown = (r) => num(r.views) == null && num(r.watched) == null;
    // A slot not yet begun (or today before its first quarter) is not a gap, with or without a row: Media could not have
    // counted it yet.
    const blank = slots.filter((s) => chartPace.visible(chartPace.bucket(s.day, { chartNow })) && (!s.row || unknown(s.row))).length;
    const zeros = rows.some((r) => chartPace.visible(r.b) && (num(r.views) === 0 || num(r.watched) === 0));
    const plottedRows = rows.filter((r) => chartPace.visible(r.b));
    const H = 150;
    const max = Math.max(1, ...plottedRows.map((r) => Math.max(
        chartPace.plotted(num(r.views) || 0, r.b), chartPace.plotted(num(r.watched) || 0, r.b))));
    const w = 100 / slots.length;
    const label = (r) => {
        const counts = [[num(r.views), 'views'], [num(r.watched), 'watched']].filter(([n]) => n != null);
        if (!counts.length) return `${r.day}: counts unavailable`;
        const actual = `${r.day}: ${counts.map(([n, name]) => `${exact(n)} ${name}`).join(', ')}`;
        return r.b.state === 'pace' ? `${actual} so far; on pace for ${counts.map(([n, name]) => `${exact(chartPace.estimate(n, r.b))} ${name}`).join(', ')}` : actual;
    };
    const cols = slots.map(({ row: r }, i) => {
        if (!r || !chartPace.visible(r.b)) return '';
        const dashed = r.b.state === 'pace' ? ' rp-chart-pace' : '';
        const attrs = dashed ? ' stroke-dasharray="4 3" vector-effect="non-scaling-stroke"' : '';
        const bar = (value, x, cls) => {
            const actual = num(value);
            if (actual == null || actual < 0) return '';
            // A zero stays on the baseline, today's pace included: 0 so far is on pace for 0, never a sliver of a bar.
            if (!actual) return `<line class="rp-vw-d-zero" x1="${x.toFixed(2)}%" x2="${(x + w * 0.36).toFixed(2)}%" y1="${H - 1}" y2="${H - 1}" stroke-dasharray="1 2" vector-effect="non-scaling-stroke"/>`;
            const height = Math.max(1.5, (chartPace.plotted(actual, r.b) / max) * (H - 6));
            return `<rect class="${cls}${dashed}"${attrs} x="${x.toFixed(2)}%" y="${(H - height).toFixed(1)}" width="${(w * 0.36).toFixed(2)}%" height="${height.toFixed(1)}" rx="1.5"/>`;
        };
        const bars = bar(r.views, (i + 0.1) * w, 'rp-vw-d-all') + bar(r.watched, (i + 0.54) * w, 'rp-vw-d-real');
        return bars ? `<g data-date="${esc(r.day)}"><title>${esc(label(r))}</title>${bars}</g>` : '';
    }).join('');
    const legend = chartPace.todayNote(rows.map((r) => r.b));
    const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
    const gaps = [blank ? `Blank: ${days(blank)} with no count from Media.` : '',
        zeros ? 'Dotted baseline: a count Media reported as 0.' : ''].filter(Boolean).join(' ');
    const words = plottedRows.map(label).join('; ') + (gaps ? `. ${gaps}` : '');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-day-h"><h2 id="rp-vw-day-h">Day by day</h2>
<figure class="rp-vw-days"><svg viewBox="0 0 100 ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(`${words}${legend ? `. ${legend}` : ''}`)}">${cols}</svg>
<figcaption><span>${esc(slots[0].day)}</span><span class="rp-vw-key"><i class="is-all"></i>public views <i class="is-real"></i>watched</span><span>${esc(slots[slots.length - 1].day)}</span></figcaption>${legend ? `<p class="rp-pace-note">${esc(legend)}</p>` : ''}${gaps ? `<p class="rp-pace-note rp-vw-gaps">${esc(gaps)}</p>` : ''}</figure></section>`;
}

// A row's share of all public views; with no total from Media there is no share to draw, and it is not 0 %.
const shareBar = (share) => `<span class="rp-vw-sbar">${share == null ? '' : `<span style="width:${Math.max(1, Math.min(100, share)).toFixed(1)}%"></span>`}</span>`;
const shareText = (share) => `<span class="rp-vw-sp">${share == null ? '' : `${esc(share)}%`}</span>`;

/** What kinds of things the views came from: each service+kind's share, its views and real watchers. */
function byKind(doc) {
    const rows = (doc.by_kind || []).filter((r) => r && r.kind && num(r.views) > 0);
    if (!rows.length) return '';
    // Media caps by_kind at 50 rows, so shares use the creator's full view total, not just the returned rows. Without
    // that total a row has no share, never 0 %.
    const total = num(doc.totals && doc.totals.views);
    const list = rows.slice(0, 12).map((r) => {
        const share = total > 0 ? Math.round(((num(r.views) || 0) / total) * 1000) / 10 : null;
        const detail = [num(r.people) != null ? `${fmt(r.people)} people` : null, num(r.watched) != null ? `${fmt(r.watched)} watched` : null].filter(Boolean).join(' · ');
        return `<li><span class="rp-vw-site">${esc(kindWord(r.kind))} <small>${esc(serviceWord(r.service))}</small></span>${shareBar(share)}<span class="rp-vw-sn"><b>${fmt(r.views)}</b> views${detail ? ` · ${detail}` : ''}</span>${shareText(share)}</li>`;
    }).join('');
    return `<section class="rp-vw-sec rp-vw-kinds" aria-labelledby="rp-vw-kind-h"><h2 id="rp-vw-kind-h">By kind</h2><p class="rp-fine">Your public views and real watchers, split by what kind of thing they came from.</p><ul class="rp-vw-sites">${list}</ul></section>`;
}

/** Where the views came from: each delivering site's share, its views and its people. */
function bySite(doc) {
    const rows = (doc.by_site || []).filter((r) => r && (r.site || r.id) && num(r.views));
    if (!rows.length) return '';
    const list = rows.slice(0, 12).map((r) => {
        const site = String(r.site || r.id);
        const share = num(r.share_pct);
        return `<li><span class="rp-vw-site">${esc(site)}</span>${shareBar(share)}<span class="rp-vw-sn"><b>${fmt(r.views)}</b> views${num(r.people) != null ? ` · ${fmt(r.people)} new viewers by item` : ''}</span>${shareText(share)}</li>`;
    }).join('');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-site-h"><h2 id="rp-vw-site-h">Where people saw it</h2><p class="rp-fine">The same thing can show on many sites: a clip on Live, in the feed and on Video. Each site's share of your public views.</p><ul class="rp-vw-sites">${list}</ul></section>`;
}

/** YYYY-MM-DDTHH (UTC) → "Dec 16, 14:00 UTC". */
function hourLabel(hour) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(String(hour || ''));
    if (!m) return String(hour || '');
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mi = Number(m[2]) - 1;
    return `${months[mi] || m[2]} ${Number(m[3])}, ${Number(m[4])}:00 UTC`;
}

/** The last 48 hours (Media by_hour): one bar an hour, the tallest at 100 %, zero hours drawn as zero; a table under it. */
function last48(doc, chartNow) {
    const rows = (doc.hours || []).filter((h) => h && typeof h.hour === 'string')
        .map((h) => ({ ...h, b: chartPace.bucket(h.hour, { period: 'hour', chartNow }) }));
    if (!rows.length) return '';
    const max = Math.max(1, ...rows.filter((h) => chartPace.visible(h.b)).map((h) => chartPace.plotted(num(h.views) || 0, h.b)));
    const label = (h) => {
        const engaged = num(h.engaged);
        const actual = `${hourLabel(h.hour)}: ${num(h.views) == null ? 'views not reported' : `${exact(h.views)} views`}${engaged == null ? '' : `, ${exact(engaged)} engaged`}`;
        return h.b.state === 'pace' ? `${actual} so far; on pace for ${exact(chartPace.estimate(num(h.views) || 0, h.b))} views` : actual;
    };
    const bars = rows.map((h) => {
        if (!chartPace.visible(h.b) || num(h.views) == null) return '<span class="rp-vw-h-slot" aria-hidden="true"></span>';
        const v = chartPace.plotted(num(h.views) || 0, h.b);
        const pct = Math.round((v / max) * 1000) / 10;
        const cls = h.b.state === 'pace' ? ' rp-chart-pace' : v ? '' : ' is-zero';
        return `<span class="rp-vw-h${cls}" data-hour="${esc(h.hour)}" style="height:${pct}%" title="${esc(label(h))}"></span>`;
    }).join('');
    const legend = chartPace.todayNote(rows.map((h) => h.b), 'hour');
    const words = rows.filter((h) => chartPace.visible(h.b)).map(label).join(', ');
    const trs = rows.map((h) => `<tr><th scope="row">${esc(hourLabel(h.hour))}</th><td>${exactOr(h.views)}</td><td>${exactOr(h.engaged)}</td></tr>`).join('');
    return `<section class="rp-vw-sec rp-vw-last48" aria-labelledby="rp-vw-hours-h"><h2 id="rp-vw-hours-h">Last 48 hours</h2>
<figure class="rp-vw-hours"><div class="rp-vw-hbars" role="img" aria-label="${esc(`Views by hour (UTC), last 48 hours: ${words}${legend ? `. ${legend}` : ''}`)}">${bars}</div>
<figcaption><span>${esc(hourLabel(rows[0].hour))}</span><span>UTC</span><span>${esc(hourLabel(rows[rows.length - 1].hour))}</span></figcaption>${legend ? `<p class="rp-pace-note">${esc(legend)}</p>` : ''}</figure>
<div class="rp-vw-hours-tablewrap"><table class="rp-vw-hours-table"><caption>Views and engaged viewers by UTC hour, last 48 hours</caption><thead><tr><th scope="col">Hour (UTC)</th><th scope="col">Views</th><th scope="col">Engaged</th></tr></thead><tbody>${trs}</tbody></table></div>
</section>`;
}

/** People: new vs returning for the window, or the under-5 privacy floor (30 days is what Media remembers). */
function peopleSplit(doc) {
    const p = doc.people;
    if (!p || typeof p !== 'object') return '';
    if (p.hidden) return `<section class="rp-vw-sec rp-vw-people" aria-labelledby="rp-vw-people-h"><h2 id="rp-vw-people-h">People</h2><p class="rp-vw-people-line">Fewer than 5 people, so the split is not shown</p></section>`;
    const total = num(p.total);
    if (total == null) return '';
    const fresh = num(p.new) || 0, back = num(p.returning) || 0;
    return `<section class="rp-vw-sec rp-vw-people" aria-labelledby="rp-vw-people-h"><h2 id="rp-vw-people-h">People</h2><p class="rp-vw-people-line">${exact(total)} people: ${exact(fresh)} new, ${exact(back)} came back within 30 days</p></section>`;
}

function itemHref(r, days) {
    const id = r.item_id != null ? r.item_id : r.id;
    return `/views/i?service=${encodeURIComponent(r.service || '')}&kind=${encodeURIComponent(r.kind || '')}&id=${encodeURIComponent(id)}&days=${encodeURIComponent(days)}`;
}

function topItems(doc) {
    const rows = (doc.top_items || []).filter((r) => r && r.service && r.kind && (r.item_id != null || r.id != null));
    if (!rows.length) return '';
    const max = Math.max(1, ...rows.map((r) => num(r.views) || 0));
    const body = rows.slice(0, 20).map((r, i) => {
        const id = r.item_id != null ? r.item_id : r.id;
        return `<li><a class="rp-vw-item" href="${esc(itemHref(r, doc.days))}"><span class="rp-vw-rank">${i + 1}</span><span class="rp-vw-what"><b>${esc(kindWord(r.kind))} ${esc(String(id).length > 14 ? `${String(id).slice(0, 12)}…` : id)}</b><small>${esc(serviceWord(r.service))}</small></span>
<span class="rp-vw-ibar" aria-hidden="true"><span style="width:${(((num(r.views) || 0) / max) * 100).toFixed(1)}%"></span></span>
<span class="rp-vw-inums"><span><b>${fmtOr(r.views)}</b> views</span><small>${fmtOr(r.people)} new viewers · ${fmtOr(r.watched)} watched</small></span></a></li>`;
    }).join('');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-top-h"><h2 id="rp-vw-top-h">Your top things</h2><ol class="rp-vw-items">${body}</ol></section>`;
}

/** How far people watched: from 100 % at the start to the share that reached each 5 % of the item. */
function curve(buckets) {
    const c = curveOf(buckets);
    if (!c) return `<section class="rp-vw-sec" aria-labelledby="rp-vw-curve-h"><h2 id="rp-vw-curve-h">How far people watched · all time</h2><p class="rp-fine">The curve shows once a few people have watched this with its length known (live streams have none).</p></section>`;
    const W = 300, H = 120;
    const xy = c.points.map((p) => [(p.at_pct / 95) * W, H - 4 - (p.share_pct / 100) * (H - 8)]);
    const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    const words = c.points.map((p) => `${p.at_pct}%: ${p.share_pct}% still there`).join(', ');
    const facts = [
        c.half_at_pct != null ? `Half had left by <b>${esc(c.half_at_pct)}%</b> of the way in.` : 'More than half stayed to the end.',
        `<b>${esc(c.finished_pct)}%</b> reached the last stretch.`,
        `From <b>${exact(c.people)}</b> people.`,
    ];
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-curve-h"><h2 id="rp-vw-curve-h">How far people watched · all time</h2>
<figure class="rp-vw-curve"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(words)}"><path class="rp-vw-c-grid" d="M0 ${(H / 2).toFixed(1)} H${W}"/><path class="rp-vw-c-area" d="${line} L${W} ${H} L0 ${H}Z"/><path class="rp-vw-c-line" d="${line}"/></svg>
<figcaption><span>Start</span><span>Half way</span><span>End</span></figcaption></figure>
<p class="rp-vw-facts">${facts.join(' ')}</p></section>`;
}

/**
 * Bots by day (Media's aggregate by_day, real answers): a sparkline beside the crawler names, only when every day
 * carries Media's own bot_views — never a made-up zero for a day Media did not answer. Media answers only the days that
 * have a row, so the line sits on the window's calendar (as Day by day does): a missing day breaks the line and is
 * counted in the note, and the axis names the whole window.
 */
function botsSpark(doc, chartNow) {
    const rows = (doc.by_day || []).filter((r) => r && r.day);
    if (rows.length < 2 || rows.some((r) => num(r.bot_views) == null)) return '';
    const points = rows.map((r) => ({ day: r.day, n: Math.max(0, num(r.bot_views)) }));
    const total = points.reduce((a, p) => a + p.n, 0);
    const legend = chartPace.todayNote(points.map((p) => chartPace.bucket(p.day, { chartNow })));
    // Undated or repeated days cannot be placed (null): the answered order stays, and no gap is claimed. A row Media sent
    // without a day was dropped above, so it is judged on the original answer: one undated row keeps the whole line in
    // the answered order, never a calendar that would call its day blank.
    const undated = (doc.by_day || []).some((r) => r && !r.day);
    const cal = undated ? null : calendar(rows, doc);
    // A day not yet begun (or today before its first quarter) is not a gap: Media could not have counted it yet.
    const blank = cal ? cal.filter((s) => !s.row && chartPace.visible(chartPace.bucket(s.day, { chartNow }))).length : 0;
    const gaps = blank ? `Blank: ${blank} ${blank === 1 ? 'day' : 'days'} with no count from Media.` : '';
    const first = cal ? cal[0].day : rows[0].day, last = cal ? cal[cal.length - 1].day : rows[rows.length - 1].day;
    const line = daySpark(points, { pace: { chartNow }, label: 'Bots by day', preserve: true, separator: ', ', slots: cal && cal.map((s) => s.day), note: gaps,
        describe: (p) => `${p.day}: ${exact(p.value)} ${p.value === 1 ? 'look' : 'looks'}` });
    return `<figure class="rp-vw-botspark"><figcaption><b>Bots</b><span>${exact(total)} ${total === 1 ? 'look' : 'looks'} by day</span></figcaption>
${line}
<div class="rp-vw-botspark-days" aria-hidden="true"><span>${esc(first)}</span><span>${esc(last)}</span></div>${legend ? `<p class="rp-pace-note">${esc(legend)}</p>` : ''}${gaps ? `<p class="rp-pace-note rp-vw-gaps">${esc(gaps)}</p>` : ''}</figure>`;
}

function crawlers(doc, { daySpark = false, chartNow } = {}) {
    const rows = (doc.bots || []).filter((b) => b && b.agent && num(b.views) > 0);
    // What part of the public number the crawlers were (the plan's "bot share"): Media's own share (its real rows
    // carry bot_share) read from the totals, never a second derivation here. No share means no line - a share is never
    // guessed, and Media's crawler views are counted in the public views, so the share can never pass 1.
    const totals = doc.totals || {};
    const share = typeof totals.bot_share === 'number' && Number.isFinite(totals.bot_share) && totals.bot_share >= 0 && totals.bot_share <= 1 ? totals.bot_share : null;
    // The share stands on its own: a creator whose crawlers are not named still gets the share, and a real zero is a
    // share (no crawler looked), not the absence of one. Only a document with neither names nor a share says nothing.
    if (!rows.length && share == null) return '';
    const shown = rows.slice(0, 12);
    const total = shown.reduce((a, b) => a + num(b.views), 0);
    const list = shown.map((b) => `<li><span class="rp-vw-bot">${esc(b.agent)}</span><span class="rp-vw-bn">${exact(b.views)} ${num(b.views) === 1 ? 'look' : 'looks'}</span></li>`).join('');
    const names = shown.length ? `<ul class="rp-vw-bots">${list}</ul>` : '';
    const spark = daySpark ? botsSpark(doc, chartNow) : '';
    const body = spark ? `<div class="rp-vw-botrow">${spark}${names}</div>` : names;
    const crawlerViews = num(totals.bot_views);
    const publicViews = num(totals.views);
    const shareText = share == null ? ''
        : crawlerViews != null && publicViews != null
            ? ` Crawler views were ${exact(crawlerViews)} of the ${exact(publicViews)} public views (${Math.round(share * 1000) / 10}%).`
            : ` Crawlers were ${Math.round(share * 1000) / 10}% of the public views.`;
    const lead = shown.length
        ? `Search engines and AI crawlers that fetched your pages, once an hour each at most: ${exact(total)} looks from the crawlers listed below.`
        : 'Search engines and AI crawlers that fetched your pages, once an hour each at most.';
    const heading = shown.length ? 'Which crawlers looked' : 'Crawlers that looked';
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-bots-h"><h2 id="rp-vw-bots-h">${heading}</h2><p class="rp-fine">${lead}${shareText} They count in the public number and never as watched.</p>${body}</section>`;
}

/**
 * When the numbers were computed and what a missing one means: Media's own computed_at for the oldest answer on the
 * page, else the moment Report read it (Report never keeps real counts); nothing is shown when Media did not answer.
 */
function freshness(doc, readAt, { span: withSpan = true } = {}) {
    const at = num(readAt);
    const when = at != null && at > 0 ? whenTag(new Date(at).toISOString()) : '';
    const span = withSpan && doc && doc.from && doc.to ? ` They cover ${esc(doc.from)} to ${esc(doc.to)}, by UTC day.` : '';
    return `<p class="rp-fine rp-vw-fresh">${when ? `Updated ${when} from OpenVibe.Media.` : 'From OpenVibe.Media.'}${span} ${NOT_REPORTED} means no number came back; 0 means none were counted.</p>`;
}

const fine = (json) => `<p class="rp-fine">How each number is counted: <a href="https://openvibe.media/docs/views">the views guide</a>. ${json ? `<a href="${esc(json)}">These numbers as JSON</a>.` : ''}</p>`;

/** The plain "Show my real numbers" switch: the creator chooses whether the real side is on their public page. */
function showRealPanel({ username, showReal = false, days = 30 } = {}) {
    const name = String(username || '');
    const publicPath = `/u/${encodeURIComponent(name)}`;
    return `<section class="rp-share rp-vw-share" id="rp-show-real" aria-labelledby="rp-show-real-h"><h2 id="rp-show-real-h">Show my real numbers</h2>
<p class="rp-lede">Your real numbers — the people who actually watched beside the public views — are private to you and admins. Turn this on and anyone can see them on your public page at <a href="${esc(publicPath)}">${esc(publicPath)}</a>. You can turn it off again at any time.</p>
<form class="rp-publish" method="post" action="/views/show-real">
<input type="hidden" name="days" value="${esc(String(days))}">
<fieldset><legend class="rp-sr">Real numbers</legend><ul><li class="rp-publish-row"><label><input type="hidden" name="show_real" value="false"><input class="rp-switch" type="checkbox" role="switch" name="show_real" value="true"${showReal ? ' checked' : ''}> <b>Show my real numbers</b></label> <span class="rp-fine">· ${showReal ? `Public now at /u/${esc(name)}` : 'Only you and admins'}</span></li></ul>
${kit.button({ label: 'Save', icon: 'check' })}
</fieldset></form></section>`;
}

/**
 * The public view numbers a creator chose to show, on their /u page (all from Media, through viewsDocs.meDoc). It says
 * when they were read, like the creator's own pages; the window is already in the line above.
 */
function publicViewsSection(doc, { chartNow = Date.now(), username = '', days = 30, readAt = doc && doc.read_at } = {}) {
    const who = String(username || 'the creator');
    const from = doc && doc.from ? String(doc.from) : '';
    const to = doc && doc.to ? String(doc.to) : '';
    const window = from && to ? ` ${esc(from)} to ${esc(to)}.` : '';
    const head = `<section class="rp-vw-sec rp-vw-public" id="rp-u-views" aria-labelledby="rp-u-views-h"><h2 id="rp-u-views-h">Views, opened up</h2>
<p class="rp-lede"><a href="/u/${encodeURIComponent(who)}">@${esc(who)}</a> chose to show their real view numbers: the public views everyone sees beside the people who actually watched.${window}</p>`;
    if (!doc || !doc.totals) return `${head}<p class="rp-fine">The view numbers did not answer just now.</p></section>`;
    const body = `${head}${freshness(doc, readAt, { span: false })}
${headline(doc)}
${peopleSplit(doc)}
${publicVsReal(doc)}
${activity(doc, { shared: true })}
${rates(doc)}
${daily(doc, chartNow)}
<div class="rp-vw-cols">${byKind(doc)}${bySite(doc)}</div>
${crawlers(doc)}
</section>`;
    return body;
}

/** A number rounded down to one significant figure under 1,000 and two above it, in short form: 347 → 300, 1,234 →
 * 1.2K, 123,456 → 120K. Never more than the real number, so "+" (at least) is always true. */
function roughDown(n) {
    const whole = Math.floor(n);
    const keep = whole < 1000 ? 1 : 2;
    const step = 10 ** Math.max(0, String(whole).length - keep);
    const x = Math.floor(whole / step) * step;
    const short = (d, unit) => `${String(Math.floor((x / d) * 10) / 10).replace(/\.0$/, '')}${unit}`;
    return x >= 1e9 ? short(1e9, 'B') : x >= 1e6 ? short(1e6, 'M') : x >= 1e3 ? short(1e3, 'K') : String(x);
}

/** A count as the share card says it (plan card 56): never exact. Below 10 is "Under 10", so a card never tells that
 * one or two people watched; a count Media did not send is no figure at all (null), never a zero. */
function roughCount(v) {
    const n = num(v);
    if (n == null || n < 0) return null;
    return n < 10 ? 'Under 10' : `${roughDown(n)}+`;
}

/** Watch time for the card, in whole hours rounded down the same way. */
function roughHours(seconds) {
    const s = num(seconds);
    if (s == null || s < 0) return null;
    return s < 3600 ? 'Under 1' : `${roughDown(s / 3600)}+`;
}

/** The share card (REPORT_VIEWS_SHARE_CARD, off by default): the creator's own totals rounded down, with no viewer, item
 * or site in it. Public views and watches keep their own labels, so nobody mistakes one for the other. Nothing leaves
 * the page until the creator presses Share; the link it sends is the signed-out /views, never this private page.
 * On one item's page `what` is its kind ("Clip"): the card says "Maker's clip", never the item's id or title, which
 * can be unlisted. */
function shareCard(doc, { name = '', days, what = '' }) {
    const t = (doc && doc.totals) || {};
    // The card is sent to other people, so a session with no name says no name: the page's "you" would read as the
    // person receiving it.
    const owner = String(name || '').trim();
    const thing = String(what || '').trim().toLowerCase();
    const who = thing ? (owner ? `${owner}'s ${thing}` : `${/^[aeiou]/.test(thing) ? 'An' : 'A'} ${thing}`) : owner;
    // Only the counts the card shares decide whether it shows: impressions or people alone make /views non-empty, but a
    // card of three zeros ("Under 10", "Under 1") would share nothing. No card until one of them is above zero.
    if (!['views', 'watched', 'watch_seconds'].some((key) => num(t[key]) > 0)) return '';
    const figures = [
        ['Public views', roughCount(t.views), 'public views'],
        ['Watched', roughCount(t.watched), 'watched'],
        ['Hours watched', roughHours(t.watch_seconds), 'hours watched'],
    ].filter(([, v]) => v);
    const period = `Last ${Number(days)} days on OpenVibe`;
    const said = ([, v, words]) => `${v.replace(/^Under/, 'under')} ${v === 'Under 1' ? 'hour watched' : words}`;
    const line = `${who ? `${who}, last` : 'Last'} ${Number(days)} days on OpenVibe: ${figures.map(said).join(', ')}.`;
    const url = require('./index').canon('/views');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-card-h"><h2 id="rp-vw-card-h">Share card</h2>
<figure class="rp-vw-card"><figcaption><b>${esc(who || 'Views on OpenVibe')}</b><span>${esc(period)}</span></figcaption>
<dl>${figures.map(([label, v]) => `<div><dt>${esc(label)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></figure>
<p class="rp-vw-csv"><button type="button" class="rp-btn" data-ov-share-sheet data-title="${esc(thing ? `${who} on OpenVibe` : who ? `${who}'s views on OpenVibe` : 'Views on OpenVibe')}" data-url="${esc(url)}" data-text="${esc(line)}">Share</button> <span class="rp-fine">Rounded down, with no viewer names. Nothing is sent until you press Share.</span></p></section>`;
}

function viewsPage({ chartNow = Date.now(), readAt = null, user, doc, days = 30, showReal = false, canShare = false, csv = false, card = false, error = '' } = {}) {
    const name = String((user && (user.display_name || user.username)) || 'you');
    const username = String((user && user.username) || '');
    // Media can be down while the creator still needs to turn their real numbers off: the switch is independent.
    const unavailable = !doc;
    const t = (doc && doc.totals) || {};
    const keys = [...COUNTS.map(([key]) => key), 'people', 'watch_seconds'];
    // No totals is not a zero: the rows Media did measure still show, and the totals read Not reported.
    const silent = !unavailable && !keys.some((key) => num(t[key]) != null);
    // Nothing counted only when every count came back a real 0; a 0 beside a count Media did not send shows both.
    const empty = !unavailable && keys.every((key) => num(t[key]) === 0);
    const windowText = doc && doc.from ? ` · ${esc(doc.from || '')} to ${esc(doc.to || '')}` : '';
    const body = `<header class="rp-page-h rp-vw-head"><div><p class="rp-kicker">Your views${windowText}</p><h1>Who really watched, ${esc(name)}</h1>
<p class="rp-lede">Compare public views with qualifying watches across your posts. Viewer counts are per item, not unique across your account.</p>${unavailable ? '' : freshness(doc, readAt)}${tabs('/views', days)}</div></header>
${error ? kit.notice({ kind: 'error', text: error }) : ''}
${canShare ? showRealPanel({ username, showReal, days }) : ''}
${unavailable ? kit.notice({ kind: 'error', text: 'The view counts did not answer just now. Your Show my real numbers setting is still available above; try the numbers again in a minute.' }) : empty ? `${activeWatchers(doc, { scope: 'creator' })}
${kit.notice({ kind: 'info', text: 'Nothing of yours was counted in this window yet. Views come from your streams, recordings, clips, posts and rooms across OpenVibe.' })}
${daily(doc, chartNow)}` : `${silent ? kit.notice({ kind: 'info', text: 'OpenVibe.Media answered but sent no totals for this window. That is not the same as zero: the totals read Not reported, and anything it did measure is below.' }) : ''}
${headline(doc)}
${activeWatchers(doc, { scope: 'creator' })}
${last48(doc, chartNow)}
${peopleSplit(doc)}
${publicVsReal(doc)}
${rates(doc)}
<div class="rp-vw-cols">${activity(doc)}${daily(doc, chartNow)}</div>
<div class="rp-vw-cols">${topItems(doc)}<div>${byKind(doc)}${bySite(doc)}${crawlers(doc)}</div></div>`}
${card && !unavailable && !empty ? shareCard(doc, { name: String((user && (user.display_name || user.username)) || ''), days }) : ''}
${csv && !unavailable ? `<p class="rp-vw-csv"><a class="rp-btn is-quiet" href="/views.csv?days=${esc(String(days))}" download>Download CSV</a> <span class="rp-fine">Your counts day by day. Private to you: no viewer names or ids.</span></p>` : ''}
${fine(`/api/v1/views/me?days=${days}`)}`;
    return layout({ title: 'Your views', description: 'Your public views beside the people who really watched, by day, site and item.', body, active: '/views', robots: 'noindex, nofollow' });
}

function viewsItemPage({ chartNow = Date.now(), readAt = null, user, doc, days = 30, retention = null, csv = false, card = false } = {}) {
    const extra = `&service=${encodeURIComponent(doc.service)}&kind=${encodeURIComponent(doc.kind)}&id=${encodeURIComponent(doc.id)}`;
    const own = user && doc.creator && (user.subject_id === doc.creator || user.subject === doc.creator);
    const body = `<header class="rp-page-h rp-vw-head"><div><p class="rp-kicker"><a href="/views?days=${esc(days)}">Your views</a> · ${esc(serviceWord(doc.service))}</p><h1>${esc(kindWord(doc.kind))} ${esc(doc.id)}</h1>
<p class="rp-lede">${own ? 'Yours' : 'Seen as an admin'} · ${esc(doc.from || '')} to ${esc(doc.to || '')}</p>${freshness(doc, readAt, { span: false })}${tabs('/views/i', days, extra)}</div></header>
${headline(doc, true)}
${activeWatchers(doc, { scope: 'item', admin: !own })}
${last48(doc, chartNow)}
${peopleSplit(doc)}
${publicVsReal(doc)}
${curve(retention)}
${rates(doc)}
<div class="rp-vw-cols">${activity(doc)}${daily(doc, chartNow)}</div>
<div class="rp-vw-cols">${bySite(doc)}${crawlers(doc, { daySpark: true, chartNow })}</div>
${card && own ? shareCard(doc, { name: String((user && (user.display_name || user.username)) || ''), days, what: kindWord(doc.kind) }) : ''}
${csv ? `<p class="rp-vw-csv"><a class="rp-btn is-quiet" href="${esc(`/views/i.csv?service=${encodeURIComponent(doc.service)}&kind=${encodeURIComponent(doc.kind)}&id=${encodeURIComponent(doc.id)}&days=${days}`)}" download>Download CSV</a> <span class="rp-fine">This item's counts day by day. Private to you: no viewer names or ids.</span></p>` : ''}
${fine(`/api/v1/views/item?days=${days}${extra}`)}`;
    return layout({ title: `${kindWord(doc.kind)} views`, description: 'One item\'s public views beside the people who really watched, and how far they got.', body, active: '/views', robots: 'noindex, nofollow' });
}

function viewsSignedOut(next = '/views') {
    const body = `<header class="rp-page-h"><p class="rp-kicker">Your views</p><h1>Who really watched your things</h1>
<p class="rp-lede">Every view count on OpenVibe has two sides: the public number everyone sees, and the people who actually watched. Sign in to see the real side of yours, by day, by site and by item.</p>
<p>${kit.button({ href: `/auth/login?next=${encodeURIComponent(next)}`, label: 'Sign in to see yours', icon: 'forward' })}</p></header>`;
    return layout({ title: 'Your views', description: 'Sign in to see who really watched your streams, clips and posts.', body, active: '/views', robots: 'noindex, nofollow' });
}

function viewsProblem({ title = 'Your views', text } = {}) {
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/views">Your views</a></p><h1>${esc(title)}</h1><p class="rp-lede">${esc(text)}</p></header>`;
    return layout({ title, body, active: '/views', robots: 'noindex, nofollow' });
}

module.exports = { viewsPage, shareCard, roughCount, roughHours, viewsItemPage, viewsSignedOut, viewsProblem, watchTime, kindWord, rates, byKind, publicVsReal, activeWatchers, showRealPanel, publicViewsSection };
