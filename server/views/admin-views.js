'use strict';
/**
 * Network-wide views for admins (views plan step 4): /views/admin renders the same Media aggregates as
 * GET /api/v1/views/admin — public views beside real watchers, the funnel, day by day, by site and by creator,
 * with the inflation ratio. Creator-only pages stay private; this page is admins and owners only, private and
 * never cached.
 */
const kit = require('openvibe-shared/kit');
const viewsNumbers = require('../views-numbers');
const { layout, exact, fmt } = require('./index');

const esc = kit.esc;
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function isViewsAdmin(user) {
    return Boolean(user && ['admin', 'owner'].includes(String(user.role || '').trim().toLowerCase()));
}

/** Read the admin document from Media's aggregates (the same shape GET /api/v1/views/admin answers), or null. */
async function adminDoc(viewsData, days = 30) {
    if (!viewsData || typeof viewsData.aggregate !== 'function') return null;
    const [sites, creators, previous] = await Promise.all([
        viewsData.aggregate({ scope: 'site', days, by_day: 1, limit: 100 }, { real: true }),
        viewsData.aggregate({ scope: 'creator', days, limit: 100 }, { real: true }),
        viewsData.aggregate({ scope: 'site', days, offset_days: days, limit: 1 }, { real: true }),
    ]);
    if (!sites || !creators || !previous) return null;
    if (!viewsNumbers.validTotals(sites.totals) || !viewsNumbers.validTotals(creators.totals) || !viewsNumbers.validTotals(previous.totals)) return null;
    if (!viewsNumbers.validRows(sites.rows) || !viewsNumbers.validRows(creators.rows)) return null;
    if (sites.daily != null && !viewsNumbers.validRows(sites.daily)) return null;
    return {
        days, from: sites.from, to: sites.to,
        totals: sites.totals,
        previous: { from: previous.from, to: previous.to, totals: previous.totals },
        change_pct: viewsNumbers.changePct(sites.totals, previous.totals),
        funnel: viewsNumbers.funnelOf(sites.totals, previous.totals),
        by_day: Array.isArray(sites.daily) ? sites.daily : [],
        by_site: viewsNumbers.withViewShare(sites.rows, sites.totals && sites.totals.views),
        by_creator: viewsNumbers.withViewShare(creators.rows, sites.totals && sites.totals.views),
    };
}

function watchTime(seconds) {
    const s = num(seconds);
    if (s == null) return '—';
    if (s < 60) return `${Math.round(s)} s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} m`;
    const h = Math.floor(m / 60);
    return h >= 100 ? `${fmt(h)} h` : `${h} h ${m % 60} m`;
}

function changePill(v) {
    const x = num(v);
    if (x == null) return '';
    const cls = x > 0 ? 'is-up' : x < 0 ? 'is-down' : 'is-flat';
    return ` <span class="rp-pill ${cls}" title="Against the period before">${x > 0 ? '▲' : x < 0 ? '▼' : '•'} ${Math.abs(x).toLocaleString('en-US')}%</span>`;
}

function tabs(days) {
    return `<nav class="rp-tabs" aria-label="Time range">${[7, 30, 90].map((d) => `<a href="/views/admin?days=${d}"${Number(days) === d ? ' aria-current="page"' : ''}>${d} days</a>`).join('')}</nav>`;
}

function headline(doc) {
    const t = doc.totals || {};
    const c = doc.change_pct || {};
    const tile = (label, value, ch, hint) => `<div class="rp-tile rp-vw-tile"><span class="rp-tile-l">${esc(label)}</span><b class="rp-tile-v">${value}</b><span class="rp-vw-sub">${changePill(ch)}</span>${hint ? `<span class="rp-vw-hint">${esc(hint)}</span>` : ''}</div>`;
    return `<div class="rp-tiles rp-vw-tiles">
${tile('Public views', fmt(t.views), c.views, 'Every time an item was seen')}
${tile('People', fmt(t.people), c.people, 'Distinct real people')}
${tile('Watched', fmt(t.watched), c.watched, 'Views where someone stayed')}
${tile('Watch time', esc(watchTime(t.watch_seconds)), c.watch_seconds, num(t.avg_watch_seconds) != null ? `About ${watchTime(t.avg_watch_seconds)} a watch` : '')}
</div>`;
}

