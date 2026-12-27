'use strict';
/**
 * Report's traffic collector (plan AD.40): the host's nginx log of every request any OpenVibe site answered
 * (/var/log/nginx/ov-traffic.log: one JSON object a line, snippets/ov-traffic.conf) → report_traffic_days.
 *
 *   createTrafficCollector({ store, file, verify, log, maxBytes, landings })
 *     runOnce() → { lines, rows, skipped? }   read what is new since the saved place, count it, save the place
 *
 * The place is the file's inode and byte position, saved in the same transaction as the counts, so a pass that fails
 * counts nothing twice. When the file was rotated (nginx's logrotate: ov-traffic.log → ov-traffic.log.1), the rest of
 * the old file is read from `<file>.1` first. Only whole lines are read; a half-written last line waits for the next
 * pass. Each line keeps: the day, the site, who asked (agents.js, a crawler's claim checked by verify.js), what was asked
 * for (paths.js), the status, bytes and time. The client address is used for the check and dropped.
 */
const fs = require('fs');
const { setImmediate: yieldTurn } = require('node:timers/promises');
const { classify } = require('./agents');
const { kindOf } = require('./paths');
const { sourceOf, countryOf, AI_SOURCES } = require('./sources');
const { createIncidentLedger } = require('./incident-backfill');
// The one reader of browsers for every site and Report (openvibe-shared 4.399.0).
const { clientOf } = require('openvibe-shared/analytics/clients');

const SOURCE = 'nginx';
const MAX_PAGE_PATHS = 150;           // page sections kept per site and day; the rest are counted as '/…'
const MAX_SOURCES = 100;             // referring sites kept per site and day; the rest are '(other)'
const HOURS_KEPT_DAYS = 15;
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/i;

function readRange(file, start, end, inode) {
    const fd = fs.openSync(file, 'r');
    try {
        if (String(fs.fstatSync(fd).ino) !== String(inode)) throw new Error('Traffic log rotated during the pass.');
        const len = Math.max(0, end - start);
        const buf = Buffer.alloc(len);
        let got = 0;
        while (got < len) {
            const n = fs.readSync(fd, buf, got, len - got, start + got);
            if (!n) break;
            got += n;
        }
        return buf.subarray(0, got);
    } finally { fs.closeSync(fd); }
}

/** Whole lines of a buffer and how many bytes they used. */
function wholeLines(buf) {
    const last = buf.lastIndexOf(0x0a);
    if (last < 0) return { lines: [], used: 0 };
    return { lines: buf.subarray(0, last).toString('utf8').split('\n'), used: last + 1 };
}

function statusBucket(s) {
    if (s >= 200 && s < 300) return 'ok';
    if (s >= 300 && s < 400) return 'redirects';
    if (s === 404 || s === 410) return 'missing';
    if (s >= 400 && s < 500) return 'refused';
    if (s >= 500) return 'errors';
    return null;
}

function trafficEntry(line) {
    if (!line) return null;
    let d;
    try { d = JSON.parse(line); } catch { return null; }
    if (!d || typeof d !== 'object') return null;
    const t = Date.parse(d.t);
    const host = String(d.h || '').toLowerCase().replace(/:\d+$/, '');
    if (!Number.isFinite(t) || !HOST.test(host) || host === '_' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
    return { d, t, host };
}

// Only the external lookup may be detached on stop. Never race the transaction
// itself: its callback could otherwise continue writing after rollback.
function lookupUntilStop(work, signal) {
    if (!signal) return work;
    signal.throwIfAborted();
    let abort;
    const stopped = new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
    });
    return Promise.race([work, stopped]).finally(() => signal.removeEventListener('abort', abort));
}

