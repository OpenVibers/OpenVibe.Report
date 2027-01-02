'use strict';

/**
 * The pages, server-rendered from a plain model (server/views/index.js):
 *
 *   GET /                       stats 7 days + the Rundown + topics
 *   GET /stats?days=            7 | 30 | 90 (anything else is 30)
 *   GET /transparency           public user-report counts from Network, with the read time
 *   GET /staff/transparency     staff: the monthly transparency report's inputs (REPORT_TRANSPARENCY_INPUTS)
 *   GET /rundown                the Rundown + topics
 *   GET /rundown/t/:slug        one topic
 *   GET /rundown/e/:streamId    one stream as an episode
 *   GET /rundown/s/:username    one streamer
 *   GET /after-show/:streamId   one after-show report
 *   GET /c/:username            one channel's after-show reports
 *   GET /ai…                    301 to OpenVibe.Compare (the AI model comparison moved there on 2026-11-13), except
 *                               the Arena's rounds and votes (http/arena.js) and the staff page /ai/exchange
 *
 * A bad path parameter is a 404 without a source request; so is a source that answers nothing. Pages are public
 * for two minutes.
 *
 * The public pages the agent layer also twins have their data and view here (createPublicPages), so a route and its
 * Markdown twin render the very same page; `agent: true` in those views adds the discovery links.
 */
const express = require('express');
const contracts = require('openvibe-contracts');
const views = require('../views');
const creatorViews = require('../views/creator-views');
const adminViews = require('../views/admin-views');
const viewsDocs = require('../views-docs');
const trafficViews = require('../views/traffic');
const traffic = require('../traffic/query');
const { normaliseDays, isSlug, isStreamId, isUsername, streamIdOf } = require('../data/source');
const { hideSmallCounts } = require('../analytics/small-counts');
const { isEveryoneEpisode } = require('../data/live');
const { twinPath } = require('../agent-pages');
const designViews = require('../views/design');
const designHealth = require('../data/design-health');
const sharing = require('../sharing');
const datasetsLib = require('../datasets');
const overviewData = require('../analytics/overview');

const CACHE = 'public, max-age=120';
// Do not cache a chart past the start or first quarter of its UTC hour. This also
// covers the day start and 06:00 cutoff; the normal HTML TTL otherwise stays two minutes.
function chartCache(now, maxAge = 120) {
    const elapsed = now % 3600000;
    const changedIn = (elapsed < 900000 ? 900000 : 3600000) - elapsed;
    return `public, max-age=${Math.max(0, Math.min(120, maxAge, Math.floor(changedIn / 1000)))}`;
}
/** Where the AI model comparison lives since 2026-11-13. */
const COMPARE = 'https://openvibe.compare';

/** The pages the agent layer twins: their data, then the view. Each returns { html } or null (nothing to show). */
function createPublicPages({ config, sessionReports, network, live, bench, aiCatalogue = null, analytics = null, viewsData = null, store = null, now = () => Date.now() }) {
    // analytics.stats applies the small-count rule itself; only Network's bare answer needs it here.
    const numbers = async (days) => (analytics ? analytics.stats(days) : hideSmallCounts(await network.stats(days)));

    async function home() {
        const [stats, rundown, topics] = await Promise.all([numbers(7), live.rundown(), live.topics()]);
        // Each part of the home stands alone: a source that does not answer leaves its part out, not the page.
        const chartTime = now();
        return { chartTime, html: views.home({ stats, rundown, topics, chartNow: chartTime }) };
    }

    async function stats(input) {
        const overviewRange = input && typeof input === 'object' ? overviewData.periodOf(input, now()) : null;
        const days = overviewRange ? overviewRange.sourceDays : input;
        // The counting source answers 7, 30 or 90 days; networkOf reads the period out of the window it answered.
        const [data, viewData, speed, speedDay, trafficData, trafficPrevious, trendData, people] = await Promise.all([numbers(overviewRange ? overviewRange.networkDays : days),
            viewsData && (!overviewRange || overviewRange.period !== 'custom') && days <= 90 ? viewsData.top(days) : null,
            live && typeof live.speed === 'function' ? Promise.resolve(live.speed()).catch(() => null) : null,
            live && typeof live.speedDay === 'function' ? Promise.resolve(live.speedDay()).catch(() => null) : null,
            overviewRange ? overviewData.trafficOf(store, overviewRange) : null,
            overviewRange && overviewRange.compare ? overviewData.trafficOf(store, { ...overviewRange.previous, days: overviewRange.days }) : null,
            overviewRange && overviewRange.networkDays < 30 ? numbers(30) : null,
            typeof network.frameToday === 'function' ? Promise.resolve().then(() => network.frameToday()).catch(() => null) : null]);
        // Chat's window split and days in one look (12-16): Media's network people for service=chat (the
        // service token, real only) plus the by-day rows. Either answer missing leaves its part out.
        const chartTime = now();
        const readWindow = async (offset = 0) => {
            const query = { scope: 'creator', service: 'chat', days, ...(offset ? {offset_days:offset} : {}) };
            const [total, daily] = await Promise.all([
                viewsData.aggregate(query, { real: true, extra: { people: 1 } }),
                viewsData.aggregate({ ...query, by_day: 1 }, { real: true }),
            ].map(p => Promise.resolve(p).catch(() => null)));
            if (!total && !daily) return null;
            const aligned = !total || !daily || (total.from === daily.from && total.to === daily.to);
            return { totals:total?.totals || {}, people:total?.people || null, from:total?.from ?? daily?.from,
                to:total?.to ?? daily?.to, observedAt:total?.computed_at, daily:aligned && Array.isArray(daily?.daily) ? daily.daily : [] };
        };
        const chatViews = viewsData && typeof viewsData.aggregate === 'function' && (!overviewRange || overviewRange.period !== 'custom') ? await readWindow() : null;
        // Today's count is not a complete period. Don't request previous data for a comparison we cannot show.
        if (chatViews?.to && Date.parse(chatViews.observedAt) >= Date.parse(chatViews.to + 'T00:00:00Z') + 86400000 && chatViews.to < new Date(chartTime).toISOString().slice(0,10)) chatViews.previous = await readWindow(days);
        const overview = overviewRange ? { range: overviewRange,
            network: data ? overviewData.networkOf(data, overviewRange) : null,
            traffic: trafficData, trafficPrevious, trends: (trendData || data)?.sites || [] } : null;
        const renderedAt = now();
        const peopleNow = people && renderedAt < people.minuteEnd ? people : null;
        const maxAge = peopleNow ? Math.max(0, Math.floor((peopleNow.cacheUntil - renderedAt) / 1000)) : 120;
        return data ? { chartTime, maxAge, noStore: !!peopleNow?.noStore, html: views.stats({ stats: data, days, views: viewData, chatViews, speed, speedDay,
            peopleNow, overview, chartNow: chartTime }) } : null;
    }

    async function statsSite(id, input) {
        const range = overviewData.periodOf(input, now());
        const data = await numbers(range.networkDays);
        if (!data) return null;
        const projected = overviewData.networkOf(data, range);
        const site = projected.sites.find((row) => row.id === id);
        if (!site) return null;
        const [trafficData, trafficPrevious, mediaData] = await Promise.all([
            overviewData.siteTrafficOf(store, range, site.host),
            range.compare ? overviewData.siteTrafficOf(store, { ...range.previous, days: range.days }, site.host) : null,
            viewsData && range.period !== 'custom' && range.days <= 90 ? viewsData.top(range.days) : null,
        ]);
        const mediaId = id === 'media-hub' ? 'video' : id;
        const media = mediaData && mediaData.sites && mediaData.sites.rows
            ? mediaData.sites.rows.find((row) => (row.site || row.id) === mediaId) : null;
        const chartTime = now();
        return { chartTime, html: views.statsSite({ site, range, traffic: trafficData, trafficPrevious, media,
            live: data.live, chartNow: chartTime, sourceAt: data.generated_at }) };
    }

    function statsLive() {
        const recent = require('../traffic/now').shared;
        return { html: views.statsLive(recent.activity(), recent.top({ limit: 8 })) };
    }

    async function state() {
        const [stats, rundown] = await Promise.all([numbers(7), live.rundown()]);
        if (!stats) return null;
        return { html: views.state({ stats, rundown }) };
    }

    async function datasets(days) {
        const data = await numbers(days);
        if (!data) return null;
        const windowDays = normaliseDays(days);
        const dataset = datasetsLib.networkDaily(data, { days: windowDays, base: config && config.baseUrl });
        const liveDataset = store ? await datasetsLib.liveDaily(store, { days: windowDays, base: config && config.baseUrl, now }).catch(() => null) : null;
        return { html: views.datasets({ dataset, live: liveDataset, days: windowDays }) };
    }

    async function transparency() {
        const data = network && typeof network.transparency === 'function' ? await network.transparency() : null;
        return data ? { html: views.transparency({ data, readAt: data.read_at }) } : null;
    }

    function developers() {
        return { html: views.developers() };
    }

    function design() { return { html: designViews.designHealth(designHealth.all()) }; }

    async function rundown() {
        const [r, topics, reports] = await Promise.all([
            live.rundown(), live.topics(),
            sessionReports ? sessionReports.listPublicToday({ limit: 24 }) : [],
        ]);
        return { html: views.rundown({ rundown: r, topics, reports }) };
    }

    // Who visits OpenVibe, for its twin (11-28: llms.txt listed /traffic.md and agents got a 404).
    async function trafficPage(days) {
        const data = store ? await traffic.summary(store, { days }).catch(() => null) : null;
        return { html: trafficViews.overview({ data, days, chartNow: now(), now: require('../traffic/now').shared.top({ limit: 8 }), pulse: require('../traffic/now').shared.pulse() }) };
    }

    return { home, stats, statsSite, statsLive, state, datasets, transparency, developers, design, rundown, traffic: trafficPage };
}

