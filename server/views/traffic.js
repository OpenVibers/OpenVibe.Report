'use strict';
/**
 * Traffic pages (plan AD.40; the owner 2026-11-28: "so we know whats up with which bots … separate bot traffic. have a
 * full analytics suite"): openvibe.report/traffic (the network), /traffic/sites/:host (one site, its files for
 * machines and who read them), /traffic/bots/:agent (one bot). Counted on the server from every request, so the bots
 * that never run a page's script are here; never an address, never a person.
 */
const chartPace = require('./chart-pace');
const kit = require('openvibe-shared/kit');
const { layout, tile, exact, fmt, dayTime, whenTag, spark } = require('./index');
const { WHO, WHO_LINE } = require('../traffic/agents');
const { KIND } = require('../traffic/paths');

const esc = kit.esc;
const ORDER = ['person', 'search', 'ai_crawler', 'ai_assistant', 'preview', 'seo', 'monitor', 'script', 'bot', 'own'];
const RANGES = [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']];
const share = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '—');
const botHref = (agent) => `/traffic/bots/${encodeURIComponent(agent)}`;
const siteHref = (host) => `/traffic/sites/${encodeURIComponent(host)}`;
const glyph = (name) => `<i data-ov-icon="${esc(name)}" aria-hidden="true"></i>`;
const shortDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function tabs(base, days) {
    return `<nav class="rp-tabs" aria-label="Time range">${RANGES.map(([d, l]) => `<a href="${esc(base)}${d === 7 ? '' : `?days=${d}`}"${Number(days) === d ? ' aria-current="page"' : ''}>${esc(l)}</a>`).join('')}</nav>`;
}

/** People and each kind of bot a day, stacked; a legend with each total. */
function stacked(daily, totals, { period = 'day', chartNow } = {}) {
    const cols = (daily || []).map((d) => ({ day: d.day, label: d.label || shortDay(d.day), parts: ORDER.map((w) => [w, Number(d[w]) || 0]),
        sum: ORDER.reduce((a, w) => a + (Number(d[w]) || 0), 0), b: chartPace.bucket(d.day, { period, chartNow }) }));
    const max = Math.max(1, ...cols.filter((c) => chartPace.visible(c.b)).map((c) => chartPace.plotted(c.sum, c.b)));
    const H = 150;
    const w = 100 / Math.max(1, cols.length);
    const rects = cols.map((c, i) => {
        if (!chartPace.visible(c.b)) return '';
        let y = H;
        const pace = c.b.state === 'pace';
        const stackedParts = c.parts.filter(([, v]) => v > 0);
        const labelFor = (v, who = '') => `${c.label}: ${who ? `${who} ` : ''}${exact(v)}${pace ? ` so far; on pace for ${exact(chartPace.estimate(v, c.b))}` : ''}`;
        const x = (i * w + w * 0.15).toFixed(2), bw = (w * 0.7).toFixed(2);
        const dashed = pace ? ' rp-chart-pace' : '';
        const attrs = pace ? ' stroke-dasharray="4 3" vector-effect="non-scaling-stroke"' : '';
        return `<g data-period="${esc(c.day)}"><title>${esc(labelFor(c.sum))}</title>${stackedParts.map(([who, v]) => {
            const h = Math.max(0.8, (chartPace.plotted(v, c.b) / max) * (H - 10));
            y -= h;
            return `<rect class="tf-w-${who}${dashed}"${attrs} x="${x}" y="${y.toFixed(1)}" width="${bw}" height="${h.toFixed(1)}"><title>${esc(labelFor(v, WHO[who]))}</title></rect>`;
        }).join('')}${pace && !stackedParts.length ? `<rect class="rp-chart-pace" ${attrs} x="${x}" y="${H - 2}" width="${bw}" height="1.5"/>` : ''}</g>`;
    }).join('');
    const label = cols.filter((c) => chartPace.visible(c.b)).map((c) => `${c.label} ${exact(c.sum)}${c.b.state === 'pace' ? ` so far, on pace for ${exact(chartPace.estimate(c.sum, c.b))}` : ''}`).join(', ');
    const paceNote = chartPace.todayNote(cols.map((c) => c.b), period);
    const legend = ORDER.filter((who) => who !== 'own' || (totals.by_who || {})[who]).map((who) => `<li title="${esc(WHO_LINE[who])}"><span class="tf-sw tf-w-${who}"></span>${esc(WHO[who])}<b>${fmt((totals.by_who || {})[who] || 0)}</b></li>`).join('');
    const scale = `<span class="tf-scale" aria-hidden="true">${exact(max)} chart scale per ${period}</span>`;
    const soFar = (c) => c.b.state === 'pace' || c.b.state === 'waiting' ? ' <small>so far</small>' : '';
    const days = cols.length > 1 && cols.length <= 14
        ? `<ol class="tf-days" style="--n:${cols.length}">${cols.map((c) => `<li><span>${esc(c.label)}${soFar(c)}</span><b>${fmt(c.sum)}</b></li>`).join('')}</ol>`
        : (cols.length > 1 ? `<figcaption><span>${esc(cols[0].label)}</span><span>${esc(cols.at(-1).label)}${soFar(cols.at(-1))}</span></figcaption>` : '');
    return `<figure class="tf-chart">${scale}<svg viewBox="0 0 100 ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(`Requests per UTC ${period}: ${label}${paceNote ? `. ${paceNote}` : ''}`)}">${rects}</svg>`
        + days + `${paceNote ? `<p class="rp-pace-note">${esc(paceNote)}</p>` : ''}</figure><ul class="tf-legend">${legend}</ul>`;
}

