'use strict';
/**
 * The Report room's pages (plan 2026-10-28 §5.4). Server-rendered and whole without JavaScript; the Frame (navbar,
 * theme, footer) comes from openvibe-shared/shell, the front door from sc.room() and the accent from rooms.js.
 * server/http/pages.js builds each model from Network's open stats and Live's Rundown and after-show reports. Every
 * number shown is one a source gave, with its window or date; a missing one is left out, never shown as 0.
 *
 * AI-written text (headlines, summaries, takes) is labelled. The after-show report never prints the raw speech sample
 * or quotes of the transcript: it shows the AI's titles and topics and links to the moment in the recording.
 */
const shell = require('openvibe-shared/shell');
const ovServe = require('openvibe-shared/serve');
const appIcon = require('openvibe-shared/app-icon');
const kit = require('openvibe-shared/kit');
const seo = require('openvibe-shared/seo');
// The short home (the owner's rule, 2026-10-30): pick blocks and folds.
const { pickList, foldAround } = require('./short');
// A short name for a chip: the title, cut where it stops saying anything.
const clip = (s, n = 40) => { const x = String(s == null ? '' : s); return x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x; };
const sc = require('openvibe-shared/showcase');
const rooms = require('openvibe-shared/rooms');
const { asset } = require('../assets');
const datasetsLib = require('../datasets');
const countCheck = require('../analytics/count-check');

const NAME = 'OpenVibe.Report';

// The tables are an open dataset, not only a page: Dataset JSON-LD names the numbers and the JSON that serves them, so
// dataset search and AI retrieval can cite Report's tables instead of re-deriving them from prose.
function networkDataset() {
    return seo.jsonLd.dataset({
        name: 'Every number on OpenVibe',
        url: 'https://openvibe.report/stats',
        description: 'Page views, visitors, live streams, chat, OpenCoins and service speed across every OpenVibe site, counted by the sites themselves and published as open JSON.',
        creator: 'OpenVibe',
        keywords: ['OpenVibe', 'web analytics', 'live streaming', 'page views', 'service status', 'open data'],
        distribution: [
            { '@type': 'DataDownload', name: 'Network numbers', contentUrl: 'https://openvibe.report/api/v1/stats', encodingFormat: 'application/json' },
            { '@type': 'DataDownload', name: 'AI results and cost per task', contentUrl: 'https://openvibe.report/api/v1/ai/results', encodingFormat: 'application/json' },
            { '@type': 'DataDownload', name: 'The Rundown topics', contentUrl: 'https://openvibe.report/api/v1/rundown/topics', encodingFormat: 'application/json' },
        ],
    });
}

/** The open dataset page: daily numbers with JSON and CSV downloads under CC BY 4.0. */
function datasets({ dataset, live = null, days = 30 } = {}) {
    const d = dataset || { name: datasetsLib.NAME, description: datasetsLib.DESCRIPTION, license: datasetsLib.LICENSE, license_name: datasetsLib.LICENSE_NAME, window_days: days, rows: [] };
    const tabs = [7, 30, 90].map((x) => `<a href="/datasets?days=${x}"${Number(days) === x ? ' aria-current="page"' : ''}>${x} days</a>`).join('');
    const rows = Array.isArray(d.rows) ? d.rows : [];
    const tableRows = rows.map((r) => `<div class="rp-tr" role="row"><span role="cell">${esc(r.date)}</span><span role="cell" data-l="Page views">${r.page_views == null ? '—' : exact(r.page_views)}</span><span role="cell" data-l="New accounts">${r.new_accounts == null ? '—' : exact(r.new_accounts)}</span></div>`).join('');
    const liveRows = live && Array.isArray(live.rows) ? live.rows : [];
    const liveTable = liveRows.map((r) => `<div class="rp-tr" role="row"><span role="cell">${esc(r.date)}</span><span role="cell" data-l="Streams">${r.streams == null ? '—' : exact(r.streams)}</span><span role="cell" data-l="Creators">${r.creators == null ? '—' : exact(r.creators)}</span><span role="cell" data-l="Stream hours">${r.stream_hours == null ? '—' : `${exact(r.stream_hours)}${r.stream_hours_complete === false ? '*' : ''}`}</span><span role="cell" data-l="Peak viewers">${r.peak_viewers == null ? '—' : `${exact(r.peak_viewers)}${r.peak_viewers_complete === false ? '*' : ''}`}</span></div>`).join('');
    const liveSection = live ? `<section aria-labelledby="rp-ds-live-h"><h2 id="rp-ds-live-h">OpenVibe.Live public streams and creators (${esc(String(days))} days)</h2>
<p class="rp-fine">Ended public streams on OpenVibe.Live, aggregated by day from the approved public projection: stream count, distinct public creators, stream hours (from stream duration) and peak viewers. Only producer-verified public-eligible streams and public-approved fields are included; creator-only analytics are left out. Days with fewer than ${esc(String(live.min_creators_per_day || 5))} distinct public creators are withheld completely, so no one creator's exact metrics are disclosed. Missing duration or peak stays unknown, never zero; * marks partial stream hours or an incomplete peak. Counts only, never about a person. The Live dataset files are <a href="${esc(live.license)}">${esc(live.license_name || 'CC BY 4.0')}</a>; the licence covers these dataset outputs only, not the underlying Live data.</p>
<p><a class="rp-btn" href="/datasets/live-daily.json?days=${esc(String(days))}" download>Download JSON</a> <a class="rp-btn is-quiet" href="/datasets/live-daily.csv?days=${esc(String(days))}" download>Download CSV</a></p>
${liveRows.length ? `<div class="rp-table is-5" role="table" aria-label="OpenVibe.Live daily public streams and creators"><div class="rp-tr rp-th" role="row"><span role="columnheader">Date</span><span role="columnheader">Streams</span><span role="columnheader">Creators</span><span role="columnheader">Hours</span><span role="columnheader">Peak viewers</span></div>${liveTable}</div>` : `<p class="rp-fine">No public days with at least ${esc(String(live.min_creators_per_day || 5))} distinct public creators in this window yet.</p>`}
<p class="rp-fine">Blank cells mean the source gave no number for that day or measure, never zero. Withheld sparse days are omitted, not shown as zero. The same data: <a href="/datasets/live-daily.json?days=${esc(String(days))}"><code>/datasets/live-daily.json</code></a>.</p></section>` : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker">Open data</p><h1>OpenVibe's daily numbers, free to reuse</h1>
<p class="rp-lede">Page views across every OpenVibe site and new accounts per day, as OpenVibe.Network publishes them. Download the table as JSON or CSV under <a href="${esc(d.license)}">${esc(d.license_name || 'CC BY 4.0')}</a>. Counts only, never about a person.</p>
<nav class="rp-tabs" aria-label="Time range">${tabs}</nav></header>
<section aria-labelledby="rp-ds-dl-h"><h2 id="rp-ds-dl-h">Download the dataset</h2>
<p class="rp-fine">${esc(String(days))} days${d.updated ? ` · read ${esc(dayTime(d.updated))}` : ''} · ${rows.length} ${rows.length === 1 ? 'day' : 'days'}. Free to reuse with credit to OpenVibe; the license is <a href="${esc(d.license)}">${esc(d.license_name || 'CC BY 4.0')}</a>.</p>
<p><a class="rp-btn" href="/datasets/network-daily.json?days=${esc(String(days))}" download>Download JSON</a> <a class="rp-btn is-quiet" href="/datasets/network-daily.csv?days=${esc(String(days))}" download>Download CSV</a> ${shareButton(`OpenVibe daily numbers, ${days} days`, "OpenVibe daily numbers: page views across every OpenVibe site and new accounts per day, as open JSON or CSV under CC BY 4.0.")}</p></section>
<section aria-labelledby="rp-ds-t-h"><h2 id="rp-ds-t-h">Daily numbers (${esc(String(days))} days)</h2>
${rows.length ? `<div class="rp-table is-3" role="table" aria-label="OpenVibe daily numbers"><div class="rp-tr rp-th" role="row"><span role="columnheader">Date</span><span role="columnheader">Page views</span><span role="columnheader">New accounts</span></div>${tableRows}</div>` : '<p class="rp-fine">No daily series yet for this window.</p>'}
<p class="rp-fine">The same numbers are on <a href="/stats?days=${esc(String(days))}">Every OpenVibe site's numbers</a> and at <a href="/api/v1/stats?days=${esc(String(days))}"><code>/api/v1/stats</code></a>. Blank rows mean the source gave no number for that day, never zero.</p></section>
${liveSection}
${promptBlock([askPrompt(`Using the JSON and CSV downloads, explain OpenVibe's daily numbers for the last ${days} days and compare page views with new accounts.`, `/datasets?days=${days}`)])}`;
    return layout({ title: `Open data: OpenVibe daily numbers, ${days} days`, description: 'Download page views and new accounts per day across OpenVibe as JSON or CSV under CC BY 4.0. Counts only, open to everyone.', body, active: '/datasets', path: `/datasets${Number(days) === 30 ? '' : `?days=${Number(days)}`}`, agent: true, jsonLd: [datasetsLib.datasetJsonLd(d), ...(live ? [datasetsLib.datasetJsonLd(live)] : [])] });
}

/** The weekly State of OpenVibe: dated numbers and topics from the same open sources, with a Markdown-first twin. */
function state({ stats, rundown } = {}) {
    const d = stats || {};
    const T = d.totals || {};
    const L = d.live || null;
    const A = d.accounts || null;
    const C = d.coins || null;
    const read = d.generated_at || null;
    const weekEnd = read ? day(read) : '';
    const readTime = read ? `<time datetime="${esc(read)}">${esc(day(read))}</time>` : '';
    const facts = [];
    const add = (label, value, sub = '') => { if (value != null && value !== '') facts.push({ label, value, sub }); };
    add(`Page views, ${d.window_days || 7} days`, T.pageviews != null ? exact(T.pageviews) : null, T.change_pct != null ? `${Number(T.change_pct) > 0 ? '+' : ''}${T.change_pct}% vs the period before` : '');
    if (A) {
        if (A.new != null) add('New accounts', exact(A.new), A.total != null ? `${exact(A.total)} accounts in all` : '');
        if (A.total != null) add('Accounts', exact(A.total));
    } else if (T.accounts != null) add('Accounts', exact(T.accounts));
    if (T.sites_open != null) add('Sites open', exact(T.sites_open));
    if (T.services) add('Services up', `${exact(T.services.up)} of ${exact(T.services.checked)}`);
    if (T.requests_24h != null) add('Requests, 24 h', fmt(T.requests_24h));
    if (L) {
        add('Streams', L.streams != null ? fmt(L.streams) : null);
        add('Hours watched', L.hours_watched != null ? fmt(L.hours_watched) : null);
        add('Chat messages', L.messages != null ? fmt(L.messages) : null);
    }
    if (C) add('OpenCoins earned', C.earned != null ? fmt(C.earned) : null, C.earned_window != null ? `+${fmt(C.earned_window)} this window` : '');
    const topTopics = (rundown && Array.isArray(rundown.trending) ? rundown.trending : []).slice(0, 6);
    const lead = rundown && rundown.lead ? rundown.lead : null;
    const leadHTML = lead && lead.title ? `<section aria-labelledby="rp-st-lead-h"><h2 id="rp-st-lead-h">The lead story</h2><p class="rp-summary"><strong><a href="${lead.stream_id ? `/rundown/e/${encodeURIComponent(lead.stream_id)}` : '/rundown'}">${esc(lead.title)}</a></strong>${lead.what ? ` — ${esc(lead.what)}` : ''}</p></section>` : '';
    const topicsHTML = topTopics.length ? `<section aria-labelledby="rp-st-topics-h"><div class="rp-head-row"><h2 id="rp-st-topics-h">What streamers talked about</h2><a class="rp-more" href="/rundown">The Rundown${kit.icon('chevron')}</a></div><ul class="rp-topics">${topTopics.map((t, i) => topicCard(t, i)).join('')}</ul></section>` : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker">Weekly state${weekEnd ? ` · week ending ${esc(weekEnd)}` : ''}</p><h1>State of OpenVibe</h1>
<p class="rp-lede">The week across OpenVibe in numbers from each site's own counts and the topics streamers talked about. Counts only, never about a person.${read ? ` Numbers read ${readTime}.` : ''}</p></header>
<section aria-labelledby="rp-st-num-h"><h2 id="rp-st-num-h">This week in numbers</h2>
${facts.length ? `<div class="rp-minis">${facts.map((f) => `<div><b>${esc(f.value)}</b><span>${esc(f.label)}${f.sub ? ` · ${esc(f.sub)}` : ''}</span></div>`).join('')}</div>` : '<p class="rp-fine">No numbers answered for this week.</p>'}
<p class="rp-fine">${read ? `These stat numbers were read ${readTime}.` : 'These numbers carry the source date when the source gives one.'} The same numbers: <a href="/stats?days=7">Every OpenVibe site's numbers</a> and <a href="/api/v1/stats?days=7"><code>/api/v1/stats?days=7</code></a>.</p></section>
${leadHTML}
${topicsHTML}
<section aria-labelledby="rp-st-src-h"><h2 id="rp-st-src-h">Where these come from</h2><p class="rp-fine">Page views come from the shared navbar's anonymous counter; accounts and service status from OpenVibe.Network; streams, chat and topics from OpenVibe.Live. The daily table is downloadable as JSON or CSV under CC BY 4.0 at <a href="/datasets?days=7">Datasets</a>. This page is also available as <a href="/state.md">Markdown</a>.</p></section>`;
    return layout({
        title: `State of OpenVibe${weekEnd ? `, week ending ${weekEnd}` : ''}`,
        description: 'The week across OpenVibe in dated numbers and topics: page views, accounts, sites, services, streams and what streamers talked about.',
        body, active: '/stats', path: '/state', agent: true,
        jsonLd: [seo.jsonLd.article({
            headline: `State of OpenVibe${weekEnd ? `, week ending ${weekEnd}` : ''}`,
            url: canon('/state'),
            description: "The week across OpenVibe in dated numbers and topics, from each site's own counts.",
            author: 'OpenVibe',
        })],
    });
}
const NETWORK = 'https://openvibe.network';
const FRONT_DOOR = 'https://openvibe.network/agents';
const LIVE = 'https://openvibe.live';
const BENCH = 'https://openvibe.compare';
const ROOM = rooms.get('report');
const esc = kit.esc;
const { nameAttr } = require('./name-mark');
const imgFallback = require('./img-fallback');
let RELEASE = 'dev';
let BASE = 'https://openvibe.report';
function setRelease(id) { if (id) RELEASE = String(id); }
function configure({ baseUrl } = {}) { if (baseUrl) BASE = String(baseUrl).replace(/\/+$/, ''); }
const canon = (path) => `${BASE}${path}`;

/** A page's answer plus the network front door, for the shared Share sheet's data-text. */
function shareAnswer(answer) {
    return `${String(answer || '').replace(/\s+/g, ' ').trim()} More on OpenVibe and its agents: ${FRONT_DOOR}`;
}
function shareButton(title, answer) {
    return `<button type="button" class="rp-btn is-quiet" data-ov-share-sheet data-title="${esc(title)}" data-text="${esc(shareAnswer(answer))}">Share</button>`;
}

/** The public figures on the stats page, one clean share line; numbers the source did not give are left out. */
function statsShareAnswer(d, days) {
    const T = d.totals || {}, L = d.live, C = d.coins, A = d.accounts;
    const windowDays = d.window_days || days;
    const parts = [];
    if (n(T.pageviews) != null) parts.push(`${exact(T.pageviews)} page views in ${windowDays} days`);
    if (A && n(A.total) != null) parts.push(`${exact(A.total)} accounts`);
    else if (n(T.accounts) != null) parts.push(`${exact(T.accounts)} accounts`);
    if (T.services && n(T.services.up) != null && n(T.services.checked) != null) parts.push(`${exact(T.services.up)} of ${exact(T.services.checked)} services up`);
    if (n(T.requests_24h) != null) parts.push(`${exact(T.requests_24h)} requests in 24 hours`);
    if (L && n(L.live_now) != null) parts.push(`${exact(L.live_now)} live now${n(L.watching) != null ? ` (${exact(L.watching)} watching)` : ''}`);
    if (C && n(C.earned) != null) parts.push(`${exact(C.earned)} OpenCoins earned`);
    return `Every OpenVibe site's numbers over ${windowDays} days${parts.length ? ': ' + parts.join(', ') : ''}.`;
}

// A share line for a session report that is not public must never carry its restricted summary.
const NEUTRAL_SESSION_SHARE = 'An OpenVibe agent session report: what was asked, what came out and the proof.';

// Prompt cards (plan-seo §6): a plain question about the page, opened in the reader's own assistant with the
// canonical page link so the answer can cite the dated numbers. Nothing is sent to OpenVibe.
const ASSISTANTS = [
    ['ChatGPT', 'https://chatgpt.com/?q='],
    ['Claude', 'https://claude.ai/new?q='],
    ['Perplexity', 'https://www.perplexity.ai/search?q='],
];
function askPrompt(question, path) {
    const prompt = `Read ${canon(path)} and answer: ${question}`;
    const links = ASSISTANTS.map(([name, base]) =>
        `<a class="rp-prompt-link" href="${esc(base + encodeURIComponent(prompt))}" target="_blank" rel="noopener noreferrer" aria-label="Ask ${esc(name)}: ${esc(question)}">${esc(name)}</a>`).join('');
    return `<li class="rp-prompt"><p class="rp-prompt-q">${esc(question)}</p><p class="rp-prompt-l"><span>Ask your assistant:</span>${links}<span class="rp-prompt-note">Opens your own assistant with this question and a link to this page; nothing is sent to OpenVibe.</span></p></li>`;
}
function promptBlock(items) {
    if (!items.length) return '';
    return `<section class="rp-prompts" aria-labelledby="rp-prompts-h"><h2 id="rp-prompts-h">Ask your assistant</h2><p class="rp-fine">Open one of these in your own AI assistant with the question and a link to this page, so its answer can cite the dated numbers.</p><ul class="rp-prompt-list">${items.join('')}</ul></section>`;
}

