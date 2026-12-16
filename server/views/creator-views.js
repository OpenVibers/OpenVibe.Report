'use strict';

/**
 * A creator's views pages (12-16, the owner: "two viewer counts kinda like YouTube … Only show real view counts to the
 * creators and admins"; plan step 4, ~/Claude/Notes/creator-analytics-research-1216.md):
 *   /views      the signed-in creator's own numbers: the public views beside the people who really watched, activity counts, day by day, by site and their top items;
 *   /views/i    one item: the same, plus how far people watched (Media's 20 furthest-point buckets as a curve).
 * Server-drawn, private and never cached; every number is Media's own (server/views-docs.js builds the documents).
 * Phone first: the four tiles, the range tabs and one chart a screen; desktop puts the tables beside the charts.
 */
const kit = require('openvibe-shared/kit');
const { layout, exact, fmt } = require('./index');
const { curveOf } = require('../views-docs');

const esc = kit.esc;
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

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
${tile('Public views', fmt(t.views), '', c.views, 'What everyone sees')}
${tile(item ? 'New viewers' : 'New viewers by item', fmt(t.people), '', c.people, item ? 'First counted on this item in this period' : 'One viewer can count once on each item')}
${tile('Watched', fmt(t.watched), '', c.watched, 'Views where someone stayed')}
${tile('Watch time', esc(watchTime(t.watch_seconds)), '', c.watch_seconds, num(t.avg_watch_seconds) != null ? `About ${watchTime(t.avg_watch_seconds)} a view` : '')}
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

function activity(doc) {
    const t = doc.totals || {};
    const changes = doc.change_pct || {};
    const rows = COUNTS.filter(([key]) => num(t[key]) != null).map(([key, label]) =>
        `<li class="rp-vw-step"><div class="rp-vw-step-h"><b>${esc(label)}</b><span class="rp-vw-step-n">${exact(t[key])}</span>${change(changes[key])}</div></li>`);
    if (!rows.length) return '';
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-activity-h"><h2 id="rp-vw-activity-h">Activity in this period</h2>
<p class="rp-fine">Public views include crawler visits. A watch can qualify later, even on another day. These counts overlap and do not add up to a total. Changes compare each count with the previous period.</p>
<ul class="rp-vw-funnel">${rows.join('')}</ul></section>`;
}

/** Compare both counts on one scale without clipping watched to public views. */
function daily(doc) {
    const rows = (doc.by_day || []).filter((r) => r && r.day);
    if (rows.length < 2) return '';
    const H = 150, max = Math.max(1, ...rows.map((r) => Math.max(num(r.views) || 0, num(r.watched) || 0)));
    const w = 100 / rows.length;
    const bar = (value, x, cls) => {
        const n = num(value);
        if (!n || n < 0) return '';
        const h = Math.max(1.5, (n / max) * (H - 6));
        return `<rect class="${cls}" x="${x.toFixed(2)}%" y="${(H - h).toFixed(1)}" width="${(w * 0.36).toFixed(2)}%" height="${h.toFixed(1)}" rx="1.5"/>`;
    };
    const cols = rows.map((r, i) => bar(r.views, (i + 0.1) * w, 'rp-vw-d-all')
        + bar(r.watched, (i + 0.54) * w, 'rp-vw-d-real')).join('');
    const words = rows.map((r) => `${r.day}: ${exact(r.views)} views, ${exact(r.watched)} watched`).join('; ');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-day-h"><h2 id="rp-vw-day-h">Day by day</h2>
<figure class="rp-vw-days"><svg viewBox="0 0 100 ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(words)}">${cols}</svg>
<figcaption><span>${esc(rows[0].day)}</span><span class="rp-vw-key"><i class="is-all"></i>public views <i class="is-real"></i>watched</span><span>${esc(rows[rows.length - 1].day)}</span></figcaption></figure></section>`;
}