/**
 * Live (12-13, the owner: "add live data and better graphs"): the last hour a minute at a time, people and bots as two
 * areas, drawn here and redrawn every 15 s from /api/v1/traffic/live by the script below (no library).
 */
function liveChart(minutes) {
    const list = Array.isArray(minutes) && minutes.length ? minutes : Array.from({ length: 60 }, () => ({ people: 0, bots: 0, ai: 0 }));
    const W = 600, H = 120;
    const max = Math.max(4, ...list.map((m) => m.people + m.bots));
    const x = (i) => (i / Math.max(1, list.length - 1)) * W;
    const area = (vals) => `M0 ${H} ${vals.map((v, i) => `L${x(i).toFixed(1)} ${(H - (v / max) * (H - 8)).toFixed(1)}`).join(' ')} L${W} ${H} Z`;
    const all = list.map((m) => m.people + m.bots), people = list.map((m) => m.people);
    return `<svg class="tf-live-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Requests a minute in the last hour, people and bots"><path class="tf-live-bots" d="${area(all)}"/><path class="tf-live-people" d="${area(people)}"/></svg>`;
}
function live(pulse) {
    const done = (pulse || []).slice(-6, -1);
    const per = (k) => Math.round(done.reduce((a, m) => a + (m[k] || 0), 0) / Math.max(1, done.length));
    return `<section class="tf-live" aria-labelledby="tf-live-h" data-tf-live>
<h2 id="tf-live-h"><span class="tf-live-dot" aria-hidden="true"></span>Live, the last hour</h2>
<div class="tf-live-now">
<p><b data-k="people">${fmt(per('people'))}</b><span>people's requests a minute</span></p>
<p><b data-k="bots">${fmt(per('bots'))}</b><span>bots' requests a minute</span></p>
<p><b data-k="ai">${fmt(per('ai'))}</b><span>of them AI</span></p>
</div>
<figure class="tf-live-chart" data-tf-live-chart>${liveChart(pulse)}<figcaption><span>an hour ago</span><span class="tf-legend-mini"><i class="tf-sw tf-live-people-sw"></i>people <i class="tf-sw tf-live-bots-sw"></i>bots</span><span>now</span></figcaption></figure>
</section>
<script>(function(){var s=document.querySelector('[data-tf-live]');if(!s||!window.fetch)return;var f=function(n){return Number(n||0).toLocaleString('en-US')};
function draw(m){var W=600,H=120,max=4;m.forEach(function(x){max=Math.max(max,x.people+x.bots)});var X=function(i){return(i/Math.max(1,m.length-1)*W).toFixed(1)};
var a=function(v){return'M0 '+H+' '+v.map(function(y,i){return'L'+X(i)+' '+(H-(y/max)*(H-8)).toFixed(1)}).join(' ')+' L'+W+' '+H+' Z'};
var svg=s.querySelector('.tf-live-svg');if(!svg)return;svg.querySelector('.tf-live-bots').setAttribute('d',a(m.map(function(x){return x.people+x.bots})));svg.querySelector('.tf-live-people').setAttribute('d',a(m.map(function(x){return x.people})))}
function tick(){if(document.hidden)return;fetch('/api/v1/traffic/live',{headers:{accept:'application/json'}}).then(function(r){return r.ok?r.json():null}).then(function(d){if(!d)return;
['people','bots','ai'].forEach(function(k){var b=s.querySelector('[data-k="'+k+'"]');if(b&&b.textContent!==f(d.a_minute[k])){b.textContent=f(d.a_minute[k]);b.classList.remove('is-new');void b.offsetWidth;b.classList.add('is-new')}});draw(d.minutes||[])}).catch(function(){})}
setInterval(tick,15000);document.addEventListener('visibilitychange',tick)})();</script>`;
}

function tilesOf(t, extra = '') {
    return `<section class="rp-tiles" aria-label="In this window">
${tile('Requests', fmt(t.total))}
${tile('Requests from people', fmt(t.people), `${share(t.people, t.total)} · pages, files and calls a browser asked for`)}
${tile('Requests from bots and programs', fmt(t.bots), share(t.bots, t.total))}
${tile('AI', fmt(t.ai), 'crawlers and assistants')}
${t.own ? tile("OpenVibe's own services", fmt(t.own), `${share(t.own, t.total)} · our sites asking each other (sign-in checks, link cards, health checks), not visitors`) : ''}
${extra}</section>`;
}

