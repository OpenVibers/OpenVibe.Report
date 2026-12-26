'use strict';
/**
 * What the traffic pages and /api/v1/traffic read (plan AD.40): sums over report_traffic_days for a window of days.
 *
 *   summary(store, { days, sort })      the network: people and bots by day, the 100 bots most by sort (requests|bytes)
 *                                       with how many there are, the machine files, every site
 *   site(store, host, { days })         one site: the same, and its files with who read them and when
 *   bot(store, agent, { days })         one bot: its sites, what it reads, its answers, verified or not
 *
 * Every answer is counts: no address, no person.
 */
const { WHO } = require('./agents');
const { COMPANIES } = require('./companies');
const { BROWSERS, SYSTEMS, DEVICES, APPS } = require('openvibe-shared/analytics/clients');

const DAYS = [1, 7, 30, 90];
const normaliseDays = (v) => (DAYS.includes(Number(v)) ? Number(v) : 7);
const num = (v) => (v == null ? 0 : Number(v));
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());
// The window: today and the days before it, in UTC.
const SINCE = "day >= (CURRENT_DATE - (?::int - 1))";

const sumCols = 'SUM(requests) AS requests, SUM(ok) AS ok, SUM(redirects) AS redirects, SUM(missing) AS missing, SUM(refused) AS refused, SUM(errors) AS errors, SUM(bytes) AS bytes, SUM(ms) AS ms, MAX(last_at) AS last_at';
function counts(r) {
    const requests = num(r.requests);
    return {
        requests, ok: num(r.ok), redirects: num(r.redirects), missing: num(r.missing), refused: num(r.refused), errors: num(r.errors),
        bytes: num(r.bytes), avg_ms: requests ? Math.round(num(r.ms) / requests) : null, last_at: iso(r.last_at),
    };
}

/** Requests by day and by who, as [{ day, person, search, ai_crawler, … }]. */
function byDay(rows, days) {
    const map = new Map();
    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    for (let i = days - 1; i >= 0; i--) {
        const d = new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10);
        map.set(d, { day: d, ...Object.fromEntries(Object.keys(WHO).map((w) => [w, 0])) });
    }
    for (const r of rows) {
        const d = iso(r.day).slice(0, 10);
        if (map.has(d) && Object.prototype.hasOwnProperty.call(WHO, r.who)) map.get(d)[r.who] += num(r.requests);
    }
    return [...map.values()];
}

function whoTotals(rows) {
    const out = Object.fromEntries(Object.keys(WHO).map((w) => [w, 0]));
    for (const r of rows) if (Object.prototype.hasOwnProperty.call(out, r.who)) out[r.who] += num(r.requests);
    const total = Object.values(out).reduce((a, b) => a + b, 0);
    // OpenVibe's own services calling each other (sign-in checks, link cards, health checks) are neither people nor
    // visiting bots (12-13, the owner: "why is our own shit here?"): counted apart.
    const own = Number(out.own) || 0;
    return { by_who: out, total, people: out.person, own, bots: total - out.person - own };
}

/** Today in hours (UTC), as [{ day: hour ISO, label: '14:00', person, search, … }]. */
function byHour(rows) {
    const start = new Date(); start.setUTCHours(0, 0, 0, 0);
    const now = Date.now();
    const out = [];
    for (let h = 0; h < 24; h++) {
        const t = start.getTime() + h * 3600000;
        if (t > now) break;
        out.push({ day: new Date(t).toISOString(), label: `${String(h).padStart(2, '0')}:00`, ...Object.fromEntries(Object.keys(WHO).map((w) => [w, 0])) });
    }
    const at = new Map(out.map((x) => [x.day, x]));
    for (const r of rows) {
        const x = at.get(iso(r.hour));
        if (x && Object.prototype.hasOwnProperty.call(WHO, r.who)) x[r.who] += num(r.requests);
    }
    return out;
}

/**
 * What people open the pages with (v3, 12-11): people's page views by browser (its versions inside), system, device and
 * the app whose built-in browser it was, each with its share and label. → { total, browsers, systems, devices, apps }
 */
