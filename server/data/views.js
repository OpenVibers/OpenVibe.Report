'use strict';

/**
 * OpenVibe.Media's view store: the one place every kind's views and engaged viewers are counted (POST /api/v1/views on
 * Media; Media's GET /api/v1/views/aggregate answers here). Report quotes the numbers, it never derives them.
 *
 * → { scope, id, days, from, to, real, rows: [{ id, service?, kind?, item_id?, site, creator, views, engaged,
 *      previews, preview_share, peak_concurrent }], totals, daily? }
 *
 * A source that does not answer is null (the page leaves the section out, never a zero); public rows are kept 60
 * seconds. Real numbers (12-16, the owner: "two viewer counts … Only show real view counts to the creators and
 * admins") are read as a first-party service: Report asks Network for a service token for audience openvibe.media
 * (the same client-credentials token Billing reads with) and sends `real=1`; a real answer is never cached and is null
 * when Media did not actually answer with the real numbers (a missing token never turns public counts into real ones).
 */
const { createServiceTokenClient } = require('openvibe-sdk/auth');
const sdkViews = require('openvibe-sdk/views');
const { trim, warn } = require('./source');

const TTL_MS = 60_000;
const MAX = 300;

function createViewsClient({ config = {}, fetchImpl = globalThis.fetch, log = console, timeoutMs = 4000, now = () => Date.now(), tokenProvider = null } = {}) {
    const baseUrl = trim(config.mediaUrl || 'http://127.0.0.1:4100');
    const cache = new Map();
    const inflight = new Map();
    let tokenClient = null;
    if (!tokenProvider && config.oauth && config.oauth.clientSecret) {
        try {
            tokenClient = createServiceTokenClient({
                network: config.networkPublicUrl || config.networkUrl || 'https://openvibe.network',
                tokenUrl: config.oauth.tokenUrl,
                clientId: config.oauth.clientId || 'report',
                clientSecret: config.oauth.clientSecret,
                audience: 'openvibe.media',
                fetch: fetchImpl,
                now,
            });
        } catch { tokenClient = null; }
    }

    async function serviceToken() {
        if (tokenProvider) return await tokenProvider();
        if (!tokenClient) return null;
        try { return await tokenClient.getToken({ audience: 'openvibe.media' }); } catch (err) {
            warn(log, `media views token failed: ${(err && err.message) || 'no token'}`);
            return null;
        }
    }

    async function fetchAggregate(query, { real = false, extra = null, timeoutMs: budgetMs = timeoutMs } = {}) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), budgetMs);
        try {
            const token = real ? await serviceToken() : null;
            if (real && !token) return null;
            // The pinned SDK (0.216.0) does not forward by_hour/people/by_kind yet; pass those Media filters through `extra`
            // by appending them to the aggregate URL the SDK requests, until the pin reaches the release that does.
            const extras = new URLSearchParams();
            for (const [k, v] of Object.entries(extra || {})) if (v != null && v !== '') extras.set(k, String(v));
            const extraKeys = [...extras.keys()];
            const sdkFetch = extraKeys.length ? async (url, init) => {
                const u = new URL(String(url));
                if (u.pathname.endsWith('/api/v1/views/aggregate')) {
                    for (const k of extraKeys) if (!u.searchParams.has(k)) u.searchParams.set(k, extras.get(k));
                }
                return await fetchImpl(u.toString(), init);
            } : fetchImpl;
            const data = await sdkViews.aggregate({ ...query, real: !!real, token, fetchImpl: sdkFetch, baseUrl, signal: ctrl.signal });
            if (!data || !Array.isArray(data.rows)) return null;
            if (real && data.real !== true) return null;
            return data;
        } catch (err) {
            if (log && typeof log.warn === 'function') log.warn('[views] Media did not answer:', err && err.message);
            return null;
        } finally { clearTimeout(timer); }
    }

    async function fetchCounts(list, real) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const token = real ? await serviceToken() : null;
            if (real && !token) return null;
            const data = await sdkViews.counts(list, { token, real: !!real, fetchImpl, baseUrl, signal: ctrl.signal });
            if (!data || !data.counts || typeof data.counts !== 'object') return null;
            return data.counts;
        } catch (err) {
            if (log && typeof log.warn === 'function') log.warn('[views] Media counts did not answer:', err && err.message);
            return null;
        } finally { clearTimeout(timer); }
    }

    /**
     * One item's watch-through (Media's GET /api/v1/views/retention, 12-16): 20 buckets, each the people whose furthest
     * point fell in that 5 % of the item. Read as a first-party service; never cached (a creator's own numbers). Null
     * when there is no token, Media refuses or does not answer.
     */
    async function fetchRetention({ service, kind, id }) {
        const token = await serviceToken();
        if (!token) return null;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const u = new URL(`${baseUrl}/api/v1/views/retention`);
            u.searchParams.set('service', service); u.searchParams.set('kind', kind); u.searchParams.set('id', String(id));
            const res = await fetchImpl(u.href, { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, signal: ctrl.signal });
            if (!res.ok) return null;
            const data = await res.json();
            const b = data && Array.isArray(data.buckets) ? data.buckets.map((x) => Math.max(0, Math.round(Number(x) || 0))) : null;
            return b && b.length === 20 ? b : null;
        } catch (err) {
            if (log && typeof log.warn === 'function') log.warn('[views] Media retention did not answer:', err && err.message);
            return null;
        } finally { clearTimeout(timer); }
    }

    async function load(query, opts = {}) {
        if (opts.real) return await fetchAggregate(query, { real: true, extra: opts.extra, timeoutMs: opts.timeoutMs });
        const key = JSON.stringify({ query, extra: opts.extra || null });
        const kept = cache.get(key);
        if (kept && now() - kept.at < TTL_MS) return kept.data;
        if (inflight.has(key)) return await inflight.get(key);
        const p = (async () => {
            const data = await fetchAggregate(query, { extra: opts.extra });
            if (data) {
                if (cache.size >= MAX) cache.clear();
                cache.set(key, { at: now(), data });
            }
            return data;
        })().finally(() => inflight.delete(key));
        inflight.set(key, p);
        return await p;
    }

    // Media's public answer has views and peak only. These are the engagement and preview counts of whole sites, never item
    // rows or creator fields, and small nonzero counts are left out like in the stats API. Only what may be published is
    // kept, for as long as a public answer is.
    const publish = (value) => Number.isSafeInteger(value) && value >= 0 && (value === 0 || value >= 5) ? value : null;
    const engaged = new Map();   // days → { at, bySite }
    async function engagedBySite(days) {
        const kept = engaged.get(days);
        if (kept && now() - kept.at < TTL_MS) return kept.bySite;
        const real = await load({ scope: 'site', days, limit: 24 }, { real: true });
        if (!real || real.real !== true || !Array.isArray(real.rows)) return new Map();
        const bySite = new Map(real.rows.map((row) => [row.site || row.id, { engaged: publish(row.engaged), previews: publish(row.previews) }]));
        if (engaged.size >= 20) engaged.clear();
        engaged.set(days, { at: now(), bySite });
        return bySite;
    }

    return {
        /** One item's numbers (service and kind name the owner and type). */
        item({ service, kind, id, days = 30, real = false, by_day = false } = {}) {
            if (!service || !kind || id == null) return null;
            return load({ scope: 'item', service, kind, id, days, ...(by_day ? { by_day: 1 } : {}) }, { real: !!real });
        },
        creator(id, days = 30, { real = false, by_day = false, offset_days = null } = {}) {
            if (!id) return null;
            return load({ scope: 'creator', id, days, ...(by_day ? { by_day: 1 } : {}), ...(offset_days ? { offset_days } : {}) }, { real: !!real });
        },
        site(id, days = 30, { real = false, by_day = false, offset_days = null } = {}) {
            if (!id) return null;
            return load({ scope: 'site', id, days, ...(by_day ? { by_day: 1 } : {}), ...(offset_days ? { offset_days } : {}) }, { real: !!real });
        },
        /**
         * Any aggregate Read media answers (scope, creator, item, by_day, offset_days, limit): real=1 with the service
         * token. `extra` carries Media aggregate filters the pinned SDK does not forward yet (by_hour, people).
         */
        aggregate(query = {}, { real = false, extra = null, timeoutMs: budgetMs = null } = {}) {
            return load({ ...query }, { real: !!real, extra, timeoutMs: budgetMs || undefined });
        },
        /** Many items' counts at once (Media /counts?refs=, 50 a call); real=1 with the service token. */
        async counts(refs, { real = false } = {}) {
            const list = (Array.isArray(refs) ? refs : []).map((r) => ({
                service: String((r && r.service) || ''), kind: String((r && r.kind) || ''), id: r && r.id != null ? String(r.id) : '',
            })).filter((r) => /^[a-z][a-z0-9-]{1,39}$/.test(r.service) && /^[a-z][a-z0-9_]{1,39}$/.test(r.kind) && r.id && r.id.length <= 200);
            const seen = new Set();
            const unique = [];
            for (const r of list) { const k = `${r.service}:${r.kind}:${r.id}`; if (!seen.has(k)) { seen.add(k); unique.push(r); } }
            if (!unique.length) return {};
            const out = {};
            for (let i = 0; i < unique.length; i += 50) {
                const part = await fetchCounts(unique.slice(i, i + 50), !!real);
                if (!part) return null;
                Object.assign(out, part);
            }
            return out;
        },
        /** One item's watch-through: 20 buckets of people by the furthest 5 % they reached, or null. */
        retention({ service, kind, id } = {}) {
            if (!/^[a-z][a-z0-9-]{1,39}$/.test(String(service || '')) || !/^[a-z][a-z0-9_]{1,39}$/.test(String(kind || '')) || id == null || String(id).length > 200) return null;
            return fetchRetention({ service, kind, id });
        },
        /** The public dimensions: items and sites. A creator list requires a service or admin read. */
        async top(days = 30) {
            const [items, sites, realBySite] = await Promise.all([
                load({ scope: 'item', days, limit: 12 }),
                load({ scope: 'site', days, limit: 24 }),
                engagedBySite(days),
            ]);
            if (!items && !sites) return null;
            const publicSites = sites && Array.isArray(sites.rows) ? {
                ...sites,
                rows: sites.rows.map((row) => {
                    const real = realBySite.get(row.site || row.id);
                    return { ...row, engaged: real ? real.engaged : null, previews: real ? real.previews : null };
                }),
            } : sites;
            return { days, items, sites: publicSites };
        },
    };
}

module.exports = { createViewsClient, TTL_MS };
