'use strict';

/**
 * A site's top items (Task 17, 12-16): Media's aggregate has no `by_item` (server/views/api.js only groups item by
 * creator/service/kind/item and has no site filter), so this builds the list from the site's recent public items
 * (Network's GET /api/v1/feed?site=) and Media's GET /api/v1/views/counts?refs= for the public views. Media's
 * /counts is lifetime totals, so the window (7 or 28 days) selects the site's recent items by occurred_at.
 *
 * Public answers (items ordered by public views, most-viewed first) are kept 60 s keyed by site, days and limit. The real `people` count is added only for the caller's own items, or for an admin, read from
 * Media /counts with real=1 and Report's openvibe.media service token; an answer carrying real numbers is the
 * caller's alone (the route sends private, no-store).
 */
const TTL_MS = 60_000;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const FEED_PAGE = 40;
const MAX_PAGES = 6;
const SUBJECT_RE = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;
const SERVICE_RE = /^[a-z][a-z0-9-]{1,39}$/;
const KIND_RE = /^[a-z][a-z0-9_]{1,39}$/;
const SITE_RE = /^[a-z][a-z0-9-]{0,39}$/;

/** A site id (live, community) or a host (openvibe.live, search.openvibe.network) -> the site id Media uses. */
function siteIdOf(value) {
    const raw = Array.isArray(value) ? value[0] : value;
    let s = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!s) return null;
    if (/^https?:\/\//.test(s) || s.includes('/')) {
        try { s = new URL(/^https?:/.test(s) ? s : `https://${s}`).hostname; } catch { return null; }
    }
    s = s.replace(/^www\./, '').replace(/:\d+$/, '');
    if (!s.includes('.')) {
        if (s === 'media-hub') return 'video';
        return SITE_RE.test(s) ? s : null;
    }
    if (s === 'search.openvibe.network') return 'search';
    if (s === 'openre.stream' || s.endsWith('.openre.stream')) return 'openre';
    if (s === 'openvibe.network') return 'network';
    const m = /^openvibe\.([a-z0-9-]{1,30})$/.exec(s);
    return m ? m[1] : null;
}

/** ?limit=: 10 by default, clamped to 1–50. */
function clampLimit(value, fallback = DEFAULT_LIMIT) {
    const raw = Array.isArray(value) ? value[0] : value;
    if (raw == null || raw === '') return fallback;
    const n = Number.parseInt(String(raw), 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(MAX_LIMIT, Math.max(1, n));
}

function refOfCard(card) {
    const m = /^f:([^:]+):([^:]+):(.+)$/.exec(String((card && card.id) || ''));
    if (!m) return null;
    const service = m[1], kind = m[2], id = m[3];
    if (!SERVICE_RE.test(service) || !KIND_RE.test(kind) || !id || id.length > 200) return null;
    return { service, kind, id };
}

const keyOf = (ref) => `${ref.service}:${ref.kind}:${ref.id}`;
const cleanTitle = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 300);
const creatorOf = (card) => (card && typeof card.subject === 'string' && SUBJECT_RE.test(card.subject) ? card.subject : null);

function createViewsTop({ views = null, network = null, now = () => Date.now(), log = console, ttlMs = TTL_MS } = {}) {
    const clock = typeof now === 'function' ? now : () => Date.now();
    const cache = new Map();
    const inflight = new Map();

    async function loadPublic(site, days, limit) {
        if (!network || typeof network.feed !== 'function' || !views || typeof views.counts !== 'function') return null;
        const cutoff = clock() - days * 86_400_000;
        const candidates = [];
        const seen = new Set();
        let cursor = null;
        let pages = 0;
        let sawOlder = false;
        while (pages < MAX_PAGES && !sawOlder) {
            const page = await network.feed({ site, limit: FEED_PAGE, cursor });
            if (!page) return null;
            pages++;
            for (const card of Array.isArray(page.items) ? page.items : []) {
                const at = card && card.at ? Date.parse(card.at) : NaN;
                if (Number.isFinite(at) && at < cutoff) { sawOlder = true; continue; }
                const ref = refOfCard(card);
                if (!ref) continue;
                const key = keyOf(ref);
                if (seen.has(key)) continue;
                seen.add(key);
                candidates.push({ ref, title: cleanTitle(card.title), creator: creatorOf(card) });
            }
            cursor = page.next_cursor || null;
            if (!cursor) break;
        }
        const complete = sawOlder || !cursor;
        if (!candidates.length) return { items: [], scanned: 0, complete };
        // Media's /counts takes at most 50 refs a call (server/views/api.js); views.counts reads them in batches of 50.
        const counts = await views.counts(candidates.map((c) => c.ref), { real: false });
        if (!counts) return null;
        const items = candidates.map((c) => {
            const entry = counts[keyOf(c.ref)];
            const v = entry && Number(entry.views);
            return { ref: c.ref, title: c.title, creator: c.creator, views: Number.isFinite(v) && v >= 0 ? Math.round(v) : 0 };
        });
        items.sort((a, b) => b.views - a.views);
        return { items: items.slice(0, limit), scanned: candidates.length, complete };
    }

    async function top({ site, days = 7, limit = DEFAULT_LIMIT, viewerSubject = null, admin = false } = {}) {
        const siteId = siteIdOf(site);
        if (!siteId) return null;
        const lim = clampLimit(limit);
        const key = `${siteId}|${days}|${lim}`;
        let loaded;
        const kept = cache.get(key);
        if (kept && clock() - kept.at < ttlMs) {
            loaded = kept.value;
        } else if (inflight.has(key)) {
            loaded = await inflight.get(key);
        } else {
            const p = loadPublic(siteId, days, lim).finally(() => inflight.delete(key));
            inflight.set(key, p);
            loaded = await p;
            if (loaded) {
                if (cache.size >= 300) cache.clear();
                cache.set(key, { at: clock(), value: loaded });
            }
        }
        if (!loaded) return null;
        const out = loaded.items.map((it) => ({ ref: { ...it.ref }, title: it.title, creator: it.creator, views: it.views }));
        const viewer = typeof viewerSubject === 'string' && SUBJECT_RE.test(viewerSubject.trim()) ? viewerSubject.trim() : null;
        const ownKeys = new Set();
        if (viewer && !admin) for (const it of out) if (it.creator === viewer) ownKeys.add(keyOf(it.ref));
        const wantReal = !!admin || ownKeys.size > 0;
        let realMap = null;
        if (wantReal && views && typeof views.counts === 'function') {
            const refs = (admin ? out : out.filter((it) => ownKeys.has(keyOf(it.ref)))).map((it) => it.ref);
            if (refs.length) realMap = await views.counts(refs, { real: true }).catch(() => null);
        }
        let hasReal = false;
        if (realMap) {
            for (const it of out) {
                const k = keyOf(it.ref);
                if (!admin && !ownKeys.has(k)) continue;
                const entry = realMap[k];
                const people = entry && entry.real ? Number(entry.real.people) : NaN;
                if (Number.isFinite(people) && people >= 0) { it.people = Math.round(people); hasReal = true; }
            }
        }
        return { site: siteId, days, limit: lim, items: out, hasReal, scanned: loaded.scanned, complete: loaded.complete };
    }

    return { top, cache, ttlMs, now: clock };
}

module.exports = { createViewsTop, siteIdOf, clampLimit, TTL_MS, MAX_LIMIT, DEFAULT_LIMIT };