function clientsOf(rows) {
    const total = rows.reduce((a, r) => a + num(r.requests), 0);
    const group = (key, labels) => {
        const m = new Map();
        for (const r of rows) {
            const k = r[key] || '';
            if (key === 'app' && !k) continue;
            m.set(k, (m.get(k) || 0) + num(r.requests));
        }
        return [...m].map(([k, n]) => ({ [key]: k, label: labels[k] || k, requests: n, share: total ? n / total : null })).sort((a, b) => b.requests - a.requests || String(a.label).localeCompare(String(b.label)));
    };
    const browsers = group('browser', BROWSERS).map((b) => {
        const v = new Map();
        for (const r of rows) if (r.browser === b.browser && r.version) v.set(r.version, (v.get(r.version) || 0) + num(r.requests));
        return { ...b, versions: [...v].map(([version, requests]) => ({ version, requests })).sort((x, y) => y.requests - x.requests).slice(0, 6) };
    });
    return { total, browsers, systems: group('os', SYSTEMS), devices: group('device', DEVICES), apps: group('app', APPS) };
}

/** Where people came from, countries and (for today) hours: the v2 parts both the network and a site show. */
async function extras(store, D, host = null) {
    const q = (sql, ...args) => store.db.prepare(sql).all(...args);
    const onHost = host ? ' AND host = ?' : '';
    const hostArg = host ? [host] : [];
    const [sources, countries, hours, clientRows] = await Promise.all([
        q(`SELECT source, SUM(requests) AS requests FROM report_traffic_sources WHERE ${SINCE}${onHost} GROUP BY source ORDER BY SUM(requests) DESC LIMIT 60`, D, ...hostArg),
        q(`SELECT country, SUM(CASE WHEN people THEN requests ELSE 0 END) AS people, SUM(CASE WHEN people THEN 0 ELSE requests END) AS bots
           FROM report_traffic_countries WHERE ${SINCE}${onHost} GROUP BY country ORDER BY SUM(CASE WHEN people THEN requests ELSE 0 END) DESC, SUM(requests) DESC LIMIT 80`, D, ...hostArg),
        D === 1 ? q(`SELECT hour, who, SUM(requests) AS requests FROM report_traffic_hours WHERE hour >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'${onHost} GROUP BY hour, who`, ...hostArg) : Promise.resolve(null),
        q(`SELECT browser, version, os, device, app, SUM(requests) AS requests FROM report_traffic_clients WHERE ${SINCE}${onHost}
           GROUP BY browser, version, os, device, app`, D, ...hostArg).catch(() => []),
    ]);
    return {
        sources: sources.map((x) => ({ source: x.source, requests: num(x.requests) })),
        countries: countries.map((x) => ({ country: x.country, people: num(x.people), bots: num(x.bots) })),
        ...(hours ? { hourly: byHour(hours) } : {}),
        clients: clientsOf(clientRows || []),
    };
}

// What /traffic's bot list is ranked by before its limit (Network's Crawlers page, #1732: "which ones are pulling the most
// bandwidth"). Requests unless asked; the answer says which it used (bots_sort) and how many agents the window holds
// (bots_count), counted by the same statement as the rows, so one snapshot says both which 100 and whether that is all.
const BOT_SORTS = { requests: 'SUM(requests) DESC', bytes: 'SUM(bytes) DESC' };
const BOT_LIMIT = 100;
const botSortOf = (v) => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(BOT_SORTS, v) ? v : 'requests');