/** Where the views came from: each delivering site's share, its views and its people. */
function bySite(doc) {
    const rows = (doc.by_site || []).filter((r) => r && (r.site || r.id) && num(r.views));
    if (!rows.length) return '';
    const list = rows.slice(0, 12).map((r) => {
        const site = String(r.site || r.id);
        const share = num(r.share_pct) || 0;
        return `<li><span class="rp-vw-site">${esc(site)}</span><span class="rp-vw-sbar"><span style="width:${Math.max(1, Math.min(100, share)).toFixed(1)}%"></span></span><span class="rp-vw-sn"><b>${fmt(r.views)}</b> views${num(r.people) != null ? ` · ${fmt(r.people)} new viewers by item` : ''}</span><span class="rp-vw-sp">${esc(share)}%</span></li>`;
    }).join('');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-site-h"><h2 id="rp-vw-site-h">Where people saw it</h2><p class="rp-fine">The same thing can show on many sites: a clip on Live, in the feed and on Video. Each site's share of your public views.</p><ul class="rp-vw-sites">${list}</ul></section>`;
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
<span class="rp-vw-inums"><span><b>${fmt(r.views)}</b> views</span><small>${fmt(r.people)} new viewers · ${fmt(r.watched)} watched</small></span></a></li>`;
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

/** Which crawlers looked (Media's named bot counts): search engines and AI crawlers that fetched the pages. */
function crawlers(doc) {
    const rows = (doc.bots || []).filter((b) => b && b.agent && num(b.views) > 0);
    if (!rows.length) return '';
    const shown = rows.slice(0, 12);
    const total = shown.reduce((a, b) => a + num(b.views), 0);
    const list = shown.map((b) => `<li><span class="rp-vw-bot">${esc(b.agent)}</span><span class="rp-vw-bn">${exact(b.views)} ${num(b.views) === 1 ? 'look' : 'looks'}</span></li>`).join('');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vw-bots-h"><h2 id="rp-vw-bots-h">Which crawlers looked</h2><p class="rp-fine">Search engines and AI crawlers that fetched your pages, once an hour each at most: ${exact(total)} looks from the crawlers listed below. They count in the public number and never as watched.</p><ul class="rp-vw-bots">${list}</ul></section>`;
}

const fine = (json) => `<p class="rp-fine">How each number is counted: <a href="https://openvibe.media/docs/views">the views guide</a>. ${json ? `<a href="${esc(json)}">These numbers as JSON</a>.` : ''}</p>`;

function viewsPage({ user, doc, days = 30 } = {}) {
    const name = String((user && (user.display_name || user.username)) || 'you');
    const t = doc.totals || {};
    const empty = ![...COUNTS.map(([key]) => key), 'people', 'watch_seconds'].some((key) => num(t[key]) > 0);
    const body = `<header class="rp-page-h rp-vw-head"><div><p class="rp-kicker">Your views · ${esc(doc.from || '')} to ${esc(doc.to || '')}</p><h1>Who really watched, ${esc(name)}</h1>
<p class="rp-lede">Compare public views with qualifying watches across your posts. Viewer counts are per item, not unique across your account.</p>${tabs('/views', days)}</div></header>
${empty ? kit.notice({ kind: 'info', text: 'Nothing of yours was counted in this window yet. Views come from your streams, recordings, clips, posts and rooms across OpenVibe.' }) : `${headline(doc)}
<div class="rp-vw-cols">${activity(doc)}${daily(doc)}</div>
<div class="rp-vw-cols">${topItems(doc)}<div>${bySite(doc)}${crawlers(doc)}</div></div>`}
${fine(`/api/v1/views/me?days=${days}`)}`;
    return layout({ title: 'Your views', description: 'Your public views beside the people who really watched, by day, site and item.', body, active: '/views', robots: 'noindex, nofollow' });
}

function viewsItemPage({ user, doc, days = 30, retention = null } = {}) {
    const extra = `&service=${encodeURIComponent(doc.service)}&kind=${encodeURIComponent(doc.kind)}&id=${encodeURIComponent(doc.id)}`;
    const own = user && doc.creator && (user.subject_id === doc.creator || user.subject === doc.creator);
    const body = `<header class="rp-page-h rp-vw-head"><div><p class="rp-kicker"><a href="/views?days=${esc(days)}">Your views</a> · ${esc(serviceWord(doc.service))}</p><h1>${esc(kindWord(doc.kind))} ${esc(doc.id)}</h1>
<p class="rp-lede">${own ? 'Yours' : 'Seen as an admin'} · ${esc(doc.from || '')} to ${esc(doc.to || '')}</p>${tabs('/views/i', days, extra)}</div></header>
${headline(doc, true)}
${curve(retention)}
<div class="rp-vw-cols">${activity(doc)}${daily(doc)}</div>
<div class="rp-vw-cols">${bySite(doc)}${crawlers(doc)}</div>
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

module.exports = { viewsPage, viewsItemPage, viewsSignedOut, viewsProblem, watchTime, kindWord };
