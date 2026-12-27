'use strict';

/**
 * OpenVibe.Network's open stats: GET /api/v1/stats?days=7|30|90.
 *
 * The answer is public counts only. It is held for five minutes in this process and a failure answers null
 * (after one short log line), never an exception: a page renders "not available", never a made-up zero.
 */
const { createCache } = require('./cache');
const { trim, requestJson, normaliseDays, TIMEOUT_MS } = require('./source');

const STATS_TTL_MS = 5 * 60_000;
// Past its time, an answer under this age is served at once while one refresh runs behind the page (2026-11-19:
// Report's home and /stats reached 8 s at p95 waiting for Network's numbers every five minutes).
const SERVE_STALE_MS = 30 * 60_000;
const STATS_WINDOWS = new Set([1, 7, 28, 30, 90, 365]);

/**
 * opts: config ({ networkUrl }), fetchImpl, log, now, timeoutMs, cacheMax
 */
function createNetworkClient({ config = {}, fetchImpl = globalThis.fetch, log = console, now = () => Date.now(), timeoutMs = TIMEOUT_MS, cacheMax = 1000, internalIdentity = null } = {}) {
    const baseUrl = trim(config.networkUrl || config.networkInternalUrl || 'http://127.0.0.1:4000');
    const cache = createCache({ max: cacheMax, now });

    const refreshing = new Map();
    async function load(window) {
        const data = await requestJson(`${baseUrl}/api/v1/stats?days=${window}`, {
            fetchImpl, log, timeoutMs, label: `network stats (${window}d)`,
        });
        if (data === null) return null;
        return cache.set(window, data, STATS_TTL_MS);
    }
    /** The numbers for the selected public stats window. A stale answer is served while it refreshes. */
    function refreshBehind(window) {
        if (!refreshing.has(window)) refreshing.set(window, load(window).catch(() => null).finally(() => refreshing.delete(window)));
    }
    // A copy Network made on an earlier UTC day covers another window (2026-12-27: a 23:59 copy was still fresh at
    // 00:01). It is still the last good copy, so it is served, but one refresh starts at once instead of at expiry.
    const earlierDay = (data) => {
        const made = data && Date.parse(data.generated_at);
        return Number.isFinite(made) && new Date(made).toISOString().slice(0, 10) < new Date(now()).toISOString().slice(0, 10);
    };
    async function stats(days) {
        const window = STATS_WINDOWS.has(Number(days)) ? Number(days) : normaliseDays(days);
        const hit = cache.get(window);
        if (hit !== undefined) {
            if (earlierDay(hit)) refreshBehind(window);
            return hit;
        }
        const stale = cache.peek(window, SERVE_STALE_MS);
        if (stale !== undefined) {
            refreshBehind(window);
            return stale;
        }
        if (refreshing.has(window)) return refreshing.get(window);
        const first = load(window).finally(() => refreshing.delete(window));
        refreshing.set(window, first);
        return first;
    }

    /**
     * The person's own cross-site history (GET /api/history), with their own Network session token. Report's sign-in
     * token is a Network user session (openvibe-sdk/sso, audience openvibe.network + report), so Network answers it.
     * Returns the rows, or null when Network cannot answer. Never cached: it is one person's and changes.
     */
    async function history(token, { limit = 200 } = {}) {
        const bearer = typeof token === 'string' ? token.trim() : '';
        if (!bearer) return null;
        const cap = Math.max(1, Math.min(200, Number(limit) || 200));
        const data = await requestJson(`${baseUrl}/api/history?limit=${cap}`, {
            fetchImpl, log, timeoutMs, label: 'network history', headers: { Authorization: `Bearer ${bearer}` },
        });
        if (!data || !Array.isArray(data.items)) return null;
        return data.items;
    }

    /** A site's recent public feed cards (Network's GET /api/v1/feed?site=): { items, next_cursor } or null. */
    async function feed({ site, limit = 40, cursor = null } = {}) {
        const q = new URLSearchParams();
        if (site) q.set('site', String(site));
        q.set('limit', String(Math.min(40, Math.max(1, Number(limit) || 40))));
        if (cursor) q.set('cursor', String(cursor));
        const data = await requestJson(`${baseUrl}/api/v1/feed?${q.toString()}`, {
            fetchImpl, log, timeoutMs, label: `network feed (${site || 'all'})`,
        });
        if (!data || !Array.isArray(data.items)) return null;
        return { items: data.items, next_cursor: data.next_cursor || null };
    }

    async function resolveName(username) {
        if (typeof username !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(username)) return null;
        const row = await requestJson(`${baseUrl}/api/v1/users/names/${encodeURIComponent(username)}`, {
            fetchImpl, log, timeoutMs: Math.min(timeoutMs, 2000), label: 'network username', headers: { 'Cache-Control': 'no-cache' },
        });
        if (!row || !/^usr_[0-9A-HJKMNP-TV-Z]{26}$/.test(row.subject_id) || !/^[a-z0-9_]{1,32}$/.test(row.current)) return null;
        return row;
    }

    let identity = internalIdentity;
    async function resolveSubjects(subjects) {
        if (!identity) identity = require('./network-json').client();
        return (await identity.json({
            method: 'POST', path: '/internal/identity/resolve-batch', json: { subject_ids: subjects },
        })).results || {};
    }

    /** Network's public user-report transparency counts, stamped with when Report read them. */
    async function transparency() {
        const data = await requestJson(`${baseUrl}/api/v1/transparency/reports`, {
            fetchImpl, log, timeoutMs, label: 'network report transparency',
        });
        if (data === null) return null;
        return { ...data, read_at: new Date(now()).toISOString() };
    }

    return { stats, history, feed, resolveName, resolveSubjects, transparency, cache, baseUrl, ttlMs: STATS_TTL_MS };
}

module.exports = { createNetworkClient, STATS_TTL_MS };