async function summary(store, { days = 7, sort = 'requests' } = {}) {
    const D = normaliseDays(days);
    const botSort = botSortOf(sort);
    const q = (sql, ...args) => store.db.prepare(sql).all(...args);
    const [daily, bots, files, sites, kinds, readers] = await Promise.all([
        q(`SELECT day, who, SUM(requests) AS requests FROM report_traffic_days WHERE ${SINCE} GROUP BY day, who`, D),
        q(`SELECT agent, who, ${sumCols}, COUNT(DISTINCT host) AS sites, SUM(CASE WHEN verified = 'yes' THEN requests ELSE 0 END) AS verified_yes,
             SUM(CASE WHEN verified = 'no' THEN requests ELSE 0 END) AS verified_no, SUM(CASE WHEN kind = 'file' THEN requests ELSE 0 END) AS files,
             COUNT(*) OVER () AS bot_groups
           FROM report_traffic_days WHERE ${SINCE} AND who <> 'person' GROUP BY agent, who ORDER BY ${BOT_SORTS[botSort]}, agent, who LIMIT ${BOT_LIMIT}`, D),
        q(`SELECT path, ${sumCols}, COUNT(DISTINCT host) AS sites, SUM(CASE WHEN who = 'person' THEN requests ELSE 0 END) AS people
           FROM report_traffic_days WHERE ${SINCE} AND kind = 'file' GROUP BY path ORDER BY SUM(requests) DESC LIMIT 60`, D),
        q(`SELECT host, SUM(requests) AS requests, SUM(CASE WHEN who = 'person' THEN requests ELSE 0 END) AS people,
             SUM(CASE WHEN who IN ('ai_crawler','ai_assistant') THEN requests ELSE 0 END) AS ai, SUM(CASE WHEN kind = 'file' THEN requests ELSE 0 END) AS files,
             SUM(CASE WHEN kind = 'page' AND who = 'person' THEN requests ELSE 0 END) AS people_pages
           FROM report_traffic_days WHERE ${SINCE} GROUP BY host ORDER BY SUM(requests) DESC LIMIT 200`, D),
        q(`SELECT kind, SUM(requests) AS requests, SUM(CASE WHEN who = 'person' THEN requests ELSE 0 END) AS people FROM report_traffic_days WHERE ${SINCE} GROUP BY kind`, D),
        q(`SELECT path, agent, who, SUM(requests) AS requests FROM report_traffic_days WHERE ${SINCE} AND kind = 'file' AND who <> 'person'
           GROUP BY path, agent, who ORDER BY SUM(requests) DESC LIMIT 600`, D),
    ]);
    // People counted in the browser (plan AD.40 step 4, "one people number"): the pages Network's page beacon saw opened
    // on each site (report_metric_days pageviews by site, the site's host from report_dimensions). The server log counts
    // anything that asks like a browser; this counts pages a browser actually ran. Missing (no beacon there) is null.
    const browser = new Map();
    try {
        const rows = await q(`SELECT d.doc->>'host' AS host, SUM(m.value) AS opened FROM report_metric_days m
            JOIN report_dimensions d ON d.kind = 'site' AND d.id = m.scope_id
            WHERE m.metric = 'pageviews' AND m.scope = 'site' AND ${SINCE} GROUP BY 1`, D);
        for (const r of rows) if (r.host) browser.set(String(r.host).toLowerCase(), num(r.opened));
    } catch { /* no analytics tables here: the column stays empty */ }
    const W = whoTotals(daily);
    const topReaders = new Map();
    for (const r of readers) {
        const list = topReaders.get(r.path) || [];
        if (list.length < 4) list.push({ agent: r.agent, who: r.who, requests: num(r.requests) });
        topReaders.set(r.path, list);
    }
    return {
        days: D,
        totals: { ...W, ai: W.by_who.ai_crawler + W.by_who.ai_assistant, bot_share: W.total ? W.bots / W.total : null },
        daily: byDay(daily, D),
        ...(await extras(store, D)),
        // Absent when it could not be read, never zeros (a failed read is not "sent nobody").
        returns: await returns(store, { days: D }).then((x) => x.companies).catch(() => null),
        kinds: kinds.map((k) => ({ kind: k.kind, requests: num(k.requests), people: num(k.people) })).sort((a, b) => b.requests - a.requests),
        bots: bots.map((b) => ({ agent: b.agent, who: b.who, sites: num(b.sites), files: num(b.files), verified_yes: num(b.verified_yes), verified_no: num(b.verified_no), ...counts(b) })),
        bots_sort: botSort,
        // No row means the window holds no agent (the limit cannot leave every one out).
        bots_count: bots.length ? num(bots[0].bot_groups) : 0,
        files: files.map((f) => ({ path: f.path, sites: num(f.sites), people: num(f.people), readers: topReaders.get(f.path) || [], ...counts(f) })),
        sites: sites.map((s) => ({ host: s.host, requests: num(s.requests), people: num(s.people), people_pages: num(s.people_pages), bots: num(s.requests) - num(s.people), ai: num(s.ai), files: num(s.files),
            browser_pages: browser.has(s.host) ? browser.get(s.host) : null })),
    };
}