// ── Formatting: numbers as people read them; dates in UTC (Live stores "YYYY-MM-DD hh:mm:ss" in UTC) ──
const n = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const fmt = (v) => { const x = n(v); if (x == null) return '—'; return Math.abs(x) >= 1e6 ? `${(x / 1e6).toFixed(1).replace(/\.0$/, '')}M` : Math.abs(x) >= 1e4 ? `${Math.round(x / 1e3)}k` : x.toLocaleString('en-US'); };
const exact = (v) => { const x = n(v); return x == null ? '—' : x.toLocaleString('en-US'); };
const ts = (s) => { const str = String(s || ''); const t = Date.parse(/[TZ]/.test(str) || !str.includes(' ') ? str : `${str.replace(' ', 'T')}Z`); return Number.isFinite(t) ? t : null; };
const day = (s) => { const t = ts(s); return t == null ? '' : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };
const dayTime = (s) => { const t = ts(s); return t == null ? '' : `${new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}, ${new Date(t).toISOString().slice(11, 16)} UTC`; };
// A moment in the reader's own zone and clock: Shared's theme loader rewrites <time data-ov-time> (Today 8:50 PM); the
// UTC words stay for crawlers and no-script (plan item 13: /stats, /traffic and the Rundown said every time in UTC).
const whenTag = (s) => { const t = ts(s); return t == null ? '' : `<time datetime="${new Date(t).toISOString()}" data-ov-time="day">${esc(dayTime(s))}</time>`; };
const mins = (sec) => { const s = n(sec); if (s == null) return ''; const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const pct = (v) => { const x = n(v); if (x == null) return ''; return `<span class="rp-pill ${x > 0 ? 'is-up' : x < 0 ? 'is-down' : 'is-flat'}">${x > 0 ? '▲' : x < 0 ? '▼' : '•'} ${Math.abs(x)}%</span>`; };
const who = (u) => (u ? u.display_name || u.username || '' : '');
const AI = '<span class="rp-ai" title="Written by AI from the stream\'s own speech, chat and numbers">Written by AI</span>';

// ── The AI boards (OpenVibe.Bench, plan 2026-10-28 §4.12): every number is Bench's; Report renders it ──
/** Money as Bench quotes it (Report never derives a price): dollars, cents, or fractions of a cent. */
const usd = (v) => {
    const x = n(v);
    if (x == null) return '—';
    if (!x) return '$0';
    const a = Math.abs(x);
    if (a >= 1000) return `$${x.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
    if (a >= 1) return `$${x.toFixed(2)}`;
    if (a >= 0.01) return Math.abs(x - Math.round(x * 100) / 100) < 1e-9 ? `$${x.toFixed(2)}` : `$${Number(x.toPrecision(2))}`;
    return `$${Number(x.toPrecision(2))}`;
};
/** A share of games won or tasks passed: 0.8333 → 83%. */
const share = (v) => { const x = n(v); return x == null ? '—' : `${Math.round(x * 100)}%`; };
/** The rating with its 95% interval as text — "1043 ± 38" — the exact bounds in the title. */
function rating(r) {
    const elo = n(r && r.elo);
    if (elo == null) return '—';
    const lo = n(r && r.ci_lower), hi = n(r && r.ci_upper);
    if (lo == null || hi == null) return `${Math.round(elo)}`;
    const half = Math.round(Math.max(Math.abs(hi - elo), Math.abs(elo - lo)));
    return `<span title="95% interval ${Math.round(lo)}–${Math.round(hi)} Elo">${Math.round(elo)} ± ${half}</span>`;
}
/** Provisional: Bench marks it on the boards; a summary's games say the same thing (fewer than ten). */
const provisional = (r) => Boolean(r && (r.provisional != null ? r.provisional : n(r.games) != null && Number(r.games) < 10));
const flag = (r) => (provisional(r) ? ' <span class="rp-flag" title="Fewer than ten games: this rating can still move a lot">provisional</span>' : '');
const roomName = (id) => { const s = String(id || ''); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };
const judgeWord = (j) => ({ human_pairwise: 'voted on blind, two at a time', rubric: 'scored on a rubric', automatic_grader: 'graded automatically', test_suite: 'judged by a test suite', game_outcome: 'judged by the game outcome' }[j] || j || '—');
/** A kind's game count: every model's games added and halved, because two models play each game. */
const gamesOf = (rows) => Math.round((rows || []).reduce((sum, r) => sum + (n(r && r.games) || 0), 0) / 2);

const NAV = [
    { label: 'You', href: '/you', icon: 'user' },
    { label: 'Views', href: '/views', icon: 'eye' },
    { label: 'Numbers', href: '/stats', icon: 'chart' },
    { label: 'Searches', href: '/searches', icon: 'search' },
    { label: 'Traffic', href: '/traffic', icon: 'globe' },
    { label: 'The Rundown', href: '/rundown', icon: 'news' },
    { label: 'API', href: '/developers', icon: 'code', more: true },
];

function layout({ title, description, canonical = null, path = null, robots = 'index, follow', body, active = '/', jsonLd = [], agent = false, inlineStyles = [], og = null, numbers = false }) {
    canonical = canonical || (path ? canon(path) : undefined);
    const ogTags = og ? [
        `<meta property="og:type" content="${esc(og.type || 'website')}">`,
        `<meta property="og:site_name" content="${esc(NAME)}">`,
        `<meta property="og:title" content="${esc(og.title || title || NAME)}">`,
        `<meta property="og:description" content="${esc(og.description || description || '')}">`,
        og.url ? `<meta property="og:url" content="${esc(og.url)}">` : '',
        og.image ? `<meta property="og:image" content="${esc(og.image)}">` : '',
        '<meta name="twitter:card" content="summary">',
    ].filter(Boolean).join('\n') : '';
    const navbar = {
        service: 'report',
        apiBase: NETWORK,
        links: NAV.map((l) => ({ ...l, active: l.href === active || (l.href !== '/' && active.startsWith(l.href)) })),
        appBar: [{ label: 'Home', href: '/', icon: 'home' }, { label: 'Numbers', href: '/stats', icon: 'chart' }, { label: 'Rundown', href: '/rundown', icon: 'news' }],
        history: { type: 'page', title: title || NAME },
        // Sign-in is this site's own (openvibe-sdk/sso at /auth): the navbar's buttons and its silent check use it.
        silentLogin: `${BASE}/auth/login?silent=1&next={url}`,
        loginUrl: '/auth/login?next={path}',
        logoutUrl: '/auth/logout?next={path}',
    };
    const footer = { service: 'report', variant: 'full', mount: '#ov-footer', brandName: NAME };
    return shell.page({
        name: NAME,
        lang: 'en',
        title: title || `${NAME}: ${ROOM.line}`,
        titleSuffix: title ? ` · ${NAME}` : '',
        siteName: NAME,
        description: description || 'The network\'s numbers open to everyone, what streamers talked about in The Rundown, and every stream\'s after-show report.',
        canonical,
        // A page with a Markdown twin (server/agent-pages.js) names it in the head; only twinned pages set agent.
        agentLayer: agent,
        llms: `${BASE}/llms.txt`,
        robots,
        jsonLd,
        home: '/',
        navLinks: NAV,
        navbar,
        footer,
        // Not deferred: it listens for a picture's error before the body's pictures load (server/views/img-fallback.js).
        head: `<script src="${esc(asset('js/img-fallback.js'))}"></script>
${appIcon.headTags({ site: 'report' })}
${seo.feedLinkTags({ rss: '/feed.xml', atom: '/feed.atom', json: '/feed.json', title: 'OpenVibe.Report — public agent reports' })}
<link rel="stylesheet" href="${esc(ovServe.url('kit.css'))}">
<link rel="stylesheet" href="${esc(ovServe.url('kit-data.css'))}">
<link rel="stylesheet" href="${esc(ovServe.url('room.css'))}">
<link rel="stylesheet" href="${esc(ovServe.url('showcase.css'))}">
<link rel="stylesheet" href="${esc(asset('css/app.css'))}">
${active === '/stats' ? `<link rel="stylesheet" href="${esc(asset('css/analytics.css'))}">` : ''}
${numbers ? `<link rel="stylesheet" href="${esc(asset('css/numbers.css'))}">` : ''}
<script src="${esc(ovServe.url('kit-web.js'))}" defer></script>
<script src="${esc(ovServe.url('kit-data-web.js'))}" defer></script>
<script src="${esc(ovServe.url('motion.js'))}" defer></script>
${(inlineStyles || []).map((css) => `<style>${css}</style>`).join('\n')}
${ogTags}
<meta name="ov-boost" content="report@${esc(RELEASE)}">`,
        body: `<a class="skip" href="#main">Skip to content</a>
<div id="navbar-mount"></div>
<main id="main" class="rp ov-room${numbers ? ' rp-numbers' : ''}" style="${rooms.style('report')}"><div class="rp-wrap">${body}</div></main>
<script>window.__OV_PAGE = ${JSON.stringify({ navbar, footer }).replace(/</g, '\\u003c')};
document.addEventListener('DOMContentLoaded', function () { try { if (window.OpenVibeFooter) OpenVibeFooter.init(window.__OV_PAGE.footer); } catch (e) { /* optional */ } });</script>`,
    });
}

// ── Charts: server-drawn SVG, crisp at any size, each with its numbers for screen readers ──
const chartPace = require('./chart-pace');
const numbersDaily = require('./numbers-daily');
function bars(points, label, { h = 140, pace = null } = {}) {
    const pts = (points || []).filter((p) => p && (p.gap || n(p.n) != null)).map((p) => ({
        key: p.day, n: p.gap ? null : Number(p.n), gap: !!p.gap, time: chartPace.bucketStart(p.day, 'day'),
        b: pace ? chartPace.bucket(p.day, pace) : { state: 'complete', factor: 1 },
    })).filter((p) => Number.isFinite(p.time)).sort((a, b) => a.time - b.time);
    if (pts.length < 2) return '';
    const max = Math.max(1, ...pts.filter((p) => !p.gap && chartPace.visible(p.b)).map((p) => chartPace.plotted(p.n, p.b)));
    const t0 = pts[0].time, t1 = pts[pts.length - 1].time;
    const spanDays = Math.max(1, (t1 - t0) / 86400000);
    const bw = Math.min(12, 90 / (spanDays + 1));
    const labelFor = (p) => p.gap ? `${day(p.key)}: counting gap` : `${day(p.key)}: ${exact(p.n)}${p.b.state === 'pace' ? ` so far; on pace for ${exact(chartPace.estimate(p.n, p.b))}` : ''}`;
    const cols = pts.map((p) => {
        if (!chartPace.visible(p.b)) return '';
        const x = ((p.time - t0) / Math.max(1, t1 - t0)) * (100 - bw);
        if (p.gap) return `<rect data-date="${esc(p.key)}" class="rp-chart-gap" x="${x.toFixed(2)}%" y="8" width="${bw.toFixed(2)}%" height="${h - 16}" rx="3" fill="none" stroke-dasharray="4 3"><title>${esc(labelFor(p))}</title></rect>`;
        const bh = Math.max(1.5, (chartPace.plotted(p.n, p.b) / max) * (h - 18));
        const cls = p.b.state === 'pace' ? ' class="rp-chart-pace" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"' : '';
        return `<rect data-date="${esc(p.key)}"${cls} x="${x.toFixed(2)}%" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(2)}%" height="${bh.toFixed(1)}" rx="3"><title>${esc(labelFor(p))}</title></rect>`;
    }).join('');
    const first = pts[0], last = pts[pts.length - 1], legend = chartPace.todayNote(pts.map((p) => p.b));
    const gapNote = pts.some((p) => p.gap) ? 'Dec 26: the page counter was silent for part of the day. The measured count remains in the API; the chart shows a gap.' : '';
    return `<figure class="rp-bars"><svg viewBox="0 0 100 ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(`${label}: ${pts.filter((p) => chartPace.visible(p.b)).map(labelFor).join(', ')}${legend ? `. ${legend}` : ''}`)}">${cols}</svg>`
        + `<figcaption><span>${esc(day(first.key))}</span><span>${esc(day(last.key))}</span></figcaption>${legend ? `<p class="rp-pace-note">${esc(legend)}</p>` : ''}${gapNote ? `<p class="rp-pace-note">${esc(gapNote)}</p>` : ''}</figure>`;
}
function spark(points, { pace = null, label = '', preserve = false, describe = null, separator = '; ' } = {}) {
    const W = 240, H = 56;
    const pts = (points || []).map((p) => ({
        value: n(typeof p === 'number' ? p : p?.n), day: p?.day,
        b: pace ? chartPace.bucket(p?.day, pace) : { state: 'complete', factor: 1 },
    }));
    const data = preserve ? pts : pts.filter((p) => p.value != null);
    if (data.length < 2) return '';
    const max = Math.max(1, ...data.filter((p) => p.value != null && chartPace.visible(p.b)).map((p) => chartPace.plotted(p.value, p.b)));
    const xy = (p, i) => [(i / (data.length - 1)) * W, H - 4 - (chartPace.plotted(p.value, p.b) / max) * (H - 10)];
    const pos = (a) => `${a[0].toFixed(1)} ${a[1].toFixed(1)}`;
    const runs = [];
    let run = [], projected = '';
    data.forEach((p, i) => {
        if (p.value == null || !chartPace.visible(p.b)) { if (run.length) runs.push(run); run = []; return; }
        const q = xy(p, i);
        if (p.b.state === 'pace') {
            const prev = run.at(-1);
            const detail = `${describe ? describe(p) : `${day(p.day)}: ${exact(p.value)}`} so far; on pace for ${exact(chartPace.estimate(p.value, p.b))}`;
            projected += `<g class="rp-spark-pace" data-date="${esc(p.day)}"><title>${esc(detail)}</title>${prev ? `<path class="rp-spark-line" d="M${pos(prev)} L${pos(q)}" stroke-dasharray="4 3"/>` : ''}<circle cx="${Math.min(W - 3, q[0]).toFixed(1)}" cy="${q[1].toFixed(1)}" r="3" stroke-dasharray="2 2"/></g>`;
            if (run.length) runs.push(run);
            run = [];
        } else run.push(q);
    });
    if (run.length) runs.push(run);
    const paths = runs.map((r) => {
        if (r.length === 1) return `<circle class="rp-spark-dot" cx="${Math.max(2, Math.min(W - 2, r[0][0])).toFixed(1)}" cy="${r[0][1].toFixed(1)}" r="2"/>`;
        const line = r.map((a, i) => `${i ? 'L' : 'M'}${pos(a)}`).join(' ');
        return `<path class="rp-spark-area" d="${line} L${r.at(-1)[0]} ${H} L${r[0][0]} ${H}Z"/><path class="rp-spark-line" d="${line}"/>`;
    }).join('');
    const legend = chartPace.todayNote(data.map((p) => p.b));
    const read = data.filter((p) => p.value != null && chartPace.visible(p.b)).map((p) =>
        `${describe ? describe(p) : `${day(p.day)} ${exact(p.value)}`}${p.b.state === 'pace' ? ` so far, on pace for ${exact(chartPace.estimate(p.value, p.b))}` : ''}`).join(separator);
    const a11y = label ? `role="img" aria-label="${esc(`${label}: ${read}${legend ? `. ${legend}` : ''}`)}"` : 'aria-hidden="true"';
    return `<svg class="rp-spark" viewBox="0 0 ${W} ${H}" ${a11y}>${paths}${projected}</svg>`;
}

/**
 * The home's picture (MOTION-1, 2026-11-02: sc.room drew its default motif): an after-show report in miniature, the
 * thing Report writes for every stream. A sample stream, its viewers minute by minute with the peak, chat, and the top
 * moment. The numbers are a sample, said as one; the real reports are a tap away.
 */
function reportMotif() {
    const sample = [3, 5, 9, 14, 18, 22, 27, 31, 41, 37, 33, 35, 29, 24, 19, 15].map((v) => ({ n: v }));
    return `<div class="rp-motif" aria-hidden="true">
<div class="rp-mf-head"><span class="rp-mf-k">After the show · sample</span><b>Tuesday stream · 2 h 14 m</b></div>
<div class="rp-mf-curve">${spark(sample)}<span class="rp-mf-peak">peak 41</span></div>
<ul class="rp-mf-facts"><li><b>1,204</b><span>chat messages</span></li><li><b>186</b><span>people came by</span></li><li><b>01:12</b><span>top moment</span></li></ul>
<p class="rp-mf-note">“The cat walks in” · the clip with the most replays</p>
</div>`;
}
/** A stream's viewers minute by minute (Live's curve: [time, viewers, chat messages]). */
function curve(points) {
    const pts = (points || []).filter((p) => Array.isArray(p) && ts(p[0]) != null);
    if (pts.length < 2) return '';
    const W = 600, H = 150, t0 = ts(pts[0][0]), t1 = ts(pts[pts.length - 1][0]);
    const maxV = Math.max(1, ...pts.map((p) => Number(p[1]) || 0)), maxC = Math.max(1, ...pts.map((p) => Number(p[2]) || 0));
    const X = (t) => ((t - t0) / Math.max(1, t1 - t0)) * W;
    const view = pts.map((p, i) => `${i ? 'L' : 'M'}${X(ts(p[0])).toFixed(1)} ${(H - 8 - ((Number(p[1]) || 0) / maxV) * (H - 24)).toFixed(1)}`).join(' ');
    const chat = pts.map((p) => { const c = Number(p[2]) || 0; if (!c) return ''; const bh = (c / maxC) * 36; return `<rect x="${(X(ts(p[0])) - 1.5).toFixed(1)}" y="${(H - bh).toFixed(1)}" width="3" height="${bh.toFixed(1)}" rx="1"/>`; }).join('');
    return `<figure class="rp-curve"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(`Viewers over the stream, peak ${exact(maxV)}; chat messages as bars`)}"><g class="rp-curve-chat">${chat}</g><path class="rp-curve-area" d="${view} L${W} ${H} L0 ${H}Z"/><path class="rp-curve-line" d="${view}"/></svg>`
        + `<figcaption><span>${whenTag(pts[0][0])}</span><span class="rp-legend"><i class="is-v"></i>viewers <i class="is-c"></i>chat</span><span>${esc(new Date(t1).toISOString().slice(11, 16))} UTC</span></figcaption></figure>`;
}

const tile = (label, value, sub = '', extra = '') => (value == null || value === '' ? '' : `<div class="rp-tile"><span class="rp-tile-l">${esc(label)}</span><b class="rp-tile-v">${value}</b>${sub ? `<span class="rp-tile-s">${sub}</span>` : ''}${extra}</div>`);
const KIND = { games: 'Games', chat: 'Chat', irl: 'IRL', news: 'News', tech: 'Tech', music: 'Music', art: 'Art' };

/** A Rundown take or segment as a row: the AI's title, what was said (AI), the streamer and when. */
function takeRow(t) {
    if (!t) return '';
    const sid = t.stream_id || (t.stream && t.stream.id);
    const tu = t.user || (t.stream && t.stream.user);
    const by = who(tu);
    return `<li class="rp-take"><h3>${sid ? `<a href="/rundown/e/${encodeURIComponent(sid)}">${esc(t.title)}</a>` : esc(t.title)}</h3>${t.what ? `<p>${esc(t.what)}</p>` : ''}`
        + `<p class="rp-meta">${by ? `<a href="/rundown/s/${encodeURIComponent((tu || {}).username || '')}"${nameAttr(tu)}>${esc(by)}</a>` : ''}${t.at || t.started_at ? `${whenTag(t.at || t.started_at)}` : ''}</p></li>`;
}
function topicCard(t, i) {
    if (!t || !t.slug) return '';
    return `<li${i == null ? '' : ` data-i="${i}"`}><a class="rp-topic" href="/rundown/t/${encodeURIComponent(t.slug)}"><span class="rp-kind">${esc(KIND[t.kind] || t.kind || 'Topic')}</span><b>${esc(t.title)}</b>${t.headline ? `<span class="rp-topic-h">${esc(t.headline)}</span>` : ''}`
        + `<span class="rp-meta">${[n(t.takes) ? `${exact(t.takes)} take${Number(t.takes) === 1 ? '' : 's'}` : '', n(t.streamers) ? `${exact(t.streamers)} streamer${Number(t.streamers) === 1 ? '' : 's'}` : '', t.last_seen_at ? day(t.last_seen_at) : ''].filter(Boolean).map(esc).join(' · ')}</span></a></li>`;
}
function streamCard(s) {
    if (!s || !s.stream_id) return '';
    const ep = s.episode && s.episode.title ? s.episode : null;
    // The card opens the stream's Rundown episode, which every stream in the feed has (it has takes). Its after-show report
    // exists only for some streams, and the card linked to it for all of them: 404s for most (2026-11-01).
    return imgFallback.card({ href: `/rundown/e/${encodeURIComponent(s.stream_id)}`, title: ep ? ep.title : s.title || 'Stream', peek: ep ? (ep.logline || s.title || '') : '', type: 'stream', live: !!s.live, corner: n(s.minutes) ? `${s.minutes} min` : '', who: who(s.user), avatar: s.user && s.user.avatar_url, when: s.started_at ? ts(s.started_at) : null, image: s.thumbnail_url, count: n(s.takes_total) ? [s.takes_total, Number(s.takes_total) === 1 ? 'take' : 'takes'] : null });
}

// ── What it costs (plan 336): free here, free to run yourself, and where your data goes ──
// The licences are read from the installed packages, so the block cannot name a licence the code does not carry.
const REPO = 'https://github.com/OpenVibers/OpenVibe.Report';
const ACCOUNT_DATA = 'https://openvibe.network/my#accounts';
const accountData = require('../identity/account-data');
const spdx = (manifest) => {
    try { return String(require(manifest).license || '').replace(/-only$/, ''); } catch { return ''; }
};
function libraryLicences() {
    const byLicence = new Map();
    for (const lib of ['openvibe-shared', 'openvibe-sdk', 'openvibe-contracts']) {
        const lic = spdx(`${lib}/package.json`);
        if (lic) byLicence.set(lic, [...(byLicence.get(lic) || []), lib]);
    }
    return [...byLicence].map(([lic, libs]) => `${libs.join(' and ')} (${lic})`).join(', ');
}
function costsBlock() {
    const own = spdx('../../package.json');
    const libs = libraryLicences();
    const section = sc.pricing({
        title: 'What it costs',
        lede: 'Nothing. Report is free to read here and free to run on your own server.',
        tiers: [
            { name: 'Here, on openvibe.report', price: 0, highlight: true, items: [
                'The public numbers, the Rundown and the open API, no account needed',
                'We run the server, keep it up to date and read the other OpenVibe sites for you',
                'Sign in for your own stats, views and session reports, and to open a report someone shared only with chosen people',
                'Staff pages need a staff account',
            ], action: { href: '/stats', label: 'See the numbers' } },
            { name: 'On your own server', price: 0, items: [
                own ? `Report's code is open under ${own}` : 'Report\'s code is open',
                libs ? `Built on ${libs}` : '',
                'Node 22 and PostgreSQL; PGlite to try it on a laptop',
                'You run it and keep it up yourself',
            ].filter(Boolean), action: { href: REPO, label: 'Get the code' } },
        ],
    });
    // What Report adds to the copy comes from its account-data table map, the code that builds the export.
    const data = `<p class="sc-note rp-costs-note">Your data: download a copy or delete your account in <a href="${esc(ACCOUNT_DATA)}">your OpenVibe account</a>. `
        + `Report adds ${esc(accountData.exportedList())} to the copy. ${esc(accountData.NOT_EXPORTED)}. `
        + 'Deleting the account erases all of it here, the sharing of your reports included.</p>';
    return section.replace(/<\/section>$/, `${data}</section>`);
}

// ── Pages ──
function home({ chartNow = Date.now(), stats, rundown, topics } = {}) {
    const T = (stats && stats.totals) || {};
    const L = (stats && stats.live) || {};
    const R = rundown || {};
    const streams = (R.streams || []).slice(0, 10).map(streamCard).filter(Boolean);
    const trending = ((topics && topics.topics) || R.trending || []).slice(0, 6);
    const lead = R.lead;
    const leadHTML = lead ? `<section class="rp-lead" aria-labelledby="rp-lead-h"><p class="rp-kicker">The Rundown · lead</p><h2 id="rp-lead-h">${lead.stream_id || (lead.stream && lead.stream.id) ? `<a href="/rundown/e/${encodeURIComponent(lead.stream_id || lead.stream.id)}">${esc(lead.title)}</a>` : esc(lead.title)}</h2>`
        + `${lead.what ? `<p class="rp-lead-what">${esc(lead.what)}</p>` : ''}${lead.take ? `<p class="rp-lead-take">${esc(lead.take)}</p>` : ''}<p class="rp-meta">${AI}${who(lead.user) ? ` · <span${nameAttr(lead.user)}>${esc(who(lead.user))}</span>` : ''}</p></section>` : '';
    const topicsHTML = trending.length ? `<section aria-labelledby="rp-tr-h"><div class="rp-head-row"><h2 id="rp-tr-h">What streamers talked about</h2><a class="rp-more" href="/rundown">The Rundown${kit.icon('chevron')}</a></div><ul class="rp-topics pick-list">${trending.map((t, i) => topicCard(t, i)).join('')}</ul></section>` : '';
    // The short home (the owner's rule, 2026-10-30): the topics are one pick block, a row of chips picks one of them,
    // and the parts a reader rarely needs are folds.
    const topicsBlock = trending.length ? pickList({
        key: 'topics',
        label: 'What streamers talked about',
        head: 'What streamers talked about',
        labels: trending.map((t) => clip(t.title, 40)),
        html: topicsHTML,
    }) : '';
    const pv = stats && stats.pageviews_daily;
    const numbersScene = pv && pv.length > 1 ? {
        title: 'Every number says what it counts',
        text: `${stats.note || 'Counts only, never about a person.'} The same numbers are open JSON for anyone to reuse.`,
        html: `<div class="rp-scene-num"><span class="rp-tile-l">Page views, last ${esc(stats.window_days || 7)} days</span><b>${exact(T.pageviews)}</b>${pct(T.change_pct)}${spark(pv, { pace: { chartNow, observedAt: stats.generated_at }, label: 'Page views a day', preserve: true })}</div>`,
        action: { href: '/stats', label: 'All the numbers' },
    } : null;
    const body = sc.room({
        room: 'report',
        hero: {
            title: ROOM.line,
            lede: 'The network\'s numbers, open to everyone. What streamers talked about, written up. Every stream\'s after-show report. Each number with what it counts and when.',
            start: { href: '/stats', label: 'See the numbers' },
            chips: [{ label: 'Last 7 days', href: '/stats?days=7' }, { label: 'Last 30 days', href: '/stats?days=30' }, { label: 'The Rundown', href: '/rundown' }],
            motif: reportMotif(),
        },
        proof: [
            { value: n(T.pageviews), label: 'page views this week', asOf: stats && stats.generated_at ? day(stats.generated_at) : null },
            { value: n(T.accounts), label: 'accounts' },
            { value: n(L.streams), label: 'streams so far' },
            { value: n(R.counts && R.counts.takes), label: 'takes written up' },
        ].filter((p) => p.value),
        rails: streams.length ? [{ id: 'episodes', title: 'Latest episodes', more: { href: '/rundown', label: 'The Rundown' }, items: streams }] : [],
        html: leadHTML + topicsBlock + promptBlock([
            askPrompt('Summarize the latest OpenVibe numbers and what streamers talked about this week, with dates and sources.', '/'),
        ]) + costsBlock(),
        scenes: [numbersScene].filter(Boolean),
        explore: { title: 'More on Report', items: [
            { title: 'Every site\'s numbers', text: 'Page views, people, streams and how fast each service answers', href: '/stats', icon: 'ov:gauge' },
            { title: 'Open datasets', text: 'Download the daily numbers as JSON or CSV under CC BY 4.0', href: '/datasets', icon: 'ov:gauge' },
            { title: 'The Rundown', text: 'What streamers talked about, topic by topic', href: '/rundown', icon: 'ov:news' },
            { title: 'AI models', text: 'Which AI does each job best, what it costs and how fast it is: the comparison lives on OpenVibe.Compare', href: 'https://openvibe.compare/ai', icon: 'ov:ai' },
            { title: 'Status', text: 'Whether every OpenVibe service is up right now', href: 'https://openvibe.network/status', icon: 'ov:ping' },
        ] },
        dev: { title: 'For developers', lede: 'Every number here is open JSON, readable from any site.', samples: [
            { label: 'The network, last 30 days', lang: 'bash', code: 'curl "https://openvibe.report/api/v1/stats?days=30"' },
            { label: 'The Rundown', lang: 'bash', code: 'curl https://openvibe.report/api/v1/rundown/topics' },
        ], links: [{ label: 'The API', href: '/developers' }, { label: 'llms.txt', href: '/llms.txt' }] },
        faq: { items: [
            ['Where do these numbers come from?', 'From the services themselves: page views from the shared navbar\'s anonymous counter and OpenVibe.Live\'s own analytics, traffic from the servers\' metrics, streams and chat from Live. Each page says what a number counts and when it was read.'],
            ['Is anything here about me?', 'No. Every number is a count. The Rundown and the after-show reports are about public streams, and a streamer can opt out of The Rundown.'],
            ['Who writes the after-show reports?', 'An AI, from the stream\'s own numbers, chat and speech, and it says so on every report. It describes what happened, people included.'],
        ] },
    });
    // The numbers, the code samples and the questions are the parts a reader rarely needs on a phone.
    let out = foldAround(body, '>Every number says what it counts</h2>', 'numbers', '<h2 id="rp-numbers-h">Every number says what it counts</h2>');
    out = foldAround(out, '>What it costs</h2>', 'costs', '<h2 id="rp-costs-h">What it costs</h2>');
    out = foldAround(out, '>For developers</h2>', 'dev', '<h2 id="rp-dev-h">For developers</h2>');
    out = foldAround(out, '>Questions</h2>', 'faq', '<h2 id="rp-faq-h">Questions</h2>');
    return layout({
        title: null, body: out, active: '/', path: '/', agent: true,
        jsonLd: [seo.jsonLd.website({ name: 'OpenVibe.Report', url: 'https://openvibe.report/', description: "The network's numbers open to everyone, what streamers talked about in The Rundown, and every stream's after-show report." }), seo.jsonLd.organization(), networkDataset()],
        // The rule that shows the picked topic of the pick list: one per topic, written for this page.
    });
}

// ── Views (OpenVibe.Media's one view store): per item, per creator and per site ──────────────
// A row is { id, service?, kind?, item_id?, site, creator, views, engaged, previews, peak_concurrent }.
// Every number came from Media's GET /api/v1/views/aggregate; a missing dimension leaves its table out, never a zero.
function viewRow(row, label, href) {
    const name = href ? `<a href="${esc(href)}">${esc(label)}</a>` : esc(label || 'Unknown');
    return `<div class="rp-tr" role="row"><span role="cell" class="rp-site">${name}<small>${esc(row.site || '')}</small></span>`
        + `<span role="cell" data-l="Views">${exact(row.views)}</span>`
        + `<span role="cell" data-l="Engaged">${exact(row.engaged)}</span>`
        + `<span role="cell" data-l="From previews">${exact(row.previews)}</span>`
        + `<span role="cell" data-l="Peak live">${row.peak_concurrent == null ? '—' : exact(row.peak_concurrent)}</span></div>`;
}
function viewTable(title, rows, kind) {
    if (!rows || !rows.length) return '';
    const body = rows.map((row) => {
        if (kind === 'item') {
            const name = `${row.kind} ${row.item_id}`;
            const href = row.service === 'media' && row.kind === 'vod' ? `https://openvibe.media/v/${encodeURIComponent(row.item_id)}`
                : row.service === 'media' && row.kind === 'clip' ? `https://openvibe.media/c/${encodeURIComponent(row.item_id)}` : null;
            return viewRow(row, name, href);
        }
        if (kind === 'creator') return viewRow(row, row.creator || row.id || 'Unknown', row.creator ? `/c/${encodeURIComponent(row.creator)}` : null);
        return viewRow(row, row.site || row.id || 'Unknown', null);
    }).join('');
    return `<section aria-labelledby="rp-v-${esc(kind)}"><h2 id="rp-v-${esc(kind)}">${esc(title)}</h2>
<div class="rp-table" role="table" aria-label="${esc(title)}"><div class="rp-tr rp-th" role="row"><span role="columnheader">${kind === 'item' ? 'Item' : kind === 'creator' ? 'Creator' : 'Site'}</span><span role="columnheader">Views</span><span role="columnheader">Engaged</span><span role="columnheader">From previews</span><span role="columnheader">Peak live</span></div>${body}</div></section>`;
}
function viewsSection(v) {
    if (!v) return '';
    const items = v.items && v.items.rows || [];
    const sites = v.sites && v.sites.rows || [];
    if (!items.length && !sites.length) return '';
    return viewSectionMarkup(viewTable('Top items', items, 'item') + (sites.length ? '<p class="rp-fine">Site engagement is in the site table below.</p>' : ''));
}