/** Rows in their container (a list or a table), folded after n: the rest open in a second container under "Show all".
 *  11-29: the <details> sat inside role=list / role=table, which may hold only items / rows (the release check's axe:
 *  aria-required-children, critical). The second table repeats the header so its columns still have names. */
function folded(open, head, rows, n = 12, total = rows.length) {
    if (rows.length <= n) return `${open}${head}${rows.join('')}</div>`;
    const more = rows.length < total ? `Show top ${rows.length} of ${total}` : `Show all ${rows.length}`;
    return `<div class="tf-fold">${open}${head}${rows.slice(0, n).join('')}</div><details class="tf-more"><summary>${more}</summary>${open}${head}${rows.slice(n).join('')}</div></details></div>`;
}

const REGION = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; } })();
const countryName = (cc) => (cc === 'T1' ? 'Tor' : (REGION && REGION.of(cc)) || cc);

/** A list with a bar per row (the largest is full width), folded after 10. */
function barList(items, label, value, extra = () => '') {
    if (!items.length) return '';
    const max = Math.max(1, ...items.map(value));
    const total = items.reduce((a, x) => a + value(x), 0);
    return folded('<div class="tf-bars" role="list">', '', items.map((x) => `<div class="tf-brow" role="listitem"><span class="tf-bar" style="--w:${((value(x) / max) * 100).toFixed(1)}%"></span><span class="tf-bl">${label(x)}</span><span class="tf-bv">${exact(value(x))} <span class="tf-muted">${share(value(x), total)}</span>${extra(x)}</span></div>`), 10);
}
function arrivals(d) {
    const sources = (d.sources || []).filter((x) => x.requests > 0);
    const countries = (d.countries || []).filter((x) => x.people + x.bots > 0);
    const where = sources.length ? `<section aria-labelledby="tf-src-h"><h2 id="tf-src-h">${glyph('link')}Where people come from</h2><p class="rp-fine">People opening a page, by the site that sent them; "Direct" had none (a typed address, an app, a bookmark). Only the site is kept, never its page.</p>${barList(sources, (x) => esc(x.source), (x) => x.requests)}</section>` : '';
    const from = countries.length ? `<section aria-labelledby="tf-cc-h"><h2 id="tf-cc-h">${glyph('globe')}Countries</h2><p class="rp-fine">People's requests by country, with the bots from there beside them.</p>${barList(countries.filter((x) => x.people > 0), (x) => esc(countryName(x.country)), (x) => x.people, (x) => (x.bots ? ` <span class="tf-muted">· ${fmt(x.bots)} bots</span>` : ''))}</section>` : '';
    return where + from + usedWith(d);
}

/** What people open the pages with (v3, 12-11): browsers with their versions, systems, devices, apps' built-in browsers. */
function usedWith(d) {
    const c = d.clients;
    if (!c || !c.total) return '';
    const pct = (x) => (x.share == null ? '' : `<span class="tf-bs">${share(x.requests, c.total)}</span>`);
    const list = (items, title, icon, fine, extra = () => '') => (items.length
        ? `<div class="tf-use"><h3>${glyph(icon)}${esc(title)}</h3>${fine ? `<p class="rp-fine">${esc(fine)}</p>` : ''}${barList(items, (x) => `${esc(x.label)}${extra(x)}`, (x) => x.requests, pct)}</div>` : '');
    const versions = (b) => (b.versions && b.versions.length ? ` <span class="rp-fine">${b.versions.slice(0, 3).map((v) => esc(v.version)).join(', ')}</span>` : '');
    return `<section aria-labelledby="tf-use-h"><h2 id="tf-use-h">${glyph('device')}What people use</h2><p class="rp-fine">People's page views by browser, system and device (${exact(c.total)} in this window), read from each request's browser name; no address, no person.</p>
<div class="tf-use-grid">${list(c.browsers, 'Browsers', 'globe', '', versions)}${list(c.systems, 'Systems', 'settings')}${list(c.devices, 'Devices', 'device')}${list(c.apps, 'Inside apps', 'link', "Pages opened in an app's own browser.")}</div></section>`;
}

const whoChip = (who) => `<span class="tf-who tf-c-${esc(who)}">${esc(WHO[who] || who)}</span>`;
// Both sides of the check, and what a dash meant said in words (UI note #519, 12-11: Googlebot showed only "2,035 not
// really" beside 19,113 checked, and GPTBot only a dash).
function checked(b) {
    const parts = [];
    if (b.verified_yes) parts.push(`<span class="tf-flag is-ok" title="Requests from ${esc(b.agent)}'s own machines">${exact(b.verified_yes)} checked</span>`);
    if (b.verified_no) parts.push(`<span class="tf-flag is-bad" title="Requests that say they are ${esc(b.agent)} but come from elsewhere">${exact(b.verified_no)} not really</span>`);
    if (parts.length) return parts.join(' ');
    return `<span class="tf-muted" title="${esc(b.agent || 'This bot')} publishes no way to check its addresses, so its name is taken as given">Can't be checked</span>`;
}
const problems = (r) => {
    const bad = (r.missing || 0) + (r.refused || 0) + (r.errors || 0);
    return bad ? `<span class="tf-muted">${share(bad, r.requests)} not answered</span>` : '';
};