async function site(store, host, { days = 7 } = {}) {
    const D = normaliseDays(days);
    const h = String(host || '').toLowerCase();
    const q = (sql, ...args) => store.db.prepare(sql).all(...args);
    const [daily, bots, files, pages] = await Promise.all([
        q(`SELECT day, who, SUM(requests) AS requests FROM report_traffic_days WHERE ${SINCE} AND host = ? GROUP BY day, who`, D, h),
        q(`SELECT agent, who, ${sumCols}, SUM(CASE WHEN verified = 'yes' THEN requests ELSE 0 END) AS verified_yes, SUM(CASE WHEN verified = 'no' THEN requests ELSE 0 END) AS verified_no
           FROM report_traffic_days WHERE ${SINCE} AND host = ? AND who <> 'person' GROUP BY agent, who ORDER BY SUM(requests) DESC LIMIT 60`, D, h),
        q(`SELECT path, agent, who, ${sumCols} FROM report_traffic_days WHERE ${SINCE} AND host = ? AND kind = 'file' GROUP BY path, agent, who ORDER BY path, SUM(requests) DESC`, D, h),
        q(`SELECT path, SUM(CASE WHEN who = 'person' THEN requests ELSE 0 END) AS people, SUM(CASE WHEN who <> 'person' THEN requests ELSE 0 END) AS bots, SUM(missing) AS missing
           FROM report_traffic_days WHERE ${SINCE} AND host = ? AND kind = 'page' GROUP BY path ORDER BY SUM(requests) DESC LIMIT 40`, D, h),
    ]);
    if (!daily.length) return null;
    const W = whoTotals(daily);
    const byFile = new Map();
    for (const r of files) {
        const f = byFile.get(r.path) || { path: r.path, requests: 0, people: 0, missing: 0, last_at: null, readers: [] };
        const c = counts(r);
        f.requests += c.requests; f.missing += c.missing;
        if (r.who === 'person') f.people += c.requests; else f.readers.push({ agent: r.agent, who: r.who, requests: c.requests, last_at: c.last_at });
        if (c.last_at && (!f.last_at || c.last_at > f.last_at)) f.last_at = c.last_at;
        byFile.set(r.path, f);
    }
    return {
        host: h, days: D,
        totals: { ...W, ai: W.by_who.ai_crawler + W.by_who.ai_assistant, bot_share: W.total ? W.bots / W.total : null },
        daily: byDay(daily, D),
        ...(await extras(store, D, h)),
        bots: bots.map((b) => ({ agent: b.agent, who: b.who, verified_yes: num(b.verified_yes), verified_no: num(b.verified_no), ...counts(b) })),
        files: [...byFile.values()].sort((a, b) => b.requests - a.requests),
        pages: pages.map((p) => ({ path: p.path, people: num(p.people), bots: num(p.bots), missing: num(p.missing) })),
    };
}

async function bot(store, agent, { days = 7 } = {}) {
    const D = normaliseDays(days);
    const name = String(agent || '');
    const q = (sql, ...args) => store.db.prepare(sql).all(...args);
    const [daily, sites, reads, totals] = await Promise.all([
        q(`SELECT day, who, SUM(requests) AS requests FROM report_traffic_days WHERE ${SINCE} AND agent = ? AND who <> 'person' GROUP BY day, who`, D, name),
        q(`SELECT host, ${sumCols} FROM report_traffic_days WHERE ${SINCE} AND agent = ? AND who <> 'person' GROUP BY host ORDER BY SUM(requests) DESC LIMIT 100`, D, name),
        q(`SELECT kind, path, ${sumCols} FROM report_traffic_days WHERE ${SINCE} AND agent = ? AND who <> 'person' AND (kind IN ('file', 'feed') OR kind = 'page')
           GROUP BY kind, path ORDER BY SUM(requests) DESC LIMIT 40`, D, name),
        q(`SELECT who, ${sumCols}, SUM(CASE WHEN verified = 'yes' THEN requests ELSE 0 END) AS verified_yes, SUM(CASE WHEN verified = 'no' THEN requests ELSE 0 END) AS verified_no,
           COUNT(DISTINCT host) AS sites
           FROM report_traffic_days WHERE ${SINCE} AND agent = ? AND who <> 'person' GROUP BY who ORDER BY SUM(requests) DESC`, D, name),
    ]);
    if (!totals.length) return null;
    const t = totals[0];
    return {
        agent: name, who: t.who, days: D,
        // Every site it asked, not the hundred listed (UI note #520, 12-11: Googlebot said 100 where the Bots table said 319).
        totals: { ...counts(t), verified_yes: num(t.verified_yes), verified_no: num(t.verified_no), sites: num(t.sites) || sites.length },
        daily: byDay(daily, D).map((d) => ({ day: d.day, requests: Object.keys(WHO).reduce((a, w) => a + d[w], 0) })),
        sites: sites.map((s) => ({ host: s.host, ...counts(s) })),
        reads: reads.map((r) => ({ kind: r.kind, path: r.path, ...counts(r) })),
    };
}

