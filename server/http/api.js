'use strict';

/**
 * /api/v1 — the read APIs of OpenVibe.Network and OpenVibe.Live, proxied as the source answers them.
 *
 *   GET /api/v1/stats?days=7|30|90
 *   GET /api/v1/rundown
 *   GET /api/v1/rundown/topics
 *   GET /api/v1/rundown/t/:slug
 *   GET /api/v1/after-show/:streamId
 *   GET /api/v1/c/:username
 *   GET /api/v1/design-health, /api/v1/design-health/:site   every site's design health (a snapshot, server/design-health/)
 *   GET /api/v1/views/me?days=7|30|90                         the signed-in creator's own views, by site, by day, top 20
 *   GET /api/v1/views/item?service=&kind=&id=&days=           one item's views (its creator or an admin)
 *   GET /api/v1/views/site?id=&days=                          a site's open totals (cached 60 s)
 *   GET /api/v1/views/admin?days=                              everything by site and by creator (Network role admin)
 *   GET /api/v1/views/top?site=<host>&days=7|28&limit=10       a site's most-viewed items (public views; people for own/admin)
 *
 * A bad parameter is checked here, before the source is asked, and is a 404 problem+json, exactly like a source
 * that answered nothing. Every /api/v1 answer is CORS-open and public for two minutes; the app mounts the 120/min
 * per-address limit in front of this router.
 *
 * GET /api/v1/me/ai/usage, GET /api/v1/me/ai/largest and GET /api/v1/me/stats answer only the person their session
 * names, so they are private, never cached, and have their own tighter per-address limit. PUT
 * /api/v1/me/stats/published is the one write; GET /api/v1/u/:name/stats is public and carries only the sections that
 * person published.
 */
const express = require('express');
const { findCatalogModel, makerOf } = require('../data/ai-join');
const rateLimit = require('express-rate-limit');
const contracts = require('openvibe-contracts');
const { normaliseDays, isSlug, isStreamId, isUsername, streamIdOf } = require('../data/source');
const { hideSmallCounts } = require('../analytics/small-counts');
const { createServiceAuth, CAPS } = require('../auth');
const { GROUPS: AI_USAGE_GROUPS, PERSON_GROUPS, contractBody, UNRESOLVED_HEADER, unresolvedHeader, UNPRICED_HEADER, unpricedHeader } = require('../analytics/ai-usage');
const { contractDocument } = require('../me-stats');
const { PERFORMANCE_GROUPS, PUBLIC_GROUPS, FILTERS: PERFORMANCE_FILTERS, PUBLIC_FILTERS, PUBLIC_CALL_FLOOR } = require('../analytics/ai-performance');
const GROUPS = Object.keys(AI_USAGE_GROUPS);
const designHealth = require('../data/design-health');
const sharing = require('../sharing');
const viewsNumbers = require('../views-numbers');
const viewsDocs = require('../views-docs');
const { createViewsTop, siteIdOf, clampLimit } = require('../data/views-top');
const { createAnalyticsExport, COLUMNS, csv } = require('../analytics/export');

const CACHE = 'public, max-age=120';