const STAGE_WORDS = { impressions: 'Seen in feeds', views: 'Public views', watched: 'Watched', engaged: 'Engaged', completed: 'Finished' };

function funnelSection(doc) {
    const rows = (Array.isArray(doc.funnel) ? doc.funnel : []).map((step) => {
        if (!step || typeof step.stage !== 'string') return '';
        const label = STAGE_WORDS[step.stage] || step.stage;
        const value = num(step.value);
        const rate = num(step.rate_pct);
        const extra = rate != null ? ` <small>(${exact(rate)}% of the step before)</small>` : '';
        return `<li><b>${esc(label)}</b> ${value == null ? '—' : exact(value)}${extra}${changePill(step.change_pct)}</li>`;
    }).join('');
    return rows ? `<section class="rp-vw-sec" aria-labelledby="rp-vwa-funnel-h"><h2 id="rp-vwa-funnel-h">The funnel</h2><ul class="rp-vw-funnel">${rows}</ul></section>` : '';
}

function inflationSection(doc) {
    const t = doc.totals || {};
    const views = num(t.views), watched = num(t.watched);
    if (views == null || watched == null || watched <= 0) return '';
    const ratio = Math.round((views / watched) * 10) / 10;
    const text = `${ratio.toLocaleString('en-US', { maximumFractionDigits: 1 })} public views per watch`;
    return `<section class="rp-vw-sec rp-vw-inflation" aria-labelledby="rp-vwa-inflation-h"><h2 id="rp-vwa-inflation-h">Public views vs real watchers</h2>
<p class="rp-vw-people-line"><b>${esc(text)}</b> <small>(${exact(views)} public views; ${exact(watched)} watched)</small></p>
<p class="rp-fine">A ratio comparison, not a conversion rate: public views and qualifying watches are independent Media totals for this window.</p></section>`;
}

function sitesSection(doc) {
    const rows = (doc.by_site || []).filter((r) => r && (r.site || r.id));
    if (!rows.length) return '';
    const body = rows.map((r) => {
        const share = num(r.share_pct);
        const views = num(r.views);
        const parts = [share != null ? `${exact(share)}%` : null, views != null ? `${exact(views)} public views` : null,
            num(r.people) != null ? `${exact(r.people)} people` : null, num(r.watched) != null ? `${exact(r.watched)} watched` : null].filter(Boolean).join(' · ');
        return `<li><span class="rp-vw-site">${esc(String(r.site || r.id))}</span> <span class="rp-vw-site-n">${esc(parts)}</span></li>`;
    }).join('');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vwa-sites-h"><h2 id="rp-vwa-sites-h">By site</h2><ul class="rp-vw-sites">${body}</ul></section>`;
}

function creatorsSection(doc) {
    const rows = (doc.by_creator || []).filter((r) => r && (r.creator || r.id));
    if (!rows.length) return '';
    const body = rows.map((r) => {
        const who = String(r.creator || r.id);
        const share = num(r.share_pct);
        const views = num(r.views);
        const parts = [share != null ? `${exact(share)}%` : null, views != null ? `${exact(views)} public views` : null,
            num(r.people) != null ? `${exact(r.people)} people` : null, num(r.watched) != null ? `${exact(r.watched)} watched` : null].filter(Boolean).join(' · ');
        return `<li><span class="rp-vw-creator">${esc(who)}</span> <span class="rp-vw-site-n">${esc(parts)}</span></li>`;
    }).join('');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vwa-creators-h"><h2 id="rp-vwa-creators-h">By creator</h2><ul class="rp-vw-creators">${body}</ul></section>`;
}