function botsTable(bots, { sites = true } = {}) {
    if (!bots.length) return '<p class="rp-fine">No bots in this window.</p>';
    return folded('<div class="rp-table" role="table" aria-label="Bots">', `<div class="rp-tr rp-th" role="row"><span role="columnheader">Bot</span><span role="columnheader">Requests</span><span role="columnheader">${sites ? 'Sites' : 'Answered'}</span><span role="columnheader">Files for machines</span><span role="columnheader">Who it is</span></div>`,
        bots.map((b) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><a href="${esc(botHref(b.agent))}">${esc(b.agent || 'Unnamed')}</a><small>${whoChip(b.who)}</small></span>`
            + `<span role="cell" data-l="Requests">${exact(b.requests)} ${problems(b)}</span>`
            + `<span role="cell" data-l="${sites ? 'Sites' : 'Answered'}">${sites ? exact(b.sites) : share(b.ok, b.requests)}</span>`
            + `<span role="cell" data-l="Files for machines">${b.files != null ? exact(b.files) : '—'}</span>`
            + `<span role="cell" data-l="Who it is">${checked(b)}</span></div>`));
}

/** The last ten minutes (server/traffic/now.js): the busiest bots on each site, a heavy one marked. */
function rightNow(now) {
    const list = Array.isArray(now) ? now : [];
    const intro = '<p class="rp-fine">The busiest bots on each site in the last ten minutes, in requests a minute. Every bot is welcome. If one keeps up more than 600 requests a minute for ten minutes, we get an alert and check it is not slowing a site down for people.</p>';
    if (!list.length) return `${intro}<p class="rp-fine">No bot has asked for anything in the last ten minutes.</p>`;
    const rows = list.map((b) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><a href="${esc(botHref(b.agent))}">${esc(b.agent || 'Unnamed')}</a><small>${whoChip(b.who)}</small></span>`
        + `<span role="cell" data-l="Site"><a href="${esc(siteHref(b.host))}">${esc(b.host)}</a></span>`
        + `<span role="cell" data-l="A minute">${fmt(b.rpm)}${b.heavy ? ' <span class="tf-flag is-bad">Heavy</span>' : ''}</span>`
        + `<span role="cell" data-l="Not answered">${problems(b) || '<span class="tf-muted">—</span>'}</span></div>`);
    return `${intro}<div class="rp-table is-4" role="table" aria-label="Bots right now"><div class="rp-tr rp-th" role="row"><span role="columnheader">Bot</span><span role="columnheader">Site</span><span role="columnheader">A minute</span><span role="columnheader">Not answered</span></div>${rows.join('')}</div>`;
}

const readerChips = (readers) => (readers || []).slice(0, 4).map((r) => `<a class="tf-chip" href="${esc(botHref(r.agent))}">${esc(r.agent || 'Unnamed')} <b>${fmt(r.requests)}</b></a>`).join('');

/** AI and agents (12-17, M17): a 30-day line per kind, then per site. Counts only; a crawler appears
 * here only when its address was proven (reverse name or published ranges), never from its user agent. */
const AI_LABEL = {
    referral: (name) => `${name} referrals`,
    twin: () => 'Markdown twins',
    llms: (name) => `${name} fetches`,
    mcp: () => 'MCP discovery fetches',
    crawler: (name) => `${name} (verified)`,
};
function aiSection(ai, chartNow) {
    if (!ai || !ai.kinds || !ai.kinds.length) return '';
    const rows = ai.kinds.map((k) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site">${esc((AI_LABEL[k.kind] || ((n) => `${k.kind} ${n}`))(k.name))}<small>last ${esc(ai.days)} days</small></span>`
        + `<span role="cell" data-l="Requests">${spark(k.series, { pace: { chartNow }, label: 'Requests a day', preserve: true })} ${exact(k.total)}</span></div>`).join('');
    const siteRows = ai.sites.map((s) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><a href="${esc(siteHref(s.host))}">${esc(s.host)}</a></span>`
        + `<span role="cell" data-l="Referrals">${exact(s.by_kind.referral || 0)}</span><span role="cell" data-l="Twins">${exact(s.by_kind.twin || 0)}</span>`
        + `<span role="cell" data-l="llms.txt">${exact(s.by_kind.llms || 0)}</span><span role="cell" data-l="MCP">${exact(s.by_kind.mcp || 0)}</span>`
        + `<span role="cell" data-l="Verified crawlers">${exact(s.by_kind.crawler || 0)}</span></div>`).join('');
    return `<section aria-labelledby="tf-ai-h"><h2 id="tf-ai-h">${glyph('robot')}AI and agents</h2>
<p class="rp-fine">People arriving from AI chat search (by referrer, or a <code>utm_source=chatgpt.com</code> tag on a copied chat link — a referral signal, not proof: a referrer that names its source outranks the tag), fetches of pages' Markdown twins and each site's llms.txt and MCP discovery file, and crawlers proven by their published addresses — a user agent alone never counts as verified. Anthropic publishes its bots' ranges (ClaudeBot, Claude-User, Claude-SearchBot together), so they prove the same way as OpenAI's and Perplexity's.</p>
<div class="rp-table" role="table" aria-label="AI and agents, last ${esc(ai.days)} days">${rows}</div>
<div class="rp-table" role="table" aria-label="AI and agents per site"><div class="rp-tr rp-th" role="row"><span role="columnheader">Site</span><span role="columnheader">Referrals</span><span role="columnheader">Twins</span><span role="columnheader">llms.txt</span><span role="columnheader">MCP</span><span role="columnheader">Verified crawlers</span></div>${siteRows}</div></section>`;
}

const size = (b) => { const x = Number(b) || 0; return x >= 1e9 ? `${(x / 1e9).toFixed(1)} GB` : x >= 1e6 ? `${(x / 1e6).toFixed(1)} MB` : `${Math.round(x / 1e3)} kB`; };
const many = (n, one, more) => `${exact(n)} ${n === 1 ? one : more}`;
/** What crawlers bring back (12-23): per company, what its bots read beside the visits its products sent. Absent when
 *  it could not be read (null), so a failed read never says a company sent nobody. */
function returnsSection(list, days) {
    if (!Array.isArray(list)) return '';
    const rows = list.map((c) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site">${esc(c.company)}<small>${c.bots.map(esc).join(', ') || 'no bot this window'}</small></span>`
        + `<span role="cell" data-l="Read">${many(c.pages, 'page', 'pages')}<small class="tf-muted"> · ${size(c.bytes)}${c.pages_proven ? ` · ${exact(c.pages_proven)} checked` : ''}${c.claimed_elsewhere ? ` · ${exact(c.claimed_elsewhere)} more used its name from elsewhere, left out` : ''}</small></span>`
        + `<span role="cell" data-l="Sent">${many(c.sent, 'visit', 'visits')}${c.sources.length ? `<small class="tf-muted"> · from ${c.sources.map(esc).join(', ')}</small>` : ''}</span>`
        + `<span role="cell" data-l="Pages per visit">${c.pages_per_visit == null ? '<span class="tf-muted">no visit yet</span>' : exact(c.pages_per_visit)}</span></div>`);
    const table = rows.length ? folded(`<div class="rp-table is-4" role="table" aria-label="What crawlers bring back">`, '<div class="rp-tr rp-th" role="row"><span role="columnheader">Company</span><span role="columnheader">Read</span><span role="columnheader">Sent</span><span role="columnheader">Pages per visit</span></div>', rows)
        : '<p class="rp-fine">No crawler of these companies read a page, and none of their products sent a visit, in this window.</p>';
    return `<section aria-labelledby="tf-back-h"><h2 id="tf-back-h">${glyph('link')}What crawlers bring back</h2>
<p class="rp-fine">For each company: the pages its bots read ${Number(days) === 1 ? 'today' : `in the last ${exact(days)} days`}, and the visits people made from its products (ChatGPT, Google, Bing …). A visit is a person opening a page with that product as the referrer: the same person twice counts twice, and nobody is kept. Requests that used a company's bot name from an address that is not theirs are left out. The same numbers: <a href="/api/v1/traffic/returns?days=${esc(days)}"><code>/api/v1/traffic/returns</code></a>.</p>${table}</section>`;
}

function overview({ chartNow = Date.now(), data: d = null, days = 7, now = [], pulse = [], ai = null } = {}) {
    const head = `<header class="rp-page-h"><p class="rp-kicker">Open numbers</p><h1>Who visits OpenVibe</h1>
<p class="rp-lede">Every request any OpenVibe site answered, people and bots apart: search engines, AI crawlers, the assistants fetching for someone, link previews and the rest, with the files sites publish for machines (llms.txt, robots.txt, sitemaps, agent cards) on their own.</p>${tabs('/traffic', days)}</header>`;
    if (!d || !d.totals || !d.totals.total) {
        return layout({ title: 'Who visits OpenVibe', description: 'People and bots on every OpenVibe site.', active: '/traffic', path: '/traffic',
            body: `${head}<p class="rp-fine">Counting started on 28 November 2026; the numbers appear within a minute of the first requests.</p>
<section aria-labelledby="tf-now-h"><h2 id="tf-now-h">${glyph('clock')}Right now</h2>${rightNow(now)}</section>` });
    }
    const t = d.totals;
    const files = d.files.length ? folded('<div class="rp-table" role="table" aria-label="Files for machines">', `<div class="rp-tr rp-th" role="row"><span role="columnheader">File</span><span role="columnheader">Requests</span><span role="columnheader">People</span><span role="columnheader">Read most by</span><span role="columnheader">Last read</span></div>`,
        d.files.map((f) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><code>${esc(f.path)}</code><small>on ${exact(f.sites)} ${f.sites === 1 ? 'site' : 'sites'}</small></span>`
            + `<span role="cell" data-l="Requests">${exact(f.requests)} ${problems(f)}</span><span role="cell" data-l="People">${exact(f.people)}</span>`
            + `<span role="cell" data-l="Read most by" class="tf-chips">${readerChips(f.readers) || '<span class="tf-muted">—</span>'}</span>`
            + `<span role="cell" data-l="Last read">${f.last_at ? whenTag(f.last_at) : '—'}</span></div>`))
        : '<p class="rp-fine">No file for machines was asked for in this window.</p>';
    const sites = folded('<div class="rp-table" role="table" aria-label="Sites">', `<div class="rp-tr rp-th" role="row"><span role="columnheader">Site</span><span role="columnheader">Requests</span><span role="columnheader">People</span><span role="columnheader">Bots</span><span role="columnheader">AI</span></div>`,
        d.sites.map((s) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><a href="${esc(siteHref(s.host))}">${esc(s.host)}</a><small>${exact(s.people_pages)} pages opened by people${s.browser_pages != null ? ` · ${exact(s.browser_pages)} ran in a browser` : ''}</small></span>`
            + `<span role="cell" data-l="Requests">${exact(s.requests)}</span><span role="cell" data-l="People">${exact(s.people)}</span>`
            + `<span role="cell" data-l="Bots">${exact(s.bots)} <span class="tf-muted">${share(s.bots, s.requests)}</span></span><span role="cell" data-l="AI">${exact(s.ai)}</span></div>`));
    const kinds = d.kinds.map((k) => `<li><b>${esc(KIND[k.kind] || k.kind)}</b> ${exact(k.requests)} <span class="tf-muted">(${share(k.people, k.requests)} people)</span></li>`).join('');
    const body = `${head}
${live(pulse)}
${tilesOf(t, `${tile('Bots seen', exact(d.bots.filter((b) => b.who !== 'own').length))}${tile('Files for machines', fmt(d.files.reduce((a, f) => a + f.requests, 0)), 'llms.txt, robots.txt, sitemaps …')}`)}
<section aria-labelledby="tf-day-h"><h2 id="tf-day-h">${glyph('chart')}People and bots ${d.hourly ? 'by the hour (UTC)' : 'a day'}</h2>${stacked(d.hourly || d.daily, t, { period: d.hourly ? 'hour' : 'day', chartNow })}</section>
${arrivals(d)}
<section aria-labelledby="tf-now-h"><h2 id="tf-now-h">${glyph('clock')}Right now</h2>${rightNow(now)}</section>
<section aria-labelledby="tf-bots-h"><h2 id="tf-bots-h">${glyph('robot')}Bots</h2><p class="rp-fine">Every bot and program that asked for something, most requests first. Search engines that publish how to check are checked: "not really" counts requests that use a crawler's name from somewhere else.</p>${botsTable(d.bots.filter((b) => b.who !== 'own'))}</section>
${returnsSection(d.returns, d.days || days)}
${aiSection(ai, chartNow)}
<section aria-labelledby="tf-files-h"><h2 id="tf-files-h">${glyph('file')}Files for machines</h2><p class="rp-fine">What sites publish for search engines and AI: llms.txt and llms-full.txt, robots.txt, sitemaps, agent cards, the OpenAPI documents and each page's Markdown twin.</p>${files}</section>
<section aria-labelledby="tf-sites-h"><h2 id="tf-sites-h">${glyph('globe')}Every site</h2>${sites}</section>
<section aria-labelledby="tf-how-h"><h2 id="tf-how-h">${glyph('info')}How this is counted</h2><ul class="tf-kinds">${kinds}</ul><p class="rp-fine">Counted on the server from every request the sites answered, so bots that never run a page's script are here too. A request is a person when a browser asks and nothing in it says bot; who a bot is comes from its user agent. Under each site, "ran in a browser" is the other count: pages a browser actually ran, from the sites' own page beacon, beside the pages the log calls people's (a fetcher that only asks like a browser never runs one; a site without the beacon says nothing). Days and hours are counted in UTC; each time is shown in your own zone. No address and no person is kept: a page is counted by its section ("/c/*"), and a link's code or a share token never is. The same numbers: <a href="/api/v1/traffic?days=${esc(days)}"><code>/api/v1/traffic</code></a>.</p></section>`;
    return layout({ title: 'Who visits OpenVibe', description: 'People and bots on every OpenVibe site: search engines, AI crawlers and assistants, link previews, and the files sites publish for machines.', body, active: '/traffic', path: `/traffic${days === 7 ? '' : `?days=${days}`}` });
}

function siteView({ chartNow = Date.now(), data: d, days = 7 }) {
    const base = siteHref(d.host);
    const files = d.files.length ? `<ul class="tf-files">${d.files.map((f) => `<li><div class="tf-fh"><code>${esc(f.path)}</code><span>${exact(f.requests)} requests${f.people ? ` · ${exact(f.people)} people` : ''}${f.missing ? ` · <span class="tf-flag is-bad">${exact(f.missing)} not found</span>` : ''}${f.last_at ? ` · last ${whenTag(f.last_at)}` : ''}</span></div>`
        + `<div class="tf-chips">${f.readers.slice(0, 8).map((r) => `<a class="tf-chip" href="${esc(botHref(r.agent))}" title="${esc(r.last_at ? `last ${dayTime(r.last_at)}` : '')}">${esc(r.agent || 'Unnamed')} <b>${fmt(r.requests)}</b></a>`).join('') || '<span class="tf-muted">Only people</span>'}</div></li>`).join('')}</ul>`
        : '<p class="rp-fine">No file for machines was asked for on this site in this window.</p>';
    const pages = d.pages.length ? `<div class="rp-table" role="table" aria-label="Pages"><div class="rp-tr rp-th" role="row"><span role="columnheader">Section</span><span role="columnheader">People</span><span role="columnheader">Bots</span><span role="columnheader">Bot share</span><span role="columnheader">Not found</span></div>`
        + d.pages.map((p) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><code>${esc(p.path)}</code></span><span role="cell" data-l="People">${exact(p.people)}</span><span role="cell" data-l="Bots">${exact(p.bots)}</span><span role="cell" data-l="Bot share">${share(p.bots, p.people + p.bots)}</span><span role="cell" data-l="Not found">${exact(p.missing)}</span></div>`).join('') + '</div>' : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/traffic">Who visits OpenVibe</a></p><h1>${esc(d.host)}</h1>
<p class="rp-lede">People and bots on <a href="https://${esc(d.host)}">${esc(d.host)}</a>, and who reads its files for machines.</p>${tabs(base, days)}</header>
${tilesOf(d.totals)}
<section aria-labelledby="tf-day-h"><h2 id="tf-day-h">${glyph('chart')}People and bots ${d.hourly ? 'by the hour (UTC)' : 'a day'}</h2>${stacked(d.hourly || d.daily, d.totals, { period: d.hourly ? 'hour' : 'day', chartNow })}</section>
<section aria-labelledby="tf-files-h"><h2 id="tf-files-h">${glyph('file')}Files for machines</h2>${files}</section>
${arrivals(d)}
<section aria-labelledby="tf-bots-h"><h2 id="tf-bots-h">${glyph('robot')}Bots on this site</h2>${botsTable(d.bots.map((b) => ({ ...b, files: null })), { sites: false })}</section>
${pages ? `<section aria-labelledby="tf-pages-h"><h2 id="tf-pages-h">${glyph('list')}Pages by section</h2>${pages}</section>` : ''}
<p class="rp-fine">The same numbers: <a href="/api/v1/traffic/sites/${esc(encodeURIComponent(d.host))}?days=${esc(days)}"><code>/api/v1/traffic/sites/${esc(d.host)}</code></a>.</p>`;
    return layout({ title: `${d.host}: people and bots`, description: `People and bots on ${d.host}, and who reads its llms.txt, robots.txt and sitemaps.`, body, active: '/traffic', path: `${base}${days === 7 ? '' : `?days=${days}`}` });
}

function botView({ chartNow = Date.now(), data: d, days = 7 }) {
    const base = botHref(d.agent);
    const t = d.totals;
    const sites = folded('<div class="rp-table" role="table" aria-label="Sites">', `<div class="rp-tr rp-th" role="row"><span role="columnheader">Site</span><span role="columnheader">Requests</span><span role="columnheader">Answered</span><span role="columnheader">Not found</span><span role="columnheader">Last</span></div>`,
        d.sites.map((s) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><a href="${esc(siteHref(s.host))}">${esc(s.host)}</a></span><span role="cell" data-l="Requests">${exact(s.requests)}</span><span role="cell" data-l="Answered">${share(s.ok, s.requests)}</span><span role="cell" data-l="Not found">${exact(s.missing)}</span><span role="cell" data-l="Last">${s.last_at ? whenTag(s.last_at) : '—'}</span></div>`), 12, t.sites);
    const reads = d.reads.length ? `<div class="rp-table" role="table" aria-label="What it reads"><div class="rp-tr rp-th" role="row"><span role="columnheader">What</span><span role="columnheader">Requests</span><span role="columnheader">Kind</span><span role="columnheader">Answered</span><span role="columnheader">Last</span></div>`
        + d.reads.map((r) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><code>${esc(r.path || '—')}</code></span><span role="cell" data-l="Requests">${exact(r.requests)}</span><span role="cell" data-l="Kind">${esc(KIND[r.kind] || r.kind)}</span><span role="cell" data-l="Answered">${share(r.ok, r.requests)}</span><span role="cell" data-l="Last">${r.last_at ? whenTag(r.last_at) : '—'}</span></div>`).join('') + '</div>' : '';
    const verified = [t.verified_yes ? tile('Checked', exact(t.verified_yes), 'from its own machines') : '', t.verified_no ? tile('Not really', exact(t.verified_no), 'requests using the name from elsewhere') : ''].join('');
    // The three add up to all of it (UI note #521, 12-11: "Answered 71.5%" here and "11% not answered" in the table, with
    // the redirects in neither).
    const bad = (t.missing || 0) + (t.refused || 0) + (t.errors || 0);
    const answeredSub = [t.redirects ? `${share(t.redirects, t.requests)} sent on (redirects)` : '', bad ? `${share(bad, t.requests)} not answered` : ''].filter(Boolean).join(' · ');
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/traffic">Who visits OpenVibe</a></p><h1>${esc(d.agent)}</h1>
<p class="rp-lede">${whoChip(d.who)} ${esc(WHO_LINE[d.who] || '')}.</p>${tabs(base, days)}</header>
<section class="rp-tiles" aria-label="In this window">${tile('Requests', fmt(t.requests))}${tile('Sites', exact(t.sites))}${tile('Answered', share(t.ok, t.requests), answeredSub)}${verified}</section>
<section aria-labelledby="tf-day-h"><h2 id="tf-day-h">${glyph('chart')}Requests a day</h2>${stacked(d.daily.map((x) => ({ day: x.day, [d.who]: x.requests })), { by_who: { [d.who]: t.requests } }, { chartNow })}</section>
<section aria-labelledby="tf-sites-h"><h2 id="tf-sites-h">${glyph('globe')}Sites</h2>${sites}</section>
${reads ? `<section aria-labelledby="tf-reads-h"><h2 id="tf-reads-h">${glyph('file')}What it reads</h2>${reads}</section>` : ''}
<p class="rp-fine">The same numbers: <a href="/api/v1/traffic/bots/${esc(encodeURIComponent(d.agent))}?days=${esc(days)}"><code>/api/v1/traffic/bots/…</code></a>.</p>`;
    return layout({ title: `${d.agent} on OpenVibe`, description: `What ${d.agent} asks OpenVibe's sites for, and how often.`, body, active: '/traffic', path: `${base}${days === 7 ? '' : `?days=${days}`}` });
}

/**
 * Where arrivals land (plan card 108): staff only, never cached, never indexed. Each page section people opened on
 * arriving, with the sources that sent them. Kept apart from the public site page, which never shows it.
 */
function arrivalsView({ data: d, days = 7 }) {
    const base = `${siteHref(d.host)}/arrivals`;
    const rows = d.pages.map((p) => `<div class="rp-tr" role="row"><span role="cell" class="rp-site"><code>${esc(p.path)}</code></span>`
        + `<span role="cell" data-l="Arrivals">${exact(p.arrivals)} <span class="tf-muted">${share(p.arrivals, d.total)}</span></span>`
        + `<span role="cell" data-l="From" class="tf-chips">${p.sources.map((s) => `<span class="tf-chip">${esc(s.source)} <b>${fmt(s.requests)}</b></span>`).join('')}</span></div>`);
    const list = rows.length
        ? folded('<div class="rp-table" role="table" aria-label="Landing pages">', '<div class="rp-tr rp-th" role="row"><span role="columnheader">Page</span><span role="columnheader">Arrivals</span><span role="columnheader">From</span></div>', rows)
        : '<p class="rp-fine">No arrival was counted on this site in this window. Counting starts when landing pages are switched on, and older days stay empty.</p>';
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="${esc(siteHref(d.host))}">${esc(d.host)}</a> · Staff only</p><h1>Where people land</h1>
<p class="rp-lede">The page each person opened first when they came from another site or typed the address, and where they came from.</p>${tabs(base, days)}</header>
<section class="rp-tiles" aria-label="In this window">${tile('Arrivals', fmt(d.total))}${tile('Landing pages', exact(d.pages.length))}</section>
<section aria-labelledby="tf-land-h"><h2 id="tf-land-h">${glyph('list')}Landing pages</h2>${list}</section>
<p class="rp-fine">Private to staff and not on the public page or API. Counts only: a page by its section ("/c/*"), its source by site name. No address, no person, and nothing links one request to another, so there are no exit pages or visits here.</p>`;
    return layout({ title: `${d.host}: where people land`, description: 'Staff only.', robots: 'noindex, nofollow', body, active: '/traffic', path: `${base}${days === 7 ? '' : `?days=${days}`}` });
}

module.exports = { overview, siteView, botView, arrivalsView, stacked, folded, rightNow };