function createApi({ network, live, bench = null, aiCatalogue = null, analytics = null, aiUsage = null, aiExchange = null, sessionReports = null, meStats = null, popularity = null, viewsData = null, trafficStore = null, config = {}, now = () => Date.now(), log = console }) {
    const r = express.Router();
    const serviceAuth = createServiceAuth({ config, now });
    const viewsTop = viewsData && network ? createViewsTop({ views: viewsData, network, now, log }) : null;
    const isViewsAdmin = viewsDocs.isViewsAdmin;

    // The one write: the person's own publish switches. A browser sends a same-origin request (or an
    // X-Requested-With); a Bearer caller is not a cookie, so it needs no CSRF token. Everything else is read-only.
    const isPublishWrite = (req) => req.method === 'PUT' && (req.path === '/me/stats/published' || req.path === '/me/stats/published/');
    function sameOrigin(req) {
        if (String((req.headers && req.headers.authorization) || '').startsWith('Bearer ')) return true;
        const site = String((req.headers && req.headers['sec-fetch-site']) || '');
        return req.headers['x-requested-with'] === 'fetch' || site === 'same-origin' || site === 'same-site';
    }

    r.use((req, res, next) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Cache-Control', CACHE);
        if (req.method === 'OPTIONS' && /^\/ai\/ratings\/[^/]+$/.test(req.path)) {
            return res.set('Access-Control-Allow-Methods', 'GET, OPTIONS').set('Access-Control-Allow-Headers', 'Accept, Content-Type, traceparent, X-OpenVibe-Request-Id').status(204).end();
        }
        if (req.method === 'OPTIONS' && req.path === '/me/stats/published') {
            res.set('Access-Control-Allow-Methods', 'GET, HEAD, PUT, OPTIONS');
            res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
            return res.status(204).end();
        }
        if (req.method !== 'GET' && req.method !== 'HEAD' && !isPublishWrite(req)) {
            res.set('Allow', 'GET, HEAD');
            return problem(req, res, 405, 'method.not_allowed', 'This API is read-only; use GET.');
        }
        res.set('Access-Control-Allow-Methods', 'GET, HEAD, PUT, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        return next();
    });

    // The session-report routes are the one place where the answer depends on who is asking, so they may not sit
    // under the public default above: signed in is always private, no-store (the same rule the page keeps), and only
    // a signed-out reader's copy of an Everyone report is the shared cache's.
    r.use(['/session-reports', '/session-reports/:id'], (req, res, next) => {
        res.set('Cache-Control', req.user ? 'private, no-store' : CACHE);
        next();
    });

    // The personal routes: private and never cached, even when they refuse the caller, and their own limit.
    const personalLimit = rateLimit({
        windowMs: 60_000,
        limit: Math.max(1, Number(config.meRateLimitPerMinute) || 60),
        standardHeaders: true,
        legacyHeaders: false,
        handler: (req, res) => contracts.http.sendProblem(res, 429, 'rate_limited', { detail: 'too many requests from this address; retry shortly', ctx: req.ov }),
    });
    r.use('/me', (req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    }, personalLimit);

    function problem(req, res, status, code, detail) {
        return contracts.http.sendProblem(res, status, code, { detail, ctx: req.ov });
    }

    function notFound(req, res, code = 'report.not_found', detail = 'No such answer from the source.') {
        return problem(req, res, 404, code, detail);
    }

    // The one view store (OpenVibe.Media): every kind's views and engaged viewers, per item, per creator or per
    // site, with the Feed-preview share and a live stream's peak concurrent. Report quotes Media's numbers.
    r.get('/views', async (req, res) => {
        if (!viewsData) return problem(req, res, 503, 'report.no_views_source', 'The view store is not configured in this process.');
        const scope = ['item', 'creator', 'site'].includes(String(req.query.scope)) ? String(req.query.scope) : 'item';
        const days = normaliseDays(req.query.days);
        let out = null;
        if (scope === 'item') {
            const service = String(req.query.service || '');
            const kind = String(req.query.kind || '');
            const id = String(req.query.id || '');
            if (!/^[a-z][a-z0-9-]{1,39}$/.test(service) || !/^[a-z][a-z0-9_]{1,39}$/.test(kind) || !id) return notFound(req, res, 'report.views_ref', 'A view item is service, kind and id.');
            out = await viewsData.item({ service, kind, id, days });
        } else {
            const id = String(req.query.id || '');
            if (!id) return notFound(req, res, 'report.views_ref', `A view ${scope} is its id.`);
            out = scope === 'creator' ? await viewsData.creator(id, days) : await viewsData.site(id, days);
        }
        if (!out) return notFound(req, res, 'report.views_not_found', 'The view store did not answer for this window.');
        return res.json(out);
    });

    // The two public dimensions the room's tables use, in one answer (items, sites) — and, with ?site=, the
    // site's most-viewed items (public views; people only for the caller's own items or an admin). Public answers are
    // cached 60 s keyed by site, days and limit; an answer carrying real numbers is private, no-store.
    r.get('/views/top', async (req, res) => {
        if (!viewsData) return problem(req, res, 503, 'report.no_views_source', 'The view store is not configured in this process.');
        const rawSite = Array.isArray(req.query.site) ? req.query.site[0] : req.query.site;
        if (rawSite == null || rawSite === '') {
            const out = await viewsData.top(normaliseDays(req.query.days));
            if (!out) return notFound(req, res, 'report.views_not_found', 'The view store did not answer for this window.');
            return res.json(out);
        }
        if (!viewsTop) return problem(req, res, 503, 'report.views_unavailable', 'The view store did not answer. Try again shortly.');
        const site = siteIdOf(rawSite);
        if (!site) return notFound(req, res, 'report.views_ref', 'A view site is its id or host.');
        const rawDays = Array.isArray(req.query.days) ? req.query.days[0] : req.query.days;
        let days = 7;
        if (rawDays != null && rawDays !== '') {
            const d = Number(rawDays);
            if (d !== 7 && d !== 28) return problem(req, res, 422, 'views.invalid', 'days must be 7 or 28.');
            days = d;
        }
        const limit = clampLimit(req.query.limit);
        const viewerSubject = req.user && typeof req.user.subject_id === 'string' ? req.user.subject_id.trim() : '';
        const out = await viewsTop.top({ site, days, limit, viewerSubject: viewerSubject || null, admin: isViewsAdmin(req.user) });
        if (!out) return problem(req, res, 503, 'report.views_unavailable', 'The view store did not answer. Try again shortly.');
        if (out.hasReal) {
            res.set('Cache-Control', 'private, no-store');
            res.set('Vary', 'Origin, Authorization');
        } else {
            res.set('Cache-Control', 'public, max-age=60');
        }
        return res.json({ site: out.site, days: out.days, limit: out.limit, scanned: out.scanned, complete: out.complete, items: out.items });
    });

    // ── Creator analytics (12-16): the numbers behind the views screens ─────────────────────────────────
    //
    // Media's aggregate read with real=1 and Report's openvibe.media service token: the creator's own numbers
    // (/views/me), one item's (its creator or an admin: /views/item), a site's open totals (/views/site, cached 60 s)
    // and everything by site and by creator (Network role admin: /views/admin). Signed-in routes are private, no-store.
    // Derived numbers (previous period + change %, share by site, the funnel) come from Media's own totals.
    const viewDays = viewsDocs.viewDays;
    const viewsDown = (req, res) => problem(req, res, 503, 'report.views_unavailable', 'The view store did not answer. Try again shortly.');

    r.use(['/views/me', '/views/item', '/views/admin'], (req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    });

    r.get('/views/me', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to see your views.');
        if (!viewsData) return problem(req, res, 503, 'report.no_views_source', 'The view store is not configured in this process.');
        const days = viewDays(req.query.days);
        if (!days) return problem(req, res, 422, 'views.invalid', 'days must be 7, 30 or 90.');
        const doc = await viewsDocs.meDoc(viewsData, subject, days);
        if (!doc) return viewsDown(req, res);
        return res.json(doc);
    });

    r.get('/views/item', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to see an item\'s views.');
        if (!viewsData) return problem(req, res, 503, 'report.no_views_source', 'The view store is not configured in this process.');
        const days = viewDays(req.query.days);
        if (!days) return problem(req, res, 422, 'views.invalid', 'days must be 7, 30 or 90.');
        const ref = viewsDocs.refOf(req.query);
        if (!ref) return notFound(req, res, 'report.views_ref', 'A view item is service, kind and id.');
        const out = await viewsDocs.itemDoc(viewsData, { user, subject, ref, days });
        if (out.status === 'down') return viewsDown(req, res);
        if (out.status === 'not_found') return notFound(req, res, 'report.views_not_found', 'Nothing was counted for this item in this window.');
        if (out.status === 'denied') return problem(req, res, 403, 'capability.denied', 'Only its creator or an admin can see this item\'s numbers.');
        return res.json(out.doc);
    });

    r.get('/views/site', async (req, res) => {
        if (!viewsData) return problem(req, res, 503, 'report.no_views_source', 'The view store is not configured in this process.');
        const days = viewDays(req.query.days);
        if (!days) return problem(req, res, 422, 'views.invalid', 'days must be 7, 30 or 90.');
        const id = String(req.query.id || '').trim();
        if (!id || id.length > 200) return notFound(req, res, 'report.views_ref', 'A view site is its id.');
        const [current, previous] = await Promise.all([
            viewsData.aggregate({ scope: 'site', id, days, by_day: 1, limit: 1 }, { real: true }),
            viewsData.aggregate({ scope: 'site', id, days, offset_days: days, limit: 1 }, { real: true }),
        ]);
        if (!current || !previous) return viewsDown(req, res);
        return res.set('Cache-Control', 'public, max-age=60').json({
            site: id, days, from: current.from, to: current.to,
            totals: current.totals,
            previous: { from: previous.from, to: previous.to, totals: previous.totals },
            change_pct: viewsNumbers.changePct(current.totals, previous.totals),
            funnel: viewsNumbers.funnelOf(current.totals, previous.totals),
            by_day: current.daily || [],
        });
    });

    r.get('/views/admin', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in with an admin account to see the network\'s views.');
        if (!isViewsAdmin(user)) return problem(req, res, 403, 'capability.denied', 'An admin account is required.');
        if (!viewsData) return problem(req, res, 503, 'report.no_views_source', 'The view store is not configured in this process.');
        const days = viewDays(req.query.days);
        if (!days) return problem(req, res, 422, 'views.invalid', 'days must be 7, 30 or 90.');
        const [sites, creators, previous] = await Promise.all([
            viewsData.aggregate({ scope: 'site', days, by_day: 1, limit: 100 }, { real: true }),
            viewsData.aggregate({ scope: 'creator', days, limit: 100 }, { real: true }),
            viewsData.aggregate({ scope: 'site', days, offset_days: days, limit: 1 }, { real: true }),
        ]);
        if (!sites || !creators || !previous) return viewsDown(req, res);
        if (!viewsNumbers.validTotals(sites.totals) || !viewsNumbers.validTotals(creators.totals) || !viewsNumbers.validTotals(previous.totals)
            || !viewsNumbers.validRows(sites.rows) || !viewsNumbers.validRows(creators.rows)
            || (sites.daily != null && !viewsNumbers.validRows(sites.daily))) return viewsDown(req, res);
        return res.json({
            days, from: sites.from, to: sites.to,
            totals: sites.totals,
            previous: { from: previous.from, to: previous.to, totals: previous.totals },
            change_pct: viewsNumbers.changePct(sites.totals, previous.totals),
            funnel: viewsNumbers.funnelOf(sites.totals, previous.totals),
            by_day: sites.daily || [],
            by_site: viewsNumbers.withViewShare(sites.rows, sites.totals && sites.totals.views),
            by_creator: viewsNumbers.withViewShare(creators.rows, sites.totals && sites.totals.views),
        });
    });

    // Traffic (plan AD.40): people and bots on every site, counts only. ?days=1|7|30|90 (7 by default), ?sort=requests|bytes.
    const trafficQuery = require('../traffic/query');
    const trafficAnswer = (fn) => async (req, res) => {
        if (!trafficStore) return res.status(503).json({ error: 'traffic.unavailable', detail: 'no database here' });
        const days = trafficQuery.normaliseDays(req.query.days);
        let out;
        try { out = await fn(req, days); } catch { return res.status(503).json({ error: 'traffic.unavailable', detail: 'the counts could not be read' }); }
        if (!out) return res.status(404).json({ error: 'traffic.not_found', detail: 'nothing counted for this in the window' });
        res.set('Cache-Control', 'public, max-age=60').set('Access-Control-Allow-Origin', '*').json(out);
    };
    // ?sort=bytes ranks the bot list by bandwidth before its limit (requests otherwise); bots_sort and bots_count say how.
    require('./agent-report').mount(r,{store:trafficStore,json:true});
    r.get('/traffic', trafficAnswer((req, days) => trafficQuery.summary(trafficStore, { days, sort: req.query.sort })));
    // The last ten minutes of bots, busiest first (server/traffic/now.js): what /traffic's "Right now" shows.
    r.get('/traffic/now', (req, res) => {
        const recent = require('../traffic/now').shared;
        res.set('Cache-Control', 'public, max-age=30').set('Access-Control-Allow-Origin', '*')
            .json({ window_minutes: Math.round(recent.windowMs / 60000), heavy_rpm: recent.heavyRpm, bots: recent.top({ limit: 50 }) });
    });
    r.get('/analytics/live', (req, res) => {
        const recent = require('../traffic/now').shared;
        const body = { ...recent.activity(), bots: recent.top({ limit: 8 }).map(({ host, who, requests }) => ({ host, who, requests })) };
        const table = req.query.table == null ? null : String(req.query.table);
        if (table && table !== 'pages' && table !== 'bots') return problem(req, res, 400, 'report.invalid_table', 'Choose pages or bots.');
        res.set('Cache-Control', 'public, max-age=10');
        const name = table || 'pages';
        if (req.query.format === 'csv') return res.type('text/csv; charset=utf-8')
            .set('Content-Disposition', `attachment; filename="report-live-${name}.csv"`)
            .send(csv(body[name], name === 'bots' ? ['host', 'who', 'requests'] : ['host', 'path', 'requests']));
        return res.json(table ? { read_at: body.read_at, window_minutes: body.window_minutes, table, rows: body[table] } : body);
    });
    // The last hour a minute at a time (12-13): /traffic's Live chart refreshes from this every 15 s.
    r.get('/traffic/live', (req, res) => {
        const recent = require('../traffic/now').shared;
        const minutes = recent.pulse();
        const done = minutes.slice(-6, -1);
        const per = (k) => Math.round(done.reduce((a, m) => a + m[k], 0) / Math.max(1, done.length));
        res.set('Cache-Control', 'public, max-age=10').set('Access-Control-Allow-Origin', '*')
            .json({ minutes, a_minute: { people: per('people'), bots: per('bots'), ai: per('ai') }, as_of: new Date().toISOString() });
    });
    r.get('/traffic/sites/:host', trafficAnswer((req, days) => trafficQuery.site(trafficStore, String(req.params.host || '').toLowerCase(), { days })));
    r.get('/traffic/bots/:agent', trafficAnswer((req, days) => trafficQuery.bot(trafficStore, String(req.params.agent || '').slice(0, 80), { days })));
    // What crawlers bring back (12-23): per company, pages its bots read beside the visits its products sent.
    r.get('/traffic/returns', trafficAnswer((req, days) => trafficQuery.returns(trafficStore, { days })));
    // AI and agents daily per site (12-17, M17): referrals, twins, llms.txt, MCP discovery, proven crawlers.
    r.get('/ai-traffic', trafficAnswer((req, days) => trafficQuery.aiTraffic(trafficStore, { days })));

    r.get('/stats', async (req, res) => {
        const days = normaliseDays(req.query.days);
        // analytics.stats applies the small-count rule itself; only Network's bare answer needs it here.
        const stats = analytics ? await analytics.stats(days) : hideSmallCounts(await network.stats(days));
        if (!stats) return notFound(req, res, 'report.stats_not_found', 'The open numbers did not answer for this window.');
        return res.json(stats);
    });

    const exports = createAnalyticsExport({ network, analytics, viewsData, store: trafficStore, now });
    const analyticsAnswer = (id = null) => async (req, res) => {
        let body;
        try { body = await exports.material(req.query, id == null ? null : String(req.params.id || '')); }
        catch (err) {
            if (err instanceof RangeError) return problem(req, res, 400, 'report.invalid_period', err.message);
            throw err;
        }
        if (!body) return notFound(req, res, 'report.analytics_not_found', 'The analytics source did not answer for this period or site.');
        const table = req.query.table == null ? null : String(req.query.table);
        if (table && !Object.hasOwn(body.tables, table)) return problem(req, res, 400, 'report.invalid_table', 'Choose a table shown in this answer.');
        if (req.query.format === 'csv') {
            if (!table) return problem(req, res, 400, 'report.table_required', 'Choose a table for CSV.');
            return res.type('text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="report-${table}.csv"`)
                .send(csv(body.tables[table], COLUMNS[table]));
        }
        return res.json(table ? { period: body.period, source_at: body.source_at, table, rows: body.tables[table] } : body);
    };
    r.get('/analytics/overview', analyticsAnswer());
    r.get('/analytics/sites/:id', analyticsAnswer('site'));

    // The front door's five things people do now (plan L43): ranked from Report's own tables. Public and aggregate
    // only; a tool is a destination beside a site. Five-minute memo, so this answer is cheap for every reader.
    r.get('/popular', async (req, res) => {
        if (!popularity) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const body = await popularity.popular({ limit: req.query.limit });
        if (!body) return notFound(req, res, 'report.popular_not_found', 'The popularity numbers did not answer.');
        return res.set('Cache-Control', 'public, max-age=300').json(body);
    });

    // Which sites people who publish their site list use together (the opt-in rule in server/me-stats.js). Pair
    // counts only, and a pair below the small-group floor is left out; no person, username or subject is in it.
    r.get('/popular/co-usage', async (req, res) => {
        if (!popularity) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const body = await popularity.coUsage();
        if (!body) return notFound(req, res, 'report.popular_not_found', 'The co-usage numbers did not answer.');
        return res.set('Cache-Control', 'public, max-age=300').json(body);
    });

    // Every site's design health (plan L45 step 6): the snapshot scripts/design-health.js wrote from each site's code.
    r.get('/design-health', (req, res) => res.json(designHealth.all()));

    const aiEnvelope = (schema, data) => ({ '$schema': schema, generated_at: new Date(now()).toISOString(), ...data });
    // The leaderboard's rows join Bench's kinds and every board with OpenVibe.AI's whole catalogue: built per request they
    // took 7.7 s on average (2026-11-19). Kept a minute; past that, served (up to 30 minutes old) while one rebuild runs.
    let aiRowsKept = null, aiRowsAt = 0, aiRowsBuilding = null;
    const AI_ROWS_TTL_MS = 60_000, AI_ROWS_STALE_MS = 30 * 60_000;
    const aiRows = async () => {
        const age = Date.now() - aiRowsAt;
        if (aiRowsKept && age < AI_ROWS_TTL_MS) return aiRowsKept;
        if (!aiRowsBuilding) {
            aiRowsBuilding = buildAiRows().then((rows) => { if (rows) { aiRowsKept = rows; aiRowsAt = Date.now(); } return rows; })
                .catch(() => null).finally(() => { aiRowsBuilding = null; });
        }
        if (aiRowsKept && age < AI_ROWS_STALE_MS) return aiRowsKept;
        return aiRowsBuilding;
    };
    const buildAiRows = async () => {
        const [kindsResult, catalogueResult] = await Promise.all([bench && bench.kinds(), require('../data/ai-market').comparisonCatalogue(aiCatalogue)]);
        if (!kindsResult) return null;
        const kinds = kindsResult.data && kindsResult.data.kinds || [];
        const catalogModels = catalogueResult && catalogueResult.models || [];
        const boards = await Promise.all(kinds.map((kind) => bench.board(kind.id, 'elo')));
        const rows = [];
        for (let i = 0; i < boards.length; i += 1) {
            const board = boards[i];
            const list = board && board.data && board.data.board && board.data.board.rows || [];
            for (const entry of list) {
                const id = entry.subject || entry.model || entry.name;
                const catalogue = findCatalogModel(catalogModels, id);
                const elo = entry.elo != null && Number.isFinite(Number(entry.elo)) && Number(entry.games) !== 0 ? Number(entry.elo) : null;
                rows.push({ id, routed: catalogue ? catalogue.routed !== false : false, kind: kinds[i].id, maker: makerOf(catalogue, id), weights: catalogue && (catalogue.weights || (catalogue.open_weights == null ? null : catalogue.open_weights ? 'open' : 'closed')) || null,
                    status: catalogue && catalogue.status || 'current', uncensored: catalogue && catalogue.uncensored === true,
                    community: Boolean(catalogue && catalogue.community), rating: elo == null ? { value: null, reason: 'Bench has no rating.' } : { value: elo, interval: [entry.ci_lower ?? null, entry.ci_upper ?? null], source: 'OpenVibe.Bench', date: board.at, sample_size: entry.games ?? null },
                    benchmark: entry.score == null ? { value: null, reason: 'No benchmark score.' } : { value: entry.score, source: 'OpenVibe.Bench', date: board.at, sample_size: entry.runs ?? null },
                    provider_offers: catalogue ? catalogue.offers.map((offer) => ({ ...offer, source: { name: 'OpenVibe.AI', date: catalogueResult.generated_at || null, sample_size: offer.requests_7d ?? null } })) : [], source: { name: 'OpenVibe.Bench', date: board.at, sample_size: entry.games ?? null } });
            }
        }
        const rated = new Set(rows.map(row => findCatalogModel(catalogModels, row.id)).filter(Boolean));
        for (const model of catalogModels) {
            if (rated.has(model)) continue;
            rows.push({ id: model.slug || model.canonical, kind: model.kind || null, maker: makerOf(model),
                routed: model.routed !== false, weights: model.open_weights == null ? null : model.open_weights ? 'open' : 'closed',
                status: model.status || 'current', uncensored: Boolean(model.uncensored), community: Boolean(model.community),
                rating: { value: null, reason: 'Not rated yet.' }, benchmark: { value: null, reason: 'Not rated yet.' },
                provider_offers: model.offers || [], source: { name: 'OpenVibe.AI', date: catalogueResult.generated_at || null, sample_size: null } });
        }
        rows.sort((a, b) => (b.rating.value ?? -Infinity) - (a.rating.value ?? -Infinity) || String(a.id).localeCompare(String(b.id)));
        rows.forEach((row, index) => {
            const lo = row.rating.interval && row.rating.interval[0]; const hi = row.rating.interval && row.rating.interval[1];
            if (lo == null || hi == null) row.rank = { value: null, reason: 'Not enough data to establish a rank band.' };
            else { const overlapping = rows.filter((other) => other.rating.interval && other.rating.interval[0] != null && other.rating.interval[1] != null && other.rating.interval[0] <= hi && other.rating.interval[1] >= lo); row.rank = { min: Math.min(...overlapping.map((x) => rows.indexOf(x) + 1)), max: Math.max(...overlapping.map((x) => rows.indexOf(x) + 1)), position: index + 1, source: 'OpenVibe.Bench', date: row.source.date, sample_size: row.source.sample_size }; }
        });
        return rows;
    };

    r.get('/ai/ratings/:kind', async (req, res) => {
        if (!bench.isKindId(req.params.kind)) return problem(req, res, 422, 'report.invalid_kind', 'Use a Bench task kind.');
        const result = await bench.board(req.params.kind, 'elo');
        if (!result) return problem(req, res, 503, 'report.ai_source_unavailable', 'OpenVibe.Bench did not answer.');
        return res.set('Cache-Control', 'public, max-age=60').set('Access-Control-Allow-Origin', '*').json({ ...result.data, source_at: result.at, stale: result.stale });
    });

    r.get('/ai/leaderboard', async (req, res) => {
        const all = await aiRows();
        if (!all) return problem(req, res, 502, 'report.ai_source_unavailable', 'OpenVibe.Bench did not answer.');
        let rows = all.slice();   // the rows are shared (kept a minute): sort a copy
        const q = req.query;
        if (q.kind) rows = rows.filter((x) => x.kind === q.kind);
        if (q.maker) rows = rows.filter((x) => String(x.maker || '').toLowerCase() === String(q.maker).toLowerCase());
        if (q.weights === 'open') rows = rows.filter((x) => x.weights === 'open' || x.weights === 'open_weights');
        if (q.weights === 'closed') rows = rows.filter((x) => x.weights === 'closed');
        if (q.status === 'current') rows = rows.filter((x) => x.status === 'current');
        if (q.uncensored === 'true') rows = rows.filter((x) => x.uncensored);
        if (q.community === 'true') rows = rows.filter((x) => x.community);
        if (q.price) rows = rows.filter((x) => x.provider_offers.some((o) => o.price && o.price.out != null && (q.price === 'free' ? o.free_tier : q.price === 'low' ? Number(o.price.out) <= 1 : ['mid', 'medium'].includes(q.price) ? Number(o.price.out) > 1 && Number(o.price.out) <= 10 : q.price === 'high' ? Number(o.price.out) > 10 : false)));
        if (q.sort === 'name') rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (q.sort === 'price') rows.sort((a, b) => Math.min(...a.provider_offers.map((o) => (o.price?.out == null ? NaN : Number(o.price.out))).filter(Number.isFinite), Infinity) - Math.min(...b.provider_offers.map((o) => (o.price?.out == null ? NaN : Number(o.price.out))).filter(Number.isFinite), Infinity));
        if (q.sort === 'speed') rows.sort((a, b) => Math.min(...a.provider_offers.map((o) => (o.speed?.p50_ms == null ? NaN : Number(o.speed.p50_ms))).filter(Number.isFinite), Infinity) - Math.min(...b.provider_offers.map((o) => (o.speed?.p50_ms == null ? NaN : Number(o.speed.p50_ms))).filter(Number.isFinite), Infinity));
        const limit = Math.max(1, Math.min(100, Number(q.limit) || 25)); const offset = Math.max(0, Number(q.cursor) || 0);
        if (q.format === 'csv') {
            const csv = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
            const lines = [['id', 'maker', 'rating', 'rank_min', 'rank_max', 'source', 'date', 'sample_size'], ...rows.map((x) => [x.id, x.maker, x.rating && x.rating.value, x.rank && x.rank.min, x.rank && x.rank.max, x.source && x.source.name, x.source && x.source.date, x.source && x.source.sample_size])];
            return res.type('text/csv; charset=utf-8').send(lines.map((line) => line.map(csv).join(',')).join('\r\n'));
        }
        return res.json(aiEnvelope('report.ai-leaderboard@1', { count: rows.length, rows: rows.slice(offset, offset + limit), next_cursor: offset + limit < rows.length ? String(offset + limit) : null }));
    });
    r.get('/ai/models/:id', async (req, res) => {
        const result = bench && await bench.modelDetail(req.params.id);
        if (!result) return notFound(req, res, 'report.ai_model_not_found', 'No public Bench model by that id.');
        const rows = await aiRows(); const ranking = rows && rows.filter((x) => x.id === req.params.id);
        return res.json(aiEnvelope('report.ai-model@1', { ...result.data, ratings: ranking || [], source: { name: 'OpenVibe.Bench', date: result.at, sample_size: result.data.runs ?? null } }));
    });
    r.get('/ai/providers', async (_req, res) => {
        const data = await require('../data/ai-market').comparisonCatalogue(aiCatalogue);
        if (!data) return problem(_req, res, 502, 'report.ai_source_unavailable', 'OpenVibe.AI did not answer with provider metrics.');
        const providers = data.models.flatMap((model) => (model.offers || []).map((offer) => {
            const evidence = { name: 'OpenVibe.AI', date: offer.observed_at || data.generated_at, sample_size: offer.requests_7d ?? null };
            return { ...offer, model: model.slug, routed: offer.routed !== false, error_rate: offer.uptime == null ? { value: null, reason: 'Not enough provider attempts to calculate an error rate.' } : { value: Math.max(0, 1 - Number(offer.uptime)), source: evidence, derivation: '1 - uptime' },
                tokens_per_second: { value: offer.routed === false ? null : offer.speed?.tokens_per_second ?? null, reason: offer.routed === false ? 'Not routed here' : 'Not measured yet' },
                ttft_ms: { value: offer.routed === false ? null : offer.speed?.ttft_ms ?? null, reason: offer.routed === false ? 'Not routed here' : 'Not measured yet' }, source: evidence };
        }));
        return res.json(aiEnvelope('report.ai-providers@1', { generated_at: data.generated_at, stale: data.stale || false, metadata: data.metadata || null, providers }));
    });
    r.get('/ai/compare', async (req, res) => {
        const ids = String(req.query.models || '').split(',').filter(Boolean).slice(0, 4);
        const models = await Promise.all(ids.map(async (id) => { const value = bench && await bench.modelDetail(id); return value ? { ...value.data, source: { name: 'OpenVibe.Bench', date: value.at, sample_size: value.data.runs ?? null } } : { id, model: null, reason: 'No public Bench data for this model.' }; }));
        return res.json(aiEnvelope('report.ai-compare@1', { models }));
    });
    r.get('/ai/picks', async (_req, res) => {
        const rows = await aiRows(); if (!rows) return problem(_req, res, 502, 'report.ai_source_unavailable', 'OpenVibe.Bench did not answer.');
        const best = rows.find((x) => x.rating.value != null) || null;
        const cheapest = rows.filter((x) => x.provider_offers.some((o) => o.price && o.price.out != null)).sort((a, b) => Number(a.provider_offers[0].price.out) - Number(b.provider_offers[0].price.out))[0] || null;
        const value = rows.filter((x) => x.rating.value != null && x.provider_offers.some((o) => o.price && Number(o.price.out) > 0)).sort((a, b) => Number(a.provider_offers.find((o) => o.price && Number(o.price.out) > 0).price.out) / a.rating.value - Number(b.provider_offers.find((o) => o.price && Number(o.price.out) > 0).price.out) / b.rating.value)[0] || null;
        const fastest = rows.filter((x) => x.provider_offers.some((o) => Number.isFinite((o.speed?.p50_ms == null ? NaN : Number(o.speed.p50_ms))))).sort((a, b) => Math.min(...a.provider_offers.map((o) => (o.speed?.p50_ms == null ? NaN : Number(o.speed.p50_ms))).filter(Number.isFinite)) - Math.min(...b.provider_offers.map((o) => (o.speed?.p50_ms == null ? NaN : Number(o.speed.p50_ms))).filter(Number.isFinite)))[0] || null;
        const picks = [{ id: 'overall', model: best, why: best ? 'Highest Bench rating.' : 'Not enough data.' }, { id: 'value', model: value, why: value ? 'Bench rating relative to listed provider output price.' : 'Not enough paired rating and price data.' }, { id: 'fastest', model: fastest, why: fastest ? 'Lowest measured p50 response time.' : 'Not enough measured speed data.' }];
        for (const id of ['open', 'code', 'writing', 'uncensored', 'free']) {
            const model = rows.find((x) => id === 'open' ? x.weights === 'open' : id === 'uncensored' ? x.uncensored : id === 'free' ? x.provider_offers.some((o) => o.free_tier) : x.kind === id) || null;
            picks.push({ id, model, why: model ? 'Based on currently available public source data.' : `Not enough source data to establish a ${id} pick.` });
        }
        return res.json(aiEnvelope('report.ai-picks@1', { picks }));
    });
    r.get('/design-health/:site', (req, res) => {
        const site = designHealth.site(req.params.site);
        if (!site) return notFound(req, res, 'report.design_site_not_found', 'No site by that name in the design health snapshot.');
        const { generated_at, rules, weights, kept } = designHealth.all();
        return res.json({ generated_at, rules, weights, kept, site });
    });

    r.get('/rundown', async (req, res) => {
        const rundown = await live.rundown();
        if (!rundown) return notFound(req, res, 'report.rundown_not_found', 'OpenVibe.Live did not answer with The Rundown.');
        return res.json(rundown);
    });

    r.get('/rundown/topics', async (req, res) => {
        const topics = await live.topics();
        if (!topics) return notFound(req, res, 'report.topics_not_found', 'OpenVibe.Live did not answer with the topics.');
        return res.json(topics);
    });

    r.get('/rundown/t/:slug', async (req, res) => {
        const { slug } = req.params;
        if (!isSlug(slug)) return notFound(req, res, 'report.topic_not_found', 'No such topic.');
        const topic = await live.topic(slug);
        if (!topic) return notFound(req, res, 'report.topic_not_found', 'No such topic.');
        return res.json(topic);
    });

    r.get('/after-show/:streamId', async (req, res) => {
        if (!isStreamId(req.params.streamId)) return notFound(req, res, 'report.recap_not_found', 'No such after-show report.');
        const recap = await live.recap(streamIdOf(req.params.streamId));
        if (!recap) return notFound(req, res, 'report.recap_not_found', 'No such after-show report.');
        return res.json(recap);
    });

    r.get('/c/:username', async (req, res) => {
        const { username } = req.params;
        if (!isUsername(username)) return notFound(req, res, 'report.channel_not_found', 'No such channel.');
        if (config.identityHandles) res.set('Cache-Control', 'private, no-store');
        const identity = config.identityHandles ? await network?.resolveName?.(username) : null;
        if (config.identityHandles && !identity) return notFound(req, res, 'report.channel_not_found', 'No such channel.');
        const recaps = identity ? await live.channelBySubject(identity.subject_id, 'recaps') : await live.channelRecaps(username);
        if (!recaps) return notFound(req, res, 'report.channel_not_found', 'No such channel.');
        return res.json(recaps);
    });

    // ── A person's own numbers (the owner, 2026-11-09) ─────────────────────────────────────────────────
    //
    // GET /api/v1/me/stats answers the person the session names, with every section a source answered for. The
    // per-section switches are the person's own; a section is absent until a source gives it, never a zero. A public
    // reader gets only what the person published, from their last snapshot (GET /api/v1/u/:name/stats).
    r.get('/me/stats', async (req, res) => {
        const user = req.user;
        if (!user || !user.subject_id) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to see your own numbers.');
        if (!meStats) return problem(req, res, 503, 'report.no_me_stats', 'Your numbers are not available in this process.');
        try {
            const body = await meStats.compute({ user, token: req.token, days: normaliseDays(req.query.days) });
            // The published contract is closed: the AI section's evidence stays with the pages that render it.
            return res.json(contractDocument(body));
        } catch (err) {
            log.error('[OpenVibe.Report] the personal stats failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.me_stats_failed', 'Your numbers could not be read.');
        }
    });

    // The per-section switch. It is the one route that changes something: it writes only this subject's row and
    // answers the recomputed document, so the page can show what is public now.
    r.put('/me/stats/published', express.json({ limit: '4kb' }), async (req, res) => {
        const user = req.user;
        if (!user || !user.subject_id) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to publish your numbers.');
        if (!sameOrigin(req)) return problem(req, res, 403, 'report.csrf', 'Cross-site request refused.');
        if (!meStats) return problem(req, res, 503, 'report.no_me_stats', 'Your numbers are not available in this process.');
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const published = body.published;
        if (!published || typeof published !== 'object' || Array.isArray(published)) {
            return problem(req, res, 422, 'report.me_stats_invalid', 'published must name every section.');
        }
        const switches = {};
        for (const key of meStats.SECTIONS) {
            if (typeof published[key] !== 'boolean') return problem(req, res, 422, 'report.me_stats_invalid', `published.${key} must be true or false.`);
            switches[key] = published[key];
        }
        try {
            const out = await meStats.setPublished({ user, token: req.token, days: normaliseDays(body.days), published: switches });
            return res.json(contractDocument(out));
        } catch (err) {
            log.error('[OpenVibe.Report] the stats switches failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.me_stats_failed', 'Your public settings could not be saved.');
        }
    });

    // A person's published numbers. Only the sections they published are here; a person who has published nothing is
    // a 404 to a stranger, exactly as if they had never made a page. The answer is the owner's last snapshot.
    r.get('/u/:name/stats', async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        const name = String(req.params.name || '');
        if (!isUsername(name)) return notFound(req, res, 'report.person_stats_not_found', 'No such person.');
        if (!meStats) return problem(req, res, 503, 'report.no_me_stats', 'Public numbers are not available in this process.');
        try {
            const body = await meStats.publicFor(name);
            if (!body || !meStats.anyPublished(body.published)) return notFound(req, res, 'report.person_stats_not_found', 'No public numbers for that person.');
            return res.json(contractDocument(body));
        } catch (err) {
            log.error('[OpenVibe.Report] the public stats failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.me_stats_failed', 'Those numbers could not be read.');
        }
    });

    // The caller's own session reports of the last days (Today's "Your agents this week", S7). The list is the
    // person's alone: a signed-out reader is 401, never a list of everybody's public reports.
    r.get('/me/session-reports', async (req, res) => {
        if (!sessionReports) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const viewer = sharing.viewerOf(req.user);
        if (!viewer) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to read your agents.');
        const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
        const from = now() - days * 24 * 60 * 60_000;
        const reports = (await sessionReports.listForOwner(viewer.subject.id, { limit: 200 }))
            .filter((r) => { const at = Date.parse(r.created_at); return !Number.isFinite(at) || at >= from; });
        return res.json({ days, reports });
    });

    // The caller's one unread report (DESK-04): how many reports they have not opened yet, and the newest as the single
    // item the Dock shows. Opening the report clears it, from the report or through the Dock's link, so Report keeps
    // the only copy of what was read. The owner's alone: signed out is 401.
    r.get('/me/session-reports/unread', async (req, res) => {
        if (!sessionReports) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const viewer = sharing.viewerOf(req.user);
        if (!viewer) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to read your agents.');
        return res.json(await sessionReports.unreadFor(viewer.subject.id));
    });

    // ── Session reports (Agent Streams S3), in the sharing system's four audiences ─────────────────────
    //
    // The share row decides through canView, exactly as the page does: a report of Specific people is a 404 for a
    // signed-in person who is not on the list, and for everyone signed out. A report that is not in Everyone is never
    // cached in a shared cache; its answer is private and never stored.
    r.get('/session-reports/:id', async (req, res) => {
        if (!sessionReports) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const rep = await sessionReports.get(String(req.params.id || ''));
        if (!rep) return notFound(req, res, 'report.session_not_found', 'No such report.');
        const viewer = sharing.viewerOf(req.user);
        if (!(await sharing.canView(viewer, rep))) return notFound(req, res, 'report.session_not_found', 'No such report.');
        const audience = await sharing.audienceOf(rep);
        if (audience !== 'public') res.set('Cache-Control', 'private, no-store');
        const revisions = typeof sessionReports.revisions === 'function' ? await sessionReports.revisions(rep.id) : [];
        return res.json({ ...rep, audience, revisions });
    });

    // The reports a reader may see: Everyone's, plus the caller's own (a list never shows a hidden item, not even as a
    // count). The public part is what the Rundown's section and the sitemap read.
    r.get('/session-reports', async (req, res) => {
        if (!sessionReports) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const viewer = sharing.viewerOf(req.user);
        const publicOnes = await sessionReports.listPublic({ limit: 50 });
        const mine = viewer ? (await sessionReports.listForOwner(viewer.subject.id, { limit: 50 })).filter((r) => !publicOnes.some((p) => p.id === r.id)) : [];
        if (viewer) res.set('Cache-Control', 'private, no-store');
        return res.json({
            reports: [...publicOnes.map((r) => ({ ...r, audience: 'public' })), ...mine],
        });
    });

    // The new AI results, as JSON: the same public runs the /ai/feed.xml RSS carries. Only Bench's own rows; a
    // result with no run is not in it.
    r.get('/ai/results', async (req, res) => {
        if (!bench) return problem(req, res, 503, 'report.no_bench', 'Bench is not configured in this process.');
        const [runs, overview] = await Promise.all([bench.runs({ limit: 50 }), bench.overview()]);
        const list = runs && runs.data && Array.isArray(runs.data.runs) ? runs.data.runs : null;
        if (!list) return problem(req, res, 502, 'report.bench_unavailable', 'Bench did not answer with its runs.');
        const titles = new Map((overview && overview.data && Array.isArray(overview.data.list) ? overview.data.list : []).map((b) => [b.id, b.title]));
        const results = list.map((run) => ({
            id: run.id, benchmark_id: run.benchmark_id, benchmark: titles.get(run.benchmark_id) || null,
            model: run.model, score: run.score, cost_usd: run.cost_usd, ms: run.ms, provenance: run.provenance,
            created_at: run.created_at, url: `${String(config.baseUrl || 'https://openvibe.report').replace(/\/+$/, '')}/ai/${encodeURIComponent(run.benchmark_id)}`,
        }));
        return res.json({ count: results.length, generated_at: new Date(now()).toISOString(), results });
    });

    // ── The AI meter (plan L40 and L41) ─────────────────────────────────────────────
    //
    // The public totals: the tokens, the cache's share, the own-key share and the spend by week. No person, no
    // site and no key is in it. The OpenVibe-Unresolved header says what the totals may leave out (every day, as the
    // totals are summed): the body is the closed report.ai-usage-open-result@1. A failed read of it is a 500, never
    // a total sent as complete.
    r.get('/ai/usage/open', async (req, res) => {
        if (!aiUsage) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        try {
            const body = await aiUsage.openTotals({ from: req.query.from || null, to: req.query.to || null });
            const unresolved = await aiUsage.unresolved({});
            return res.set(UNRESOLVED_HEADER, unresolvedHeader(unresolved)).set('Access-Control-Expose-Headers', UNRESOLVED_HEADER).json(body);
        } catch (err) {
            log.error('[OpenVibe.Report] the open AI totals failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.ai_usage_failed', 'The AI totals could not be read.');
        }
    });

    // The meter across everyone: a service token with report.ai_usage.read, and nothing else.
    r.get('/ai/usage', async (req, res) => {
        if (!aiUsage) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const v = await serviceAuth.authenticate(req);
        if (!v.ok) return problem(req, res, v.status, v.code, v.detail);
        if (!serviceAuth.hasCap(v.claims, CAPS.aiUsageRead)) {
            return problem(req, res, 403, 'capability.denied', 'report.ai_usage.read is not granted to this token.');
        }
        const group = String(req.query.group || 'day');
        if (!GROUPS.includes(group)) return problem(req, res, 422, 'ai.invalid', 'group must be one of ' + GROUPS.join(', '));
        try {
            const window = { from: req.query.from || null, to: req.query.to || null, subject: req.query.subject || null };
            const { rows, unpriced } = await aiUsage.usageWithEvidence({ ...window, group });
            // Beside the closed report.ai-usage-result body, never in it: what the totals may leave out, for the same
            // window and person, and on the effort group the rungs whose cost per call is only a floor or not known.
            const unresolved = await aiUsage.unresolved(window);
            res.set('Cache-Control', 'no-store').set(UNRESOLVED_HEADER, unresolvedHeader(unresolved));
            if (group === 'effort') res.set(UNPRICED_HEADER, unpricedHeader(unpriced));
            return res.json({ group, usage: rows, totals: aiUsage.totalsOf(rows) });
        } catch (err) {
            log.error('[OpenVibe.Report] the AI usage rows failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.ai_usage_failed', 'The AI usage rows could not be read.');
        }
    });

    // The AI performance rows (plan L40/L41, report.ai-performance@1): public for model, provider and operation,
    // with a floor of 20 calls and no system, task or person in the answer. System, task, place and harness are for
    // staff: a signed-in person with staff.site.view (the HTML staff gate) or a Network service token with
    // report.ai_usage.read (the JSON operator gate), and those answers are never cached.
    r.get('/ai/performance', async (req, res) => {
        if (!aiUsage) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const group = String(req.query.group || 'model');
        if (!PERFORMANCE_GROUPS.includes(group)) {
            return problem(req, res, 422, 'ai.invalid', 'group must be one of ' + PERFORMANCE_GROUPS.join(', '));
        }
        const staffGroup = !PUBLIC_GROUPS.includes(group);
        const roleStaff = Boolean(req.user && contracts.staff.can(req.user, 'staff.site.view'));
        let staff = roleStaff;
        let denied = null;
        if (!staff) {
            const v = await serviceAuth.authenticate(req);
            if (v.ok && serviceAuth.hasCap(v.claims, CAPS.aiUsageRead)) staff = true;
            else if (v.ok) denied = { status: 403, code: 'capability.denied', detail: 'report.ai_usage.read is not granted to this token.' };
            else if (!req.user && v && v.status && v.status !== 401) denied = v;
        }
        if (staffGroup && !staff) {
            res.set('Cache-Control', 'private, no-store');
            if (req.user) return problem(req, res, 403, 'capability.denied', 'staff.site.view is not granted to this account.');
            if (denied) return problem(req, res, denied.status, denied.code, denied.detail);
            return problem(req, res, 401, 'auth.sign_in_required', 'Sign in with a staff account, or use a service token with report.ai_usage.read, for this AI performance group.');
        }
        const days = Number(req.query.days == null ? 30 : req.query.days);
        if (![7, 30, 90].includes(days)) return problem(req, res, 422, 'ai.invalid', 'days must be 7, 30 or 90');
        const filters = {};
        for (const key of PERFORMANCE_FILTERS) {
            const raw = req.query[key];
            if (raw === undefined) continue;
            if (!staff && !PUBLIC_FILTERS.includes(key)) {
                res.set('Cache-Control', 'private, no-store');
                return problem(req, res, 403, 'capability.denied', key + ' is a staff filter.');
            }
            if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) {
                return problem(req, res, 422, 'ai.invalid', 'filter ' + key + ' must be one non-empty value of at most 200 characters');
            }
            filters[key] = raw;
        }
        const to = new Date(now()).toISOString().slice(0, 10);
        const from = new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * 86400000).toISOString().slice(0, 10);
        try {
            const rows = await aiUsage.performance({ group, from, to, filters, minCalls: staffGroup ? 0 : PUBLIC_CALL_FLOOR });
            if (staff) res.set('Cache-Control', 'private, no-store');
            return res.json({ group, range: { from, to }, rows });
        } catch (err) {
            if (err instanceof RangeError) return problem(req, res, 422, 'ai.invalid', err.message);
            log.error('[OpenVibe.Report] the AI performance rows failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.ai_usage_failed', 'The AI performance rows could not be read.');
        }
    });

    // The person's own rows (plan L41 R1). The subject is the signed-in person from Report's sso session (cookie or
    // bearer), never the query; signed out is 401. The last 30 days by default, 400 at most; raw records answer a
    // range inside the 90-day retention and the roll-ups the part beyond it. Private: the /me middleware above sets
    // private, no-store and the tighter limit, and the answer adds the lines worked out from its own numbers.
    r.get('/me/ai/usage', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to see your own AI usage.');
        if (!aiUsage) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const group = String(req.query.group || 'day');
        if (!PERSON_GROUPS.includes(group)) return problem(req, res, 422, 'ai.invalid', 'group must be one of ' + PERSON_GROUPS.join(', '));
        try {
            const body = await aiUsage.forPerson({ from: req.query.from || null, to: req.query.to || null, group, subject, now: now() });
            // The published contract is closed: the window and the evidence stay out of the body (the insights say it).
            return res.json(contractBody(body));
        } catch (err) {
            if (err instanceof RangeError) return problem(req, res, 422, 'ai.invalid', err.message);
            log.error('[OpenVibe.Report] the personal AI usage rows failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.ai_usage_failed', 'Your AI usage could not be read.');
        }
    });

    // Your largest AI jobs as JSON (plan 107): the same read as the /you table, the costliest single calls from the
    // raw records, for the person the session names and never the query. `from`/`to` as on /me/ai/usage (the raw
    // records reach back 90 days and the answer says where it starts); `limit` 1 to 10, 5 by default as on the page.
    // A failed read is a 500, never an empty list.
    r.get('/me/ai/largest', async (req, res) => {
        const user = req.user;
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!subject) return problem(req, res, 401, 'auth.sign_in_required', 'Sign in to see your own AI jobs.');
        if (!aiUsage || typeof aiUsage.largestForPerson !== 'function') return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const rawLimit = req.query.limit == null ? '5' : String(req.query.limit);
        if (!/^(10|[1-9])$/.test(rawLimit)) return problem(req, res, 422, 'ai.invalid', 'limit must be a whole number from 1 to 10');
        try {
            const body = await aiUsage.largestForPerson({ from: req.query.from || null, to: req.query.to || null, limit: Number(rawLimit), subject, now: now() });
            return res.json(body);
        } catch (err) {
            if (err instanceof RangeError) return problem(req, res, 422, 'ai.invalid', err.message);
            log.error('[OpenVibe.Report] the personal largest AI jobs failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.ai_usage_failed', 'Your largest AI jobs could not be read.');
        }
    });

    // The AI Exchange (plan G-P9): Billing's settlements, summed by day, resolved model and provider access. Only
    // when REPORT_AI_EXCHANGE is on, and only for the staff gate the AI meter already uses. Aggregates only: no
    // person, no project, no prompt. Report never sets a rate, a price or a balance.
    r.get('/ai/exchange', async (req, res) => {
        if (!config.aiExchange || !config.aiExchange.enabled) return notFound(req, res, 'route.not_found', 'No such API route.');
        if (!aiExchange) return problem(req, res, 503, 'report.no_database', 'Report has no database in this process.');
        const v = await serviceAuth.authenticate(req);
        if (!v.ok) return problem(req, res, v.status, v.code, v.detail);
        if (!serviceAuth.hasCap(v.claims, CAPS.aiUsageRead)) {
            return problem(req, res, 403, 'capability.denied', 'report.ai_usage.read is not granted to this token.');
        }
        try {
            const body = await aiExchange.analytics({ from: req.query.from || null, to: req.query.to || null });
            return res.set('Cache-Control', 'no-store').json(body);
        } catch (err) {
            if (err instanceof RangeError) return problem(req, res, 422, 'ai.invalid', err.message);
            log.error('[OpenVibe.Report] the AI Exchange aggregates failed:', err && err.message ? String(err.message).slice(0, 200) : err);
            return problem(req, res, 500, 'report.ai_exchange_failed', 'The AI Exchange aggregates could not be read.');
        }
    });

    r.use((req, res) => notFound(req, res, 'route.not_found', 'No such API route.'));
    return r;
}

module.exports = { createApi };