function daysSection(doc) {
    const rows = (doc.by_day || []).filter((r) => r && typeof r.day === 'string');
    if (!rows.length) return '';
    const body = rows.map((r) => `<tr><th scope="row">${esc(r.day)}</th><td>${num(r.views) == null ? '—' : exact(r.views)}</td><td>${num(r.watched) == null ? '—' : exact(r.watched)}</td><td>${num(r.bot_views) == null ? '—' : exact(r.bot_views)}</td></tr>`).join('');
    return `<section class="rp-vw-sec" aria-labelledby="rp-vwa-days-h"><h2 id="rp-vwa-days-h">Day by day</h2>
<div class="rp-table rp-vwa-days"><table><caption>Public views, watches and crawler views by UTC day</caption><thead><tr><th scope="col">Day</th><th scope="col">Public views</th><th scope="col">Watched</th><th scope="col">Crawler views</th></tr></thead><tbody>${body}</tbody></table></div></section>`;
}

function adminPage({ user, doc, days = 30, error = '' } = {}) {
    const validDoc = Boolean(doc && viewsNumbers.validTotals(doc.totals)
        && (!doc.previous || !doc.previous.totals || viewsNumbers.validTotals(doc.previous.totals))
        && (!doc.by_site || viewsNumbers.validRows(doc.by_site))
        && (!doc.by_creator || viewsNumbers.validRows(doc.by_creator))
        && (!doc.by_day || viewsNumbers.validRows(doc.by_day)));
    const windowText = validDoc && doc.from && doc.to ? ` · ${esc(doc.from)} to ${esc(doc.to)}` : '';
    const down = !validDoc;
    const body = `<header class="rp-page-h rp-vw-head"><div><p class="rp-kicker">Views · admin${windowText}</p><h1>Network views</h1>
<p class="rp-lede">Public views beside the people who really watched across the network, by site, creator and day.</p>${tabs(days)}</div></header>
${error ? kit.notice({ kind: 'error', text: error }) : ''}
${down ? kit.notice({ kind: 'error', text: 'The view counts did not answer just now. Try again in a minute.' }) : `${headline(doc)}
${funnelSection(doc)}
${inflationSection(doc)}
${daysSection(doc)}
<div class="rp-vw-cols">${sitesSection(doc)}${creatorsSection(doc)}</div>`}
${doc && validDoc ? `<p class="rp-fine">API: <code>/api/v1/views/admin?days=${esc(days)}</code></p>` : ''}`;
    return layout({ title: 'Network views', description: 'Network-wide public views beside the people who really watched, by site, creator and day.', body, active: '/views', robots: 'noindex, nofollow' });
}

function adminSignedOut() {
    const body = `<header class="rp-page-h"><p class="rp-kicker">Views · admin</p><h1>Network views for admins</h1>
<p class="rp-lede">Public views beside real watchers across every site and creator. Sign in with an admin account to see them.</p>
<p>${kit.button({ href: `/auth/login?next=${encodeURIComponent('/views/admin')}`, label: 'Sign in as an admin', icon: 'forward' })}</p></header>`;
    return layout({ title: 'Network views', description: 'Sign in with an admin account to see network-wide views.', body, active: '/views', robots: 'noindex, nofollow' });
}

function adminDenied({ user } = {}) {
    const who = user && (user.display_name || user.username) ? ` @${String(user.username || user.display_name).replace(/^@/, '')}` : '';
    const body = `<header class="rp-page-h"><p class="rp-kicker">Views · admin</p><h1>Admins only</h1>
<p class="rp-lede">This page is for OpenVibe admins and owners.${esc(who)} does not have access; your creator views are at <a href="/views">/views</a>.</p></header>`;
    return layout({ title: 'Admins only', description: 'Network-wide views are for admins.', body, active: '/views', robots: 'noindex, nofollow' });
}

function adminProblem({ text = 'The view counts did not answer just now. Try again in a minute.' } = {}) {
    const body = `<header class="rp-page-h"><p class="rp-kicker"><a href="/views/admin">Network views</a></p><h1>Views unavailable</h1><p class="rp-lede">${esc(text)}</p></header>`;
    return layout({ title: 'Network views', body, active: '/views', robots: 'noindex, nofollow' });
}

module.exports = {
    isViewsAdmin, adminDoc, adminPage, adminSignedOut, adminDenied, adminProblem,
    watchTime, funnelSection, inflationSection, sitesSection, creatorsSection, daysSection,
};