function statsSiteTable(sites, mediaSites, days, observedAt, range = null) {
    const q = new URLSearchParams({ period: range ? range.period : days === 1 ? 'today' : days === 7 ? 'week' : days === 90 ? 'quarter' : 'month',
        compare: range && !range.compare ? '0' : '1' });
    if (range && range.period === 'custom') { q.set('from', range.from); q.set('to', range.to); }
    const media = new Map((mediaSites || []).map((row) => [String(row.site || row.id), row]));
    const rows = (sites || []).filter((site) => site && site.name).map((site) => {
        const mediaId = site.id === 'media-hub' ? 'video' : site.id;
        const counted = media.get(mediaId) || {};
        const daily = (Array.isArray(site.daily) ? site.daily : []).filter((point) => point && point.day !== String(observedAt || '').slice(0, 10));
        const gap = daily.some((point) => point.day === '2026-12-26');
        const comparisonGap = range && [range, range.previous].some((span) => span && span.from <= '2026-12-26' && span.to >= '2026-12-26');
        return {
            name: site.name, host: site.host, id: site.id, url: `/stats/sites/${encodeURIComponent(site.id)}?${q}`, siteUrl: site.url,
            iconUrl: appIcon.faviconUrl(site.icon || site.id),
            people: site.unique_visitors == null ? null : Number(site.unique_visitors),
            views: site.pageviews == null ? null : Number(site.pageviews),
            videoViews: counted.views == null ? null : Number(counted.views),
            change: range && !range.compare || comparisonGap || gap || site.change_pct == null || site.pageviews_prev == null || site.pageviews_prev < 100 ? null : Number(site.change_pct),
            changeLabel: range && !range.compare || comparisonGap || gap ? null : site.pageviews_prev != null && site.pageviews_prev < 100 ? 'New' : null,
            engaged: counted.engaged == null ? null : Number(counted.engaged),
            trend: daily.filter((point) => point.day < (gap ? '2026-12-26' : '9999-12-31'))
                .filter((point) => point.n != null).map((point) => Number(point.n)).filter(Number.isFinite),
            trendAfter: gap ? daily.filter((point) => point.day > '2026-12-26' && point.n != null).map((point) => Number(point.n)).filter(Number.isFinite) : [],
            gap,
        };
    });
    if (!rows.length) return '';
    const payload = JSON.stringify(rows).replace(/</g, '\\u003c');
    const fields = [
        ['people', 'Visitor-days'], ['views', 'Page views'], ['videoViews', 'Video views'], ['change', 'Change'], ['engaged', 'Engaged viewers'],
    ].filter(([key]) => rows.some((row) => row[key] != null || key === 'change' && row.changeLabel != null));
    const fallback = `<table class="ovm-table"><caption>${rows.length} sites</caption><thead><tr><th scope="col">Site</th>${fields.map(([, label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr><td><a class="rp-site-link" href="${esc(row.url || '#')}"><img src="${esc(row.iconUrl)}" width="26" height="26" alt="">${esc(row.name)}</a></td>${fields.map(([key]) => `<td>${row[key] == null ? esc(key === 'change' && row.changeLabel || 'We do not count this yet') : key === 'change' ? `${row[key] > 0 ? '+' : ''}${exact(row[key])}%` : exact(row[key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    return `<section id="sites" class="rp-site-table-section" aria-labelledby="rp-sites-h"><h2 id="rp-sites-h">Every site</h2>
<p class="rp-fine">${esc(days)} days. Visitor-days and page views: Network browser counter. Video views and engaged viewers: Media watched-item counter. These measure different actions. The small curve shows daily page views; December 26 has a counting gap.</p>
<label class="rp-site-search">Find a site <input id="rp-site-search" type="search" autocomplete="off" placeholder="Search sites" aria-controls="rp-site-table"></label>
<div id="rp-site-table" class="ovm-table-wrap">${fallback}</div><script id="rp-site-data" type="application/json">${payload}</script>
<script src="${esc(ovServe.url('ov-metrics.js'))}" defer></script><script src="${esc(asset('js/stats-sites.js'))}" defer></script></section>`;
}

function creatorViewsSection(v) {
    const rows = v && v.rows || [];
    return rows.length ? viewSectionMarkup(viewTable('Creator views', rows, 'creator')) : '';
}

function viewSectionMarkup(tables) {
    return `<section aria-labelledby="rp-views-h"><h2 id="rp-views-h">Views and engaged viewers</h2>
<p class="rp-fine">Counted by OpenVibe.Media for every kind: a Feed preview counts from one second, once per person per item per 30 minutes, and a viewer is engaged after 30 seconds or a third of the video (60 seconds live). The peak is the most people watching a live stream at once. From previews counts views that started in the Feed. Small site counts are hidden.</p>
${tables}</section>`;
}

/**
 * Email (plan §AB.38; the owner: "email stuff should be on openvibe.report as well"): what the network sent over the
 * window, sent and failed, a day at a time and by kind in words, from Network's open numbers (email). Counts only.
 */
function emailSection(E, days, pace) {
    if (!E || typeof E !== 'object' || !(n(E.sent) || n(E.failed))) return '';
    const kinds = (Array.isArray(E.by_kind) ? E.by_kind : []).filter((k) => k && typeof k.kind === 'string').slice(0, 12);
    const daily = numbersDaily.rows(E.daily, ['sent', 'failed']);
    const rows = kinds.map((k) => `<div class="rp-tr" role="row"><span role="cell">${esc(k.kind)}</span><span role="cell" data-l="Sent">${exact(k.sent)}</span><span role="cell" data-l="Failed">${exact(k.failed)}</span></div>`).join('');
    const sent = numbersDaily.count(E.sent), failed = numbersDaily.count(E.failed);
    const total = sent != null && failed != null ? sent + failed : 0;
    const rate = total ? Math.round(sent / total * 1000) / 10 : null;
    const cards = [['Sent', sent, 'sent'], ['Failed', failed, 'failed']].filter(([, v]) => v != null).map(([label, value, key]) => tile(label, exact(value), '',
        daily.filter((r) => r[key] != null).length > 1 ? spark(numbersDaily.points(daily, key), { pace, label: `${label} a day`, preserve: true }) : '')).join('');
    return `<section id="email" aria-labelledby="rp-mail-h"><h2 id="rp-mail-h">Email</h2>
<p class="rp-fine">What the network sent and could not send over ${esc(days)} days.</p>
<div class="rp-tiles rp-metric-grid">${cards}${rate != null ? tile('Sent OK', `${esc(String(rate))}%`) : ''}</div>
${daily.length > 1 ? bars(numbersDaily.points(daily, 'sent'), 'Emails sent a day', { h: 110, pace }) : ''}
${numbersDaily.table(daily, [['sent', 'Sent'], ['failed', 'Failed']], 'Email by day', pace.chartNow)}
${rows ? `<details class="rp-number-details"><summary>By kind</summary><div class="rp-table is-3" role="table" aria-label="Email by kind"><div class="rp-tr rp-th" role="row"><span role="columnheader">Kind</span><span role="columnheader">Sent</span><span role="columnheader">Failed</span></div>${rows}</div></details>` : ''}
<details class="rp-number-details"><summary>How this is counted</summary><p class="rp-fine">Account emails (checks, password resets) and the operator's alerts. Counts only, never an address or a subject.</p></details></section>`;
}

// What real visitors felt on OpenVibe.Live (its GET /api/rum/summary, plan AD.37 Reflect): the p75 per page and device,
// graded the way Core Web Vitals are (LCP 2.5 s / 4 s, INP 200 / 500 ms, CLS 0.1 / 0.25). Numbers only.
const SPEED_PAGES = { home: 'Home', channel: 'A channel', chat: 'Chat', vod: 'A recording', clip: 'A clip', broadcast: 'Go live', content: 'Videos', dashboard: 'Dashboard', moments: 'Moments', other: 'Other pages' };
const SPEED_DEVICES = ['phone', 'tablet', 'desktop'];
const GRADE = { lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25] };
const vitalWords = (v, metric) => (metric === 'cls' ? (Math.round(v * 100) / 100).toFixed(2) : metric === 'lcp' ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
/** One reading, graded; with `all` (11-29: the last day leads), the newest visits overall under it, small. */
function vitalCell(r, metric, all = null) {
    if (!r || r.p75 == null) return '—';
    const v = Number(r.p75);
    const under = all && all.p75 != null && !(metric === 'inp' && Number(all.p75) === 0)
        ? `<small class="rp-fine rp-all">all ${exact(all.n)}: ${esc(vitalWords(Number(all.p75), metric))}</small>` : '';
    // An INP of 0 at the p75: most of these visits never tapped anything, which says nothing about how fast a tap is.
    if (metric === 'inp' && v === 0) return `<span class="rp-fine">few taps</span>${under}`;
    const [good, poor] = GRADE[metric];
    const grade = v <= good ? ['is-up', 'good'] : v <= poor ? ['is-flat', 'needs work'] : ['is-down', 'slow'];
    return `${esc(vitalWords(v, metric))} <span class="rp-pill ${grade[0]}">${grade[1]}</span>${under}`;
}
const visitsOf = (r) => Math.max((r.lcp || {}).n || 0, (r.inp || {}).n || 0, (r.cls || {}).n || 0);
function speedSection(s, day = null) {
    const pages = s && s.pages && typeof s.pages === 'object' ? s.pages : null;
    if (!pages) return '';
    // The last 24 hours lead where 20 or more visits came (Live's ?since): a fix shows the day after, not after 400 visits.
    const dayPages = day && day.since && day.pages && typeof day.pages === 'object' ? day.pages : {};
    const cell = (page, device, r, metric) => {
        const d = dayPages[`${page}|${device}`];
        return d && d[metric] ? vitalCell(d[metric], metric, r[metric]) : vitalCell(r[metric], metric);
    };
    const rows = Object.keys(SPEED_PAGES).flatMap((page) => SPEED_DEVICES.map((device) => [page, device, pages[`${page}|${device}`]]))
        .filter(([, , r]) => r && (r.lcp || r.inp || r.cls))
        .map(([page, device, r]) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site">${esc(SPEED_PAGES[page])}<small>${esc(device)}</small></span>`
            + `<span role="cell" data-l="Loads in">${cell(page, device, r, 'lcp')}</span><span role="cell" data-l="Answers a tap in">${cell(page, device, r, 'inp')}</span>`
            + `<span role="cell" data-l="Moves while loading">${cell(page, device, r, 'cls')}</span><span role="cell" data-l="Visits">${dayPages[`${page}|${device}`]
                ? `${exact(visitsOf(dayPages[`${page}|${device}`]))} <small class="rp-fine rp-all">of ${exact(visitsOf(r))}</small>` : exact(visitsOf(r))}</span></div>`).join('');
    if (!rows) return '';
    return `<section aria-labelledby="rp-speed-h"><h2 id="rp-speed-h">How fast OpenVibe.Live feels</h2><p class="rp-fine">What real visitors felt, the slowest quarter excluded (p75 of the newest visits, 20 or more per row${Object.keys(dayPages).length ? '; the last 24 hours first where 20 or more came, the newest visits overall under it' : ''})${s.generated_at ? `, read ${whenTag(s.generated_at)}` : ''}: when the biggest part showed, how long a tap took to answer, and how much the page moved while loading. Graded like Core Web Vitals. <a href="https://openvibe.live/api/rum/summary">The numbers as JSON</a>.</p>
<div class="rp-table" role="table" aria-label="How fast OpenVibe.Live feels"><div class="rp-tr rp-th" role="row"><span role="columnheader">Page</span><span role="columnheader">Loads in</span><span role="columnheader">Answers a tap in</span><span role="columnheader">Moves while loading</span><span role="columnheader">Visits</span></div>${rows}</div></section>`;
}

// Chat (12-16): rooms opened on openvibe.chat, split into lurkers (opened without posting in the window)
// and chatters (posted in it). Counts only; DMs are never counted anywhere. Media answers the split
// (people.chat) and the per-day chats counter; a source that does not answer leaves the section out.
function chatSection(chat, chartNow) {
    if (!chat) return '';
    const t = chat.totals || {};
    const people = chat.people || null;
    const split = people && people.chat ? people.chat : null;
    const dated = numbersDaily.rows(chat.daily, ['opens', 'people', 'chats']);
    const daily = dated.some((r) => ['opens', 'people', 'chats'].some((field) => r[field] != null)) ? dated : [];
    const pace = { chartNow, observedAt: chat.observedAt };
    const metrics = [
        ['Room opens', t.opens, 'opens', 'Room opens a day'],
        ['People', people?.total, 'people', 'New people a day'],
        ['Chatters', split?.chatters, 'chats', 'Chatters a day'],
        ['Lurkers', split?.lurkers],
    ].filter(([, value]) => numbersDaily.count(value) != null);
    if (!metrics.length && !daily.length) return '';
    const cards = metrics.map(([label, value, field, curve]) => tile(label, exact(value), '',
        field && daily.filter((r) => r[field] != null).length > 1 ? spark(numbersDaily.points(daily, field), { pace, label: curve, preserve: true }) : '')).join('');
    return `<section aria-labelledby="rp-chat-h"><h2 id="rp-chat-h">Chat</h2><p class="rp-fine">How many rooms people opened, and how many people posted or only read.</p>
${cards ? `<div class="rp-tiles rp-metric-grid">${cards}</div>` : ''}
${numbersDaily.combined(daily, pace)}
${numbersDaily.table(daily, [['opens', 'Opens'], ['people', 'New people'], ['chats', 'Chatters']], 'Chat by day', chartNow)}
<details class="rp-number-details"><summary>How this is counted</summary><p class="rp-fine">OpenVibe.Chat rooms only; direct messages are never counted. Lurkers opened without posting in the window; chatters posted in it. The daily chatters count is once a day however often they post. The daily people measure is new people, not the sum of the window's distinct people. Unreported counts stay unknown.</p></details></section>`;
}

function statsOverview({ chartNow, stats: d, days, views: v, chatViews, speed, speedDay, overview: o }) {
    const range = o.range, net = o.network, traffic = o.traffic, before = o.trafficPrevious;
    const pace = { chartNow, observedAt: d.generated_at };
    const periodWords = { today: 'Today', week: '7 days', month: '28 days', quarter: '90 days', year: 'A year', custom: 'Own dates' };
    const params = (period, extra = {}) => {
        const q = new URLSearchParams({ period, compare: range.compare ? '1' : '0', ...extra });
        return `/stats?${q.toString()}`;
    };
    const links = Object.keys(periodWords).map((period) => `<a href="${esc(params(period, period === 'custom' ? { from: range.from, to: range.to } : {}))}"${range.period === period ? ' aria-current="page"' : ''}>${esc(periodWords[period])}</a>`).join('');
    const diff = (current, previous) => !range.compare ? '' : current == null || previous == null ? 'Comparison unavailable' : previous >= 100
        ? `${current >= previous ? '+' : ''}${Math.round((current - previous) * 100 / previous)}% vs the period before` : 'New';
    const source = (name) => `<span class="rp-metric-source">${esc(name)} · ${esc(range.from)} to ${esc(range.to)} UTC</span>`;
    const metric = (id, label, count, previous, points, where, note = '') => `<a class="rp-tile rp-overview-metric" href="#${esc(id)}">
<span class="rp-tile-l">${esc(label)}</span><b class="rp-tile-v">${count == null ? 'We do not count this yet' : exact(count)}</b>
<span class="rp-tile-s">${esc(note || diff(count, previous))}</span>${source(where)}
${points ? spark(points, { pace, label: `${label} by day`, preserve: true }) : ''}</a>`;
    const gapNote = net && net.pageviews_gap ? 'Counting gap on Dec 26; comparison unavailable' : '';
    const personDays = net && net.visitors_daily;
    const totalRequests = traffic && traffic.health ? traffic.health.reduce((n, h) => n + h.requests, 0) : null;
    const errors = traffic && traffic.health ? traffic.health.reduce((n, h) => n + h.errors, 0) : null;
    const errorsBefore = before && before.health ? before.health.reduce((n, h) => n + h.errors, 0) : null;
    const avgMs = totalRequests ? Math.round(traffic.health.reduce((n, h) => n + h.requests * (h.avg_ms || 0), 0) / totalRequests) : null;
    const topSources = traffic && traffic.sources || [];
    const topPages = traffic && traffic.pages || [];
    const current = new URLSearchParams({ period: range.period, compare: range.compare ? '1' : '0' });
    if (range.period === 'custom') { current.set('from', range.from); current.set('to', range.to); }
    const header = `<header class="rp-page-h"><p class="rp-kicker">Open numbers</p><h1>What happened on OpenVibe</h1>
<p class="rp-lede">${esc(range.from)} to ${esc(range.to)} UTC. Each number names its source and period. Visitor totals add each site's daily distinct count; a returning person can appear on another day or site. Counts only, never a person's record.</p>
<nav class="rp-tabs rp-period-tabs" aria-label="Time range">${links}</nav>
<form class="rp-overview-controls" action="/stats" method="get"><input type="hidden" name="period" value="${esc(range.period)}">${range.period === 'custom' ? `<label>From <input type="date" name="from" value="${esc(range.from)}" required></label><label>To <input type="date" name="to" value="${esc(range.to)}" required></label>` : ''}
<label>Compare with the period before <select name="compare"><option value="1"${range.compare ? ' selected' : ''}>On</option><option value="0"${!range.compare ? ' selected' : ''}>Off</option></select></label><button class="rp-btn" type="submit">Apply</button></form></header>`;
    if (!net) return layout({ title: 'OpenVibe analytics', description: 'OpenVibe site analytics.', active: '/stats', path: '/stats',
        body: `${header}<p class="rp-fine">The selected period is not available from the configured counting source yet.</p>`,
        jsonLd: [networkDataset()] });
    const visitors = `<section id="visitors" aria-labelledby="rp-visitors-h"><h2 id="rp-visitors-h">People and bots</h2>
<div class="rp-tiles">${metric('visitor-chart', 'Site visitor-days', net.visitors, net.visitors_prev, personDays, 'Network', net.visitors_prev == null && net.pageviews_gap ? gapNote : '')}
${metric('bots-chart', 'Bot requests', traffic && traffic.bot_requests, before && before.bot_requests, traffic && traffic.bots_daily, 'Report nginx')}</div>
<p class="rp-fine">Network counts a visitor once per site per UTC day. This is a sum of those daily counts, across ${exact(net.visitors_sites_counted)} sites; it is not a distinct count across sites or days. Known bots are counted separately as requests. Browser-like automated traffic may still pass the browser counter.</p></section>`;
    const where = `<section id="sources" aria-labelledby="rp-source-h"><h2 id="rp-source-h">Where they came from</h2><p class="rp-fine">Referring sources of requests to people-facing pages, counted by Report's server log. A source names requests, not distinct people.</p>
${topSources.length ? `<ol class="rp-overview-list">${topSources.map((r) => `<li><span>${esc(r.source || 'Direct or unknown')}</span><b>${exact(r.requests)}</b></li>`).join('')}</ol>` : '<p>We do not count this yet for the selected period.</p>'}</section>`;
    const looked = `<section id="looked" aria-labelledby="rp-looked-h"><h2 id="rp-looked-h">What they looked at</h2>
<div class="rp-tiles">${metric('views-chart', 'Page views', net.pageviews, net.pageviews_prev, net.pageviews_daily, 'Network', gapNote)}
${metric('requests-chart', 'People page requests', traffic && traffic.people_requests, before && before.people_requests, traffic && traffic.people_daily, 'Report nginx')}</div>
<p class="rp-fine">Page views come from the browser counter. Page requests come from server logs and can differ. December 26 has a counter gap, shown as a gap in the chart.</p>
${topPages.length ? `<h3>Pages opened most</h3><ol class="rp-overview-list">${topPages.map((r) => `<li><span>${esc(r.host)}${esc(r.path)}</span><b>${exact(r.requests)}</b></li>`).join('')}</ol>` : '<p>We do not count page paths for this period yet.</p>'}</section>`;
    const actions = `<section id="actions" aria-labelledby="rp-action-h"><h2 id="rp-action-h">What they did</h2><div class="rp-tiles">${metric('signup-chart', 'New accounts', net.accounts && net.accounts.new, net.accounts && net.accounts.prev, net.accounts && net.accounts.daily, 'Network')}</div>
<p class="rp-fine">We do not count period-matched went-live, chatted, posted, uploaded or played totals across every site yet. The sections below show the available Live and Media counts with their own source windows.</p></section>`;
    const health = `<section id="health" aria-labelledby="rp-health-h"><h2 id="rp-health-h">Speed and health</h2><div class="rp-tiles">
${metric('errors-chart', 'Server error requests', errors, errorsBefore, traffic && traffic.errors_daily, 'Report nginx')}
${metric('speed-chart', 'Average answer time, ms', avgMs, null, traffic && traffic.speed_daily, 'Report nginx')}</div>
<p class="rp-fine">Server response time includes all request classes. ${d.totals && d.totals.services ? `${exact(d.totals.services.up)} of ${exact(d.totals.services.checked)} services answered their latest Network health check.` : 'We do not have a current service health count.'}</p>${speedSection(speed, speedDay)}</section>`;
    const chart = (id, heading, points) => `<section id="${esc(id)}" aria-labelledby="${esc(id)}-h"><h2 id="${esc(id)}-h">${esc(heading)}</h2>${points && points.length > 1 ? bars(points, heading, { pace }) : '<p class="rp-fine">A daily curve is not available for this period.</p>'}</section>`;
    const charts = chart('visitor-chart', 'Site visitor-days by day', personDays) + chart('bots-chart', 'Bot requests by day', traffic && traffic.bots_daily)
        + chart('views-chart', 'Page views by day', net.pageviews_daily) + chart('requests-chart', 'People page requests by day', traffic && traffic.people_daily)
        + chart('signup-chart', 'New accounts by day', net.accounts && net.accounts.daily) + chart('errors-chart', 'Server error requests by day', traffic && traffic.errors_daily)
        + chart('speed-chart', 'Average answer time by day', traffic && traffic.speed_daily);
    const body = `${header}${visitors}${where}${looked}${actions}${health}${statsSiteTable(net.sites, v && v.sites && v.sites.rows, range.days, d.generated_at, range)}
${viewsSection(v)}${chatSection(chatViews, chartNow)}${charts}
<section><h2>Live requests</h2><p>See <a href="/stats/live">page requests arriving now, by site and page</a>. This is request activity, not a count of people present.</p></section>
${analyticsDownloads('/api/v1/analytics/overview', current, ['sites', 'visitor_days', 'page_views', 'accounts', 'people_requests', 'bot_requests', 'sources', 'pages', 'health', 'errors', 'speed', 'media', 'media_items'])}
<section><h2>About these numbers</h2><p class="rp-fine">The running day is shown on pace with a dashed mark. The page counter was silent for part of December 26, so that date is a gap rather than a fall. <a href="/stats/counting">How these are counted and the one-day cross-check</a>. ${esc(d.note || '')}</p></section>`;
    return layout({ title: 'OpenVibe analytics', description: 'Visitor, traffic, action and health counts across OpenVibe.', body,
        active: '/stats', path: '/stats', agent: true, jsonLd: [networkDataset()] });
}

function analyticsDownloads(path, query, tables) {
    const root = `${path}?${query}`;
    const links = tables.map((table) => `<li><span>${esc(table.replace(/_/g, ' '))}</span> <a href="${esc(`${root}&table=${table}&format=json`)}">JSON</a> · <a href="${esc(`${root}&table=${table}&format=csv`)}">CSV</a></li>`).join('');
    return `<section><h2>Download the numbers</h2><p class="rp-fine">The same aggregates are in the <a href="${esc(root)}">public JSON API</a>. Empty tables mean the source has no answer for this period.</p><ul class="rp-overview-list">${links}</ul></section>`;
}

function statsSite({ site, range, traffic, trafficPrevious, media, live, chartNow, sourceAt }) {
    const pace = { chartNow, observedAt: sourceAt };
    const terms = { today: 'Today', week: '7 days', month: '28 days', quarter: '90 days', year: 'A year', custom: 'Own dates' };
    const query = (period) => {
        const q = new URLSearchParams({ period, compare: range.compare ? '1' : '0' });
        if (period === 'custom') { q.set('from', range.from); q.set('to', range.to); }
        return q;
    };
    const current = query(range.period);
    const page = `/stats/sites/${encodeURIComponent(site.id)}`;
    const tabs = Object.entries(terms).map(([period, title]) => `<a href="${esc(`${page}?${query(period)}`)}"${range.period === period ? ' aria-current="page"' : ''}>${esc(title)}</a>`).join('');
    const viewsDaily = (site.daily || []).map((row) => row.day === '2026-12-26' ? { ...row, n: null, gap: true } : row);
    const viewsGap = [range, range.previous].some((span) => span.from <= '2026-12-26' && span.to >= '2026-12-26');
    const list = (rows, label, value = 'requests') => rows && rows.length
        ? `<ol class="rp-overview-list">${rows.map((row) => `<li><span>${esc(row[label] || 'Unknown')}</span><b>${exact(row[value])}</b></li>`).join('')}</ol>`
        : '<p class="rp-fine">We do not count this yet for the selected period.</p>';
    const metric = (id, title, count, points, source, missing = 'We do not count this yet', previous = null) => {
        const comparison = range.compare && count != null && previous != null
            ? previous >= 100 ? `${count >= previous ? '+' : ''}${Math.round((count - previous) * 100 / previous)}% vs the period before` : 'New' : '';
        return `<a class="rp-tile rp-overview-metric" href="#${esc(id)}"><span class="rp-tile-l">${esc(title)}</span><b class="rp-tile-v">${count == null ? esc(missing) : exact(count)}</b>${comparison ? `<span class="rp-tile-s">${esc(comparison)}</span>` : ''}<span class="rp-metric-source">${esc(source)} · ${esc(range.from)} to ${esc(range.to)} UTC</span>${points ? spark(points, { pace, label: `${title} by day`, preserve: true }) : ''}</a>`;
    };
    const chart = (id, title, points) => `<section id="${esc(id)}"><h2>${esc(title)}</h2>${points && points.length > 1 ? bars(points, title, { pace }) : '<p class="rp-fine">A daily curve is not available for this period.</p>'}</section>`;
    const mediaStats = media ? `<section><h2>Viewing here</h2><p class="rp-fine">Media counted these video and live-item views over the latest ${exact(range.days)} days. Small nonzero totals stay hidden.</p><div class="rp-tiles">
${metric('site-media-chart', 'Item views', media.views, null, 'Media')}
${metric('site-media-chart', 'Engaged viewers', media.engaged, null, 'Media')}
${metric('site-media-chart', 'From previews', media.previews, null, 'Media')}
${metric('site-media-chart', 'Peak watching live', media.peak_concurrent, null, 'Media')}</div></section>` : '';
    const special = site.id === 'live' && live ? `<section><h2>Live right now</h2><p class="rp-fine">Latest OpenVibe.Live answer; these are current counts, not totals for the selected period.</p><div class="rp-tiles">
${metric('site-live-chart', 'Streams live now', live.live_now, null, 'Live')}
${metric('site-live-chart', 'Watching now', live.watching, null, 'Live')}</div></section>`
        : /shop|store|market/i.test(site.id) ? '<section><h2>Sales</h2><p>Payments are closed. We do not report sales yet.</p></section>' : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="${esc(`/stats?${current}`)}">Every site</a></p><h1><img src="${esc(appIcon.faviconUrl(site.icon || site.id))}" width="32" height="32" alt=""> ${esc(site.name)}</h1>
<p class="rp-lede">${esc(range.from)} to ${esc(range.to)} UTC. Daily distinct visitors are counted again when they return another day. ${site.url ? `<a href="${esc(site.url)}">Open the site</a>.` : ''}</p>
<nav class="rp-tabs rp-period-tabs" aria-label="Time range">${tabs}</nav>
<form class="rp-overview-controls" action="${esc(page)}" method="get"><input type="hidden" name="period" value="${esc(range.period)}">${range.period === 'custom' ? `<label>From <input type="date" name="from" value="${esc(range.from)}" required></label><label>To <input type="date" name="to" value="${esc(range.to)}" required></label>` : ''}<label>Compare with the period before <select name="compare"><option value="1"${range.compare ? ' selected' : ''}>On</option><option value="0"${!range.compare ? ' selected' : ''}>Off</option></select></label><button class="rp-btn" type="submit">Apply</button></form></header>
<section><h2>People and bots</h2><div class="rp-tiles">${metric('site-visitors-chart', 'Site visitor-days', site.unique_visitors, site.visitors_daily, 'Network', 'No complete count for this period', viewsGap ? null : site.visitors_prev)}${metric('site-bots-chart', 'Bot requests', traffic && traffic.bot_requests, traffic && traffic.bots_daily, 'Report nginx', undefined, trafficPrevious && trafficPrevious.bot_requests)}</div><p class="rp-fine">Visitors come from Network's anonymous daily site aggregate. Bots are server requests and are kept apart. Browser-like bots can still be included.</p></section>
<section><h2>What they opened</h2><div class="rp-tiles">${metric('site-views-chart', 'Page views', site.pageviews, viewsDaily, 'Network', undefined, site.change_pct == null ? null : site.pageviews_prev)}${metric('site-requests-chart', 'People page requests', traffic && traffic.people_requests, traffic && traffic.people_daily, 'Report nginx', undefined, trafficPrevious && trafficPrevious.people_requests)}</div><p class="rp-fine">${viewsGap ? 'December 26 has a page-counter gap and is drawn as a gap. ' : ''}Visits and time on this site are not counted yet; page requests and views are different measures.</p><h3>Pages opened most</h3>${list(traffic && traffic.pages, 'path')}</section>
<section><h2>Where they came from</h2><p class="rp-fine">Referring sources of people page requests, not distinct visitors.</p>${list(traffic && traffic.sources, 'source')}</section>
<section><h2>Countries and devices</h2><p class="rp-fine">Request counts, not distinct people. Countries are coarse two-letter locations; devices are grouped by browser class.</p><h3>Countries</h3>${list(traffic && traffic.countries, 'country')}<h3>Phones and computers</h3>${list(traffic && traffic.devices, 'device')}</section>
<section><h2>What they did next</h2><p>We do not count page-to-page journeys, sign-ups begun here, or time on this site yet.</p></section>
<section><h2>Speed and health</h2><div class="rp-tiles">${metric('site-health-chart', 'Server error requests', traffic && traffic.errors, null, 'Report nginx', undefined, trafficPrevious && trafficPrevious.errors)}${metric('site-health-chart', 'Average answer time, ms', traffic && traffic.avg_ms, null, 'Report nginx', undefined, trafficPrevious && trafficPrevious.avg_ms)}</div></section>
${mediaStats}${special}
${chart('site-visitors-chart', 'Site visitor-days by day', site.visitors_daily)}${chart('site-bots-chart', 'Bot requests by day', traffic && traffic.bots_daily)}${chart('site-views-chart', 'Page views by day', viewsDaily)}${chart('site-requests-chart', 'People page requests by day', traffic && traffic.people_daily)}
<section id="site-health-chart"><h2>Response health</h2><p class="rp-fine">The period totals and average above come from Report's server request log.</p></section>
${media ? '<section id="site-media-chart"><h2>Viewing details</h2><p class="rp-fine">Media does not supply a daily site curve for these figures yet.</p></section>' : ''}
${site.id === 'live' && live ? '<section id="site-live-chart"><h2>Live detail</h2><p class="rp-fine">These current counts have no period curve yet.</p></section>' : ''}
${analyticsDownloads(`/api/v1/analytics/sites/${encodeURIComponent(site.id)}`, current, ['visitor_days', 'page_views', 'people_requests', 'bot_requests', 'sources', 'pages', 'countries', 'devices', 'media'])}
<section><h2>Live requests</h2><p><a href="/stats/live">See recent page requests by site and page</a>; this does not count people currently present.</p></section>`;
    return layout({ title: `${site.name} analytics`, description: `Counts for ${site.name}.`, body, active: '/stats', path: `${page}?${current}` });
}

function statsLive(activity, bots) {
    const rows = activity.pages.map((row) => `<li><span>${esc(row.host)}${esc(row.path)}</span><b>${exact(row.requests)}</b></li>`).join('');
    const botRows = bots.map((row) => `<li><span>${esc(row.host)} · ${esc(row.who)}</span><b>${exact(row.requests)}</b></li>`).join('');
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/stats">Every site</a></p><h1>Live request activity</h1>
<p class="rp-lede">The last ${exact(activity.window_minutes)} minutes of page requests from browsers, grouped by site and page. Groups below five requests stay hidden. A request is not a person. We do not count how many people are here now or how they move between pages.</p></header>
<section><h2>Pages receiving requests</h2><p class="rp-fine">Read <time id="rp-live-read">${esc(activity.read_at)}</time> UTC. Refreshes every 15 seconds while open.</p>
<ol id="rp-live-pages" class="rp-overview-list">${rows || '<li>No public count yet; small counts stay hidden.</li>'}</ol></section>
<section><h2>Bot requests</h2><p class="rp-fine">The same recent window, kept apart from browser requests.</p><ol class="rp-overview-list">${botRows || '<li>No recent bot requests counted.</li>'}</ol></section>
<section><h2>Download these requests</h2><p>Page requests: <a href="/api/v1/analytics/live?table=pages">JSON</a> · <a href="/api/v1/analytics/live?table=pages&amp;format=csv">CSV</a></p>
<p>Bot requests: <a href="/api/v1/analytics/live?table=bots">JSON</a> · <a href="/api/v1/analytics/live?table=bots&amp;format=csv">CSV</a></p></section>
<script src="${esc(asset('js/stats-live.js'))}" defer></script>`;
    return layout({ title: 'Live request activity', description: 'Recent site page requests.', body, active: '/stats', path: '/stats/live' });
}

function statsCounting() {
    const rows = countCheck.rows.map((row) => `<tr><th scope="row">${esc(row.site)}</th><td data-label="Network page views">${exact(row.network_page_views)}</td><td data-label="Nginx page requests">${exact(row.server_page_requests)}</td><td data-label="Difference">${exact(row.difference)}</td></tr>`).join('');
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/stats">Analytics</a></p><h1>How these are counted</h1>
<p class="rp-lede">Page views are browser counter events from Network. Video views are watched-item events from Media. Server page requests are counted by Report from nginx logs. They answer different questions.</p></header>
<section><h2>One-day cross-check: ${esc(countCheck.day)} UTC</h2>
<p class="rp-fine">Network page views beside Report's browser-like page requests from nginx, each for the same site and UTC day. Difference is Network minus nginx. A server request may come from an automated browser, a page that never sent a counter event, or a different request path; a single browser view can also cause multiple requests. These are not equivalent denominators, so the difference does not measure missing views.</p>
<div class="ovm-table-wrap"><table class="ovm-table rp-count-table"><thead><tr><th scope="col">Site</th><th scope="col">Network page views</th><th scope="col">Nginx page requests</th><th scope="col">Difference</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="rp-fine">Read-only production source checks on 2026-12-27. Network's page counter was silent for part of 2026-12-26; charts mark that date as a gap and hide comparisons spanning it.</p>
<p>Download this check: <a href="/api/v1/analytics/counting">JSON</a> · <a href="/api/v1/analytics/counting?format=csv">CSV</a>.</p></section>
<section><h2>Visitor-days and bots</h2><p>Network counts an anonymous browser once per site per UTC day. Adding visitor-days across sites or days does not give distinct people. Report labels server requests by user agent; the browser-like group can still include bots. Small counts can be hidden, so visitor-days can exceed published page views on a quiet site.</p></section>`;
    return layout({ title: 'How OpenVibe numbers are counted', description: 'Sources and a dated count cross-check.', body,
        active: '/stats', path: '/stats/counting' });
}

function stats({ chartNow = Date.now(), stats: d, days = 30, views: v = null, chatViews = null, speed = null, speedDay = null, overview = null } = {}) {
    if (overview) return statsOverview({ chartNow, stats: d, days, views: v, chatViews, speed, speedDay, overview });
    const T = d.totals || {}, L = d.live, C = d.coins, A = d.accounts;
    // 12-13 (the owner: openvibe.network/stats and openvibe.report/stats "should not these just be unified?"): this is the
    // one page; Network's /stats sends people here. What only Network's page had came along: the Accounts and OpenCoins
    // trend chips, the OpenCoins section, the busiest routes and the note on what accounts leave out.
    const change = (now, before) => (now == null || before == null || !Number(before) ? null : Math.round(((Number(now) - Number(before)) / Number(before)) * 100));
    const pace = { chartNow, observedAt: d.generated_at };
    // Network's page counter was silent for part of Dec 26. Keep its measured number in JSON and tables, but never
    // draw it as a completed low day or present a period comparison containing it as a reliable change.
    const viewDays = (d.pageviews_daily || []).map((point) => point && point.day === '2026-12-26' ? { ...point, n: null, gap: true } : point);
    const viewGap = viewDays.some((point) => point && point.gap);
    const busy = (d.busiest_pages_24h || []).slice(0, 20).map((r) => `<div class="rp-tr" role="row"><span role="cell"><code>${esc(r.route)}</code></span><span role="cell" data-l="Service">${esc(r.service)}</span><span role="cell" data-l="Requests">${exact(r.requests)}</span></div>`).join('');
    const tabs = [7, 30, 90].map((x) => `<a href="/stats?days=${x}"${Number(days) === x ? ' aria-current="page"' : ''}>${x} days</a>`).join('');
    const body = `<header class="rp-page-h"><p class="rp-kicker">Open numbers</p><h1>Every OpenVibe site's numbers</h1>
<p class="rp-lede">Public for everyone: page views, people, streams, OpenCoins and how fast each service answers. Counts only, never about a person. Updated every five minutes${d.generated_at ? `; read ${whenTag(d.generated_at)}` : ''}.</p><nav class="rp-tabs" aria-label="Time range">${tabs}</nav><p>${shareButton(`Every OpenVibe site's numbers, ${days} days`, statsShareAnswer(d, days))}</p></header>
<section class="rp-tiles" aria-label="Across the network">
${tile(`Page views, ${d.window_days || days} days`, exact(T.pageviews), viewGap ? 'Comparison unknown: counting gap Dec 26' : pct(T.change_pct), spark(viewDays, { pace, label: 'Page views a day', preserve: true }))}
${A ? tile('Accounts', exact(A.total), A.new != null ? `+${exact(A.new)} in ${d.window_days || days} days ${pct(change(A.new, A.prev))}` : '') : ''}
${T.services ? tile('Services up', `${exact(T.services.up)}<small> of ${exact(T.services.checked)}</small>`, '<a href="https://openvibe.network/status">Status</a>') : ''}
${T.requests_24h != null ? tile('Requests, 24 h', fmt(T.requests_24h), T.sites_open ? `${exact(T.sites_open)} sites` : '') : ''}
${L ? tile('Live right now', exact(L.live_now), L.watching != null ? `${exact(L.watching)} watching` : '') : ''}
${C ? tile('OpenCoins earned', fmt(C.earned), C.earned_window != null ? `+${fmt(C.earned_window)} in ${d.window_days || days} days ${pct(change(C.earned_window, C.earned_prev))}` : '') : ''}
</section>
${viewsSection(v)}
${chatSection(chatViews, chartNow)}
${viewDays.length > 1 ? `<section aria-labelledby="rp-pv-h"><h2 id="rp-pv-h">Page views a day</h2>${bars(viewDays, 'Page views a day', { pace })}</section>` : ''}
${statsSiteTable(d.sites, v && v.sites && v.sites.rows, d.window_days || days, d.generated_at)}
${L ? `<section aria-labelledby="rp-live-h"><h2 id="rp-live-h">OpenVibe.Live</h2><div class="rp-minis">${[['Streamers', L.streamers], ['Streams', L.streams], ['Hours watched', L.hours_watched], ['Chat messages', L.messages], ['Recordings', L.vods], ['Clips', L.clips], ['AI moments', L.ai_moments]].filter(([, v]) => n(v)).map(([l, v]) => `<div><b>${fmt(v)}</b><span>${esc(l)}</span></div>`).join('')}</div></section>` : ''}
${speedSection(speed, speedDay)}
${A && A.daily && A.daily.length > 1 ? `<section aria-labelledby="rp-acc-h"><h2 id="rp-acc-h">New accounts a day</h2>${bars(A.daily, 'New accounts a day', { h: 110, pace })}</section>` : ''}
${C ? `<section aria-labelledby="rp-coins-h"><h2 id="rp-coins-h">OpenCoins</h2><p class="rp-fine">The coin people earn across every OpenVibe site, for watching, chatting and using the tools.</p><div class="rp-minis">${[['Earned', fmt(C.earned)], ['Spent', fmt(C.spent)], ['Wallets holding coins', fmt(C.holders)], ['Transactions', fmt(C.transactions)]].map(([l, x]) => `<div class="rp-mini"><b>${x}</b><span>${esc(l)}</span></div>`).join('')}</div>${C.daily && C.daily.length > 1 ? bars(C.daily, 'OpenCoins earned a day', { h: 110, pace }) : ''}</section>` : ''}
${busy ? `<section aria-labelledby="rp-busy-h"><h2 id="rp-busy-h">Busiest routes, 24 hours</h2><p class="rp-fine">Pages and API routes, by their template (never a real address), with plumbing left out.</p><div class="rp-table" role="table" aria-label="Busiest routes"><div class="rp-tr rp-th" role="row"><span role="columnheader">Route</span><span role="columnheader">Service</span><span role="columnheader">Requests</span></div>${busy}</div></section>` : ''}
${emailSection(d.email, d.window_days || days, pace)}
${promptBlock([
    askPrompt(`Which OpenVibe sites got the most page views in the last ${days} days? Include the dates, the totals and how much each changed.`, `/stats?days=${days}`),
    askPrompt(`How did OpenVibe's traffic change over the last ${days} days, and which numbers are missing? Use the dates and totals on this page.`, `/stats?days=${days}`),
])}
<section aria-labelledby="rp-how-h"><h2 id="rp-how-h">How these are counted</h2><p class="rp-fine">${esc(d.note || '')} Accounts leave out guests and banned accounts. Nothing here names or follows anyone. This page is the open dataset <strong>Every number on OpenVibe</strong>. The same numbers: <a href="/api/v1/stats?days=${esc(days)}"><code>/api/v1/stats</code></a>, and the daily table as JSON or CSV under CC BY 4.0 at <a href="/datasets?days=${esc(days)}">Datasets</a>. How closely each site follows the design kit, read from its code: <a href="/design">Design health</a>.</p></section>`;
    return layout({ title: `Every site's numbers, ${days} days`, description: 'Page views, people, streams and how fast each OpenVibe service answers, open to everyone.', body, active: '/stats', path: `/stats${Number(days) === 30 ? '' : `?days=${Number(days)}`}`, agent: true, jsonLd: [networkDataset()], numbers: true });
}

// Only /searches lists product coverage, so its rules ride on that page instead of the home stylesheet's budget.
const SEARCH_COVERAGE_CSS = [
    '.rp-search-coverage { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: 0 1.5rem; list-style: none; margin: 0 0 1.25rem; padding: 0; }',
    '.rp-search-coverage li { display: flex; align-items: center; justify-content: space-between; gap: .75rem; min-width: 0; }',
    '.rp-search-coverage a { display: inline-flex; align-items: center; min-height: 44px; min-width: 44px; overflow-wrap: anywhere; }',
    '.rp-search-coverage span { flex: none; color: var(--text-muted); font-variant-numeric: tabular-nums; }',
].join('\n');
// Use Search's complete per-product list, not its top-site table (one product may own several domains).
function searchCoverage(c) {
    const rows = c && c.by_product;
    const frame = (body) => `<section aria-labelledby="rp-coverage-h"><h2 id="rp-coverage-h">Search coverage</h2>${body}</section>`;
    const host = (row) => Array.isArray(row.domains) && row.domains.find((d) =>
        typeof d === 'string' && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(d));
    if (!Array.isArray(rows) || c.products !== rows.length || !Array.isArray(c.silent)
        || rows.some((r) => !r || !r.product || !r.name || !host(r) || !Number.isSafeInteger(r.searches) || r.searches < 0)
        || new Set(rows.map((r) => r.product)).size !== rows.length) {
        return frame('<p class="rp-fine">Product coverage is unavailable for this window.</p>');
    }
    const silent = rows.filter((r) => r.searches === 0);
    const counting = rows.filter((r) => r.searches > 0);
    const silentIds = new Set(c.silent);
    if (c.counting !== counting.length || silentIds.size !== silent.length || silent.some((r) => !silentIds.has(r.product))) {
        return frame('<p class="rp-fine">Product coverage is unavailable for this window.</p>');
    }
    const group = (title, products) => products.length ? `<h3>${title}</h3><ul class="rp-search-coverage">${products.map((r) =>
        `<li><a href="https://${esc(host(r))}">${esc(r.name)}</a><span>${exact(r.searches)} ${r.searches === 1 ? 'search' : 'searches'}</span></li>`).join('')}</ul>` : '';
    return frame(`<p>${exact(c.counting)} of ${exact(c.products)} ${c.products === 1 ? 'product' : 'products'} counted searches in this window.</p>
<p class="rp-fine">Silent means no searches were counted. It does not tell us whether a search box is missing, is not reporting, or simply was not used.</p>
${group('Silent products', silent)}${group('Products counting searches', counting)}`);
}

// What people search for (plan §AD.13 (1)): OpenVibe.Search's counts. Rising searches show once 5 or more people
// searched them; nothing here is about a person.
function searches({ data: d = null, days = 7 } = {}) {
    const tabs = [1, 7].map((x) => `<a href="/searches?days=${x}"${Number(days) === x ? ' aria-current="page"' : ''}>${x === 1 ? 'Today' : `${x} days`}</a>`).join('');
    const head = `<header class="rp-page-h"><p class="rp-kicker">Open numbers</p><h1>What people search for</h1>
<p class="rp-lede">Searches counted by OpenVibe search boxes. A search shows here once five or more people looked for it; nothing personal is ever counted.</p><nav class="rp-tabs" aria-label="Time range">${tabs}</nav></header>`;
    if (!d) {
        return layout({ title: 'What people search for', description: 'What people search for across OpenVibe, rising first.', active: '/searches', path: '/searches',
            body: `${head}<p class="rp-fine">OpenVibe.Search is not answering right now. Try again in a minute.</p>` });
    }
    const total = (d.by_day || []).reduce((a, x) => a + (Number(x.searches) || 0), 0);
    const top = (d.top || []).slice(0, 20);
    const sites = (d.by_site || []).filter((x) => x && x.site);
    const rising = top.filter((x) => x.rising).length;
    const body = `${head}
<section class="rp-tiles" aria-label="Across the network">
${tile(`Searches, ${days === 1 ? 'today' : `${days} days`}`, exact(total))}
${tile('Sites searched', exact(sites.length))}
${tile('Trending now', exact(top.length), rising ? `${exact(rising)} rising` : '')}
</section>
${searchCoverage(d.coverage)}
${(d.by_day || []).length > 1 ? `<section aria-labelledby="rp-sd-h"><h2 id="rp-sd-h">Searches a day</h2>${bars((d.by_day || []).map((x) => ({ day: x.day, n: x.searches })), 'Searches a day')}</section>` : ''}
${top.length ? `<section aria-labelledby="rp-st-h"><h2 id="rp-st-h">Trending now</h2><ol class="rp-trend">${top.map((x, i) => `<li><span class="rp-trend-n">${i + 1}</span><a href="https://search.openvibe.network/?q=${encodeURIComponent(x.query)}">${esc(x.query)}</a><span class="rp-trend-c">${exact(x.searches)}${x.rising ? ' <b class="rp-trend-up">rising</b>' : ''}</span></li>`).join('')}</ol></section>` : '<p class="rp-fine">Nothing has been searched by five or more people yet.</p>'}
${sites.length ? `<section aria-labelledby="rp-ss-h"><h2 id="rp-ss-h">By site</h2><div class="rp-table" role="table" aria-label="Searches by site"><div class="rp-tr rp-th" role="row"><span role="columnheader">Site</span><span role="columnheader">Searches</span></div>${sites.map((x) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><a href="https://${esc(x.site)}">${esc(x.site)}</a></span><span role="cell" data-l="Searches">${exact(x.searches)}</span></div>`).join('')}</div></section>` : ''}
<section aria-labelledby="rp-sh-h"><h2 id="rp-sh-h">How these are counted</h2><p class="rp-fine">A search is counted when someone sends it from a search box on an OpenVibe site, never from the API or an agent, and never with Do Not Track or Global Privacy Control on. Nothing that looks personal (an email, a phone number, a long number, a web address) or explicit is counted. A visitor is a code that changes every day and is deleted after two, so nobody can be followed. The same numbers: <a href="https://search.openvibe.network/api/v1/trending/stats?days=${esc(days)}"><code>/api/v1/trending/stats</code></a>.</p></section>`;
    return layout({ title: 'What people search for', description: 'What people search for across OpenVibe: searches a day, by site, and what is trending now.', body, active: '/searches', path: `/searches${days === 7 ? '' : `?days=${days}`}`, inlineStyles: [SEARCH_COVERAGE_CSS] });
}

function rundown({ rundown: R = {}, topics, reports } = {}) {
    const all = ((topics && topics.topics) || []).slice(0, 24);
    const onAir = (R.on_air || []).map(streamCard).filter(Boolean);
    const voices = (R.voices || []).slice(0, 12);
    const streams = (R.streams || []).slice(0, 12).map(streamCard).filter(Boolean);
    const body = `<header class="rp-page-h"><p class="rp-kicker">The Rundown</p><h1>What streamers talked about</h1>
<p class="rp-lede">Written up from what was said on stream: topics, takes and how they connect. ${AI}</p>
${R.counts ? `<p class="rp-counts">${[['topics', R.counts.topics], ['episodes', R.counts.episodes], ['takes', R.counts.takes]].filter(([, v]) => n(v)).map(([l, v]) => `<span><b>${exact(v)}</b> ${l}</span>`).join('')}</p>` : ''}</header>
${onAir.length ? kit.rail({ id: 'on-air', title: 'On air now', items: onAir }) : ''}
${R.lead ? `<section class="rp-lead" aria-labelledby="rp-lead-h"><p class="rp-kicker">Lead</p><h2 id="rp-lead-h">${esc(R.lead.title)}</h2>${R.lead.what ? `<p class="rp-lead-what">${esc(R.lead.what)}</p>` : ''}${R.lead.take ? `<p class="rp-lead-take">${esc(R.lead.take)}</p>` : ''}</section>` : ''}
${all.length ? `<section aria-labelledby="rp-t-h"><h2 id="rp-t-h">Topics</h2><ul class="rp-topics">${all.map(topicCard).join('')}</ul></section>` : ''}
${voices.length ? `<section aria-labelledby="rp-v-h"><h2 id="rp-v-h">Voices</h2><ul class="rp-voices">${voices.map((v) => `<li><a href="/rundown/s/${encodeURIComponent((v.user || {}).username || '')}">${imgFallback.mark({ name: who(v.user), src: v.user && v.user.avatar_url, size: 40 })}<span><b${nameAttr(v.user)}>${esc(who(v.user))}</b><small>${[n(v.topics) ? `${exact(v.topics)} topic${Number(v.topics) === 1 ? '' : 's'}` : '', n(v.segments) ? `${exact(v.segments)} take${Number(v.segments) === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</small></span></a></li>`).join('')}</ul></section>` : ''}
${streams.length ? kit.rail({ id: 'episodes', title: 'Recent streams', items: streams }) : ''}
${reports && reports.length ? reportsSection(reports) : ''}`;
    return layout({ title: 'The Rundown: what streamers talked about', description: 'Topics, takes and crossovers from what streamers said on OpenVibe, written up by AI from the streams themselves.', body, active: '/rundown', path: '/rundown', canonical: `${LIVE}/rundown` });
}


// Agent Streams S3: the report of one agent session (report.session@1). Seven parts, in the order a reader wants
// them: what it was and how it ended, what was asked, what came out, the proof, the steps, what to watch, what to do.
function reportOutcome(rep) {
    if (rep.outcome === 'done') return { label: 'Done', cls: 'is-done' };
    if (rep.outcome === 'failed') return { label: 'Failed', cls: 'is-failed' };
    return { label: 'Stopped', cls: 'is-stopped' };
}

function worked(rep) {
    const m = Math.round((Number(rep.worked_seconds) || 0) / 60);
    if (!m) return 'under a minute';
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60);
    return h + ' h ' + (m % 60) + ' min';
}

// A proof shot is a Media object (med_…); the picture is at Media's own address, the id stays under it.
function shotURL(id) {
    const s = String(id == null ? '' : id).trim();
    if (/^med_[0-9A-Za-z]+$/.test(s)) return 'https://openvibe.media/o/' + s + '?w=640';
    if (/^https?:\/\//i.test(s)) return s;
    return null;
}

function reportCard(rep) {
    const out = reportOutcome(rep);
    return '<li class="rp-report"><a href="/s/' + encodeURIComponent(rep.id) + '"><span class="rp-kind">' + esc(out.label)
        + '</span><b>' + esc(rep.task.title) + '</b><span class="rp-report-s">' + esc(rep.summary) + '</span>'
        + '<span class="rp-meta">' + AI + ' · ' + esc(worked(rep))
        + (rep.cost_usd != null ? ' · $' + esc(String(rep.cost_usd)) : '') + '</span></a></li>';
}

// The Rundown's new section: what agents built today. The fold is counted ("More (N)"), never a silent cut.
function reportsSection(reports) {
    const all = (reports || []).slice(0, 24);
    const shown = all.slice(0, 8);
    const rest = all.slice(8);
    return '<section aria-labelledby="rp-ag-h"><div class="rp-head-row"><h2 id="rp-ag-h">What agents built today</h2>'
        + '<span class="rp-counts"><b>' + exact(all.length) + '</b> report' + (all.length === 1 ? '' : 's') + '</span></div>'
        + '<ul class="rp-topics">' + shown.map(reportCard).join('') + '</ul>'
        + (rest.length ? '<details class="rp-fold"><summary>More (' + exact(rest.length) + ')</summary><ul class="rp-topics">'
            + rest.map(reportCard).join('') + '</ul></details>' : '')
        + '</section>';
}

function sessionReport({ report: rep, signedIn = false, isOwner = false, audience = 'private', members = [], revisions = [] } = {}) {
    if (!rep) return notFound();
    const out = reportOutcome(rep);
    const proof = rep.proof || {};
    const total = proof.tests ? (Number(proof.tests.passed) || 0) + (Number(proof.tests.failed) || 0) : 0;
    const tests = proof.tests ? (Number(proof.tests.passed) || 0) + ' of ' + total + ' tests passing' : '';
    const testsOk = proof.tests ? !(Number(proof.tests.failed) > 0) : false;
    const shots = proof.screenshots || [];
    const watch = (rep.outputs || []).filter((o) => o.kind === 'vod' || o.kind === 'clip');
    const made = (rep.outputs || []).filter((o) => o.kind !== 'vod' && o.kind !== 'clip');
    const steps = rep.timeline || [];
    let body = '<header class="rp-page-h"><p class="rp-kicker">Session report · ' + esc(rep.source) + '</p><h1>'
        + esc(rep.task.title) + '</h1><p class="rp-sr-meta"><span class="rp-kind ' + out.cls + '">' + esc(out.label)
        + '</span>' + AI + '<span>worked ' + esc(worked(rep)) + '</span>'
        + (rep.cost_usd != null ? '<span>$' + esc(String(rep.cost_usd)) + '</span>' : '')
        + (rep.models && rep.models.length ? '<span>' + esc(rep.models.join(', ')) + '</span>' : '') + '</p></header>';
    body += '<section aria-labelledby="rp-sum-h"><h2 id="rp-sum-h">What was asked</h2><p class="rp-lede">'
        + esc(rep.summary) + '</p>'
        + '</section>';
    if (made.length) {
        body += '<section aria-labelledby="rp-out-h"><h2 id="rp-out-h">What came out</h2><ul class="rp-chips">'
            + made.map((o) => '<li><a href="' + (o.url ? esc(o.url) : '#') + '">' + esc(o.title)
                + (o.state ? ' (' + esc(o.state) + ')' : '') + '</a></li>').join('') + '</ul></section>';
    }
    body += '<section aria-labelledby="rp-pr-h"><h2 id="rp-pr-h">The proof</h2>'
        + (tests ? '<p class="rp-proof-tests ' + (testsOk ? 'is-ok' : 'is-bad') + '">' + esc(tests) + '</p>' : '')
        + (shots.length ? '<ul class="rp-shots" aria-label="Screenshots">' + shots.map((s, i) => {
            const u = shotURL(s);
            return u ? '<li><a href="' + esc(u) + '"><img src="' + esc(u) + '" alt="Screenshot ' + (i + 1) + '" width="200" height="125" loading="lazy" decoding="async"></a></li>' : '';
        }).join('') + '</ul>' : '')
        + (proof.review ? '<div class="rp-review"><p><b>Review:</b> ' + esc(proof.review.verdict) + '</p>'
            + (proof.review.notes ? '<details class="rp-fold"><summary>The notes</summary><p>' + esc(proof.review.notes) + '</p></details>' : '')
            + '</div>' : '')
        + (!tests && !shots.length && !proof.review ? '<p class="rp-meta">No proof was recorded for this session.</p>' : '')
        + '</section>';
    if (steps.length || rep.stopped_because) {
        body += '<section aria-labelledby="rp-tl-h"><h2 id="rp-tl-h">How it went</h2>'
            + (rep.stopped_because ? '<p class="rp-summary">It stopped: ' + esc(rep.stopped_because) + '</p>' : '')
            + '<ol class="rp-steps">'
            + steps.map((s) => {
                const st = ['passed', 'failed', 'skipped', 'started'].includes(s.status) ? s.status : 'started';
                return '<li class="is-' + st + '"><span class="rp-step-dot" aria-hidden="true"></span><div><p><b>' + esc(s.title) + '</b> <span class="rp-step-st">'
                    + esc(st === 'started' ? 'running' : st)
                    + (s.tests ? ' · ' + (Number(s.tests.passed) || 0) + ' of ' + ((Number(s.tests.passed) || 0) + (Number(s.tests.failed) || 0)) + ' passing' : '') + '</span></p>'
                    + (s.detail ? '<p class="rp-step-detail">' + esc(s.detail) + '</p>' : '') + '</div></li>';
            }).join('')
            + '</ol></section>';
    }
    if (watch.length) {
        body += '<section aria-labelledby="rp-wa-h"><h2 id="rp-wa-h">Watch</h2><ul class="rp-chips">'
            + watch.map((o) => '<li><a href="' + (o.url ? esc(o.url) : '#') + '">' + esc(o.title) + '</a></li>').join('')
            + '</ul></section>';
    }
    body += reportRevisions(revisions);
    // The one sheet (openvibe-shared/ov-share.js, loaded on the first press). For the owner, "Who can open it" is the
    // access part, which calls the SDK's router at /api/v1/session-report/<id>/share; everyone else just sends the link.
    const shareText = audience === 'public' ? (rep.summary || rep.task.title || '') : NEUTRAL_SESSION_SHARE;
    const shareButton = '<button type="button" class="rp-btn" data-ov-share-sheet data-title="' + esc(rep.task.title) + '"'
        + ' data-text="' + esc(shareAnswer(shareText)) + '"'
        + (isOwner ? ' data-kind="session-report" data-id="' + esc(rep.id) + '"'
            : ' data-url="' + esc(canon('/s/' + rep.id)) + '"') + '>Share</button>';
    body += '<section aria-labelledby="rp-ac-h"><h2 id="rp-ac-h">What to do</h2><p class="rp-act">'
        + shareButton
        + (signedIn ? ' <a class="rp-btn is-quiet" href="https://openvibe.codes/t/new?from=' + encodeURIComponent(rep.id) + '">Do this again</a>' : '')
        + '</p>'
        + (isOwner ? '<p class="rp-meta">' + esc(sharingChip(audience, members)) + ' can open this report. '
            + '<a href="/you">Change the default for new reports</a>.</p>' : '')
        + '</section>';
    return layout({
        title: rep.task.title + ': the session report',
        description: rep.summary,
        body,
        active: '/rundown',
        path: '/s/' + rep.id,
        // Only a report in Everyone is for search and crawlers; a link, a list of people and Only me are not.
        robots: audience === 'public' ? 'index, follow' : 'noindex, nofollow',
    });
}

/** One revision's change in plain words (plan 106). Old text is never kept; words and counts show from → to. */
function revisionLine(c) {
    const outcome = (v) => ({ done: 'Done', stopped: 'Stopped', failed: 'Failed' }[v] || 'Unknown');
    const tests = (v) => (v ? `${Number(v.passed) || 0} passed, ${Number(v.failed) || 0} failed` : 'none');
    const mins = (v) => `${Math.round((Number(v) || 0) / 60)} min`;
    const usd = (v) => (v == null ? 'none' : '$' + String(v));
    const fromTo = (name, f) => `${name}: ${f(c.from)} → ${f(c.to)}`;
    switch (c && c.field) {
        case 'title': return 'The title changed';
        case 'task_link': return 'The task link changed';
        case 'summary': return 'The summary was rewritten';
        case 'outcome': return fromTo('Outcome', outcome);
        case 'stopped_because': return 'Why it stopped changed';
        case 'worked_seconds': return fromTo('Time worked', mins);
        case 'times': return 'The start or end time changed';
        case 'steps': return c.from === c.to ? 'The steps changed' : fromTo('Steps', Number);
        case 'outputs': return c.from === c.to ? 'What came out changed' : fromTo('Outputs', Number);
        case 'tests': return fromTo('Tests', tests);
        case 'review': return fromTo('Review', (v) => v || 'none');
        case 'review_notes': return 'The review notes changed';
        case 'screenshots': return fromTo('Screenshots', Number);
        case 'cost_usd': return fromTo('Cost', usd);
        case 'models': return 'The models changed';
        case 'highlights': return 'The highlights changed';
        default: return 'Something changed';
    }
}

/**
 * A report's dated revisions, newest first. No section when it was never updated; null (the read failed) says the
 * list could not be read, so an updated report never looks like one that was not.
 */
function reportRevisions(revisions = []) {
    if (revisions === null) {
        return '<section aria-labelledby="rp-rev-h"><h2 id="rp-rev-h">Updates</h2>'
            + '<p class="rp-fine">The list of updates to this report could not be read right now. Reload in a moment to see it.</p></section>';
    }
    const list = Array.isArray(revisions) ? revisions.filter((r) => r && Array.isArray(r.changes)) : [];
    if (!list.length) return '';
    return '<section aria-labelledby="rp-rev-h"><h2 id="rp-rev-h">Updates</h2>'
        + '<p class="rp-fine">The tool that wrote this report sent a newer version. Who can open it did not change.</p><ol class="rp-steps">'
        + list.map((r) => '<li><div><p><b>Update ' + esc(String(r.revision)) + '</b> <span class="rp-step-st">' + whenTag(r.revised_at) + '</span></p>'
            + '<p class="rp-step-detail">' + r.changes.map((c) => esc(revisionLine(c))).join(' · ') + '</p></div></li>').join('')
        + '</ol></section>';
}

/** The four audiences in the words the sheet uses ("Everyone", "Anyone with the link", "Specific people", "Only me"). */
function sharingChip(audience, members = []) {
    if (audience === 'public') return 'Everyone';
    if (audience === 'link') return 'Anyone with the link';
    if (audience === 'people') return members.length === 1 ? 'You and 1 other person' : `You and ${members.length} people`;
    return 'Only you';
}

function topic({ topic: d, citations = [] } = {}) {
    const t = d.topic || {};
    const takes = (d.takes || []).slice(0, 40);
    // S7: a public agent report whose task worked on this topic, under the whole-name rule. Only Everyone's reports
    // reach here (the page asks listPublicMatchingTopic); a hidden report is never a citation.
    const cites = (Array.isArray(citations) ? citations : []).slice(0, 6);
    const citesHTML = cites.length ? `<section aria-labelledby="rp-cite-h"><h2 id="rp-cite-h">Agents that worked on this</h2><ul class="rp-topics">${cites.map((r) => `<li class="rp-report"><a href="/s/${encodeURIComponent(r.id)}"><span class="rp-kind">${esc((r.outcome || 'done') === 'failed' ? 'Failed' : (r.outcome || 'done') === 'stopped' ? 'Stopped' : 'Done')}</span><b>${esc((r.task && r.task.title) || 'An agent session')}</b><span class="rp-report-s">${esc(r.summary || '')}</span><span class="rp-meta">${AI}${r.worked_seconds ? ` · ${esc(worked(r))}` : ''}</span></a></li>`).join('')}</ul></section>` : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/rundown">The Rundown</a> · ${esc(KIND[t.kind] || t.kind || 'Topic')}</p><h1>${esc(t.title)}</h1>
${t.headline ? `<p class="rp-lede">${esc(t.headline)}</p>` : ''}${t.summary ? `<p class="rp-summary">${esc(t.summary)}</p>` : ''}<p class="rp-meta">${AI}${t.first_seen_at ? ` · since ${esc(day(t.first_seen_at))}` : ''}</p></header>
${takes.length ? `<section aria-labelledby="rp-tk-h"><h2 id="rp-tk-h">Takes</h2><ol class="rp-takes">${takes.map(takeRow).join('')}</ol></section>` : ''}
${citesHTML}
${(d.related || []).length ? `<section aria-labelledby="rp-rel-h"><h2 id="rp-rel-h">Related</h2><ul class="rp-chips">${d.related.slice(0, 12).map((r) => `<li><a href="/rundown/t/${encodeURIComponent(r.slug)}">${esc(r.title)}</a></li>`).join('')}</ul></section>` : ''}`;
    return layout({ title: `${t.title}: The Rundown`, description: t.headline || `What streamers said about ${t.title}.`, body, active: '/rundown', path: `/rundown/t/${encodeURIComponent(t.slug || '')}`, canonical: `${LIVE}/rundown/t/${encodeURIComponent(t.slug || '')}` });
}

/**
 * A recording's or clip's moment on OpenVibe.Video, in YouTube's shape: /watch?v=<watch id> (and &t=<seconds>).
 * The watch id is Media's; without one the numbered /v/<id> address still answers 301 to the watch page.
 */
function videoHref(vodId, sec, watchId = null) {
    const watch = /^[A-Za-z0-9_-]{11}$/.test(String(watchId || '')) ? String(watchId) : null;
    const t = sec != null && Number.isFinite(Number(sec)) && Number(sec) > 0 ? Math.floor(Number(sec)) : null;
    if (watch) return `https://openvibe.video/watch?v=${encodeURIComponent(watch)}${t ? `&t=${t}` : ''}`;
    const id = String(vodId == null ? '' : vodId).trim();
    if (!/^\d{1,16}$/.test(id)) return null;
    return `https://openvibe.video/v/${encodeURIComponent(id)}${t ? `?t=${t}` : ''}`;
}

function chapterHref(vodId, sec, watchId = null) {
    return videoHref(vodId, sec, watchId);
}

function episode({ episode: d, citations = [], everyone = true } = {}) {
    const e = d.episode || {}, s = d.stream || {};
    const segs = (d.segments || []).slice(0, 60);
    // S7: the chapters are the recording's moments, linked into OpenVibe.Video; a chapter with no recording stays text.
    const vod = e.vod_id || s.vod_id || null;
    const watch = e.watch_id || s.watch_id || null;
    const chapters = (Array.isArray(e.chapters) ? e.chapters : []).slice(0, 40);
    const chaptersHTML = chapters.length ? `<section aria-labelledby="rp-ch-h"><h2 id="rp-ch-h">Chapters</h2><ol class="rp-chapters">${chapters.map((c) => {
        const href = (vod || watch) ? chapterHref(vod, c.sec, watch) : null;
        const stamp = `<span class="rp-stamp">${esc(String(Math.floor((Number(c.sec) || 0) / 60)).padStart(2, '0'))}:${esc(String((Number(c.sec) || 0) % 60).padStart(2, '0'))}</span>`;
        return `<li>${href ? `<a href="${esc(href)}">${stamp} ${esc(c.title)}</a>` : `${stamp} ${esc(c.title)}`}</li>`;
    }).join('')}</ol></section>` : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/rundown">The Rundown</a> · episode</p><h1>${esc(e.title || s.title || 'Episode')}</h1>${e.logline ? `<p class="rp-lede">${esc(e.logline)}</p>` : ''}
<p class="rp-meta">${AI}${who(s.user) ? ` · <a href="/rundown/s/${encodeURIComponent(s.user.username)}"${nameAttr(s.user)}>${esc(who(s.user))}</a>` : ''}${s.started_at ? ` · ${whenTag(s.started_at)}` : ''}${s.id ? ` · <a href="/after-show/${encodeURIComponent(s.id)}">After-show report</a>` : ''}</p>${everyone ? '' : '<p class="rp-fine">Shared by link: only people with the link can open it.</p>'}</header>
${chaptersHTML}
${segs.length ? `<section aria-labelledby="rp-sg-h"><h2 id="rp-sg-h">What happened</h2><ol class="rp-takes rp-timeline">${segs.map(takeRow).join('')}</ol></section>` : ''}
${(d.more || []).length ? `<section aria-labelledby="rp-mo-h"><h2 id="rp-mo-h">More from ${who(s.user) ? `<span${nameAttr(s.user)}>${esc(who(s.user))}</span>` : 'this streamer'}</h2><ul class="rp-chips">${d.more.slice(0, 8).map((m) => `<li><a href="/rundown/e/${encodeURIComponent(m.stream_id)}">${esc(m.title)}</a></li>`).join('')}</ul></section>` : ''}`;
    return layout({ title: `${e.title || s.title}: The Rundown`, description: e.logline || '', body, active: '/rundown', robots: everyone ? 'index, follow' : 'noindex, nofollow', path: `/rundown/e/${encodeURIComponent(s.id || e.stream_id || '')}`, canonical: `${LIVE}/rundown/e/${encodeURIComponent(s.id || e.stream_id || '')}` });
}

function speaker({ speaker: d, username } = {}) {
    const u = d.user || { username };
    if (d.opted_out) return layout({ title: `${who(u)}: The Rundown`, robots: 'noindex, follow', body: `<header class="rp-page-h"><h1${nameAttr(u)}>${esc(who(u))}</h1><p class="rp-lede"><span${nameAttr(u)}>${esc(who(u))}</span> has opted out of The Rundown: nothing they say on stream is written up here.</p></header>`, active: '/rundown', canonical: `${LIVE}/rundown/${encodeURIComponent(u.username || username || '')}` });
    const body = `<header class="rp-page-h rp-person">${imgFallback.mark({ name: who(u), src: u.avatar_url, size: 64 })}<div><p class="rp-kicker">The Rundown · voice</p><h1${nameAttr(u)}>${esc(who(u))}</h1><p class="rp-meta"><a href="https://openvibe.live/@${encodeURIComponent(u.username || username)}">Channel on OpenVibe.Live</a> · <a href="/c/${encodeURIComponent(u.username || username)}">After-show reports</a></p></div></header>
${(d.topics || []).length ? `<section aria-labelledby="rp-st-h"><h2 id="rp-st-h">Topics</h2><ul class="rp-topics">${d.topics.slice(0, 12).map(topicCard).join('')}</ul></section>` : ''}
${(d.lines || []).length ? `<section aria-labelledby="rp-sl-h"><h2 id="rp-sl-h">Takes</h2><ol class="rp-takes">${d.lines.slice(0, 20).map(takeRow).join('')}</ol><p class="rp-meta">${AI}</p></section>` : ''}
${(d.episodes || []).length ? `<section aria-labelledby="rp-se-h"><h2 id="rp-se-h">Episodes</h2><ul class="rp-chips">${d.episodes.slice(0, 12).map((m) => `<li><a href="/rundown/e/${encodeURIComponent(m.stream_id)}">${esc(m.title)}</a></li>`).join('')}</ul></section>` : ''}`;
    return layout({ title: `${who(u)}: The Rundown`, description: `What ${who(u)} talked about on stream, topic by topic.`, body, active: '/rundown', path: `/rundown/s/${encodeURIComponent(u.username || username || '')}`, canonical: `${LIVE}/rundown/${encodeURIComponent(u.username || username || '')}` });
}

function recap({ recap: d, paymentsOpen = false } = {}) {
    const r = d.recap || d;
    const s = r.stream || {}, u = r.streamer || {}, v = r.viewers || {}, c = r.chat || {}, love = r.love || {}, w = r.write || {}, vod = r.vod;
    const takes = (r.takes || []).filter((t) => t && t.title).sort((a, b) => (n(a.sec) ?? 1e9) - (n(b.sec) ?? 1e9)).slice(0, 8);
    const at = (sec) => (vod && (vod.id || vod.watch_id) && n(sec) != null ? videoHref(vod.id, sec, vod.watch_id) : null);
    const watching = vod ? videoHref(vod.id, null, vod.watch_id) : null;
    const healthRaw = r.health && typeof r.health === 'object' && !Array.isArray(r.health) ? r.health : null;
    const health = healthRaw && healthRaw.interruptions && typeof healthRaw.interruptions === 'object' ? healthRaw.interruptions : healthRaw;
    const causes = health && health.causes && typeof health.causes === 'object'
        ? Object.entries(health.causes).filter(([, value]) => (n(value) || 0) > 0) : [];
    const gapSec = (value) => {
        const total = Number(value);
        if (!Number.isFinite(total)) return null;
        const seconds = Math.max(0, Math.round(total));
        const minutes = Math.floor(seconds / 60), rest = seconds % 60;
        return minutes ? `${minutes} min ${rest} s` : `${rest} s`;
    };
    const healthHTML = health ? `<section aria-labelledby="rp-hl-h"><h2 id="rp-hl-h">Stream health</h2>${(n(health.count) || 0) > 0
        ? `<div class="rp-tiles">${tile('Interruptions', exact(health.count))}${tile('Total interrupted', gapSec(health.total_s) ? esc(gapSec(health.total_s)) : null)}${tile('Longest interruption', gapSec(health.longest_s) ? esc(gapSec(health.longest_s)) : null)}</div>${causes.length ? `<p class="rp-meta">Causes: ${causes.map(([key, value]) => `${esc(String(key))} × ${exact(value)}`).join(', ')}</p>` : ''}`
        : '<p class="rp-fine">No interruptions between parts.</p>'}</section>` : '';
    const body = `<header class="rp-page-h rp-recap-h"><p class="rp-kicker">After-show report</p><h1>${esc(w.headline || s.title || 'Stream')}</h1>
<p class="rp-meta">${imgFallback.mark({ name: who(u), src: u.avatar_url, size: 28 })} <a href="https://openvibe.live/@${encodeURIComponent(u.username || '')}"${nameAttr(u)}>@${esc(who(u))}</a>${s.title && w.headline ? ` · ${esc(s.title)}` : ''}${s.started_at ? ` · ${whenTag(s.started_at)}` : ''}${n(s.duration_seconds) ? ` · ${esc(mins(s.duration_seconds))}` : ''}</p>
${w.summary ? `<p class="rp-summary">${esc(w.summary)}</p><p class="rp-meta">${AI}</p>` : ''}</header>
<section class="rp-tiles" aria-label="The stream in numbers">
${tile('Peak viewers', n(s.peak_viewers) != null ? exact(s.peak_viewers) : null, v.peak_at ? whenTag(v.peak_at) : '')}
${tile('Average viewers', n(v.avg) != null ? exact(v.avg) : null)}
${tile('Chat messages', n(c.messages) ? exact(c.messages) : null, n(c.chatters) ? `${exact(c.chatters)} chatting` : '')}
${tile('New followers', n(love.follows) ? exact(love.follows) : null, n(love.followers_now) ? `${exact(love.followers_now)} now` : '')}
${paymentsOpen ? tile('Tips', n(love.tips) ? exact(love.tips) : null) : ''}
${tile('Length', n(s.duration_seconds) ? esc(mins(s.duration_seconds)) : null)}
</section>
${healthHTML}
${curve(v.curve) ? `<section aria-labelledby="rp-cv-h"><h2 id="rp-cv-h">Minute by minute</h2>${curve(v.curve)}</section>` : ''}
${takes.length ? `<section aria-labelledby="rp-rt-h"><h2 id="rp-rt-h">The moments</h2><ol class="rp-moments">${takes.map((t) => `<li>${at(t.sec) ? `<a class="rp-at" href="${esc(at(t.sec))}">${kit.icon('play')}<span>${esc(mins(t.sec) || '0 min')}</span></a>` : ''}<span><b>${esc(t.title)}</b>${t.topic ? `<a class="rp-kind" href="/rundown/t/${encodeURIComponent(t.slug || '')}">${esc(t.topic)}</a>` : ''}</span></li>`).join('')}</ol><p class="rp-meta">${AI}</p></section>` : ''}
${(c.top || []).length ? `<section aria-labelledby="rp-ch-h"><h2 id="rp-ch-h">Most active in chat</h2><ul class="rp-chips">${c.top.slice(0, 8).map((x) => `<li><span><span${nameAttr(x)}>${esc(x.display_name || x.username)}</span> <b>${exact(x.n)}</b></span></li>`).join('')}</ul></section>` : ''}
<p class="rp-act">${watching ? `<a class="rp-btn" href="${esc(watching)}">Watch the recording</a>` : ''} <a class="rp-btn is-quiet" href="/c/${encodeURIComponent(u.username || '')}">More from <span${nameAttr(u)}>${esc(who(u))}</span></a>${s.id ? ` <a class="rp-btn is-quiet" href="/rundown/e/${encodeURIComponent(s.id)}">In The Rundown</a>` : ''}</p>`;
    return layout({ title: `${w.headline || s.title}: after-show report`, description: w.summary || `How ${who(u)}'s stream went, in numbers.`, body, active: '/rundown', path: `/after-show/${encodeURIComponent(s.id || '')}` });
}

function channel({ username, recaps, views: v = null } = {}) {
    const list = (recaps && recaps.recaps) || [];
    const cards = list.slice(0, 30).map((x) => imgFallback.card({ href: `/after-show/${x.stream_id}`, title: x.headline || x.title || 'Stream', peek: x.headline && x.title ? x.title : '', type: 'stream', image: x.thumbnail_url, badge: x.grade ? `Grade ${x.grade}` : '', corner: n(x.duration_seconds) ? mins(x.duration_seconds) : '', count: n(x.peak_viewers) ? [x.peak_viewers, 'peak'] : null, when: x.ended_at ? ts(x.ended_at) : null }));
    const body = `<header class="rp-page-h"><p class="rp-kicker">After-show reports</p><h1${nameAttr({ username })}>${esc(username)}</h1><p class="rp-meta"><a href="https://openvibe.live/@${encodeURIComponent(username)}">Channel on OpenVibe.Live</a> · <a href="/rundown/s/${encodeURIComponent(username)}">In The Rundown</a></p></header>
${creatorViewsSection(v)}
${cards.length ? `<ul class="rp-grid">${cards.map((c) => `<li>${c}</li>`).join('')}</ul>` : kit.empty({ title: 'No reports yet', text: 'A report is written a few minutes after each stream ends.' })}`;
    return layout({ title: `${username}: after-show reports`, description: `How each of ${username}'s streams went.`, body, active: '/rundown', path: `/c/${encodeURIComponent(username)}` });
}

// ── You (plan L41 R1): a person's own numbers, signed in, in one place ──
// A sentence first, then each part that has something in it: streams, money, The Rundown. AI use, agents and
// machines join as their records reach Report (L40). Private: never cached, never indexed.
const plural = (v, one, many) => `${exact(v)} ${Number(v) === 1 ? one : many}`;
const hours = (sec) => { const h = (n(sec) || 0) / 3600; return h >= 10 ? `${Math.round(h)} h` : h >= 1 ? `${h.toFixed(1).replace(/\.0$/, '')} h` : `${Math.round(h * 60)} min`; };

function youSentence({ name, days, stats, speaker, paymentsOpen = false }) {
    const T = (stats && stats.totals) || {};
    const parts = [];
    if (n(T.streams)) parts.push(`streamed ${plural(T.streams, 'time', 'times')} for ${hours(T.stream_seconds)}${n(T.peak_viewers) ? `, with up to ${plural(T.peak_viewers, 'viewer', 'viewers')} at once` : ''}`);
    if (n(T.messages)) parts.push(`had ${plural(T.messages, 'chat message', 'chat messages')}${n(T.unique_chatters) ? ` from ${plural(T.unique_chatters, 'person', 'people')}` : ''}`);
    const rev = stats && stats.revenue;
    if (paymentsOpen && rev && n(rev.transactions)) parts.push(`received ${plural(rev.transactions, 'payment', 'payments')} in Vibes`);
    const eps = speaker && !speaker.opted_out ? (speaker.episodes || []).length : 0;
    if (eps) parts.push(`were written up in The Rundown ${plural(eps, 'time', 'times')}`);
    if (!parts.length) return `Nothing to count for you in the last ${days} days yet. Go live, and every stream gets its own report here.`;
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    return `In the last ${days} days, ${name}, you ${list}.`;
}

// Your AI on /you (plan L40/L41): who paid, in words a person uses.
const PAID_BY = { own_key: 'Your own keys', openvibe_key: 'The OpenVibe key', plan: 'Your plan', own_machine: 'Your own machine', free_tier: 'Free tiers', network_allowance: 'OpenVibe\u2019s allowance', org_key: 'Your organisation\u2019s key' };
const aiUsd = (v) => { const x = n(v); if (x == null) return '\u2014'; if (x === 0) return '$0'; return x < 0.01 ? 'under $0.01' : `$${x.toFixed(x < 10 ? 2 : 0)}`; };
const bigNum = (v) => { const x = n(v) || 0; return x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e4 ? `${Math.round(x / 1e3)}k` : exact(x); };

// Your AI by model (plan 107): the meter's own rows, most calls first. A call the site sent without a model name is
// 'Not named', never dropped or guessed; a read that failed ({ failed: true }) says so instead of an empty table.
const AI_MODEL_ROWS = 12;
const AI_SOURCE_TEXT = { raw: 'each call as the meter recorded it', rollups: 'the meter\u2019s daily totals', 'raw+rollups': 'each call for the last 90 days and the daily totals before' };
// The payers OpenVibe charges: an unpriced call on one of them makes the charge unknown (own keys are never charged).
const AI_PAYING = ['openvibe_key', 'network_allowance'];
const AI_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** How many calls the meter says had no price (or no count) in one evidence entry; 0 when it did not say. */
const aiMissing = (ev, field) => (ev && n(ev[field]) > 0 ? n(ev[field]) : 0);
/** An amount over calls some of which had no price: never a verified $0, never a whole charge. Escaped. */
function aiCostText(value, calls, unpriced) {
    if (unpriced && unpriced >= (n(calls) || 0)) return 'No price';
    if (unpriced) return `${aiUsd(value)} + ${unpriced} unpriced`;
    return aiUsd(value);
}
/** A token count over calls some of which came without one: never a verified zero. */
function aiTokensText(value, calls, untokened) {
    if (untokened && untokened >= (n(calls) || 0)) return 'Not counted';
    if (untokened) return `${bigNum(value)} + ${untokened} not counted`;
    return bigNum(value);
}
/** The page's own days as a query, so a JSON link answers the same fixed window after UTC midnight too. */
const aiWindowQuery = (read) => (read && AI_DAY.test(read.from || '') && AI_DAY.test(read.to || '') ? `from=${read.from}&amp;to=${read.to}` : '');

function youAiModels(models, read = null) {
    if (!models) return '';
    if (models.failed) return '<p class="rp-fine">Your AI by model did not load this time. Nothing is shown as a zero.</p>';
    const list = (Array.isArray(models.rows) ? models.rows : []).filter((r) => r && n(r.calls) > 0)
        .sort((a, b) => (n(b.calls) || 0) - (n(a.calls) || 0) || (n(b.cost_usd) || 0) - (n(a.cost_usd) || 0) || String(a.key).localeCompare(String(b.key)));
    if (!list.length) return '<p class="rp-fine">By model, the meter has no calls for these days.</p>';
    const evRows = (models.evidence && models.evidence.rows) || {};
    const rows = list.slice(0, AI_MODEL_ROWS).map((r) => {
        const ev = evRows[r.key];
        return {
            model: r.key && r.key !== 'unknown' ? String(r.key) : 'Not named by the site',
            calls: n(r.calls),
            tokens: esc(aiTokensText((n(r.input_tokens) || 0) + (n(r.output_tokens) || 0), r.calls, aiMissing(ev, 'untokened_calls'))),
            cost: esc(aiCostText(r.cost_usd, r.calls, aiMissing(ev, 'unpriced_calls'))),
        };
    });
    const more = list.length - rows.length;
    const q = aiWindowQuery(read);
    return `<h3 class="rp-you-sub">By model</h3>
${kit.table({
        caption: 'Your AI calls by model, most calls first',
        columns: [
            { key: 'model', label: 'Model', primary: true },
            { key: 'calls', label: 'Calls', num: true, fmt: 'int' },
            { key: 'tokens', label: 'Tokens', num: true, html: true },
            { key: 'cost', label: 'Cost', num: true, html: true },
        ],
        rows,
    })}${more > 0 ? `<p class="rp-fine">${esc(plural(more, 'more model', 'more models'))} with fewer calls: <a href="/api/v1/me/ai/usage?group=model${q ? `&amp;${q}` : ''}">every model as JSON</a>.</p>` : ''}`;
}

function youAiSource(source, read) {
    if (!read || !read.from || !read.to) return '';
    const how = AI_SOURCE_TEXT[source] || 'the meter\u2019s records';
    const rolled = read.rollupsAt && /rollups/.test(String(source || '')) ? ` The daily totals were rolled up ${whenTag(read.rollupsAt)}.` : '';
    return `<p class="rp-fine">From Report\u2019s AI meter, ${esc(day(read.from))} to ${esc(day(read.to))} (UTC): ${esc(how)}.${read.at ? ` Read ${whenTag(read.at)}.` : ''}${rolled}</p>`;
}

// Your largest AI jobs (plan 107): one row per call, as the meter recorded it. A model or site the call did not name
// says so; nothing is filled in. Small costs keep four places so they do not all read the same.
const jobUsd = (v) => { const x = n(v) || 0; return x >= 0.01 ? `$${x.toFixed(2)}` : x >= 0.0001 ? `$${x.toFixed(4)}` : 'under $0.0001'; };
const jobDay = (d) => { const t = Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`); return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : String(d || ''); };

/** The JSON read of the same rows: the window the table read (the API's default five, like the page). */
function largestJsonHref(largest) {
    const q = new URLSearchParams();
    if (largest.from) q.set('from', String(largest.from).slice(0, 10));
    if (largest.to) q.set('to', String(largest.to).slice(0, 10));
    const query = q.toString();
    return `/api/v1/me/ai/largest${query ? `?${query}` : ''}`;
}

function youLargest(largest) {
    // As with Your AI accounts: not wired is null and shows nothing; a failed read is { failed: true } and says so.
    if (!largest) return '';
    const head = '<h3 class="rp-you-sub" id="rp-you-big">Your largest AI jobs</h3>';
    if (largest.failed || !Array.isArray(largest.calls)) return `${head}<p class="rp-fine">Your largest jobs did not load. Nothing is shown as a zero; try again in a minute.</p>`;
    const where = largest.from && largest.to ? ` from ${esc(jobDay(largest.from))} to ${esc(jobDay(largest.to))} (UTC)` : '';
    if (!largest.calls.length) return `${head}<p class="rp-fine">No call${where} has a cost recorded yet.</p>`;
    const none = 'Not named';
    const rows = largest.calls.map((c) => ({
        cost: esc(jobUsd(c.cost_usd)),
        charged: esc(n(c.charged_usd) ? jobUsd(c.charged_usd) : '$0'),
        model: c.model || none,
        site: c.site || none,
        day: jobDay(c.day),
        tokens: esc(bigNum((n(c.input_tokens) || 0) + (n(c.output_tokens) || 0))),
    }));
    return `${head}${kit.table({
        label: 'Your largest AI jobs',
        columns: [
            { key: 'cost', label: 'List cost', primary: true, html: true },
            { key: 'charged', label: 'Charged', num: true, html: true },
            { key: 'model', label: 'Model' },
            { key: 'site', label: 'Site' },
            { key: 'day', label: 'Day' },
            { key: 'tokens', label: 'Tokens', num: true, html: true },
        ],
        rows,
    })}<p class="rp-fine">The costliest single calls${where}, one row per call as Report's AI meter recorded it. List cost is what the call was worth at its provider's list prices; Charged is what the meter recorded as charged for it, fees included; $0 means it recorded no charge. "${none}" means the call did not say.</p>
<p class="rp-meta"><a class="rp-more" href="${esc(largestJsonHref(largest))}">As JSON</a></p>`;
}

function youAi(ai, days, chartNow, models = null, read = null, largest = null) {
    // Each meter read stands on its own (plan 107): a failed one is { failed: true } and says so, never "No AI calls";
    // an answered one is shown, and an empty answer is said apart from a failed read. The by-model rows and the
    // largest jobs are reads of their own: calls in them while the summary has none mean the summary is out of step.
    const aiFailed = Boolean(ai && ai.failed);
    const modelsOk = Boolean(models && !models.failed);
    const modelCalls = modelsOk && Array.isArray(models.rows) ? models.rows.some((r) => r && n(r.calls) > 0) : false;
    const bigCalls = Boolean(largest && !largest.failed && Array.isArray(largest.calls) && largest.calls.length);
    const jobs = largest && (largest.failed || bigCalls) ? youLargest(largest) : '';
    const T = !aiFailed && ai ? ai.totals : null;
    const hasCalls = Boolean(T && n(T.calls));
    const q = aiWindowQuery(read);
    const meta = `<p class="rp-meta"><a href="https://ai.openvibe.services/you">Your keys and how AI is paid for</a> \u00b7 <a href="/api/v1/me/ai/usage${q ? `?${q}` : ''}">As JSON</a></p>`;
    if (aiFailed && !modelsOk) {
        return `<section aria-labelledby="rp-you-ai"><h2 id="rp-you-ai">Your AI</h2><p class="rp-fine">Your AI summary did not load. Nothing is shown as a zero; try again in a minute.</p>
${jobs}
${meta}
</section>`;
    }
    if (!aiFailed && !hasCalls && !modelCalls && !bigCalls) {
        // The day read answered empty; a by-model or largest read that failed is still said, never passed over as agreeing.
        const modelsFailed = Boolean(models && models.failed);
        return `<section aria-labelledby="rp-you-ai"><h2 id="rp-you-ai">Your AI</h2><p class="rp-fine">No AI calls in the last ${esc(days)} days. When you use AI on any OpenVibe site, it is counted here: the tokens, how much came from cache, what it cost and whose key paid. Only you see it.</p>${modelsFailed ? `
${youAiModels(models, read)}` : ''}${jobs}</section>`;
    }
    const source = (!aiFailed && ai && ai.source) || (modelsOk && models.source) || null;
    if (!hasCalls) {
        const why = aiFailed
            ? 'Your AI summary did not load. Nothing is shown as a zero; try again in a minute.'
            : `The summary of the last ${days} days has not counted these calls yet. The calls below were recorded as the page loaded; reload for the totals.`;
        return `<section aria-labelledby="rp-you-ai"><h2 id="rp-you-ai">Your AI</h2>
<p class="rp-fine">${esc(why)}</p>
${youAiModels(models, read)}
${jobs}
${youAiSource(source, read)}
${meta}
</section>`;
    }
    const ev = (ai.evidence && ai.evidence.totals) || null;
    const evPaid = (ai.evidence && ai.evidence.by_paid_by) || {};
    const unpriced = aiMissing(ev, 'unpriced_calls');
    const untokened = aiMissing(ev, 'untokened_calls');
    const paidCalls = AI_PAYING.reduce((s, k) => s + ((ai.by_paid_by && ai.by_paid_by[k] && n(ai.by_paid_by[k].calls)) || 0), 0);
    const unpricedPaid = AI_PAYING.reduce((s, k) => s + aiMissing(evPaid[k], 'unpriced_calls'), 0);
    const tokens = (n(T.input_tokens) || 0) + (n(T.output_tokens) || 0);
    const cacheShare = (n(T.cached_tokens) || 0) / Math.max(1, (n(T.input_tokens) || 0) + (n(T.cached_tokens) || 0));
    const daily = (ai.rows || []).map((r) => ({ day: r.key, n: n(r.calls) || 0 }));
    const paid = Object.entries(ai.by_paid_by || {}).filter(([, v]) => v && n(v.calls)).sort((a, b) => (n(b[1].calls) || 0) - (n(a[1].calls) || 0));
    const charge = (k, v) => {
        const miss = AI_PAYING.includes(k) ? aiMissing(evPaid[k], 'unpriced_calls') : 0;
        if (miss) return esc(miss >= (n(v.calls) || 0) ? 'no price, so the charge is not known' : `${aiUsd(v.charged_usd)} + ${miss} unpriced`);
        return n(v.charged_usd) ? esc(aiUsd(v.charged_usd)) + (n(v.fee_usd) ? ` incl. ${esc(aiUsd(v.fee_usd))} fee` : '') : 'no charge';
    };
    const chips = paid.map(([k, v]) => `<li><b>${esc(PAID_BY[k] || k)}</b> ${esc(plural(v.calls, 'call', 'calls'))} \u00b7 ${charge(k, v)}</li>`).join('');
    const lines = (ai.insights || []).slice(0, 4);
    const saved = n(T.saved_usd) ? `cache saved ${unpriced ? 'at least ' : ''}${esc(aiUsd(T.saved_usd))}` : '';
    return `<section aria-labelledby="rp-you-ai"><h2 id="rp-you-ai">Your AI</h2>
${lines.length ? `<p class="rp-lede">${esc(lines[0])}</p>` : ''}
<div class="rp-tiles rp-tiles-sm">${tile('Calls', exact(T.calls))}${tile('Tokens', esc(aiTokensText(tokens, T.calls, untokened)))}${tile('From cache', `${Math.round(cacheShare * 100)}%`)}${tile('Cost', esc(aiCostText(T.cost_usd, T.calls, unpriced)), saved)}${tile('Fees', esc(unpricedPaid ? aiCostText(T.fee_usd, paidCalls, unpricedPaid) : aiUsd(T.fee_usd)))}</div>
${daily.length > 1 ? bars(daily, 'AI calls a day', { h: 100, pace: { chartNow } }) : ''}
${chips ? `<h3 class="rp-you-sub">Who paid</h3><ul class="rp-chips rp-paid">${chips}</ul>` : ''}
${youAiModels(models, read)}
${youLargest(largest)}
${lines.slice(1).map((l) => `<p class="rp-fine">${esc(l)}</p>`).join('')}
${youAiSource(source, read)}
${meta}
</section>`;
}

// Your AI accounts (plan 107): what each key or plan's calls were worth at the prices they were priced with, and
// where those prices came from. A call without a price is counted apart, never shown as $0.
const PRICE_FROM = { models: 'Typed model prices', pricing: 'AI\u2019s price list', flat: 'Flat rates', 'no cache price': 'Prices without a typed cache price' };
const ACCOUNT_ROWS = 12;

function youAiAccounts(read) {
    if (!read) return '';
    const head = '<section aria-labelledby="rp-you-acc"><h2 id="rp-you-acc">Your AI accounts</h2>';
    if (read.failed) return `${head}<p class="rp-fine">Your AI accounts did not load. Nothing is shown as a zero; try again in a minute.</p></section>`;
    const list = (read.accounts || []).filter((a) => a && n(a.calls));
    if (!list.length) return '';
    const prices = (a) => (a.prices || []).map((p) => {
        const label = (p.source && PRICE_FROM[p.source]) || (p.source ? String(p.source) : 'Source not named');
        const when = p.first_day && p.last_day && p.first_day !== p.last_day ? `${p.first_day} to ${p.last_day}` : (p.last_day || p.first_day || 'no date');
        return `${label} (${when}${(a.prices || []).length > 1 ? `, ${plural(p.calls, 'call', 'calls')}` : ''})`;
    }).join('; ') || 'No price';
    const rows = list.slice(0, ACCOUNT_ROWS).map((a) => ({
        account: `${PAID_BY[a.paid_by] || a.paid_by}${a.detail ? ` \u00b7 ${a.detail}` : ''}`,
        calls: n(a.calls),
        worth: a.value_usd == null ? 'No price' : `${aiUsd(a.value_usd)}${n(a.unpriced_calls) ? ` (${plural(a.unpriced_calls, 'call', 'calls')} not priced)` : ''}`,
        charged: `${aiUsd(a.charged_usd)}${n(a.fee_usd) ? ` incl. ${aiUsd(a.fee_usd)} fee` : ''}`,
        prices: prices(a),
    }));
    const table = kit.table({
        label: 'Your AI accounts',
        columns: [
            { key: 'account', label: 'Account', primary: true },
            { key: 'calls', label: 'Calls', num: true, fmt: 'int' },
            { key: 'worth', label: 'Worth at list prices' },
            { key: 'charged', label: 'Charged' },
            { key: 'prices', label: 'Prices from' },
        ],
        rows,
    });
    const more = list.length > ACCOUNT_ROWS ? `<p class="rp-meta">${esc(plural(list.length - ACCOUNT_ROWS, 'more account', 'more accounts'))} not shown.</p>` : '';
    const readAt = typeof read.read_at === 'string' ? `${read.read_at.slice(0, 16).replace('T', ' ')} UTC` : '';
    return `${head}${table}${more}
<p class="rp-meta">From Report's AI meter, ${esc(read.from || '')} to ${esc(read.to || '')} (UTC), one record per call; the key or plan is kept 90 days. Worth is each call's tokens at the prices that call was priced with. Charged is what the meter recorded; OpenVibe.Billing keeps the receipts.${readAt ? ` Read ${esc(readAt)}.` : ''}</p>
</section>`;
}

function you({ chartNow = Date.now(), user, days = 30, stats = null, recaps = null, speaker = null, ai = null, aiModels = null, aiRead = null, aiAccounts = null, largest = null, reports = null, defaultAudience = 'private', refresh = null, paymentsOpen = false } = {}) {
    const name = String(user.display_name || user.username || 'you');
    const username = String(user.username || '');
    const T = (stats && stats.totals) || {};
    const tabs = [7, 30, 90].map((x) => `<a href="/you?days=${x}"${Number(days) === x ? ' aria-current="page"' : ''}>${x} days</a>`).join('');
    const watch = (stats && stats.daily || []).map((d) => ({ day: d.day, n: d.watch_minutes }));
    const cards = ((recaps && recaps.recaps) || []).slice(0, 6).map((x) => imgFallback.card({ href: `/after-show/${x.stream_id}`, title: x.headline || x.title || 'Stream', peek: x.headline && x.title ? x.title : '', type: 'stream', image: x.thumbnail_url, badge: x.grade ? `Grade ${x.grade}` : '', corner: n(x.duration_seconds) ? mins(x.duration_seconds) : '', count: n(x.peak_viewers) ? [x.peak_viewers, 'peak'] : null, when: x.ended_at ? ts(x.ended_at) : null }));
    const streams = n(T.streams) || cards.length ? `<section aria-labelledby="rp-you-st"><h2 id="rp-you-st">Your streams</h2>
${n(T.streams) ? `<div class="rp-tiles rp-tiles-sm">${tile('Streams', exact(T.streams))}${tile('On air', hours(T.stream_seconds))}${tile('Most at once', exact(T.peak_viewers))}${tile('Average watching', T.avg_viewers != null ? exact(T.avg_viewers) : null)}${tile('Watch time', n(T.watch_minutes) ? `${fmt(T.watch_minutes)}<small> min</small>` : null)}${tile('Chat', n(T.messages) ? fmt(T.messages) : null, n(T.unique_chatters) ? `from ${plural(T.unique_chatters, 'person', 'people')}` : '')}</div>` : ''}
${watch.length > 1 ? bars(watch, 'Minutes watched a day', { h: 110, pace: { chartNow } }) : ''}
${cards.length ? `<h3 class="rp-you-sub">After-show reports</h3><ul class="rp-grid">${cards.map((c) => `<li>${c}</li>`).join('')}</ul><p class="rp-meta"><a href="/c/${encodeURIComponent(username)}">All your reports</a></p>` : ''}
</section>` : '';
    const rev = stats && stats.revenue;
    const money = paymentsOpen && rev && n(rev.transactions) ? `<section aria-labelledby="rp-you-mo"><h2 id="rp-you-mo">Money</h2>
<p class="rp-lede">${plural(rev.transactions, 'payment', 'payments')} in Vibes reached you in the last ${esc(rev.days || days)} days${n(rev.refunded_bits) ? ', some refunded since' : ''}. OpenVibe.Billing keeps every amount and receipt: <a href="https://billing.openvibe.network/">see them there</a>.</p>
</section>` : '';
    const sp = speaker && !speaker.opted_out ? speaker : null;
    const rundown = sp && ((sp.topics || []).length || (sp.episodes || []).length) ? `<section aria-labelledby="rp-you-rd"><h2 id="rp-you-rd">In The Rundown</h2>
${(sp.topics || []).length ? `<ul class="rp-chips">${sp.topics.slice(0, 12).map((t) => `<li><a href="/rundown/t/${encodeURIComponent(t.slug)}">${esc(t.title)}</a></li>`).join('')}</ul>` : ''}
${(sp.episodes || []).length ? `<p class="rp-meta">${plural(sp.episodes.length, 'stream', 'streams')} written up · <a href="/rundown/s/${encodeURIComponent(username)}">all of it</a></p>` : ''}
</section>` : '';
    const body = `<header class="rp-page-h rp-person">${imgFallback.mark({ name, src: user.avatar_url || '', size: 64 })}<div><p class="rp-kicker">Your numbers</p><h1${nameAttr(user)}>${esc(name)}</h1>
<p class="rp-lede rp-you-say">${esc(youSentence({ name, days, stats, speaker, paymentsOpen }))}</p><nav class="rp-tabs" aria-label="Time range">${tabs}</nav><p class="rp-meta"><a href="/me">All your stats: your places, activity and what you made</a></p></div></header>
${streams}${money}${youAi(ai, days, chartNow, aiModels, aiRead, largest)}${youAiAccounts(aiAccounts)}${youReports(reports, defaultAudience, refresh)}${rundown}
<section aria-labelledby="rp-you-next" class="rp-you-next"><h2 id="rp-you-next">Coming here</h2><p class="rp-fine">Your agents' work and what your computers ran. Only you see this page.</p></section>`;
    return layout({ title: 'Your numbers', description: 'Your own numbers across OpenVibe: streams and The Rundown, in one place.', body, active: '/you', robots: 'noindex, nofollow' });
}

/**
 * Your session reports, and the default for the ones you make from now on (design 2026-11-06, rule 1: "New reports:
 * Only me ▾" on the person's own page). Each report's Share sheet still changes just that one.
 */
function youReports(reports = null, defaultAudience = 'private', refresh = null) {
    if (!reports) return '';
    const list = Array.isArray(reports) ? reports : [];
    const options = ['public', 'link', 'people', 'private'].map((a) => `<option value="${esc(a)}"${a === defaultAudience ? ' selected' : ''}>${esc(sharingChip(a, 0).replace('Only you', 'Only me'))}</option>`).join('');
    const rows = list.slice(0, 20).map((r) => `<li><a href="/s/${encodeURIComponent(r.id)}">${esc(r.task.title)}</a>`
        + `<span class="rp-meta">${esc(sharingChip(r.audience || 'private', []))}</span></li>`).join('');
    return `<section aria-labelledby="rp-you-sr"><h2 id="rp-you-sr">Your session reports</h2>
<form class="rp-share-default" method="post" action="/api/v1/me/session-reports/default" data-ov-default-share>
<label for="rp-you-def">New reports:</label>
<select id="rp-you-def" name="audience">${options}</select>
<button type="submit" class="rp-btn is-quiet">Save</button>
</form>
<p class="rp-fine">Each report's Share button changes just that one. Changing this never changes a report you already made.</p>
${refresh == null ? '' : refresh === 'unknown' ? `<form class="rp-share-default" method="post" action="/api/v1/me/session-reports/refresh">
<span>Updates from the tool: <b>could not be read right now</b></span>
<button type="submit" class="rp-btn is-quiet" name="on" value="1">Turn on</button>
<button type="submit" class="rp-btn is-quiet" name="on" value="0">Turn off</button>
</form>` : `<form class="rp-share-default" method="post" action="/api/v1/me/session-reports/refresh">
<input type="hidden" name="on" value="${refresh ? '0' : '1'}">
<span>Updates from the tool: <b>${refresh ? 'On' : 'Off'}</b></span>
<button type="submit" class="rp-btn is-quiet">${refresh ? 'Turn off' : 'Turn on'}</button>
</form>`}${refresh == null ? '' : `
<p class="rp-fine">On: when the tool that wrote a report sends a newer one, the report is updated and lists what changed and when. Who can open it stays the same.</p>
`}${rows ? `<ul class="rp-chips rp-you-reports">${rows}</ul>` : '<p class="rp-meta">No reports yet. When an agent finishes a session, its report lands here.</p>'}
</section>`;
}

function youSignedOut() {
    const body = `<header class="rp-page-h"><p class="rp-kicker">Your numbers</p><h1>Everything you do on OpenVibe, counted for you</h1>
<p class="rp-lede">Your streams and their after-show reports, The Rundown, and your AI use across every site. Only you see it.</p>
<p>${kit.button({ href: `/auth/login?next=${encodeURIComponent('/you')}`, label: 'Sign in to see yours', icon: 'forward' })}</p></header>`;
    return layout({ title: 'Your numbers', description: 'Sign in to see your own numbers across OpenVibe.', body, active: '/you', robots: 'noindex, nofollow' });
}

/** 'YYYY-MM' as "November 2026", with the year as written (Date.UTC would read 0050 as 1950); anything else as is. */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function monthName(month) {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month || ''));
    return match ? `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}` : String(month || '');
}
/** The 'YYYY-MM' before a 'YYYY-MM', or null before year 0000 or for anything else. */
function monthBefore(month) {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month || ''));
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    if (m > 1) return `${match[1]}-${String(m - 1).padStart(2, '0')}`;
    return y > 0 ? `${String(y - 1).padStart(4, '0')}-12` : null;
}

function transparency({ data = {}, readAt = null } = {}) {
    const months = Array.isArray(data.months) ? data.months : [];
    const value = (v) => (v == null ? 'a few' : exact(v));
    const reasonLabel = (k) => String(k == null ? '' : k).replace(/_/g, ' ');
    const monthLabel = monthName;
    const rows = months.map((row) => {
        const reasons = row && row.by_reason && typeof row.by_reason === 'object' ? Object.entries(row.by_reason) : [];
        return `<article class="rp-card"><h2>${esc(monthLabel(row && row.month))}</h2>`
            + `<p><strong>Reports received:</strong> <span>${esc(value(row && row.received))}</span></p>`
            + (reasons.length ? `<ul class="rp-transparency-reasons">${reasons.map(([k, v]) => `<li><span>${esc(reasonLabel(k))}</span> <span>${esc(value(v))}</span></li>`).join('')}</ul>` : '')
            + '</article>';
    }).join('');
    const when = readAt ? ts(readAt) : null;
    const read = when == null ? '<p class="rp-meta">Read time not given</p>'
        : `<p class="rp-meta"><time datetime="${esc(new Date(when).toISOString())}">Read ${esc(dayTime(readAt))}</time></p>`;
    const body = `<header class="rp-page-h"><p class="rp-kicker">Public safety counts</p><h1>Transparency</h1>`
        + `<p class="rp-lede">How many reports people filed about other people, by finished month, from OpenVibe.Network.</p>${read}</header>`
        + `<section aria-labelledby="rp-tr-h"><h2 id="rp-tr-h" class="rp-sr-only">Monthly report counts</h2>`
        + (rows || '<p class="rp-meta">No monthly counts are available yet.</p>')
        + `<p class="rp-meta">A few means fewer than ${esc(data.min_count || 5)}, or hidden so a small count cannot be worked out. No case details are published.</p></section>`;
    return layout({ title: 'Transparency', description: 'Public counts of reports by month; a few means a small count, never zero.', body, active: '/', path: '/transparency' });
}

function developers() {
    const rows = [
        ['GET /api/v1/stats?days=30', 'The network\'s open numbers over 7, 30 or 90 days: page views, accounts, Live, OpenCoins and every site.'],
        ['GET /api/v1/analytics/overview?period=month&compare=1', 'The overview metrics and daily, site, source, page and health tables for today, 7, 28, 90 or 365 days; period=custom takes UTC from and to dates.'],
        ['GET /api/v1/analytics/sites/:id?period=month', 'One site\'s visitor-days, views, request activity, sources, pages, countries, devices and available Media counts.'],
        ['GET /api/v1/analytics/overview?period=month&table=sites&format=csv', 'Export any named overview or site table as CSV; format=json returns just that table. Missing counts stay empty, never zero.'],
        ['GET /api/v1/analytics/live', 'Recent aggregate browser page requests and bot requests from the in-memory 10-minute window; table=pages or table=bots with format=csv exports either table. This is not presence.'],
        ['GET /api/v1/rundown', 'The Rundown\'s front: on air, the lead, recent streams, trending topics, voices and counts.'],
        ['GET /api/v1/rundown/topics', 'Every topic with its headline, takes and streamers.'],
        ['GET /api/v1/rundown/t/:slug', 'One topic with its takes and related topics.'],
        ['GET /api/v1/after-show/:streamId', 'A stream\'s after-show report: viewers minute by minute, chat, moments and the write-up.'],
        ['GET /api/v1/c/:username', 'A channel\'s after-show reports, newest first.'],
        ['GET /api/v1/ai/results', 'New public AI runs from OpenVibe.Bench, newest first, with their score, cost and time.'],
        ['GET /ai/feed.xml', 'The same new AI results as an RSS feed.'],
    ];
    const body = `<header class="rp-page-h"><p class="rp-kicker">For developers</p><h1>The Report API</h1><p class="rp-lede">Open JSON, no key, readable from any site (CORS). Counts only, never about a person.</p></header>
<section aria-labelledby="rp-ep-h"><h2 id="rp-ep-h">Endpoints</h2><dl class="rp-eps">${rows.map(([ep, what]) => `<div><dt><code>${esc(ep)}</code></dt><dd>${esc(what)}</dd></div>`).join('')}</dl></section>
<p class="rp-fine">Limits: 120 requests a minute from one address. Errors are problem+json (RFC 9457). <a href="/llms.txt">llms.txt</a> describes the site for agents.</p>`;
    return layout({ title: 'The Report API', description: 'Open JSON for the network\'s numbers, The Rundown and after-show reports.', body, active: '/developers', path: '/developers', agent: true });
}

function benchState(...reads) {
    const stale = reads.filter((r) => r && r.stale).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    if (!stale.length) return '';
    return `<p class="rp-fine" role="status">Bench is unavailable. Showing the last good copy, read ${whenTag(stale[0].at)}.</p>`;
}

/** The answer inside a Bench read ({ data, at, stale }), or null. */
const readData = (r) => (r && r.data != null ? r.data : null);
const aiPath = (kind) => `/ai/${encodeURIComponent(kind)}`;
const modelPath = (model) => `/ai/models/${encodeURIComponent(model)}`;
const modelLink = (subject) => `<a href="${modelPath(subject)}">${esc(subject)}</a>`;
const datasetLink = (kind) => `<p class="rp-fine">Download the <a href="${BENCH}/api/v1/datasets/${encodeURIComponent(kind)}.jsonl">dataset JSONL</a> from Bench.</p>`;
const scoreText = (v) => { const x = n(v); return x == null ? '—' : `${Math.round(x * 10) / 10}`; };
const scoreCell = (v) => { const x = n(v); return x == null ? '—' : `<span title="${esc(String(v))} / 100 from Bench">${esc(scoreText(v))}</span>`; };
const moneyCell = (v) => { const x = n(v); return x == null ? '—' : `<span title="${esc(String(v))} USD from Bench">${esc(usd(x))}</span>`; };
const speedCell = (v) => { const x = n(v); if (x == null) return '—'; return `<span title="${exact(x)} ms from Bench">${esc(msText(x))}</span>`; };
function msText(v) {
    const x = n(v);
    if (x == null) return '—';
    if (x >= 60_000) return `${(x / 60_000).toFixed(x >= 600_000 ? 0 : 1).replace(/\.0$/, '')} min`;
    if (x >= 1_000) return `${(x / 1_000).toFixed(x >= 10_000 ? 0 : 1).replace(/\.0$/, '')} s`;
    return `${Math.round(x)} ms`;
}
const lastRunText = (v) => (v ? `Last run ${dayTime(v)}` : 'No runs yet');
const provenanceCell = (p) => (p === 'verified' ? '<span class="rp-fine">verified</span>' : p === 'submitted' ? '<span class="rp-flag">submitted</span>' : '—');
/** A reading of quality against cost: a model is on the frontier when nothing beats it on both. */
function frontier(rows, xKey, yKey) {
    return rows.map((r) => {
        const x = n(r[xKey]), y = n(r[yKey]);
        const best = x != null && y != null && !rows.some((o) => {
            if (o === r) return false;
            const ox = n(o[xKey]), oy = n(o[yKey]);
            return ox != null && oy != null && ox <= x && oy >= y && (ox < x || oy > y);
        });
        return { ...r, frontier: best, cost: x, quality: y };
    });
}
/** A benchmark's leads and last run, from the overview list (no new number is derived). */
function byKindFromOverview(overview) {
    const map = new Map();
    for (const b of (overview && Array.isArray(overview.list) ? overview.list : [])) {
        if (!b || !b.kind) continue;
        const at = b.last_run;
        if (!at) continue;
        if (!map.has(b.kind) || String(at) > String(map.get(b.kind))) map.set(b.kind, at);
    }
    return map;
}

// ── AI (OpenVibe.Bench, plan 2026-10-28 §4.12; the owner moved its pages here 2026-11-08) ──
// The reader came to choose a model for a job. Every figure is Bench's: a board's rating, a run's score, the
// cost and the milliseconds the run carried, and the moment it was published. A job nobody has rated yet is a
// short wait list, never a made-up leader.
const JUDGE_SHORT = { human_pairwise: 'blind votes', audience_poll: 'audience polls', rubric: 'a rubric', automatic_grader: 'a grader', test_suite: 'a test suite', game_outcome: 'game results' };
const JUDGE_LONG = {
    human_pairwise: 'People see two answers blind and pick the better one. A vote is one game between two models.',
    audience_poll: 'An audience votes on the outputs; the poll is recorded as one game, however many people voted.',
    rubric: 'A rubric scores the output against the task’s stated criteria.',
    automatic_grader: 'A grader checks the output against the expected answer or the task’s rules.',
    test_suite: 'A pinned test suite runs the output; it passes only when the tests pass.',
    game_outcome: 'The game itself decides: the result is the judgement, not a person’s opinion.',
};
const ROOM_HOSTS = { chat: 'openvibe.chat', games: 'openvibe.games', search: 'search.openvibe.network', codes: 'openvibe.codes' };
const roomHost = (room) => { const r = rooms.get(room); return (r && r.host) || ROOM_HOSTS[room] || null; };
const rowsOf = (read) => (read && read.data && read.data.board && Array.isArray(read.data.board.rows) ? read.data.board.rows : []);
const played = (rows) => {
    const list = rows || [];
    if (!list.some((r) => r && r.games != null)) return list.length > 0;
    return list.some((r) => (n(r && r.games) || 0) > 0);
};
const howRated = (kind) => `Rated by ${JUDGE_SHORT[kind && kind.judge] || 'Bench'}`;
const METHOD = 'Ratings are Bradley–Terry Elo from Bench, with a 95% interval; a model with fewer than ten games is provisional.';
const CHART_NOTE = 'Up and to the left is better. The dashed line joins the models nothing beats on both.';
const BENCH_API = `${BENCH}/api/v1`;

function emptyFor(kind) {
    const host = kind && kind.judge === 'human_pairwise' ? roomHost(kind.room) : null;
    if (host) return kit.empty({ icon: 'trophy', title: 'No votes yet', text: `This board fills as people compare two answers blind on ${roomName(kind.room)} and pick the better one.`, action: { href: `https://${host}/`, label: `Vote on ${roomName(kind.room)}`, icon: 'forward' } });
    return kit.empty({ icon: 'trophy', title: 'No results yet', text: kind ? `This board fills as models are run and ${JUDGE_SHORT[kind.judge] || 'Bench'} scores them.` : 'This board fills as models are run on Bench.' });
}

/** The cost-per-solved chart Bench's boards already use: quality (0–1) against cost per solved task. */
function paretoRows(pareto, cost) {
    const costs = new Map(rowsOf(cost).map((r) => [r.subject, n(r.cost_per_solved)]));
    const rows = rowsOf(pareto).map((r) => ({ ...r, quality: n(r.quality), costPerSolved: costs.get(r.subject) }));
    return frontier(rows.map((r) => ({ ...r, x: r.costPerSolved, y: r.quality })), 'x', 'y');
}
function paretoChart(rows) {
    const points = rows.filter((r) => r.quality != null && r.costPerSolved != null && r.costPerSolved >= 0);
    if (!points.length) return '<p class="rp-fine">No quality and cost per solved pairs yet.</p>';
    return kit.chart({
        type: 'scatter', title: 'Quality against cost per solved task', note: CHART_NOTE,
        x: { label: 'Cost per solved task (USD, lower is better)', fmt: (v) => usd(v) }, y: { label: 'Quality', fmt: (v) => `${Math.round(v)}%`, zero: false },
        points: points.map((r) => ({ label: r.subject, x: r.costPerSolved, y: r.quality * 100, best: r.frontier, mark: r.frontier || points.length <= 8, href: modelPath(r.subject) })),
        height: 260,
    });
}
/** A benchmark's verifier: score 0–100 against the median cost of a run. The frontier is the same reading. */
function scoreCostChart(entries) {
    const rows = frontier(entries.filter((r) => n(r.cost_usd) != null && n(r.score) != null).map((r) => ({ ...r, x: n(r.cost_usd), y: n(r.score) })), 'x', 'y');
    if (!rows.length) return '';
    return kit.chart({
        type: 'scatter', title: 'Score against cost per run', note: CHART_NOTE,
        x: { label: 'Median cost of a run (USD, lower is better)', fmt: (v) => usd(v) }, y: { label: 'Score (0–100)', fmt: (v) => `${Math.round(v)}`, zero: false },
        points: rows.map((r) => ({ label: r.model, x: r.cost, y: r.quality, best: r.frontier, mark: r.frontier || rows.length <= 8, href: modelPath(r.model) })),
        height: 260,
    });
}

const TABS = [{ key: 'elo', label: 'Ranking' }, { key: 'pareto', label: 'Quality and cost' }, { key: 'cost', label: 'Cost per solved' }];

// ── The AI Exchange (plan G-P9): Billing's settlements, summed by day, model and access ────────────────────────
// Money is integer nano-USD and stays exact: this formatter works in BigInt, never in floats, and the title carries
// the exact nano-USD the authority sent.
function usdNano(v) {
    if (v == null) return '\u2014';
    let n;
    try { n = BigInt(String(v)); } catch { return '\u2014'; }
    const neg = n < 0n;
    const abs = neg ? -n : n;
    const whole = abs / 1_000_000_000n;
    const frac = (abs % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
    const digits = frac.length < 2 ? `${frac}00`.slice(0, 2) : frac;
    const group = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${neg ? '-' : ''}$${group}.${digits}`;
}
const nanoCell = (v) => (v == null ? '\u2014' : `<span title="${esc(String(v))} nano-USD from Billing">${esc(usdNano(v))}</span>`);

function aiExchange({ chartNow = Date.now(), range = {}, rows = [], daily = [], totals = {}, rejected = {} } = {}) {
    const t = totals || {};
    const tokens = t.tokens || {};
    const tokenTotal = (n(tokens.input) || 0) + (n(tokens.cached_read) || 0) + (n(tokens.cache_write) || 0) + (n(tokens.output) || 0);
    const rejectedCount = Number(rejected && rejected.count) || 0;
    const tiles = `<div class="rp-tiles rp-tiles-sm">
${tile('Settlements', exact(t.requests))}
${tile('Sandbox', exact(t.sandbox_requests), 'not money')}
${tile('Tokens', esc(bigNum(tokenTotal)))}
${tile('Retail', esc(usdNano(t.retail_nano_usd)))}
${tile('Shortfall', esc(usdNano(t.shortfall_nano_usd)), 'owed, not collected')}
${tile('Supply', esc(usdNano(t.supply_nano_usd)))}
${tile('Margin', esc(usdNano(t.margin_nano_usd)), 'retail minus supply')}
${rejectedCount ? tile('Rejected', exact(rejectedCount), 'invalid payloads') : ''}
</div>`;
    const table = rows.length ? kit.table({
        caption: 'By day, model and provider access',
        columns: [
            { key: 'day', label: 'Day', primary: true },
            { key: 'model', label: 'Model' },
            { key: 'access', label: 'Access' },
            { key: 'requests', label: 'Requests', num: true, fmt: 'int' },
            { key: 'sandbox_requests', label: 'Sandbox', num: true, fmt: 'int' },
            { key: 'input', label: 'Input', num: true, fmt: 'int' },
            { key: 'cached_read', label: 'Cache read', num: true, fmt: 'int' },
            { key: 'cache_write', label: 'Cache write', num: true, fmt: 'int' },
            { key: 'output', label: 'Output', num: true, fmt: 'int' },
            { key: 'retail', label: 'Retail', num: true, html: true },
            { key: 'shortfall', label: 'Shortfall', num: true, html: true },
            { key: 'supply', label: 'Supply', num: true, html: true },
            { key: 'margin', label: 'Margin', num: true, html: true },
        ],
        rows: rows.map((r) => ({
            day: r.day, model: r.model, access: r.provider_access, requests: r.requests, sandbox_requests: r.sandbox_requests,
            input: r.tokens.input, cached_read: r.tokens.cached_read, cache_write: r.tokens.cache_write, output: r.tokens.output,
            retail: nanoCell(r.retail_nano_usd), shortfall: nanoCell(r.shortfall_nano_usd), supply: nanoCell(r.supply_nano_usd),
            margin: nanoCell(r.margin_nano_usd),
        })),
    }) : `<p class="rp-fine">No settlements in this range. The table fills as Billing posts settlements; with ${esc('REPORT_AI_EXCHANGE')} off, nothing is consumed.</p>`;
    const head = kit.head({ title: 'AI Exchange', sub: 'What Billing settled, by day, model and provider access', sticky: false });
    const body = head
        + `<p class="rp-lede">Aggregates only: no person, no project, no prompt. Report reads the authorities and never sets a rate, a price or a balance. Retail is what was collected, shortfall is what is owed but not collected, supply is what the route cost, and the margin is retail minus supply. Sandbox settlements are counted apart and are never money.</p>
<p class="rp-fine">${esc(range.from || '')} to ${esc(range.to || '')}${range.days ? ` \u00b7 ${esc(range.days)} days` : ''}. Money is exact integer nano-USD from Billing; the exact amount is in each cell's title.</p>
${tiles}
${daily.length > 1 ? `<section aria-labelledby="rp-ex-chart"><h2 id="rp-ex-chart">Settlements a day</h2>${bars(daily.map((d) => ({ day: d.day, n: d.requests })), 'Settlements a day', { h: 110, pace: { chartNow } })}</section>` : ''}
<section aria-labelledby="rp-ex-table"><h2 id="rp-ex-table">The daily table</h2>${table}</section>
<p class="rp-meta"><a href="/api/v1/ai/exchange">As JSON</a></p>`;
    return layout({ title: 'AI Exchange analytics', description: 'Billing settlements aggregated by day, model and provider access.', robots: 'noindex, nofollow', body, active: '/ai', path: '/ai/exchange' });
}

/** The monthly transparency report's inputs for staff (server/transparency-inputs.js): each source and its state. */
const INPUT_STATES = {
    counted: ['Counted', 'is-up'],
    known_zero: ['Known zero', 'is-up'],
    hidden: ['A few, hidden', 'is-flat'],
    partial: ['Part of the month', 'is-flat'],
    no_row: ['Not measured', 'is-down'],
    no_answer: ['No answer', 'is-down'],
    not_connected: ['Not connected', 'is-down'],
};
function transparencyInputs({ month = '', checked_at: checkedAt = null, inputs = [] } = {}) {
    const label = monthName(month);
    const prev = monthBefore(month);
    const ok = inputs.filter((i) => i.state === 'counted' || i.state === 'known_zero').length;
    const cards = inputs.map((i) => {
        const [word, tone] = INPUT_STATES[i.state] || INPUT_STATES.no_answer;
        return `<li data-input="${esc(i.key)}" data-state="${esc(i.state)}"><h2>${esc(i.label)} <span class="rp-pill ${tone}">${esc(word)}</span></h2>`
            + `<p class="rp-meta">From: ${esc(i.source)}</p><p>${esc(i.detail)}</p></li>`;
    }).join('');
    const when = checkedAt ? `<p class="rp-meta"><time datetime="${esc(checkedAt)}">Checked ${esc(dayTime(checkedAt))}</time></p>` : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker">Staff only \u00b7 not published</p><h1>Transparency inputs, ${esc(label)}</h1>`
        + `<p class="rp-lede">What each source of the monthly report says for this month. ${esc(ok)} of ${esc(inputs.length)} have a number or a known zero. A missing number is unknown, never zero.</p>${when}</header>`
        + `<ul class="rp-ti-list" aria-label="Inputs">${cards}</ul>`
        + '<p class="rp-meta"><strong>Owner approval:</strong> not given. Nothing on this page is public.</p>'
        + `<ul class="rp-chips">${prev ? `<li><a href="/staff/transparency?month=${esc(prev)}">The month before</a></li>` : ''}<li><a href="/transparency">Public report counts</a></li></ul>`;
    return layout({ title: 'Transparency inputs', description: 'Staff check of the monthly transparency report inputs.', robots: 'noindex, nofollow', body, active: '/', path: '/staff/transparency' });
}

/** The page a person sees when the staff gate refuses them: signed out asks for a sign-in, signed in says why. */
function staffOnly({ signedIn = false, what = 'the network\'s AI Exchange analytics', next = '/ai/exchange' } = {}) {
    const text = signedIn
        ? `Your OpenVibe.Network account does not hold staff.site.view. This page reads ${what}; ask an admin if you need it.`
        : 'This page is for OpenVibe.Network staff. Sign in with an account that holds staff.site.view.';
    const action = signedIn ? '' : `<p class="rp-meta"><a href="/auth/login?next=${esc(encodeURIComponent(next))}">Sign in</a></p>`;
    return layout({ title: 'Staff only', description: 'Staff only.', robots: 'noindex, nofollow', body: `<header class="rp-page-h"><p class="rp-kicker">OpenVibe.Report</p><h1>Staff only</h1><p class="rp-lede">${esc(text)}</p>${action}</header>` });
}

// ── A person's stats (the owner, 2026-11-09): private /me, public /u/<name> ─────────────────────────────
//
// Every number is a source's: Network's cross-site history (visits, not minutes), Report's analytics (streams and
// hours), Report's AI meter, Billing's settled Vibes and the person's session reports. A section a source did not
// answer for is absent, never a zero. The charts are server-drawn SVG with the numbers in their aria-label, and the
// tables are the same numbers as text.
const STAT_SECTIONS = [
    ['sites', 'Sites you used', 'The OpenVibe sites you opened, from Network’s history. A page opened again within ten minutes is one visit.'],
    ['activity', 'Your activity', 'The days you were around, week by week, and the streak that ends today.'],
    ['made', 'Things you made', 'What Report can count so far: your streams and hours, and the agent sessions you ran.'],
    ['ai', 'Your AI', 'Your own calls on the AI meter: what they cost and how many there were.'],
    ['money', 'Vibes', 'What Billing says reached you. Report stores no money and derives no amount.'],
];
const STAT_LABEL = Object.fromEntries(STAT_SECTIONS.map(([k, label]) => [k, label]));
// The public page speaks about the person, never to the reader: the same sections, in the third person.
const STAT_PUBLIC_NOTE = {
    sites: 'The OpenVibe sites they opened, from Network’s history. A page opened again within ten minutes is one visit.',
    activity: 'The days they were around, week by week, and the streak that ends today.',
    made: 'What Report can count so far: their streams and hours, and the agent sessions they ran.',
    ai: 'Their own calls on the AI meter: what they cost and how many there were.',
    money: 'What Billing says reached them. Report stores no money and derives no amount.',
};

function statSites(sites) {
    if (!sites || !Array.isArray(sites.month) || !sites.month.length) {
        return kit.empty({ icon: 'compass', title: 'No places yet', text: 'When you use OpenVibe signed in, the sites you open show up here. Nothing is recorded for signed-out visits.' });
    }
    const week = new Map((Array.isArray(sites.week) ? sites.week : []).map((s) => [s.service, s.visits]));
    const top = Math.max(1, ...sites.month.map((s) => Number(s.visits) || 0));
    // Designed 11-09: a bar per site reads at a glance (it was a table of two numbers per site).
    const rows = sites.month.map((s, i) => {
        const n = Number(s.visits) || 0, w = week.get(s.service) || 0;
        return `<li style="--p:${Math.max(3, Math.round(n / top * 100))}%;--i:${i}"><a href="${esc(s.url)}">${esc(s.label)}</a>`
            + `<span class="rp-sbar" aria-hidden="true"><i></i></span><b>${fmt(n)}</b><small>${w ? `${fmt(w)} this week` : 'none this week'}</small></li>`;
    }).join('');
    return `<ol class="rp-sites" aria-label="Visits by site in this window, with this week's">${rows}</ol>
<p class="rp-fine">Counted from Network’s cross-site history: a visit is a page, not a length of time. Times are UTC.</p>`;
}

/** Twelve weeks as a grid of days (a column a week, Monday on top), shaded by visits; the numbers stay in a table. */
function heatmap(weeks) {
    const all = weeks.flatMap((w) => (w.days || []).map((n) => Number(n) || 0));
    const max = Math.max(1, ...all);
    const level = (n) => (n <= 0 ? 0 : Math.min(4, Math.ceil(n / max * 4)));
    const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const cols = weeks.map((w) => `<span class="rp-heat-col">${DAYS.map((d, j) => {
        const n = Number((w.days || [])[j]) || 0;
        return `<i class="l${level(n)}" title="${esc(`${d}, week of ${day(w.week_start)}: ${n} ${n === 1 ? 'visit' : 'visits'}`)}"></i>`;
    }).join('')}</span>`).join('');
    return `<div class="rp-heat" role="img" aria-label="${esc(`Visits a day for ${weeks.length} weeks; the table below has every number`)}">
<span class="rp-heat-days" aria-hidden="true"><i>Mon</i><i></i><i>Wed</i><i></i><i>Fri</i><i></i><i>Sun</i></span><span class="rp-heat-grid">${cols}</span></div>
<p class="rp-heat-key" aria-hidden="true"><span>${esc(day(weeks[0].week_start))}</span><span class="rp-heat-scale">Fewer <i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i> More</span><span>${esc(day(weeks[weeks.length - 1].week_start))}</span></p>`;
}

function statActivity(activity) {
    if (!activity || !Array.isArray(activity.weeks) || !activity.weeks.length) return '';
    if (!activity.active_days && !activity.streak_days) {
        return kit.empty({ icon: 'calendar', title: 'No activity yet', text: 'Your days fill in as you use OpenVibe signed in. Nothing is recorded for signed-out visits.' });
    }
    const weeks = activity.weeks.map((w) => ({ week_start: w.week_start, week: day(w.week_start), total: (w.days || []).reduce((a, b) => a + (Number(b) || 0), 0), days: w.days || [] }));
    const chart = bars(weeks.map((w) => ({ day: w.week_start, n: w.total })), 'Visits a week', { h: 90 });
    const rows = activity.weeks.map((w, i) => ({
        week: day(w.week_start),
        mon: (w.days && w.days[0]) || 0, tue: (w.days && w.days[1]) || 0, wed: (w.days && w.days[2]) || 0, thu: (w.days && w.days[3]) || 0,
        fri: (w.days && w.days[4]) || 0, sat: (w.days && w.days[5]) || 0, sun: (w.days && w.days[6]) || 0,
    }));
    return `<div class="rp-tiles rp-tiles-sm">${tile('Active days', exact(activity.active_days))}${tile('Streak', exact(activity.streak_days), Number(activity.streak_days) === 1 ? 'day in a row' : 'days in a row')}</div>
${heatmap(activity.weeks)}
${chart}
<details class="rp-fold"><summary>Every day as numbers <span>${activity.weeks.length} weeks</span></summary>
${kit.table({
        caption: 'Visits by day, last twelve weeks (UTC)',
        stack: false,
        columns: [
            { key: 'week', label: 'Week of', primary: true },
            { key: 'mon', label: 'Mon', num: true }, { key: 'tue', label: 'Tue', num: true }, { key: 'wed', label: 'Wed', num: true },
            { key: 'thu', label: 'Thu', num: true }, { key: 'fri', label: 'Fri', num: true }, { key: 'sat', label: 'Sat', num: true }, { key: 'sun', label: 'Sun', num: true },
        ],
        rows,
    })}</details>`;
}

function statMade(made, { publicView = false } = {}) {
    const items = made && Array.isArray(made.items) ? made.items : [];
    if (!items.length) return kit.empty({ icon: 'sparkles', title: 'Nothing counted yet', text: 'Streams, hours and your agent reports appear here when Report has them for this window.' });
    return `<div class="rp-tiles rp-tiles-sm">${items.map((it) => tile(it.label, `${fmt(it.count)}<small> ${esc(it.unit || '')}</small>`, (it.href && (!publicView || it.key === 'streams') ? `<a href="${esc(it.href)}">See them</a>` : ''))).join('')}</div>`;
}

function statAi(ai, { publicView = false, chartNow, window = null } = {}) {
    if (!ai || !(Number(ai.calls) > 0)) return '';
    const daily = (ai.daily || []).map((d) => ({ day: d.day, n: d.calls }));
    // The meter's evidence (plan 107), the same rule as /you: calls without a price are never a verified $0 and calls
    // without a count never zero tokens. A snapshot taken before it kept its evidence is not known: like a roll-up of
    // that time, its calls count as unpriced, and as uncounted only when it has no tokens at all.
    const calls = n(ai.calls) || 0;
    const ev = ai.evidence && typeof ai.evidence === 'object' ? ai.evidence : null;
    const unpriced = ev ? aiMissing(ev, 'unpriced_calls') : calls;
    const untokened = ev ? aiMissing(ev, 'untokened_calls') : (n(ai.tokens) > 0 ? 0 : calls);
    const cost = unpriced >= calls ? 'No price' : unpriced ? `${usd(ai.cost_usd)} + ${unpriced} unpriced` : usd(ai.cost_usd);
    const tokens = untokened >= calls ? 'Not counted' : untokened ? `${fmt(ai.tokens)} + ${untokened} not counted` : fmt(ai.tokens);
    // The links answer the document's own days, not the meter's default 30.
    const q = window && AI_DAY.test(String(window.from || '')) && AI_DAY.test(String(window.to || '')) ? `from=${window.from}&amp;to=${window.to}` : '';
    const youDays = window && [7, 30, 90].includes(Number(window.days)) ? `?days=${Number(window.days)}` : '';
    return `<div class="rp-tiles rp-tiles-sm">${tile('Calls', exact(ai.calls))}${tile('Tokens', esc(tokens))}${tile('Cost', esc(cost))}</div>
${daily.length > 1 ? bars(daily, 'AI calls a day', { h: 100, pace: { chartNow } }) : ''}
${publicView ? '' : `<p class="rp-meta"><a href="/you${youDays}#rp-you-ai">The whole AI meter</a> · <a href="/api/v1/me/ai/usage${q ? `?${q}` : ''}">As JSON</a></p>`}`;
}

function statMoney(money) {
    if (!money || !(Number(money.transactions) > 0)) return '';
    return `<div class="rp-tiles rp-tiles-sm">${tile('Vibes earned', exact(money.settled_bits))}${tile('Payments', exact(money.transactions))}</div>
<p class="rp-fine">These are Billing’s settled amounts. Report never computes a price, a fee or a balance: <a href="https://billing.openvibe.network/">every receipt is on Billing</a>.</p>`;
}

/** One publish row: a checkbox and its hidden false, so an unchecked box is an explicit "no". */
function publishRow(key, checked, note) {
    return `<li class="rp-publish-row"><label><input type="hidden" name="${esc(key)}" value="false"><input class="rp-switch" type="checkbox" role="switch" name="${esc(key)}" value="true"${checked ? ' checked' : ''}> <b>${esc(STAT_LABEL[key] || key)}</b></label> <span class="rp-fine">· ${esc(note)}</span></li>`;
}

function publishPanel({ doc, username, paymentsOpen = false }) {
    const p = doc.published || {};
    const any = Object.entries(p).some(([key, value]) => value && (paymentsOpen || key !== 'money'));
    const publicUrl = `${BASE}/u/${encodeURIComponent(username)}`;
    return `<section class="rp-share" id="rp-share" aria-labelledby="rp-pub-h"><h2 id="rp-pub-h">Share your stats</h2>
<p class="rp-lede">Private by default: only you see this page. Turn a section on to publish it at <a href="/u/${encodeURIComponent(username)}">/u/${esc(username)}</a>. Each section is a separate choice; a published section shows the numbers in this snapshot.</p>
<form class="rp-publish" method="post" action="/api/v1/me/stats/published">
<fieldset><legend class="rp-sr">Public sections</legend><ul>${STAT_SECTIONS.filter(([key]) => paymentsOpen || key !== 'money').map(([key]) => publishRow(key, p[key], p[key] ? 'Public now' : 'Only you')).join('')}</ul>
${kit.button({ label: 'Save public sections', icon: 'check' })}
</fieldset></form>
${any ? `<div class="rp-share-card"><p class="rp-kicker">Share card</p><h3><span${nameAttr({ subject: doc.person.subject, username })}>${esc(doc.person.display_name || username)}</span>’s OpenVibe stats</h3><p class="rp-fine">Anyone with this link sees only the sections you made public.</p><p><a href="/u/${encodeURIComponent(username)}">${esc(publicUrl)}</a></p></div>` : `<p class="rp-fine">Nothing is public yet. Your public link will be <code>/u/${esc(username)}</code>.</p>`}
</section>`;
}

function me({ chartNow = Date.now(), user, doc, days = 30, paymentsOpen = false } = {}) {
    const name = String((user && (user.display_name || user.username)) || doc.person.display_name || 'you');
    const username = String(doc.person.username || (user && user.username) || '');
    const s = doc.sections || {};
    const tabs = [7, 30, 90].map((d) => `<a href="/me?days=${d}"${Number(days) === d ? ' aria-current="page"' : ''}>${d} days</a>`).join('');
    const body = `<header class="rp-page-h">${imgFallback.mark({ name, src: (user && user.avatar_url) || doc.person.avatar_url || '', size: 64 })}<div><p class="rp-kicker">Your stats</p><h1${nameAttr({ subject: user && (user.subject || user.subject_id), username: user && user.username })}>${esc(name)}</h1>
<p class="rp-lede">Everything OpenVibe counts for you, in one place. Private by default; you choose what is public.</p><nav class="rp-tabs" aria-label="Time range">${tabs}</nav></div></header>
${doc.note ? kit.notice({ kind: 'info', text: doc.note }) : ''}
${(() => { const n = Object.entries(doc.published || {}).filter(([key, value]) => value && (paymentsOpen || key !== 'money')).length; return `<p class="rp-privacy${n ? ' is-public' : ''}"><span>${n ? `${n} ${n === 1 ? 'section is' : 'sections are'} public` : 'Private: only you see this page'}</span> <a href="#rp-share">${n ? 'Change' : 'Share some of it'}</a></p>`; })()}
${s.sites ? kit.section({ title: 'Sites you used', count: (s.sites.month || []).length, note: STAT_SECTIONS[0][2], body: statSites(s.sites), id: 'rp-me-sites' }) : ''}
${s.activity ? kit.section({ title: 'Your activity', note: STAT_SECTIONS[1][2], body: statActivity(s.activity), id: 'rp-me-activity' }) : ''}
${s.made ? kit.section({ title: 'Things you made', note: STAT_SECTIONS[2][2], body: statMade(s.made), id: 'rp-me-made' }) : ''}
${s.ai ? kit.section({ title: 'Your AI', note: STAT_SECTIONS[3][2], body: statAi(s.ai, { chartNow, window: doc.window }), id: 'rp-me-ai' }) : ''}
${paymentsOpen && s.money ? kit.section({ title: 'Vibes', note: STAT_SECTIONS[4][2], body: statMoney(s.money), id: 'rp-me-money' }) : ''}
${publishPanel({ doc, username, paymentsOpen })}
<p class="rp-fine">Counted ${whenTag(doc.generated_at)}. <a href="/you">Your streams, AI and The Rundown</a> · <a href="/api/v1/me/stats?days=${esc(days)}">Your numbers as JSON</a>.</p>`;
    return layout({ title: 'Your stats', description: 'Your own numbers across OpenVibe: the sites you used, your activity, what you made and your AI.', body, active: '/me', robots: 'noindex, nofollow' });
}

function meSignedOut() {
    const body = `<header class="rp-page-h"><p class="rp-kicker">Your stats</p><h1>Your OpenVibe, in numbers</h1>
<p class="rp-lede">The sites you use, the days you were around, what you made and your AI. Private by default: you choose which sections, if any, are public.</p>
<p>${kit.button({ href: `/auth/login?next=${encodeURIComponent('/me')}`, label: 'Sign in to see yours', icon: 'forward' })}</p>
<p class="rp-fine">A public stats page looks like <a href="/stats">the rest of Report</a>: server-rendered numbers, no account needed to read what someone chose to publish.</p></header>`;
    return layout({ title: 'Your stats', description: 'Sign in to see your own numbers across OpenVibe.', body, active: '/me', robots: 'noindex, nofollow' });
}

function meError({ user } = {}) {
    const name = String((user && (user.display_name || user.username)) || 'there');
    return layout({ title: 'Your stats', robots: 'noindex, nofollow', body: `<header class="rp-page-h"><p class="rp-kicker">Your stats</p><h1><span${nameAttr({ subject: user && (user.subject || user.subject_id), username: user && user.username })}>${esc(name)}</span>, your numbers did not load</h1><p class="rp-lede">One of the sources did not answer. Nothing is shown as a zero. Try again in a moment; <a href="/you">your streams, AI and Rundown</a> are still here.</p></header>` });
}

function publicStats({ chartNow = Date.now(), doc, viewsHtml = '', paymentsOpen = false } = {}) {
    const person = doc.person || {};
    const username = String(person.username || '');
    const name = String(person.display_name || username);
    const s = doc.sections || {};
    const any = Object.entries(doc.published || {}).some(([key, value]) => value && (paymentsOpen || key !== 'money'));
    const body = `<header class="rp-page-h">${imgFallback.mark({ name, src: person.avatar_url || '', size: 64 })}<div><p class="rp-kicker">Public stats</p><h1><span${nameAttr({ subject: person.subject, username })}>${esc(name)}</span>’s OpenVibe</h1>
<p class="rp-lede">The numbers <span${nameAttr({ subject: person.subject, username })}>${esc(name)}</span> chose to publish. Private by default: nothing else is here.</p></div></header>
${viewsHtml}
${s.sites ? kit.section({ title: 'Sites used', count: (s.sites.month || []).length, note: STAT_PUBLIC_NOTE.sites, body: statSites(s.sites), id: 'rp-u-sites' }) : ''}
${s.activity ? kit.section({ title: 'Activity', note: STAT_PUBLIC_NOTE.activity, body: statActivity(s.activity), id: 'rp-u-activity' }) : ''}
${s.made ? kit.section({ title: 'Things made', note: STAT_PUBLIC_NOTE.made, body: statMade(s.made, { publicView: true }), id: 'rp-u-made' }) : ''}
${s.ai ? kit.section({ title: 'AI', note: STAT_PUBLIC_NOTE.ai, body: statAi(s.ai, { publicView: true, chartNow }), id: 'rp-u-ai' }) : ''}
${paymentsOpen && s.money ? kit.section({ title: 'Vibes', note: STAT_PUBLIC_NOTE.money, body: statMoney(s.money), id: 'rp-u-money' }) : ''}
<p class="rp-fine">${doc.generated_at ? `Published ${whenTag(doc.generated_at)} · ` : ''}${any ? 'only the sections above' : (viewsHtml ? 'only what is shown above' : 'no sections')} · <a href="/stats">the network’s open numbers</a>.</p>`;
    return layout({
        title: `${name}: OpenVibe stats`,
        description: `${name}’s OpenVibe numbers: the sites they used, their activity and what they made. Only the sections they made public.`,
        path: `/u/${encodeURIComponent(username)}`,
        robots: 'index, follow',
        jsonLd: [{
            '@context': 'https://schema.org',
            '@type': 'Person',
            name,
            alternateName: username,
            url: canon(`/u/${encodeURIComponent(username)}`),
            ...(person.avatar_url ? { image: person.avatar_url } : {}),
            description: `${name}’s public OpenVibe stats, published by them on OpenVibe.Report.`,
        }],
        og: { type: 'profile', title: `${name}: OpenVibe stats`, description: `${name}’s public OpenVibe numbers. Private by default.`, url: canon(`/u/${encodeURIComponent(username)}`), image: person.avatar_url || undefined },
        body,
        active: '/me',
    });
}

function publicStatsPrivate({ doc } = {}) {
    const person = (doc && doc.person) || {};
    const name = String(person.display_name || person.username || 'This person');
    return layout({
        title: `${name}: private stats`,
        robots: 'noindex, nofollow',
        body: `<header class="rp-page-h"><p class="rp-kicker">Private</p><h1><span${nameAttr({ subject: person.subject, username: person.username })}>${esc(name)}</span> keeps their numbers private</h1><p class="rp-lede">Nothing has been published from this page. On OpenVibe.Report, a person’s stats are private until they turn a section on.</p><p class="rp-fine"><a href="/stats">The network’s open numbers</a> · <a href="/">OpenVibe.Report</a></p></header>`,
        active: '/me',
    });
}

function notFound({ elsewhere = null } = {}) {
    const there = elsewhere && elsewhere.href ? `<p class="rp-act"><a class="rp-btn is-quiet" href="${esc(elsewhere.href)}">${esc(elsewhere.text)}</a></p>` : '';
    return layout({ title: 'Not found', robots: 'noindex, follow', body: `<header class="rp-page-h"><h1>Nothing here</h1><p class="rp-lede">That page does not exist, or its source has nothing for it. <a href="/">Back to Report</a>.</p>${there}</header>` });
}

module.exports = { tile, exact, fmt, dayTime, whenTag, spark, home, stats, statsSite, statsLive, statsCounting, datasets, state, searches, rundown, sessionReport, sharingChip, topic, episode, speaker, recap, channel, you, youSignedOut, me, meSignedOut, meError, publicStats, publicStatsPrivate, transparency, transparencyInputs, developers, aiExchange, staffOnly, usdNano, paretoRows, paretoChart, notFound, layout, canon, setRelease, configure };
