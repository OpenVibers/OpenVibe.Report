'use strict';

const { periodOf, networkOf, trafficOf, siteTrafficOf } = require('./overview');
const { hideSmallCounts } = require('./small-counts');

const COLUMNS = {
    sites: ['id', 'name', 'visitor_days', 'page_views', 'change_pct', 'engaged', 'visitor_days_partial', 'page_views_partial'],
    visitor_days: ['day', 'n'], page_views: ['day', 'n'], accounts: ['day', 'n'],
    bot_requests: ['day', 'n'], people_requests: ['day', 'n'], errors: ['day', 'n'], speed: ['day', 'n'],
    sources: ['source', 'requests'], pages: ['host', 'path', 'requests'],
    health: ['host', 'requests', 'errors', 'avg_ms'], countries: ['country', 'requests'], devices: ['device', 'requests'],
    media: ['site', 'views', 'engaged', 'previews', 'peak_concurrent'],
    media_items: ['service', 'kind', 'item_id', 'site', 'views', 'engaged', 'previews', 'peak_concurrent'],
};

function csv(rows, columns) {
    const cell = (value) => value == null ? '' : `"${String(value).replace(/"/g, '""')}"`;
    return `${columns.join(',')}\n${rows.map((row) => columns.map((key) => cell(row[key])).join(',')).join('\n')}${rows.length ? '\n' : ''}`;
}

function createAnalyticsExport({ network, analytics, viewsData, store, now = () => Date.now() }) {
    const numbers = async (days) => analytics ? analytics.stats(days) : hideSmallCounts(await network.stats(days));
    async function material(query, id = null) {
        const range = periodOf(query, now());
        const raw = await numbers(range.networkDays);
        if (!raw) return null;
        const net = networkOf(raw, range);
        const site = id == null ? null : net.sites.find((row) => row.id === id);
        if (id != null && !site) return null;
        const [traffic, mediaAnswer] = await Promise.all([
            site ? siteTrafficOf(store, range, site.host) : trafficOf(store, range),
            viewsData && range.period !== 'custom' && range.days <= 90 ? viewsData.top(range.days) : null,
        ]);
        const media = mediaAnswer && mediaAnswer.sites && Array.isArray(mediaAnswer.sites.rows) ? mediaAnswer.sites.rows : [];
        const mediaFor = (siteId) => media.find((row) => (row.site || row.id) === (siteId === 'media-hub' ? 'video' : siteId));
        const base = { period: { name: range.period, from: range.from, to: range.to, compare: range.compare },
            sources: { visitors: 'Network daily site aggregate', page_views: 'Network page counter',
                requests: 'Report nginx aggregate', media: 'Media item aggregate' }, source_at: raw.generated_at || null };
        if (site) {
            const m = mediaFor(id);
            return { ...base, site: { id: site.id, name: site.name, host: site.host },
                metrics: { visitor_days: site.unique_visitors, visitor_days_partial: !!site.visitors_partial, visitor_days_previous: range.compare && !site.visitors_partial && !site.visitors_prev_partial ? site.visitors_prev : null,
                    page_views: site.pageviews, page_views_partial: !!site.pageviews_partial, page_views_previous: site.change_pct == null ? null : site.pageviews_prev,
                    page_views_change_pct: site.change_pct, people_page_requests: traffic?.people_requests ?? null,
                    bot_requests: traffic?.bot_requests ?? null, errors: traffic?.errors ?? null, avg_ms: traffic?.avg_ms ?? null,
                    item_views: m?.views ?? null, engaged: m?.engaged ?? null, previews: m?.previews ?? null,
                    peak_concurrent: m?.peak_concurrent ?? null },
                tables: { visitor_days: site.visitors_daily || [],
                    page_views: (site.daily || []).map((p) => p.day === '2026-12-26' ? { ...p, n: null } : p),
                    people_requests: traffic?.people_daily || [], bot_requests: traffic?.bots_daily || [], errors: traffic?.errors_daily || [], speed: traffic?.speed_daily || [],
                    pages: (traffic?.pages || []).map((row) => ({ host: site.host, ...row })),
                    sources: traffic?.sources || [], countries: traffic?.countries || [], devices: traffic?.devices || [],
                    media: m ? [{ site: id, views: m.views, engaged: m.engaged, previews: m.previews, peak_concurrent: m.peak_concurrent }] : [] } };
        }
        return { ...base, metrics: { visitor_days: net.visitors, visitor_days_partial: !!net.visitors_partial, visitor_days_previous: net.visitors_prev,
            visitor_change_pct: net.visitor_change_pct, page_views: net.pageviews, page_views_partial: !!net.pageviews_partial,
            page_views_previous: net.pageviews_prev, people_page_requests: traffic?.people_requests ?? null,
            bot_requests: traffic?.bot_requests ?? null, accounts_new: net.accounts?.new ?? null, accounts_partial: !!net.accounts?.partial },
            tables: { sites: net.sites.map((row) => ({ id: row.id, name: row.name, visitor_days: row.unique_visitors,
                page_views: row.pageviews, change_pct: row.change_pct, engaged: mediaFor(row.id)?.engaged ?? null, visitor_days_partial: !!row.visitors_partial, page_views_partial: !!row.pageviews_partial })),
                visitor_days: net.visitors_daily, page_views: net.pageviews_daily,
                accounts: net.accounts?.daily || [], people_requests: traffic?.people_daily || [],
                bot_requests: traffic?.bots_daily || [], errors: traffic?.errors_daily || [], speed: traffic?.speed_daily || [],
                sources: traffic?.sources || [], pages: traffic?.pages || [], health: traffic?.health || [],
                media: media.map((row) => ({ site: row.site || row.id, views: row.views, engaged: row.engaged,
                    previews: row.previews, peak_concurrent: row.peak_concurrent })),
                media_items: mediaAnswer?.items?.rows || [] } };
    }
    return { material };
}

module.exports = { createAnalyticsExport, COLUMNS, csv };