function createTrafficCollector({ store, file, verify = async () => '', log = console, maxBytes = 32 * 1024 * 1024, recent = require('./now').shared, landings = false, keepAliveMs } = {}) {
    let active = null;
    const buckets = require('./agent-buckets').createBuckets(store);
    const routes = require('./route-buckets').createRouteBuckets(store);
    const pagePaths = new Map();   // `${day}|${host}` → Set of page paths already kept
    const sourceNames = new Map(); // `${day}|${host}` → Set of sources already kept

    async function knownSources(day, host) {
        const key = `${day}|${host}`;
        if (!sourceNames.has(key)) {
            const rows = await store.db.prepare('SELECT source FROM report_traffic_sources WHERE day = ?::date AND host = ?').all(day, host);
            sourceNames.set(key, new Set(rows.map((r) => r.source)));
            if (sourceNames.size > 4000) sourceNames.delete(sourceNames.keys().next().value);
        }
        return sourceNames.get(key);
    }

    async function knownPages(day, host) {
        const key = `${day}|${host}`;
        if (!pagePaths.has(key)) {
            const rows = await store.db.prepare("SELECT DISTINCT path FROM report_traffic_days WHERE day = ?::date AND host = ? AND kind = 'page'").all(day, host);
            pagePaths.set(key, new Set(rows.map((r) => r.path)));
            if (pagePaths.size > 4000) pagePaths.delete(pagePaths.keys().next().value);
        }
        return pagePaths.get(key);
    }

    /** Parsed lines → aggregated rows keyed by day, site, who, agent, verified, kind and path. */
    async function aggregate(lines, { signal, onRecent = recent ? (row) => recent.add(row) : null } = {}) {
        signal?.throwIfAborted();
        let scanned = 0;
        const parsed = [];
        const checks = new Map();   // `${address}|${agent}` → suffixes
        for (const line of lines) {
            if (signal && ++scanned % 2048 === 0) await yieldTurn();
            signal?.throwIfAborted();
            const entry = trafficEntry(line);
            if (!entry) continue;
            const { d, t, host } = entry;
            const who = classify(d.ua);
            const what = kindOf(d.m, d.u);
            const iso = new Date(t).toISOString();
            const row = { t, day: iso.slice(0,10), hour: iso.slice(0,13)+':00:00.000Z', host, who: who.who, agent: who.agent, kind: what.kind, path: what.path,
                status: Number(d.s) || 0, bytes: Number(d.b) || 0, ms: Math.round((Number(d.rt) || 0) * 1000), address: who.verify ? String(d.a || '') : '', verify: who.verify,
                ref: d.ref, query: typeof d.q === 'string' ? d.q : '', accept: typeof d.acc === 'string' ? d.acc : '',
                method: d.m, uriPath: String(d.u || '').split('?')[0], cc: countryOf(d.cc), client: who.who === 'person' && what.kind === 'page' ? clientOf(d.ua) : null };
            if (row.verify && row.address) checks.set(`${row.address}|${row.agent}`, row.verify);
            parsed.push(row);
            if (onRecent) onRecent(row);
        }
        const answers = new Map();
        const pending = [...checks.entries()];
        for (let i = 0; i < pending.length; i += 8) {
            signal?.throwIfAborted();
            await Promise.all(pending.slice(i, i + 8).map(async ([key, suffixes]) => {
                try {
                    const work = Promise.resolve().then(() => {
                        signal?.throwIfAborted();
                        return verify(key.slice(0, key.lastIndexOf('|')), suffixes, { signal });
                    });
                    answers.set(key, await lookupUntilStop(work, signal));
                } catch (err) {
                    signal?.throwIfAborted();
                    answers.set(key, '');
                }
            }));
        }
        signal?.throwIfAborted();
        const rows = new Map();
        const aiDays = new Map(), agentHours = new Map(), agentApis = new Map();
        const bumpAi = (r, kind, name) => {
            const key = `${r.day}|${r.host}|${kind}|${name}`;
            const x = aiDays.get(key) || { day: r.day, host: r.host, kind, name, requests: 0 };
            x.requests += 1;
            aiDays.set(key, x);
        };
        for (const r of parsed) {
            if (signal && ++scanned % 2048 === 0) await yieldTurn();
            signal?.throwIfAborted();
            const verified = r.verify ? (answers.get(`${r.address}|${r.agent}`) || '') : '';
            let path = r.path;
            if (r.kind === 'page' && path) {
                const kept = await knownPages(r.day, r.host);
                signal?.throwIfAborted();
                if (!kept.has(path)) {
                    if (kept.size >= MAX_PAGE_PATHS) path = '/…'; else kept.add(path);
                }
                r.section = path;   // the same capped section the day's page row counts, for its landing below
            }
            const key = [r.day, r.host, r.who, r.agent, verified, r.kind, path].join('\u0001');
            let a = rows.get(key);
            if (!a) {
                a = { day: r.day, host: r.host, who: r.who, agent: r.agent, verified, kind: r.kind, path, requests: 0, ok: 0, redirects: 0, missing: 0, refused: 0, errors: 0, bytes: 0, ms: 0, first: r.t, last: r.t };
                rows.set(key, a);
            }
            a.requests += 1;
            const b = statusBucket(r.status);
            if(r.who !== 'person') {
                const pending=buckets.add(agentHours,r,verified,b,r.hour); if(pending)await pending;
                await routes.add(agentApis,r,b,r.hour);
            }
            if (b) a[b] += 1;
            a.bytes += r.bytes;
            a.ms += r.ms;
            if (r.t < a.first) a.first = r.t;
            if (r.t > a.last) a.last = r.t;
            // The daily AI table (12-17, M17): twins, machine files for agents, and proven crawlers.
            // A crawler counts here only when its address was proven (see the verified column above).
            if (verified === 'yes') bumpAi(r, 'crawler', r.agent);
            if (r.kind === 'file' && r.path.endsWith('.md')) bumpAi(r, 'twin', 'markdown');
            else if (r.accept && r.accept.toLowerCase().includes('text/markdown')) bumpAi(r, 'twin', 'markdown');
            if (r.path === '/llms.txt') bumpAi(r, 'llms', '/llms.txt');
            else if (r.path === '/llms-full.txt') bumpAi(r, 'llms', '/llms-full.txt');
            if (r.path === '/.well-known/mcp.json' || r.uriPath === '/mcp.json') bumpAi(r, 'mcp', 'mcp.json');
        }
        // v2: where people came from (a person opening a page), countries (people and bots apart), hours.
        // v3 (12-11): what people open the pages with (browser and version, system, device, an app's built-in browser).
        // Landings (plan card 108, only with `landings` on): each arrival by its source and the section it opened.
        const sources = new Map(), countries = new Map(), hours = new Map(), clients = new Map(), landed = new Map();
        const bump = (map, key, base) => { const x = map.get(key) || { ...base, requests: 0 }; x.requests += 1; map.set(key, x); };
        for (const r of parsed) {
            if (signal && ++scanned % 2048 === 0) await yieldTurn();
            signal?.throwIfAborted();
            if (r.who === 'person' && r.kind === 'page' && r.status < 400) {
                let source = sourceOf(r.ref, r.host, r.query);
                if (source) {
                    const kept = await knownSources(r.day, r.host);
                    signal?.throwIfAborted();
                    if (!kept.has(source)) { if (kept.size >= MAX_SOURCES) source = '(other)'; else kept.add(source); }
                    bump(sources, `${r.day}|${r.host}|${source}`, { day: r.day, host: r.host, source });
                    if (landings && r.section) bump(landed, [r.day, r.host, source, r.section].join('\u0001'), { day: r.day, host: r.host, source, path: r.section });
                    if (AI_SOURCES.has(source)) bumpAi(r, 'referral', source);
                }
            }
            if (r.client && r.status < 400) {
                const c = r.client;
                bump(clients, [r.day, r.host, c.browser, c.version, c.os, c.device, c.app].join('|'),
                    { day: r.day, host: r.host, browser: c.browser, version: c.version, os: c.os, device: c.device, app: c.app });
            }
            if (r.cc) bump(countries, `${r.day}|${r.host}|${r.who === 'person'}|${r.cc}`, { day: r.day, host: r.host, people: r.who === 'person', country: r.cc });
            const hour = r.hour;
            bump(hours, `${hour}|${r.host}|${r.who}`, { hour, host: r.host, who: r.who });
        }
        return { agentHours: [...agentHours.values()], agentApis: [...agentApis.values()], days: [...rows.values()], sources: [...sources.values()], countries: [...countries.values()],
            hours: [...hours.values()], clients: [...clients.values()], landings: [...landed.values()], aiDays: [...aiDays.values()] };
    }

    // Both callers supply a transaction: the totals and their checkpoint must commit together.
    async function writeRows(rows, signal) {
        await buckets.write(rows.agentHours,signal);
        await routes.write(rows.agentApis,signal);
        for (const a of rows.days) {
            signal?.throwIfAborted();
            await store.db.prepare(`INSERT INTO report_traffic_days (day, host, who, agent, verified, kind, path, requests, ok, redirects, missing, refused, errors, bytes, ms, first_at, last_at)
                VALUES (?::date, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::timestamptz, ?::timestamptz)
                ON CONFLICT (day, host, who, agent, verified, kind, path) DO UPDATE SET
                    requests = report_traffic_days.requests + EXCLUDED.requests, ok = report_traffic_days.ok + EXCLUDED.ok,
                    redirects = report_traffic_days.redirects + EXCLUDED.redirects, missing = report_traffic_days.missing + EXCLUDED.missing,
                    refused = report_traffic_days.refused + EXCLUDED.refused, errors = report_traffic_days.errors + EXCLUDED.errors,
                    bytes = report_traffic_days.bytes + EXCLUDED.bytes, ms = report_traffic_days.ms + EXCLUDED.ms,
                    first_at = LEAST(report_traffic_days.first_at, EXCLUDED.first_at), last_at = GREATEST(report_traffic_days.last_at, EXCLUDED.last_at)`)
                .run(a.day, a.host, a.who, a.agent, a.verified, a.kind, a.path, a.requests, a.ok, a.redirects, a.missing, a.refused, a.errors, a.bytes, a.ms,
                    new Date(a.first).toISOString(), new Date(a.last).toISOString());
        }
        for (const x of rows.sources || []) {
            signal?.throwIfAborted();
            await store.db.prepare(`INSERT INTO report_traffic_sources (day, host, source, requests) VALUES (?::date, ?, ?, ?)
                ON CONFLICT (day, host, source) DO UPDATE SET requests = report_traffic_sources.requests + EXCLUDED.requests`).run(x.day, x.host, x.source, x.requests);
        }
        for (const x of rows.countries || []) {
            signal?.throwIfAborted();
            await store.db.prepare(`INSERT INTO report_traffic_countries (day, host, people, country, requests) VALUES (?::date, ?, ?, ?, ?)
                ON CONFLICT (day, host, people, country) DO UPDATE SET requests = report_traffic_countries.requests + EXCLUDED.requests`).run(x.day, x.host, x.people, x.country, x.requests);
        }
        for (const x of rows.clients || []) {
            signal?.throwIfAborted();
            await store.db.prepare(`INSERT INTO report_traffic_clients (day, host, browser, version, os, device, app, requests) VALUES (?::date, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (day, host, browser, version, os, device, app) DO UPDATE SET requests = report_traffic_clients.requests + EXCLUDED.requests`)
                .run(x.day, x.host, x.browser, x.version, x.os, x.device, x.app, x.requests);
        }
        for (const x of rows.landings || []) {
            signal?.throwIfAborted();
            await store.db.prepare(`INSERT INTO report_traffic_landings (day, host, source, path, requests) VALUES (?::date, ?, ?, ?, ?)
                ON CONFLICT (day, host, source, path) DO UPDATE SET requests = report_traffic_landings.requests + EXCLUDED.requests`).run(x.day, x.host, x.source, x.path, x.requests);
        }
        for (const x of rows.aiDays || []) {
            signal?.throwIfAborted();
            await store.db.prepare(`INSERT INTO report_traffic_ai_days (day, host, kind, name, requests) VALUES (?::date, ?, ?, ?, ?)
                ON CONFLICT (day, host, kind, name) DO UPDATE SET requests = report_traffic_ai_days.requests + EXCLUDED.requests`).run(x.day, x.host, x.kind, x.name, x.requests);
        }
        for (const x of rows.hours || []) {
            signal?.throwIfAborted();
            await store.db.prepare(`INSERT INTO report_traffic_hours (hour, host, who, requests) VALUES (?::timestamptz, ?, ?, ?)
                ON CONFLICT (hour, host, who) DO UPDATE SET requests = report_traffic_hours.requests + EXCLUDED.requests`).run(x.hour, x.host, x.who, x.requests);
        }
    }

    const incident = createIncidentLedger(store, trafficEntry, { keepAliveMs });
    async function collectOnce(signal, committedRecent) {
        signal.throwIfAborted();
        if (!fs.existsSync(file)) return { skipped: 'no_log' };
        let st;
        try { st = fs.statSync(file); } catch { return { skipped: 'no_log' }; }
        const cur = await store.db.prepare('SELECT inode, position FROM report_traffic_cursor WHERE source = ?').get(SOURCE);
        const inode = String(st.ino);
        let savedInode = inode;
        const lines = [];
        let budget = maxBytes;
        let position = 0;
        if (cur && String(cur.inode) === inode) {
            position = Number(cur.position) > st.size ? 0 : Number(cur.position);   // truncated: from the start
        } else if (cur) {
            // Rotated since the last pass: finish the old file (now <file>.1) from the saved place.
            const oldPath = `${file}.1`;
            const old = fs.statSync(oldPath, { throwIfNoEntry: false });
            if (old && String(old.ino) === String(cur.inode) && Number(cur.position) < old.size) {
                const start = Number(cur.position);
                const end = Math.min(old.size, start + budget);
                const buffer = readRange(oldPath, start, end, old.ino);
                const got = wholeLines(buffer);
                for (const line of got.lines) lines.push(line);   // a spread of a whole pass overflows the stack
                budget -= got.used;
                if (end < old.size) {
                    savedInode = String(old.ino);
                    position = start + got.used;
                } else {
                    const tail = buffer.subarray(got.used).toString('utf8');
                    if (trafficEntry(tail)) lines.push(tail);
                    budget -= buffer.length - got.used;
                }
            }
        }
        if (savedInode === inode && budget > 0 && position < st.size) {
            const got = wholeLines(readRange(file, position, Math.min(st.size, position + budget), st.ino));
            for (const line of got.lines) lines.push(line);
            position += got.used;
        }
        // Only records of the December gap are shared with the archive replay (scripts/traffic-backfill.js). A pass
        // without one never takes its lock or reads the old rotations: on 2026-12-26 that reading, inside this
        // transaction, outlived the connection's idle limit, and Report counted no traffic for twelve hours.
        const shared = lines.some(incident.inGap);
        if (shared) await incident.lock(file, signal);
        signal.throwIfAborted();
        const selected = shared ? await incident.filterLive(lines, signal) : lines;
        const rows = await aggregate(selected, { signal, onRecent: recent ? (row) => committedRecent.push(row) : null });
        await writeRows(rows, signal);
        signal.throwIfAborted();
        await store.db.prepare(`INSERT INTO report_traffic_cursor (source, inode, position, lines, updated_at) VALUES (?, ?, ?, ?, now())
            ON CONFLICT (source) DO UPDATE SET inode = EXCLUDED.inode, position = EXCLUDED.position, lines = report_traffic_cursor.lines + EXCLUDED.lines, updated_at = now()`)
            .run(SOURCE, savedInode, position, lines.length);
        signal.throwIfAborted();
        return { lines: lines.length, rows: rows.days.length };
    }

    async function runOnce() {
        if (!file) return { skipped: 'no_log' };
        if (active) return { skipped: 'running' };
        const controller = new AbortController();
        const { signal } = controller;
        const pass = { controller, promise: null };
        active = pass;
        const committedRecent = [];
        pass.promise = (async () => {
            try {
                // Cancellation throws *inside* the transaction, and the keepalive
                // finishes before the transaction is released. No writes can escape
                // into a later retry after the pass is stopped.
                const result = await store.tx(async () => {
                    const out = await incident.awake(() => collectOnce(signal, committedRecent));
                    signal.throwIfAborted();
                    return out;
                });
                // The in-memory board describes committed traffic too.
                if (recent) for (const row of committedRecent) { try { recent.add(row); } catch {} }
                return result;
            } catch (err) {
                // The transaction did not commit; forget any capped keys it learned.
                buckets.reset();
                routes.reset();
                pagePaths.clear();
                sourceNames.clear();
                if (signal.aborted) return { skipped: 'stopped' };
                const msg = String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 200);
                log.warn('[OpenVibe.Report] traffic: the pass failed: ' + msg);
                return { error: msg };
            }
        })().finally(() => { if (active === pass) active = null; });
        return pass.promise;
    }

    async function stop() {
        const pass = active;
        if (!pass) return;
        pass.controller.abort(new Error('traffic pass stopped'));
        await pass.promise; // rollback and keepalive teardown have completed
    }

    /** Daily counts older than `days` go (the totals by day are what the pages read). */
    async function prune(days = 400) {
        const keep = Math.max(30, days);
        const r = await store.db.prepare("DELETE FROM report_traffic_days WHERE day < (CURRENT_DATE - ?::int)").run(keep);
        await store.db.prepare("DELETE FROM report_traffic_sources WHERE day < (CURRENT_DATE - ?::int)").run(keep);
        await store.db.prepare("DELETE FROM report_traffic_ai_days WHERE day < (CURRENT_DATE - ?::int)").run(keep);
        await store.db.prepare("DELETE FROM report_traffic_countries WHERE day < (CURRENT_DATE - ?::int)").run(keep);
        await store.db.prepare("DELETE FROM report_traffic_clients WHERE day < (CURRENT_DATE - ?::int)").run(keep);
        await store.db.prepare("DELETE FROM report_traffic_landings WHERE day < (CURRENT_DATE - ?::int)").run(keep);
        await store.db.prepare("DELETE FROM report_traffic_hours WHERE hour < now() - (?::int * interval '1 day')").run(HOURS_KEPT_DAYS);
        await store.db.prepare("DELETE FROM report_agent_hours WHERE hour < CURRENT_DATE - ?::int").run(keep);
        await store.db.prepare("DELETE FROM report_agent_api_hours WHERE hour < CURRENT_DATE - ?::int").run(keep);
        await store.db.prepare("DELETE FROM report_agent_api_days WHERE day < CURRENT_DATE - ?::int").run(keep);
        return { pruned: r && r.changes != null ? r.changes : null };
    }

    return { runOnce, stop, prune, aggregate, writeRows };
}

module.exports = { createTrafficCollector, trafficEntry, wholeLines, statusBucket };
