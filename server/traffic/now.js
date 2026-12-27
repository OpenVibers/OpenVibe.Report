'use strict';
/**
 * The last ten minutes of bot traffic, per site and bot, in memory (plan AD.40 step 4: "alerts when a bot hammers a
 * site"). The traffic collector adds every request it reads; people and our own probes are left out. /traffic's
 * "Right now", /api/v1/traffic/now and the report_traffic_bot_rpm gauge (the host's OpenVibeBotHammering alert) read
 * it. Nothing is kept across a restart: the collector's next pass fills it again from the log's newest lines, and a
 * line older than the window is never counted.
 *
 *   add(row)                 { t, host, who, agent, status } from the collector
 *   top({ minRpm, limit })   [{ host, who, agent, requests, rpm, refused, errors, heavy }] busiest first
 *   pulse()                  the last hour a minute at a time, people, bots and AI apart (12-13, the owner: "add live
 *                            data and better graphs"): [{ t, people, bots, ai }] oldest first, the last minute still counting
 */
const WINDOW_MS = 10 * 60 * 1000;
const MINUTE = 60 * 1000;
/** A bot over this many requests a minute on one site, averaged over the window, is "heavy" (the alert's line). */
const HEAVY_RPM = 600;
const MAX_KEYS = 5000;   // per minute: a flood of made-up user agents cannot grow this without end
const MIN_PUBLIC_PAGE_REQUESTS = 5;

function createNowWindow({ windowMs = WINDOW_MS, heavyRpm = HEAVY_RPM, now = () => Date.now() } = {}) {
    const minutes = new Map();   // minute start (ms) → Map(`${host}\u0001${agent}` → counts)
    const beats = new Map();     // minute start (ms) → { people, bots, ai } for the last hour; OpenVibe's own calls left out
    const pageBeats = new Map(); // minute start → grouped page requests; no person identifier is held
    const HOUR = 60 * MINUTE;
    function beat(r) {
        if (!r || r.who === 'own') return;
        const at = now();
        if (!(r.t > at - HOUR) || r.t > at + MINUTE) return;
        const m = Math.floor(r.t / MINUTE) * MINUTE;
        let b = beats.get(m);
        if (!b) {
            b = { people: 0, bots: 0, ai: 0 };
            beats.set(m, b);
            for (const k of beats.keys()) if (k + MINUTE <= at - HOUR) beats.delete(k);
        }
        if (r.who === 'person') b.people += 1;
        else { b.bots += 1; if (r.who === 'ai_crawler' || r.who === 'ai_assistant') b.ai += 1; }
        if (r.who === 'person' && r.kind === 'page' && r.host && r.path && r.t > at - windowMs) {
            let pages = pageBeats.get(m);
            if (!pages) { pages = new Map(); pageBeats.set(m, pages); }
            const key = `${r.host}\u0001${r.path}`;
            if (pages.has(key) || pages.size < MAX_KEYS) pages.set(key, (pages.get(key) || 0) + 1);
            for (const minute of pageBeats.keys()) if (minute + MINUTE <= at - windowMs) pageBeats.delete(minute);
        }
    }
    function pulse() {
        const at = now();
        const last = Math.floor(at / MINUTE) * MINUTE;
        const out = [];
        for (let m = last - 59 * MINUTE; m <= last; m += MINUTE) {
            const b = beats.get(m) || { people: 0, bots: 0, ai: 0 };
            out.push({ t: new Date(m).toISOString(), people: b.people, bots: b.bots, ai: b.ai });
        }
        return out;
    }

    function activity({ limit = 50 } = {}) {
        const at = now();
        const totals = new Map();
        // A minute is counted only while the whole of it is inside the window: a bucket that began before the window
        // may hold requests that have already expired, and those must never lift a page group over the public line.
        for (const [minute, pages] of pageBeats) {
            if (minute + MINUTE <= at - windowMs) { pageBeats.delete(minute); continue; }
            if (minute < at - windowMs) continue;
            for (const [key, requests] of pages) totals.set(key, (totals.get(key) || 0) + requests);
        }
        return { read_at: new Date(at).toISOString(), window_minutes: Math.round(windowMs / MINUTE),
            measure: 'person page requests', people_here_now: null,
            pages: [...totals].map(([key, requests]) => {
                const [host, path] = key.split('\u0001');
                return { host, path, requests };
            }).filter((row) => row.requests >= MIN_PUBLIC_PAGE_REQUESTS)
                .sort((a, b) => b.requests - a.requests || a.host.localeCompare(b.host))
                .slice(0, Math.max(0, limit)) };
    }

    function prune(at) {
        const floor = at - windowMs;
        for (const m of minutes.keys()) if (m + MINUTE <= floor) minutes.delete(m);
    }

    function add(r) {
        beat(r);
        if (!r || r.who === 'person' || r.who === 'own' || !r.host) return;
        const at = now();
        if (!(r.t > at - windowMs) || r.t > at + MINUTE) return;
        const m = Math.floor(r.t / MINUTE) * MINUTE;
        let bucket = minutes.get(m);
        if (!bucket) {
            bucket = new Map();
            minutes.set(m, bucket);
            prune(at);
        }
        const key = `${r.host}\u0001${r.agent || ''}`;
        let x = bucket.get(key);
        if (!x) {
            if (bucket.size >= MAX_KEYS) return;
            x = { host: r.host, who: r.who, agent: r.agent || '', requests: 0, refused: 0, errors: 0 };
            bucket.set(key, x);
        }
        x.requests += 1;
        const s = Number(r.status) || 0;
        if (s >= 400 && s < 500 && s !== 404 && s !== 410) x.refused += 1;
        else if (s >= 500) x.errors += 1;
    }

    function top({ minRpm = 0, limit = 50 } = {}) {
        const at = now();
        prune(at);
        const sum = new Map();
        for (const bucket of minutes.values()) {
            for (const [key, x] of bucket) {
                const y = sum.get(key) || { host: x.host, who: x.who, agent: x.agent, requests: 0, refused: 0, errors: 0 };
                y.requests += x.requests;
                y.refused += x.refused;
                y.errors += x.errors;
                sum.set(key, y);
            }
        }
        const span = windowMs / MINUTE;
        return [...sum.values()]
            .map((y) => ({ ...y, rpm: Math.round((y.requests / span) * 10) / 10 }))
            .map((y) => ({ ...y, heavy: y.rpm > heavyRpm }))
            .filter((y) => y.rpm >= minRpm)
            .sort((a, b) => b.requests - a.requests || a.host.localeCompare(b.host))
            .slice(0, Math.max(0, limit));
    }

    return { add, top, pulse, activity, windowMs, heavyRpm };
}

/** The process's one window: the collector writes it, the pages, the API and the gauge read it. */
const shared = createNowWindow();

module.exports = { createNowWindow, shared, HEAVY_RPM, WINDOW_MS };