/** The new-results feed: one item per public run, with its own Bench date and no invented number. */
function rssFeed({ runs, overview, base }) {
    const xml = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const list = runs && runs.data && Array.isArray(runs.data.runs) ? runs.data.runs : [];
    const titles = new Map((overview && overview.data && Array.isArray(overview.data.list) ? overview.data.list : []).map((b) => [b.id, b.title]));
    const site = String(base || 'https://openvibe.report').replace(/\/+$/, '');
    const items = list.map((r) => {
        const title = `${r.model} on ${titles.get(r.benchmark_id) || r.benchmark_id}`;
        const link = `${site}/ai/${encodeURIComponent(r.benchmark_id)}`;
        const score = r.score == null ? 'no score' : `${Math.round(Number(r.score) * 10) / 10}/100`;
        const cost = r.cost_usd == null ? 'cost not given' : `$${Number(r.cost_usd).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
        const speed = r.ms == null ? 'time not given' : `${Math.round(Number(r.ms))} ms`;
        const at = Date.parse(r.created_at);
        return `<item><title>${xml(title)}</title><link>${xml(link)}</link><guid isPermaLink="false">${xml(r.id)}</guid>${Number.isFinite(at) ? `<pubDate>${new Date(at).toUTCString()}</pubDate>` : ''}<description>${xml(`${r.model} scored ${score} on ${titles.get(r.benchmark_id) || r.benchmark_id}, for ${cost} in ${speed} (${r.provenance || 'run'}).`)}</description></item>`;
    }).join('');
    const newest = list.length ? Date.parse(list[0].created_at) : NaN;
    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>OpenVibe AI: new results</title><link>${xml(`${site}/ai`)}</link><description>Verified and submitted AI runs as OpenVibe.Bench publishes them.</description><language>en</language>${Number.isFinite(newest) ? `<lastBuildDate>${new Date(newest).toUTCString()}</lastBuildDate>` : ''}${items}</channel></rss>`;
}

function createPageRoutes(ctx) {
    const chartNow = ctx.now || Date.now;
    const { live, bench, sessionReports, viewsData } = ctx;
    const r = express.Router();
    const paymentsOpen = async () => ctx.billing && typeof ctx.billing.paymentsOpen === 'function'
        ? await ctx.billing.paymentsOpen().catch(() => false) === true : false;
    const publicPages = ctx.publicPages || createPublicPages(ctx);
    const numbers = async (days) => (ctx.analytics ? ctx.analytics.stats(days) : hideSmallCounts(await ctx.network.stats(days)));
    const datasetFor = async (req) => {
        const days = normaliseDays(req.query.days);
        const stats = await numbers(days);
        return stats ? datasetsLib.networkDaily(stats, { days, base: String(ctx.config.baseUrl).replace(/\/+$/, '') }) : null;
    };
    const liveDatasetFor = async (req) => {
        const days = normaliseDays(req.query.days);
        return ctx.store ? datasetsLib.liveDaily(ctx.store, { days, base: String(ctx.config.baseUrl).replace(/\/+$/, ''), now: ctx.now || (() => Date.now()) }).catch(() => null) : null;
    };
    // "Show my real numbers": resolve the public handle through Network to its verified subject, then read consent by
    // subject (never by a cached handle). A handle that moved to another person carries none of the old subject's consent.
    const resolveHandle = async (username) => {
        if (!ctx.network || typeof ctx.network.resolveName !== 'function') return null;
        try {
            const r = await ctx.network.resolveName(username);
            if (!r || typeof r.subject_id !== 'string' || !/^usr_[0-9A-HJKMNP-TV-Z]{26}$/.test(r.subject_id) || typeof r.current !== 'string') return null;
            return r;
        } catch { return null; }
    };
    const sharedVisibilityForSubject = async (subject) => (ctx.viewVisibility ? ctx.viewVisibility.publicForSubject(subject).catch(() => null) : null);
    const SUBJECT_RE = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;
    // Verify a durable subject through Network before rendering its page, and get its verified-current handle.
    const resolveSubject = async (subject) => {
        if (!SUBJECT_RE.test(String(subject || '')) || !ctx.network || typeof ctx.network.resolveSubjects !== 'function') return null;
        try {
            const row = (await ctx.network.resolveSubjects([subject]).catch(() => null))?.[subject];
            if (!row || !row.subject || row.subject.id !== subject || typeof row.username !== 'string' || !/^[a-z0-9_]{1,32}$/.test(row.username)) return null;
            return { subject_id: subject, current: row.username, display_name: typeof row.display_name === 'string' && row.display_name ? row.display_name : row.username };
        } catch { return null; }
    };
    const publicViewsHtml = async (subject, username) => {
        // The same clock as /views: the section says when Media computed the counts, never a slower read beside them.
        const doc = viewsData ? await viewsDocs.meDoc(viewsData, subject, 30, { includeLive: false, clock: chartNow }).catch(() => null) : null;
        return creatorViews.publicViewsSection(doc, { username, chartNow: chartNow() });
    };
    // Open data downloads: the daily numbers as JSON and CSV under CC BY 4.0. Nothing private or per-person is in them.
    r.get('/datasets/network-daily.json', async (req, res) => {
        const ds = await datasetFor(req);
        if (!ds) return contracts.http.sendProblem(res, 404, 'report.stats_not_found', { detail: 'The open numbers did not answer for this window.', ctx: req.ov });
        return res.status(200).set('Cache-Control', CACHE).set('Content-Disposition', `attachment; filename="openvibe-network-daily-${ds.window_days}d.json"`)
            .type('application/json; charset=utf-8').send(JSON.stringify(ds, null, 2) + '\n');
    });
    r.get('/datasets/network-daily.csv', async (req, res) => {
        const ds = await datasetFor(req);
        if (!ds) return res.status(404).type('text/plain; charset=utf-8').send('The open numbers did not answer for this window.');
        return res.status(200).set('Cache-Control', CACHE).set('Content-Disposition', `attachment; filename="openvibe-network-daily-${ds.window_days}d.csv"`)
            .type('text/csv; charset=utf-8').send(datasetsLib.toCsv(ds));
    });
    // OpenVibe.Live's daily streams and viewers as JSON and CSV under CC BY 4.0 (the same report_streams analytics the
    // creator dashboard reads; counts only, no person data). No database means the dataset is not offered.
    r.get('/datasets/live-daily.json', async (req, res) => {
        const ds = await liveDatasetFor(req);
        if (!ds) return contracts.http.sendProblem(res, 404, 'report.stats_not_found', { detail: 'The Live daily dataset is not available in this window.', ctx: req.ov });
        return res.status(200).set('Cache-Control', CACHE).set('Content-Disposition', `attachment; filename="openvibe-live-daily-${ds.window_days}d.json"`)
            .type('application/json; charset=utf-8').send(JSON.stringify(ds, null, 2) + '\n');
    });
    r.get('/datasets/live-daily.csv', async (req, res) => {
        const ds = await liveDatasetFor(req);
        if (!ds) return res.status(404).type('text/plain; charset=utf-8').send('The Live daily dataset is not available in this window.');
        return res.status(200).set('Cache-Control', CACHE).set('Content-Disposition', `attachment; filename="openvibe-live-daily-${ds.window_days}d.csv"`)
            .type('text/csv; charset=utf-8').send(datasetsLib.toCsv(ds));
    });
    // The Rundown's pages canonicalise to OpenVibe.Live, and so does its Markdown twin: the generic agent layer
    // (server/agent-pages.js) would sign the twin with this site's own address. Answer it here instead, before the
    // .md hand-off, with Live's canonical.
    r.get('/rundown.md', async (_req, res) => {
        const { markdownTwin } = require('openvibe-shared/agent-layer');
        const page = await publicPages.rundown();
        const body = markdownTwin({ html: page.html, canonical: 'https://openvibe.live/rundown' });
        res.set('Content-Type', 'text/markdown; charset=utf-8').set('Cache-Control', CACHE).send(body);
    });
    // A path ending in .md is a Markdown twin (server/agent-pages.js), never a page parameter.
    // Twins (.md, or Accept: text/markdown) belong to the agent layer mounted after this router.
    r.use((req, res, next) => (req.path.endsWith('.md') || (req.method === 'GET' && req.accepts(['html', 'text/markdown']) === 'text/markdown') ? next('router') : next()));

    function send(req, res, html, status = 200, cacheControl = CACHE) {
        // A page with a Markdown twin names it, as the agent layer's own responses do (openvibe-shared/agent-layer).
        if (status === 200 && twinPath(req.path)) {
            const site = String(ctx.config.baseUrl).replace(/\/+$/, '');
            res.set('Link', require('openvibe-shared/agent-layer').linkHeaderTags(`${site}${req.originalUrl}`, `${site}/llms.txt`).header);
        }
        res.status(status).set('Cache-Control', cacheControl).type('html').send(html);
    }
    // A request whose page a person is shown: a GET, not a HEAD (headers only) and not a speculative fetch, which a
    // browser sends as Sec-Purpose: prefetch / prefetch;prerender (Chrome's older Purpose, Firefox's X-Moz).
    function isShownView(req) {
        if (req.method !== 'GET') return false;
        const purpose = [req.get('sec-purpose'), req.get('purpose'), req.get('x-purpose'), req.get('x-moz')]
            .filter(Boolean).join(' ').toLowerCase();
        return !/\b(prefetch|prerender|preview)\b/.test(purpose);
    }
    function notFound(req, res, opts) {
        return send(req, res, views.notFound(opts), 404, res.get('Cache-Control') || CACHE);
    }
    // An episode or after-show report shared with Specific people or Only me is a 404 here, the same as one that does
    // not exist (Report reads Live as nobody, so nobody learns which). Its people read it on OpenVibe.Live, where they
    // are signed in and the episode's share row decides: every 404 on these two routes says so, whatever the id.
    const onLive = (path) => ({ elsewhere: { href: `https://openvibe.live${path}`, text: 'Shared with you? Open it on OpenVibe.Live' } });

    r.get('/', async (req, res) => {
        const page = await publicPages.home();
        return send(req, res, page.html, 200, chartCache(page.chartTime ?? chartNow()));
    });

    r.get('/developers', (req, res) => send(req, res, publicPages.developers().html));

    // Every site's design health (plan L45 step 6), from the snapshot (server/data/design-health.js).
    r.get('/design', (req, res) => send(req, res, designViews.designHealth(designHealth.all())));
    r.get('/design/:site', (req, res) => {
        const site = designHealth.site(req.params.site);
        if (!site) return notFound(req, res);
        return send(req, res, designViews.designSite(designHealth.all(), site));
    });

    // What people search for across the network (§AD.13 (1)): OpenVibe.Search's trending searches and their counts.
    r.get('/searches', async (req, res) => {
        const days = Math.max(1, Math.min(7, Number(req.query.days) || 7));
        const data = ctx.searchTrends ? await ctx.searchTrends.stats(days) : null;
        return send(req, res, views.searches({ data, days }));
    });

    // Who visits OpenVibe (plan AD.40): people and bots on every site, from the host's request log (server/traffic/).
    require('./agent-report').mount(r,{store:ctx.store});
    r.get('/traffic', async (req, res) => {
        const days = traffic.normaliseDays(req.query.days);
        const data = ctx.store ? await traffic.summary(ctx.store, { days }).catch(() => null) : null;
        const ai = ctx.store ? await traffic.aiTraffic(ctx.store, { days: 30 }).catch(() => null) : null;
        const chartTime = chartNow();
        return send(req, res, trafficViews.overview({ data, days, chartNow: chartTime, now: require('../traffic/now').shared.top({ limit: 8 }), pulse: require('../traffic/now').shared.pulse(), ai }), 200, chartCache(chartTime));
    });
    r.get('/traffic/sites/:host', async (req, res) => {
        const host = String(req.params.host || '').toLowerCase();
        if (!/^[a-z0-9][a-z0-9.-]{0,252}$/.test(host)) return notFound(req, res);
        const days = traffic.normaliseDays(req.query.days);
        const data = ctx.store ? await traffic.site(ctx.store, host, { days }).catch(() => null) : null;
        if (!data) return notFound(req, res);
        const chartTime = chartNow();
        return send(req, res, trafficViews.siteView({ data, days, chartNow: chartTime }), 200, chartCache(chartTime));
    });
    // Where arrivals land on one site (plan card 108): staff only (staff.site.view), behind REPORT_TRAFFIC_LANDINGS, never
    // cached. Off, it is a 404 for everyone. A read that fails is a 503, never an empty list.
    r.get('/traffic/sites/:host/arrivals', async (req, res) => {
        if (!ctx.config.trafficLandings) return notFound(req, res);
        const host = String(req.params.host || '').toLowerCase();
        if (!/^[a-z0-9][a-z0-9.-]{0,252}$/.test(host)) return notFound(req, res);
        res.set('X-Robots-Tag', 'noindex, nofollow');
        const gate = { what: 'the landing pages of OpenVibe\'s sites', next: `/traffic/sites/${host}/arrivals` };
        if (!req.user) return send(req, res, views.staffOnly({ ...gate, signedIn: false }), 401, 'private, no-store');
        if (!contracts.staff.can(req.user, 'staff.site.view')) return send(req, res, views.staffOnly({ ...gate, signedIn: true }), 403, 'private, no-store');
        if (!ctx.store) return contracts.http.sendProblem(res, 503, 'report.no_database', { detail: 'Report has no database in this process.', ctx: req.ov });
        const days = traffic.normaliseDays(req.query.days);
        let data;
        try { data = await traffic.landings(ctx.store, host, { days }); } catch (err) {
            ctx.log.error('[OpenVibe.Report] the landing pages read failed:', String((err && err.message) || err).slice(0, 200));
            return contracts.http.sendProblem(res, 503, 'report.traffic_unavailable', { detail: 'The landing pages could not be read just now.', ctx: req.ov });
        }
        return send(req, res, trafficViews.arrivalsView({ data, days }), 200, 'private, no-store');
    });
    r.get('/traffic/bots/:agent', async (req, res) => {
        const agent = String(req.params.agent || '').slice(0, 80);
        const days = traffic.normaliseDays(req.query.days);
        const data = ctx.store && agent ? await traffic.bot(ctx.store, agent, { days }).catch(() => null) : null;
        if (!data) return notFound(req, res);
        const chartTime = chartNow();
        return send(req, res, trafficViews.botView({ data, days, chartNow: chartTime }), 200, chartCache(chartTime));
    });

    r.get('/state', async (req, res) => {
        const page = await publicPages.state();
        if (!page) return notFound(req, res);
        return send(req, res, page.html);
    });

    // The menu calls this page Numbers, so people type that.
    r.get('/numbers', (req, res) => res.redirect(301, `/stats${new URL(req.originalUrl, 'https://openvibe.report').search}`));

    r.get('/stats', async (req, res) => {
        let page;
        try { page = await publicPages.stats(req.query.days != null && req.query.period == null
            ? normaliseDays(req.query.days) : req.query); }
        catch (err) { if (err instanceof RangeError) return res.status(400).type('text').send(err.message); throw err; }
        if (!page) return notFound(req, res);
        return send(req, res, page.html, 200, page.noStore ? 'no-store' : chartCache(page.chartTime ?? chartNow(), page.maxAge));
    });

    r.get('/stats/sites/:id', async (req, res) => {
        let page;
        try { page = await publicPages.statsSite(String(req.params.id || ''), req.query); }
        catch (err) { if (err instanceof RangeError) return res.status(400).type('text').send(err.message); throw err; }
        if (!page) return notFound(req, res);
        return send(req, res, page.html, 200, chartCache(page.chartTime ?? chartNow()));
    });
    r.get('/stats/live', (req, res) => send(req, res, publicPages.statsLive().html, 200, 'public, max-age=10'));

    r.get('/transparency', async (req, res) => {
        const page = await publicPages.transparency();
        if (!page) return notFound(req, res);
        return send(req, res, page.html);
    });

    r.get('/datasets', async (req, res) => {
        const page = await publicPages.datasets(normaliseDays(req.query.days));
        if (!page) return notFound(req, res);
        return send(req, res, page.html);
    });

    // The AI model comparison moved to OpenVibe.Compare (the owner, 2026-11-13: "This kinda shit is supposed to be a part
    // of openvibe.compare"). Every /ai page answers 301 there with its path and query; the Arena's rounds and votes
    // (http/arena.js, mounted before these routes) and the staff page /ai/exchange below stay here. Report keeps the
    // ledgers and the JSON API (/api/v1/ai/*) Compare reads.
    r.get(/^\/ai(?:\/.*)?$/, (req, res, next) => {
        if (/^\/ai\/(?:arena|exchange)(?:\/|$)/.test(req.path)) return next();
        return res.redirect(301, `${COMPARE}${req.originalUrl}`);
    });

    // The AI Exchange's daily aggregates (plan G-P9), staff-only, behind REPORT_AI_EXCHANGE. The gate is the signed-in
    // person's staff role (`staff.site.view`, the capability that covers analytics and money state), the same
    // openvibe-contracts staff map other staff pages use. The page is private and never cached.
    r.get('/ai/exchange', async (req, res) => {
        if (!ctx.config.aiExchange || !ctx.config.aiExchange.enabled) return notFound(req, res);
        if (!req.user) return send(req, res, views.staffOnly({ signedIn: false }), 401, 'private, no-store');
        if (!contracts.staff.can(req.user, 'staff.site.view')) return send(req, res, views.staffOnly({ signedIn: true }), 403, 'private, no-store');
        if (!ctx.aiExchange) return contracts.http.sendProblem(res, 503, 'report.no_database', { detail: 'Report has no database in this process.', ctx: req.ov });
        try {
            const body = await ctx.aiExchange.analytics({ from: req.query.from || null, to: req.query.to || null });
            return send(req, res, views.aiExchange({ ...body, chartNow: chartNow() }), 200, 'private, no-store');
        } catch (err) {
            if (err instanceof RangeError) return contracts.http.sendProblem(res, 422, 'ai.invalid', { detail: err.message, ctx: req.ov });
            ctx.log.error('[OpenVibe.Report] the AI Exchange page failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return contracts.http.sendProblem(res, 500, 'report.ai_exchange_failed', { detail: 'The AI Exchange aggregates could not be read.', ctx: req.ov });
        }
    });

    // The monthly transparency report's inputs (plan new 112), staff-only, behind REPORT_TRANSPARENCY_INPUTS. The same
    // staff gate as /ai/exchange; the page checks each source for one finished month and publishes nothing.
    r.get('/staff/transparency', async (req, res) => {
        if (!ctx.config.transparencyInputs) return notFound(req, res);
        const gate = { what: 'the inputs of the monthly transparency report', next: '/staff/transparency' };
        if (!req.user) return send(req, res, views.staffOnly({ signedIn: false, ...gate }), 401, 'private, no-store');
        if (!contracts.staff.can(req.user, 'staff.site.view')) return send(req, res, views.staffOnly({ signedIn: true, ...gate }), 403, 'private, no-store');
        const inputs = require('../transparency-inputs');
        const month = inputs.finishedMonth(req.query.month, ctx.now());
        if (!month) return contracts.http.sendProblem(res, 422, 'report.month_invalid', { detail: 'month must be a finished month, YYYY-MM.', ctx: req.ov });
        const body = await inputs.checkInputs({ month, network: ctx.network, aiUsage: ctx.aiUsage, now: ctx.now });
        return send(req, res, views.transparencyInputs(body), 200, 'private, no-store');
    });

    r.get('/rundown', async (req, res) => {
        const [rundown, topics, reports] = await Promise.all([
            live.rundown(), live.topics(),
            sessionReports ? sessionReports.listPublicToday({ limit: 24 }) : [],
        ]);
        if (!rundown || !topics) return notFound(req, res);
        return send(req, res, views.rundown({ rundown, topics, reports }));
    });

    // One agent session's report (Agent Streams S3), in the sharing system's four audiences (design 2026-11-06): the
    // share row decides, through canView, and nobody else learns whether it exists — a report of Specific people is a
    // 404 for a signed-in person who is not on the list, and for everyone signed out.
    r.get('/s/:id', async (req, res) => {
        const id = String(req.params.id || '');
        const rep = sessionReports ? await sessionReports.get(id) : null;
        if (!rep) return notFound(req, res);
        const viewer = sharing.viewerOf(req.user);
        if (!(await sharing.canView(viewer, rep))) return notFound(req, res);
        const audience = await sharing.audienceOf(rep);
        const isOwner = Boolean(viewer && viewer.subject.id === rep.owner);
        const members = isOwner ? await sharing.memberSubjects(rep.id) : [];
        // Its dated revisions (plan 106), for whoever may open it: what changed, never the old text. A read that failed
        // is null, which the page says, so a report that was updated never passes for one that never was.
        const revisions = typeof sessionReports.revisions === 'function' ? await sessionReports.revisions(rep.id).catch(() => null) : [];
        // Only a signed-out visitor's copy of a public report may be stored by a shared cache. A signed-in reader's
        // page carries their own parts — above all the owner's, which names the Share sheet's kind and id and the
        // people the report is shared with — and Cloudflare on our zones does not honour Vary or Authorization, so a
        // public header there could hand the owner's page to the next visitor. Signed in is always private, no-store.
        // A page that says its updates could not be read is never stored, so the notice goes once the read works.
        const cacheControl = audience === 'public' && !viewer && revisions !== null ? CACHE : 'private, no-store';
        const html = views.sessionReport({ report: rep, signedIn: Boolean(viewer), isOwner, audience, members, revisions });
        // The owner opened it (here, or through the Dock's link): its one unread mark clears, once the page is
        // rendered and only for a real view. A HEAD or a browser's prefetch/prerender shows nothing, so it leaves the
        // mark for the visit that does. A failure never costs the page.
        if (isOwner && isShownView(req)) await sessionReports.markRead(rep.id, rep.owner).catch(() => false);
        return send(req, res, html, 200, cacheControl);
    });

    // The same report by the session it is about (DESK-04): /s/<source>/<task id>, the id the Dock's row already has,
    // so a finished Codes task links to /s/codes/<its id>. The share row decides exactly as above, and anyone it does
    // not let in gets the same 404 a missing report gets, so the link never says whether a session has a report.
    r.get('/s/:source/:ref', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        const rep = sessionReports ? await sessionReports.getByTask(String(req.params.source || ''), String(req.params.ref || '')) : null;
        if (!rep) return notFound(req, res);
        if (!(await sharing.canView(sharing.viewerOf(req.user), rep))) return notFound(req, res);
        return res.redirect(302, '/s/' + encodeURIComponent(rep.id));
    });

    r.get('/rundown/t/:slug', async (req, res) => {
        const { slug } = req.params;
        if (!isSlug(slug)) return notFound(req, res);
        const topic = await live.topic(slug);
        if (!topic) return notFound(req, res);
        // S7: a public agent report may cite the topic when the agent worked on it (only Everyone's reports).
        const citations = sessionReports ? await sessionReports.listPublicMatchingTopic((topic.topic && topic.topic.title) || topic.title).catch(() => []) : [];
        return send(req, res, views.topic({ topic, citations }));
    });

    r.get('/rundown/e/:streamId', async (req, res) => {
        if (!isStreamId(req.params.streamId)) return notFound(req, res);
        const id = streamIdOf(req.params.streamId);
        const episode = await live.episode(id);
        if (!episode) return notFound(req, res, onLive(`/rundown/e/${id}`));
        // Anyone with the link: shown to the reader who has it, never as a public copy a shared cache or a crawler
        // keeps after the streamer narrows it (Cloudflare on our zones keeps what a public header lets it keep).
        const everyone = isEveryoneEpisode(episode);
        if (!everyone) res.set('X-Robots-Tag', 'noindex, nofollow');
        return send(req, res, views.episode({ episode, everyone }), 200, everyone ? CACHE : 'private, no-store');
    });

    async function currentChannel(req, res, username, prefix) {
        res.set('Cache-Control', 'private, no-store');
        const identity = await ctx.network?.resolveName?.(username);
        if (!identity) return null;
        if (identity.current !== username) {
            res.redirect(302, `${prefix}${encodeURIComponent(identity.current)}${new URL(req.originalUrl, 'https://openvibe.report').search}`);
            return null;
        }
        return identity;
    }

    r.get('/rundown/s/:username', async (req, res) => {
        const { username } = req.params;
        if (!isUsername(username)) return notFound(req, res);
        const identity = ctx.config.identityHandles ? await currentChannel(req, res, username, '/rundown/s/') : null;
        if (res.headersSent) return;
        if (ctx.config.identityHandles && !identity) return notFound(req, res);
        const speaker = identity ? await live.channelBySubject(identity.subject_id, 'speaker') : await live.speaker(username);
        if (!speaker) return notFound(req, res);
        return send(req, res, views.speaker({ speaker, username }), 200, identity ? 'private, no-store' : CACHE);
    });

    r.get('/after-show/:streamId', async (req, res) => {
        if (!isStreamId(req.params.streamId)) return notFound(req, res);
        const id = streamIdOf(req.params.streamId);
        const recap = await live.recap(id);
        if (!recap) return notFound(req, res, onLive(`/recap/${id}`));
        return send(req, res, views.recap({ recap, paymentsOpen: await paymentsOpen() }), 200, 'private, no-store');
    });

    // A person's stats (the owner, 2026-11-09): /me is private and signed in only, with a switch per section; /u/<name>
    // is the same document with only the sections the person made public. Both are server-rendered, so the words and
    // the numbers are crawlable when published; /me is never indexed. The public page is the owner's last snapshot,
    // dated in the page, because Network's history can only be read with the person's own token.
    r.get('/me', async (req, res) => {
        const user = req.user;
        if (!user || !isUsername(String(user.username || ''))) return send(req, res, views.meSignedOut(), 200, 'private, no-store');
        const days = normaliseDays(req.query.days);
        try {
            const doc = await ctx.meStats.compute({ user, token: req.token, days });
            return send(req, res, views.me({ user, doc, days, chartNow: chartNow(), paymentsOpen: await paymentsOpen() }), 200, 'private, no-store');
        } catch (err) {
            ctx.log.error('[OpenVibe.Report] the /me page failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return send(req, res, views.meError({ user }), 500, 'private, no-store');
        }
    });

    // A creator's views (12-16, the owner: "Only show real view counts to the creators and admins"): their own public
    // views beside the people who really watched, and one item's page with how far people got. Private, never cached.
    r.get('/views', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return send(req, res, creatorViews.viewsSignedOut('/views'), 200, 'private, no-store');
        const days = viewsDocs.viewDays(req.query.days) || 30;
        // Real counts are read fresh on every request (never cached): the document stamps each count read with the time
        // Media computed it (else the moment it came back), before any slower read beside them finishes.
        const doc = viewsData ? await viewsDocs.meDoc(viewsData, subject, days, { clock: chartNow }).catch(() => null) : null;
        const readAt = doc ? doc.read_at : null;
        const showReal = ctx.viewVisibility ? await ctx.viewVisibility.settingForOwner(user).catch(() => false) : false;
        const error = typeof req.query.error === 'string' ? req.query.error.slice(0, 200) : '';
        const canShare = Boolean(ctx.viewVisibility && ctx.viewVisibility.available);
        // Media down still renders the page with the Show my real numbers switch, so consent can always be revoked.
        const csv = Boolean(ctx.config.viewsCsv);
        const card = Boolean(ctx.config.viewsShareCard);
        return send(req, res, creatorViews.viewsPage({ user, doc, days, readAt, showReal, error, canShare, csv, card, chartNow: chartNow() }), doc ? 200 : 503, 'private, no-store');
    });

    // The same numbers as a download (REPORT_VIEWS_CSV, off by default): only the signed-in creator's own days, private
    // and never cached. Off, it is a plain 404, as if it did not exist.
    r.get('/views.csv', async (req, res) => {
        if (!ctx.config.viewsCsv) return notFound(req, res);
        res.set('Cache-Control', 'private, no-store');
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return res.status(401).type('text/plain; charset=utf-8').send('Sign in to download your views.\n');
        const days = viewsDocs.viewDays(req.query.days) || 30;
        const doc = viewsData ? await viewsDocs.meDoc(viewsData, subject, days, { includeLive: false }).catch(() => null) : null;
        if (!doc) return res.status(503).type('text/plain; charset=utf-8').send('The view counts did not answer just now. Try again in a minute.\n');
        const to = /^\d{4}-\d{2}-\d{2}$/.test(String(doc.to || '')) ? `-to-${doc.to}` : '';
        return res.status(200).set('Content-Disposition', `attachment; filename="openvibe-views-${days}d${to}.csv"`)
            .type('text/csv; charset=utf-8').send(viewsDocs.meCsv(doc));
    });

    // One item's numbers as a download, behind the same REPORT_VIEWS_CSV switch: only its creator or an admin, private
    // and never cached. Off, it is a plain 404, as if it did not exist.
    r.get('/views/i.csv', async (req, res) => {
        if (!ctx.config.viewsCsv) return notFound(req, res);
        res.set('Cache-Control', 'private, no-store');
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return res.status(401).type('text/plain; charset=utf-8').send('Sign in to download your views.\n');
        const ref = viewsDocs.refOf(req.query);
        if (!ref) return res.status(404).type('text/plain; charset=utf-8').send('Not an item.\n');
        const days = viewsDocs.viewDays(req.query.days) || 30;
        const out = viewsData ? await viewsDocs.itemDoc(viewsData, { user, subject, ref, days }).catch(() => ({ status: 'down' })) : { status: 'down' };
        if (out.status === 'not_found' || out.status === 'denied') return res.status(404).type('text/plain; charset=utf-8').send('Nothing to show.\n');
        if (out.status !== 'ok') return res.status(503).type('text/plain; charset=utf-8').send('The view counts did not answer just now. Try again in a minute.\n');
        const doc = out.doc;
        const to = /^\d{4}-\d{2}-\d{2}$/.test(String(doc.to || '')) ? `-to-${doc.to}` : '';
        return res.status(200).set('Content-Disposition', `attachment; filename="openvibe-views-item-${days}d${to}.csv"`)
            .type('text/csv; charset=utf-8').send(viewsDocs.itemCsv(doc));
    });

    r.get('/views/i', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        const ref = viewsDocs.refOf(req.query);
        if (!subject) return send(req, res, creatorViews.viewsSignedOut(ref ? `/views/i?service=${encodeURIComponent(ref.service)}&kind=${encodeURIComponent(ref.kind)}&id=${encodeURIComponent(ref.id)}` : '/views'), 200, 'private, no-store');
        if (!ref) return send(req, res, creatorViews.viewsProblem({ title: 'Not an item', text: 'An item is named by its service, kind and id.' }), 404, 'private, no-store');
        const days = viewsDocs.viewDays(req.query.days) || 30;
        const out = viewsData ? await viewsDocs.itemDoc(viewsData, { user, subject, ref, days, clock: chartNow }).catch(() => ({ status: 'down' })) : { status: 'down' };
        // A stranger learns nothing more from this page than from an item that was never counted.
        if (out.status === 'not_found' || out.status === 'denied') return send(req, res, creatorViews.viewsProblem({ title: 'Nothing to show', text: 'Nothing of yours was counted under this item in this window.' }), 404, 'private, no-store');
        if (out.status !== 'ok') return send(req, res, creatorViews.viewsProblem({ text: 'The view counts did not answer just now. Try again in a minute.' }), 503, 'private, no-store');
        const readAt = out.doc.read_at;
        const retention = typeof viewsData.retention === 'function' ? await Promise.resolve(viewsData.retention(ref)).catch(() => null) : null;
        return send(req, res, creatorViews.viewsItemPage({ user, doc: out.doc, days, readAt, retention, chartNow: chartNow(), csv: Boolean(ctx.config.viewsCsv), card: Boolean(ctx.config.viewsShareCard) }), 200, 'private, no-store');
    });

    // The network-wide views suite for admins and owners (views plan step 4): the same aggregates as
    // GET /api/v1/views/admin, drawn for people. Private, never cached, and never shows a number to a non-admin.
    r.get('/views/admin', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return send(req, res, adminViews.adminSignedOut(), 200, 'private, no-store');
        if (!adminViews.isViewsAdmin(user)) return send(req, res, adminViews.adminDenied({ user }), 403, 'private, no-store');
        const days = viewsDocs.viewDays(req.query.days) || 30;
        if (!viewsData) return send(req, res, adminViews.adminProblem({ text: 'The view store is not configured in this process.' }), 503, 'private, no-store');
        const doc = await adminViews.adminDoc(viewsData, days).catch(() => null);
        if (!doc) return send(req, res, adminViews.adminProblem(), 503, 'private, no-store');
        return send(req, res, adminViews.adminPage({ user, doc, days }), 200, 'private, no-store');
    });

    r.get('/people/:subject', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        const subject = req.params.subject;
        // Verify the subject and get its current handle first: a stored visibility row is not proof of identity, and
        // a gone or unverified subject never falls back to the old handle stored beside its consent.
        const identity = await resolveSubject(subject);
        if (!identity) return notFound(req, res);
        const doc = await ctx.meStats?.publicForSubject(subject);
        const shared = await sharedVisibilityForSubject(subject);
        if (!doc) {
            if (!shared) return notFound(req, res);
            const person = { username: identity.current, display_name: identity.display_name || identity.current, ...(shared.avatar_url ? { avatar_url: shared.avatar_url } : {}) };
            const viewsHtml = await publicViewsHtml(subject, identity.current);
            // The slow views read must not outlive consent: recheck the subject-bound switch right before sending.
            if (!await sharedVisibilityForSubject(subject)) return notFound(req, res);
            return send(req, res, views.publicStats({ doc: { person, sections: {}, published: {} }, viewsHtml, chartNow: chartNow() }), 200, 'private, no-store');
        }
        const published = ctx.meStats.anyPublished(doc.published);
        if (!published && !shared) return send(req, res, views.publicStatsPrivate({ doc }), 200, 'private, no-store');
        let viewsHtml = '';
        if (shared) {
            viewsHtml = await publicViewsHtml(subject, doc.person.username || identity.current);
            if (!await sharedVisibilityForSubject(subject)) {
                if (!published) return send(req, res, views.publicStatsPrivate({ doc }), 200, 'private, no-store');
                viewsHtml = '';
            }
        }
        return send(req, res, views.publicStats({ doc, viewsHtml, chartNow: chartNow(), paymentsOpen: await paymentsOpen() }), 200, 'private, no-store');
    });

    r.get('/u/:username', async (req, res) => {
        const { username } = req.params;
        if (!isUsername(username)) return notFound(req, res);
        res.set('Cache-Control', 'private, no-store');
        // Resolve the mutable handle exactly once: the public snapshot, consent and view numbers all use this one
        // verified subject, so a rename or handle reuse between two lookups can never pair one person's page with
        // another person's analytics.
        const resolved = await resolveHandle(username);
        if (!resolved) return notFound(req, res);
        const subject = resolved.subject_id;
        const doc = ctx.meStats && typeof ctx.meStats.publicForResolved === 'function'
            ? await ctx.meStats.publicForResolved(resolved) : null;
        if (doc) {
            const current = doc.person.username;
            if (current !== username) return res.redirect(302, `/u/${encodeURIComponent(current)}${new URL(req.originalUrl, 'https://openvibe.report').search}`);
            const shared = await sharedVisibilityForSubject(subject);
            const published = ctx.meStats.anyPublished(doc.published);
            if (!published && !shared) return send(req, res, views.publicStatsPrivate({ doc }), 200, 'private, no-store');
            let viewsHtml = '';
            if (shared) {
                viewsHtml = await publicViewsHtml(subject, resolved.current || current);
                // Recheck consent immediately before sending: revocation during the views read must hide the numbers.
                if (!await sharedVisibilityForSubject(subject)) {
                    if (!published) return send(req, res, views.publicStatsPrivate({ doc }), 200, 'private, no-store');
                    viewsHtml = '';
                }
            }
            return send(req, res, views.publicStats({ doc, viewsHtml, chartNow: chartNow(), paymentsOpen: await paymentsOpen() }), 200, 'private, no-store');
        }
        // No me-stats snapshot: the same resolved subject decides consent and the creator's view numbers.
        if (resolved.current.toLowerCase() !== username.toLowerCase()) {
            return res.redirect(302, `/u/${encodeURIComponent(resolved.current)}${new URL(req.originalUrl, 'https://openvibe.report').search}`);
        }
        const shared = await sharedVisibilityForSubject(subject);
        if (!shared) return notFound(req, res);
        const viewsHtml = await publicViewsHtml(subject, resolved.current);
        if (!await sharedVisibilityForSubject(subject)) return notFound(req, res);
        const person = { username: resolved.current, display_name: resolved.display_name || resolved.current, ...(shared.avatar_url ? { avatar_url: shared.avatar_url } : {}) };
        return send(req, res, views.publicStats({ doc: { person, sections: {}, published: {} }, viewsHtml, chartNow: chartNow() }), 200, 'private, no-store');
    });

    // A person's own numbers (plan L41 R1). Signed out: what it is and a sign-in. Signed in: their channel's streams and
    // after-show reports, the payments Billing says reached them, and The Rundown, over 7, 30 or 90 days. Private.
    r.get('/you', async (req, res) => {
        const user = req.user;
        if (!user || !isUsername(String(user.username || ''))) return send(req, res, views.youSignedOut(), 200, 'private, no-store');
        const days = normaliseDays(req.query.days);
        // Your AI (plan L40/L41): the ledger's own rows for this person, read in-process, never by a query value.
        const subject = typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        // One fixed window for every meter read and the JSON links (plan 107): the days are fixed once, here, and the
        // meter is told both ends and the clock, so a read that crosses UTC midnight answers the same days.
        const clock = () => (ctx.now ? ctx.now() : Date.now());
        const fixedAt = clock();
        const to = new Date(fixedAt).toISOString().slice(0, 10);
        const from = new Date(fixedAt - (days - 1) * 86400000).toISOString().slice(0, 10);
        // A read that failed is { failed: true }, never null: null reads as "no calls", and a failed read is not an empty one.
        const failed = () => ({ failed: true });
        // Your AI accounts (plan 107): a failed read is { failed: true }, never an empty list; not wired is null.
        const accountsRead = subject && ctx.aiUsage && typeof ctx.aiUsage.accountsForPerson === 'function';
        const [stats, recaps, speaker, ai, reports, aiModels, aiAccounts, largest] = await Promise.all([
            ctx.analytics && typeof ctx.analytics.channel === 'function' ? ctx.analytics.channel(user.username, days, { creatorSubject: subject }).catch(() => null) : null,
            Promise.resolve(ctx.config.identityHandles ? live.channelBySubject(subject, 'recaps') : live.channelRecaps(user.username)).catch(() => null),
            Promise.resolve(ctx.config.identityHandles ? live.channelBySubject(subject, 'speaker') : live.speaker(user.username)).catch(() => null),
            // Your AI's summary: a failed read is { failed: true } and says so, never "No AI calls"; not wired is null.
            subject && ctx.aiUsage ? ctx.aiUsage.forPerson({ subject, from, to, now: fixedAt, group: 'day' }).catch(failed) : null,
            subject && sessionReports ? sessionReports.listForOwner(subject, { limit: 20 }).catch(() => null) : null,
            // The same ledger by model, same subject and window: a row the meter has, never one worked out here.
            subject && ctx.aiUsage ? ctx.aiUsage.forPerson({ subject, from, to, now: fixedAt, group: 'model' }).catch(failed) : null,
            accountsRead ? ctx.aiUsage.accountsForPerson({ subject, from, to, now: fixedAt }).catch(failed) : null,
            // Your largest AI jobs (plan 107): the costliest calls of the same fixed window, from the raw records.
            subject && ctx.aiUsage && typeof ctx.aiUsage.largestForPerson === 'function'
                ? ctx.aiUsage.largestForPerson({ subject, from, to, now: fixedAt, limit: 5 }).catch(failed) : null,
        ]);
        // Where the numbers come from: the window the meter answered for, and when it answered (its own read time, else
        // the moment the reads came back), never the moment the page fixed its window.
        const answered = [ai, aiModels].filter((x) => x && !x.failed);
        const range = (answered.find((x) => x.range && x.range.from && x.range.to) || {}).range || { from, to };
        const readTimes = answered.map((x) => Date.parse(x.read_at)).filter(Number.isFinite);
        const rollupsAt = (answered.find((x) => x.rollups_at) || {}).rollups_at || null;
        const aiRead = { from: range.from, to: range.to, at: new Date(readTimes.length ? Math.max(...readTimes) : clock()).toISOString(), rollupsAt };
        // Their own reports, each with the audience it has now, and the default for the next one.
        const withAudience = reports ? await Promise.all(reports.map(async (r) => ({ ...r, audience: await sharing.audienceOf(r) }))) : null;
        const defaultAudience = subject && sessionReports ? (await sessionReports.defaultAudience(subject)) || 'private' : 'private';
        // The refresh switch (plan 106) shows only with REPORT_SESSION_REVISIONS on; null keeps it off the page. A read
        // that failed is 'unknown': the page says so and offers both choices instead of showing Off.
        let refresh = null;
        if (subject && sessionReports && ctx.config.sessionRevisions) {
            const on = await sessionReports.refreshOnSource(subject);
            refresh = on == null ? 'unknown' : on;
        }
        return send(req, res, views.you({ user, days, stats, recaps, speaker, ai, aiModels, aiRead, aiAccounts, largest, reports: withAudience, defaultAudience, refresh, chartNow: chartNow(), paymentsOpen: await paymentsOpen() }), 200, 'private, no-store');
    });

    r.get('/c/:username', async (req, res) => {
        const { username } = req.params;
        if (!isUsername(username)) return notFound(req, res);
        const identity = ctx.config.identityHandles ? await currentChannel(req, res, username, '/c/') : null;
        if (res.headersSent) return;
        if (ctx.config.identityHandles && !identity) return notFound(req, res);
        const [recaps, viewRows] = await Promise.all([
            identity ? live.channelBySubject(identity.subject_id, 'recaps') : live.channelRecaps(username),
            viewsData ? viewsData.creator(identity ? identity.subject_id : username, 30) : null,
        ]);
        if (!recaps) return notFound(req, res);
        return send(req, res, views.channel({ username, recaps, views: viewRows }), 200, identity ? 'private, no-store' : CACHE);
    });

    return r;
}

module.exports = { createPageRoutes, createPublicPages };