/**
 * What crawlers bring back (12-23): per company (companies.js), what its bots read in the window beside the visits
 * its products sent (people opening a page with that product as the referrer; the same person twice is two visits,
 * nobody is kept). Requests that used the company's bot name from an address proven not to be theirs are left out of
 * its reads and counted apart. Throws when a read fails: the caller decides what a failure shows.
 *   → { days, companies: [{ company, pages, requests, bytes, pages_proven, claimed_elsewhere, sent, pages_per_visit, bots, sources }] }
 */
async function returns(store, { days = 7 } = {}) {
    const D = normaliseDays(days);
    const agents = COMPANIES.flatMap((c) => c.agents);
    const sources = COMPANIES.flatMap((c) => c.sources);
    const marks = (list) => list.map(() => '?').join(', ');
    const [read, sent] = await Promise.all([
        store.db.prepare(`SELECT agent, SUM(CASE WHEN kind = 'page' AND verified <> 'no' THEN requests ELSE 0 END) AS pages,
             SUM(CASE WHEN verified <> 'no' THEN requests ELSE 0 END) AS requests, SUM(CASE WHEN verified <> 'no' THEN bytes ELSE 0 END) AS bytes,
             SUM(CASE WHEN kind = 'page' AND verified = 'yes' THEN requests ELSE 0 END) AS pages_proven, SUM(CASE WHEN verified = 'no' THEN requests ELSE 0 END) AS claimed_elsewhere
           FROM report_traffic_days WHERE ${SINCE} AND who <> 'person' AND agent IN (${marks(agents)}) GROUP BY agent`).all(D, ...agents),
        store.db.prepare(`SELECT source, SUM(requests) AS requests FROM report_traffic_sources WHERE ${SINCE} AND source IN (${marks(sources)}) GROUP BY source`).all(D, ...sources),
    ]);
    const byAgent = new Map(read.map((r) => [r.agent, r]));
    const bySource = new Map(sent.map((r) => [r.source, num(r.requests)]));
    const companies = COMPANIES.map((c) => {
        const sum = (k) => c.agents.reduce((a, n) => a + num(byAgent.has(n) ? byAgent.get(n)[k] : 0), 0);
        const visits = c.sources.reduce((a, n) => a + (bySource.get(n) || 0), 0);
        const pages = sum('pages');
        return {
            company: c.company, pages, requests: sum('requests'), bytes: sum('bytes'), pages_proven: sum('pages_proven'), claimed_elsewhere: sum('claimed_elsewhere'),
            sent: visits, pages_per_visit: visits ? Math.round(pages / visits) : null,
            bots: c.agents.filter((n) => byAgent.has(n) && num(byAgent.get(n).requests) > 0), sources: c.sources.filter((n) => bySource.get(n) > 0),
        };
    }).filter((c) => c.requests > 0 || c.sent > 0).sort((a, b) => b.pages - a.pages || b.sent - a.sent || a.company.localeCompare(b.company));
    return { days: D, companies };
}

/** AI and agents (12-17, M17; plan-seo-agents): daily counts per site and kind — AI referrals,
 * Markdown twins, llms.txt fetches, MCP discovery, and crawlers proven by their published addresses.
 * Series are zero-filled over the window; counts only, never an address or a user agent. */
