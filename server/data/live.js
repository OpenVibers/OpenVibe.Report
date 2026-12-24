'use strict';

/**
 * OpenVibe.Live's read APIs:
 *   GET /api/rundown/            the Rundown's home: on air, the lead, streams, trending, voices, counts
 *   GET /api/rundown/topics      every topic
 *   GET /api/rundown/t/:slug     one topic and its takes
 *   GET /api/rundown/e/:id       one stream as an episode
 *   GET /api/rundown/s/:user     a streamer's episodes, topics and lines
 *   GET /api/recap/:id           an after-show report
 *   GET /api/recap/channel/:user a channel's latest reports
 *
 * Answers are held in this process (2 to 10 minutes, as each source changes); a failure answers null after
 * one short log line. Path parameters are checked here, before a request is made: a slug that cannot exist is
 * a 404 without asking Live.
 */
const { createCache } = require('./cache');
const { trim, requestJson, requestJsonMeta, isSlug, streamIdOf, isUsername, TIMEOUT_MS } = require('./source');

const SERVE_STALE_MS = 30 * 60_000;

const TTL = {
    rundown: 2 * 60_000,
    speed: 5 * 60_000,
    topics: 5 * 60_000,
    topic: 5 * 60_000,
    episode: 5 * 60_000,
    speaker: 5 * 60_000,
    // An after-show report follows its stream's Rundown episode: Live decides who sees it, and its streamer may make
    // it private at any moment. Report holds one a minute at most, and never past what Live said (see sharedRecap).
    recap: 60_000,
    channelRecaps: 60_000,
};

/**
 * opts: config ({ liveUrl }), fetchImpl, log, now, timeoutMs, cacheMax
 */