async function aiTraffic(store, { days = 30 } = {}) {
    const D = normaliseDays(days);
    const q = (sql, ...args) => store.db.prepare(sql).all(...args);
    const SINCE = 'day >= (CURRENT_DATE - (?::int - 1))';
    const [kindRows, siteRows] = await Promise.all([
        q(`SELECT kind, name, day::text AS day, SUM(requests) AS requests FROM report_traffic_ai_days WHERE ${SINCE} GROUP BY kind, name, day ORDER BY kind, name, day`, D),
        q(`SELECT host, kind, SUM(requests) AS requests FROM report_traffic_ai_days WHERE ${SINCE} GROUP BY host, kind ORDER BY host, kind`, D),
    ]);
    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    const dayList = [];
    for (let i = D - 1; i >= 0; i--) dayList.push(new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10));
    const byKind = new Map();
    for (const r of kindRows) {
        const key = `${r.kind}|${r.name}`;
        if (!byKind.has(key)) byKind.set(key, { kind: r.kind, name: r.name, total: 0, byDay: new Map() });
        const e = byKind.get(key);
        e.total += num(r.requests);
        e.byDay.set(iso(r.day).slice(0, 10), num(r.requests));
    }
    const kinds = [...byKind.values()]
        .sort((a, b) => a.kind.localeCompare(b.kind) || b.total - a.total)
        .map((e) => ({ kind: e.kind, name: e.name, total: e.total, series: dayList.map((day) => ({ day, n: e.byDay.get(day) || 0 })) }));
    const bySite = new Map();
    const totals = {};
    for (const r of siteRows) {
        if (!bySite.has(r.host)) bySite.set(r.host, { host: r.host, total: 0, by_kind: {} });
        const e = bySite.get(r.host);
        e.total += num(r.requests);
        e.by_kind[r.kind] = num(r.requests);
        totals[r.kind] = (totals[r.kind] || 0) + num(r.requests);
    }
    return {
        days: D, from: dayList[0], to: dayList[dayList.length - 1],
        kinds, sites: [...bySite.values()].sort((a, b) => b.total - a.total), totals,
    };
}

/**
 * Where arrivals land on one site (plan card 108, staff only): each page section people opened first on arriving from
 * another site (or none), with the sources that sent them. → { host, days, total, pageCount, pages: [{ path, arrivals,
 * sources }] }. The total, the number of sections and each section's arrivals are summed by the database over every
 * row of the window, so the 40 sections and 5 sources shown never shrink them.
 * A failed read throws: the page answers 503 rather than show an empty list as "nobody arrived".
 */
async function landings(store, host, { days = 7 } = {}) {
    const D = normaliseDays(days);
    const h = String(host || '').toLowerCase();
    const where = `FROM report_traffic_landings WHERE ${SINCE} AND host = ?`;
    const all = await store.db.prepare(`SELECT COUNT(DISTINCT path) AS pages, SUM(requests) AS requests ${where}`).all(D, h);
    const top = await store.db.prepare(`SELECT path, SUM(requests) AS requests ${where} GROUP BY path ORDER BY SUM(requests) DESC, path LIMIT 40`).all(D, h);
    const ranked = await store.db.prepare(`SELECT path, source, requests FROM (SELECT path, source, SUM(requests) AS requests,
        ROW_NUMBER() OVER (PARTITION BY path ORDER BY SUM(requests) DESC, source) AS place ${where} GROUP BY path, source) ranked
        WHERE place <= 5 ORDER BY path, place`).all(D, h);
    const pages = top.map((r) => ({ path: r.path, arrivals: num(r.requests), sources: [] }));
    const byPath = new Map(pages.map((p) => [p.path, p]));
    for (const r of ranked) {
        const p = byPath.get(r.path);
        if (p) p.sources.push({ source: r.source, requests: num(r.requests) });
    }
    return { host: h, days: D, total: num(all[0] && all[0].requests), pageCount: num(all[0] && all[0].pages), pages };
}

module.exports = { summary, site, bot, aiTraffic, returns, landings, normaliseDays, DAYS, BOT_LIMIT };