function createLiveClient({ config = {}, fetchImpl = globalThis.fetch, log = console, now = () => Date.now(), timeoutMs = TIMEOUT_MS, cacheMax = 1000 } = {}) {
    const baseUrl = trim(config.liveUrl || config.liveInternalUrl || 'http://127.0.0.1:3000');
    const cache = createCache({ max: cacheMax, now });

    // An answer past its time but expired under SERVE_STALE_MS ago is served at once while one refresh per key runs
    // behind the page: the visitor after an expiry waited for Live (/rundown at up to 1.9 s at the origin, 11-02). A
    // failed refresh leaves the stale answer to be served (and refreshed again) until it is too old.
    const refreshing = new Map();
    async function load(key, path, ttl, label) {
        const data = await requestJson(`${baseUrl}${path}`, { fetchImpl, log, timeoutMs, label });
        if (data === null) return null;
        return cache.set(key, data, ttl);
    }
    async function cached(key, path, ttl, label) {
        const hit = cache.get(key);
        if (hit !== undefined) return hit;
        const stale = cache.peek(key, SERVE_STALE_MS);
        if (stale !== undefined) {
            if (!refreshing.has(key)) refreshing.set(key, load(key, path, ttl, label).catch(() => null).finally(() => refreshing.delete(key)));
            return stale;
        }
        return load(key, path, ttl, label);
    }

    /**
     * The Rundown pages carry episode titles, takes and streamer data whose audience Live can tighten at any moment.
     * Live answers every Rundown read with no-store and evaluates the sharing row for that reader, so Report asks
     * Live on every read and never keeps a copy: a 404 or a failed read is empty at once (no stale or cached public
     * copy left behind). Only the non-personal speed summary below uses the timed cache.
     */
    async function freshRead(path, label) {
        const res = await requestJsonMeta(`${baseUrl}${path}`, { fetchImpl, log, timeoutMs, label });
        return res.status === 404 ? null : (res.data || null);
    }

    function rundown() {
        return freshRead('/api/rundown/', 'live rundown');
    }

    function topics() {
        return freshRead('/api/rundown/topics', 'live topics');
    }

    /** What real visitors felt on Live (GET /api/rum/summary): p75s per page kind and device, numbers only. */
    function speed() {
        return cached('rum:summary', '/api/rum/summary', TTL.speed, 'live speed');
    }

    /** The same for the last 24 hours only (Live's ?since, 11-29), from the top of the hour so the answer caches. */
    function speedDay() {
        const since = new Date(Math.floor((Date.now() - 86400000) / 3600000) * 3600000).toISOString();
        return cached('rum:summary:day', `/api/rum/summary?since=${encodeURIComponent(since)}`, TTL.speed, 'live speed day');
    }

    function topic(slug) {
        if (!isSlug(slug)) return null;
        return freshRead(`/api/rundown/t/${encodeURIComponent(slug)}`, 'live topic');
    }

    function episode(streamId) {
        const id = streamIdOf(streamId);
        if (!id) return null;
        return freshRead(`/api/rundown/e/${id}`, 'live episode');
    }

    function speaker(username) {
        if (!isUsername(username)) return null;
        return freshRead(`/api/rundown/s/${encodeURIComponent(username)}`, 'live speaker');
    }

    /**
     * An after-show report, held for a minute and only when Live marked the answer public.
     *
     * Report shows these as Live decided them (the streamer's Rundown episode is the audience), so it must never widen
     * one: an answer Live did not mark `public` - a per-person view, a no-store - is returned to this reader and not
     * kept. A 404 is a miss, not an answer: the entry is emptied, so a report its streamer just made private leaves at
     * once instead of being served from a copy for the rest of the minute, and the next read asks Live again. No stale
     * copy is ever served here (cached() does that for the Rundown's own lists, which nobody hides): one failure is
     * null, and the page says what it always says when Live cannot answer.
     */
    async function sharedRecap(key, path, ttl, label) {
        const hit = cache.get(key);
        if (hit !== undefined) return hit;
        cache.delete(key);
        const res = await requestJsonMeta(`${baseUrl}${path}`, { fetchImpl, log, timeoutMs, label });
        if (res.status === 404) {
            cache.delete(key);
            return null;
        }
        if (!res.data || !/\bpublic\b/i.test(String(res.cacheControl || ''))) return null;
        return cache.set(key, res.data, ttl);
    }

    function recap(streamId) {
        const id = streamIdOf(streamId);
        if (!id) return null;
        return sharedRecap(`recap:${id}`, `/api/recap/${id}`, TTL.recap, 'live recap');
    }

    function channelRecaps(username) {
        if (!isUsername(username)) return null;
        const key = username.toLowerCase();
        return sharedRecap(`recaps:channel:${key}`, `/api/recap/channel/${encodeURIComponent(username)}`, TTL.channelRecaps, 'live channel recaps');
    }

    async function channelBySubject(subject, kind) {
        if (typeof subject !== 'string' || !/^usr_[0-9A-HJKMNP-TV-Z]{26}$/.test(subject)) return null;
        const which = kind === 'speaker' ? 'rundown/s' : 'recap/channel';
        const result = await requestJsonMeta(`${baseUrl}/api/${which}/by-subject/${encodeURIComponent(subject)}`, {
            fetchImpl, log, timeoutMs, label: 'live channel by immutable account',
        });
        if (result.status !== 200) return null;
        const actual = kind === 'speaker' ? result.data?.user?.subject_id : result.data?.subject_id;
        return actual === subject ? result.data : null;
    }

    return { rundown, topics, speed, speedDay, topic, episode, speaker, recap, channelRecaps, channelBySubject, cache, baseUrl, ttlMs: TTL, settled: () => Promise.all([...refreshing.values()]) };
}

/**
 * Whether an episode Live answered is for Everyone (the sharing system's `public` audience, openvibe-sdk/share): Live
 * names the episode's effective audience, the stricter of its own setting and its recording's. Only such an answer may
 * leave Report as a public, cacheable, indexed copy. Live also answers an anonymous read of an episode shared with
 * Anyone with the link; that one, and one naming no audience (an older Live, a missing field), is for the reader who
 * holds the link: never stored downstream and never indexed. The lists (home, topics, voices) are Everyone-only at Live
 * already, and an after-show report needs no such check: sharedRecap answers nothing unless Live called it public.
 */
function isEveryoneEpisode(answer) {
    return Boolean(answer && answer.episode && answer.episode.audience === 'public');
}

module.exports = { createLiveClient, isEveryoneEpisode, TTL };
