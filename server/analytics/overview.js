'use strict';

// The overview uses only existing aggregate counts. A visitor is distinct within one site and one UTC day;
// the source cannot tell whether the same person came on another day or another site.
const DAY = 86400000;
const FIXED = { today: 1, week: 7, month: 28, quarter: 90, year: 365 };
// The windows the counting source answers (Network's /api/v1/stats and Report's own tables: 7, 30 or 90; anything else
// is answered as 30). A period of another length is read from the smallest of them whose daily points reach back to the
// period before, else from the longest; what that does not reach stays unknown.
const WINDOWS = [7, 30, 90];
const day = (t) => new Date(t).toISOString().slice(0, 10);
const integer = (v) => v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
const sum = (rows) => rows.reduce((n, value) => n + Number(value || 0), 0);
const change = (now, before) => now != null && before > 0 ? Math.round((now - before) * 100 / before) : null;

function periodOf(query = {}, now = Date.now()) {
    const today = day(now);
    const raw = String(query.period || '');
    const legacy = Number(query.days);
    const period = FIXED[raw] ? raw : raw === 'custom' ? raw
        : legacy === 1 ? 'today' : legacy === 7 ? 'week' : legacy === 90 ? 'quarter'
            : legacy === 365 ? 'year' : 'month';
    let from, to;
    if (period === 'custom') {
        from = String(query.from || ''); to = String(query.to || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)
            || !Number.isFinite(Date.parse(`${from}T00:00:00Z`)) || !Number.isFinite(Date.parse(`${to}T00:00:00Z`))
            || day(Date.parse(`${from}T00:00:00Z`)) !== from || day(Date.parse(`${to}T00:00:00Z`)) !== to
            || from > to || to > today || from < day(now - 364 * DAY)) {
            throw new RangeError('Choose valid UTC dates within the last 365 days.');
        }
    } else {
        to = today;
        from = day(now - (FIXED[period] - 1) * DAY);
    }
    const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;
    const previous = { from: day(Date.parse(`${from}T00:00:00Z`) - days * DAY), to: day(Date.parse(`${from}T00:00:00Z`) - DAY) };
    const compare = String(query.compare || '1') !== '0';
    const reach = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${compare ? previous.from : from}T00:00:00Z`)) / DAY) + 1;
    const networkDays = period !== 'custom' && WINDOWS.includes(days) ? days : WINDOWS.find((w) => w >= reach) || WINDOWS[WINDOWS.length - 1];
    return { period, from, to, days, previous, compare, sourceDays: period === 'custom' ? 365 : FIXED[period], networkDays };
}

// A fixed period reads the source's own window totals only when that window is the period's length and ends on the
// period's last day: a copy read before midnight is yesterday's window, so after midnight it is not today's, and a
// 90-day answer read for 28 days is not 28 days. Any other window and an own date range are summed from the daily
// points instead, and a sum is known only when every date of the span is there exactly once.
function freshWindow(stats, range) {
    const at = stats && stats.generated_at ? Date.parse(stats.generated_at) : NaN;
    return range.period !== 'custom' && Number(stats.window_days) === range.days && Number.isFinite(at) && day(at) === range.to;
}

function spanDays(span, days) {
    return Array.from({ length: days }, (_, i) => day(Date.parse(`${span.from}T00:00:00Z`) + i * DAY));
}

function complete(points, span, days) {
    if (!Array.isArray(points)) return null;
    const dates = spanDays(span, days);
    const byDay = new Map();
    for (const point of points) {
        if (!point || point.day < span.from || point.day > span.to) continue;
        if (byDay.has(point.day) || integer(point.n) == null) return null;
        byDay.set(point.day, integer(point.n));
    }
    return dates.every((date) => byDay.has(date)) && byDay.size === dates.length ? sum(dates.map((date) => byDay.get(date))) : null;
}

// A total over several sites and its comparison cover the same sites: a site counted now but not before leaves the
// comparison unknown rather than inflating it.
function paired(sites, key, prevKey) {
    const counted = sites.filter((s) => integer(s[key]) != null);
    return {
        counted,
        now: counted.length ? sum(counted.map((s) => s[key])) : null,
        before: counted.length && counted.every((s) => integer(s[prevKey]) != null) ? sum(counted.map((s) => s[prevKey])) : null,
    };
}

function networkOf(stats, range) {
    if (!stats) return null;
    const fromDays = !freshWindow(stats, range);
    const inRange = (point, span) => point && point.day >= span.from && point.day <= span.to;
    const viewGap = (span) => span.from <= '2026-12-26' && span.to >= '2026-12-26';
    const gap = viewGap(range) || viewGap(range.previous);
    const before = { ...range.previous, days: range.days };
    const sites = (stats.sites || []).map((site) => {
        if (!fromDays) return { ...site, change_pct: gap ? null : site.change_pct };
        const views = Array.isArray(site.daily) ? site.daily.filter((p) => inRange(p, range)) : [];
        const visitors = Array.isArray(site.visitors_daily) ? site.visitors_daily.filter((p) => inRange(p, range)) : [];
        const pageviews = complete(site.daily, range, range.days);
        const pageviewsPrev = complete(site.daily, before, before.days);
        return {
            ...site,
            pageviews,
            pageviews_prev: pageviewsPrev,
            unique_visitors: complete(site.visitors_daily, range, range.days),
            visitors_prev: complete(site.visitors_daily, before, before.days),
            daily: views,
            visitors_daily: Array.isArray(site.visitors_daily) ? visitors : site.visitors_daily,
            change_pct: gap ? null : change(pageviews, pageviewsPrev),
        };
    });
    const visitors = paired(sites.filter((s) => Array.isArray(s.visitors_daily)), 'unique_visitors', 'visitors_prev');
    const views = paired(sites, 'pageviews', 'pageviews_prev');
    const visitorDays = [];
    for (const date of spanDays(range, range.days)) {
        const counted = sites.filter((s) => Array.isArray(s.visitors_daily) && s.visitors_daily.some((p) => p.day === date));
        const values = counted.map((s) => s.visitors_daily.find((p) => p.day === date).n);
        visitorDays.push({ day: date, n: !values.length || values.some((v) => integer(v) == null) ? null : sum(values) });
    }
    const viewDays = (fromDays ? (stats.pageviews_daily || []).filter((p) => inRange(p, range)) : stats.pageviews_daily || [])
        .map((p) => p.day === '2026-12-26' ? { ...p, n: null, gap: true } : p);
    const totals = stats.totals || {};
    const accountDays = stats.accounts && stats.accounts.daily;
    return {
        sites,
        visitors: visitors.now,
        visitors_prev: visitors.before,
        visitors_daily: visitorDays,
        visitors_sites_counted: visitors.counted.length,
        pageviews: fromDays ? views.now : integer(totals.pageviews),
        pageviews_prev: gap ? null : fromDays ? views.before
            : sites.some((s) => integer(s.pageviews_prev) != null) ? integer(totals.pageviews_prev) : null,
        pageviews_daily: viewDays,
        pageviews_gap: gap,
        accounts: fromDays ? (stats.accounts ? {
            ...stats.accounts,
            new: complete(accountDays, range, range.days),
            prev: complete(accountDays, before, before.days),
            daily: (accountDays || []).filter((p) => inRange(p, range)),
        } : null) : stats.accounts,
        source_at: stats.generated_at || null,
        visitor_change_pct: change(visitors.now, visitors.before),
    };
}

async function trafficOf(store, range) {
    if (!store || !store.db) return null;
    const q = (sql, ...args) => store.db.prepare(sql).all(...args);
    const args = [range.from, range.to];
    try {
        const [daily, sources, pages, health] = await Promise.all([
            q('SELECT day, who, kind, SUM(requests) AS requests, SUM(errors) AS errors, SUM(ms) AS ms FROM report_traffic_days WHERE day BETWEEN ?::date AND ?::date GROUP BY day, who, kind', ...args),
            q('SELECT source, SUM(requests) AS requests FROM report_traffic_sources WHERE day BETWEEN ?::date AND ?::date GROUP BY source ORDER BY SUM(requests) DESC LIMIT 12', ...args),
            q("SELECT host, path, SUM(requests) AS requests FROM report_traffic_days WHERE day BETWEEN ?::date AND ?::date AND who = 'person' AND kind = 'page' GROUP BY host, path ORDER BY SUM(requests) DESC LIMIT 12", ...args),
            q('SELECT host, SUM(requests) AS requests, SUM(errors) AS errors, SUM(ms) AS ms FROM report_traffic_days WHERE day BETWEEN ?::date AND ?::date GROUP BY host ORDER BY SUM(requests) DESC', ...args),
        ]);
        const peopleRequests = daily.filter((r) => r.who === 'person' && r.kind === 'page');
        const botRequests = daily.filter((r) => r.who !== 'person' && r.who !== 'own');
        const isoDay = (value) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
        const series = (rows) => Array.from({ length: range.days }, (_, i) => {
            const date = day(Date.parse(`${range.from}T00:00:00Z`) + i * DAY);
            return { day: date, n: sum(rows.filter((r) => isoDay(r.day) === date).map((r) => r.requests)) };
        });
        const healthDays = Array.from({ length: range.days }, (_, i) => {
            const date = day(Date.parse(`${range.from}T00:00:00Z`) + i * DAY);
            const rows = daily.filter((r) => isoDay(r.day) === date);
            const requests = sum(rows.map((r) => r.requests));
            return { day: date, errors: rows.length ? sum(rows.map((r) => r.errors)) : null,
                avg_ms: requests ? Math.round(sum(rows.map((r) => r.ms)) / requests) : null };
        });
        return {
            people_requests: daily.length ? sum(peopleRequests.map((r) => r.requests)) : null,
            bot_requests: daily.length ? sum(botRequests.map((r) => r.requests)) : null,
            people_daily: daily.length ? series(peopleRequests) : null,
            bots_daily: daily.length ? series(botRequests) : null,
            errors_daily: daily.length ? healthDays.map((r) => ({ day: r.day, n: r.errors })) : null,
            speed_daily: daily.length ? healthDays.map((r) => ({ day: r.day, n: r.avg_ms })) : null,
            sources: sources.map((r) => ({ source: r.source, requests: Number(r.requests) || 0 })),
            pages: pages.map((r) => ({ host: r.host, path: r.path, requests: Number(r.requests) || 0 })),
            health: health.map((r) => ({ host: r.host, requests: Number(r.requests) || 0, errors: Number(r.errors) || 0,
                avg_ms: Number(r.requests) ? Math.round(Number(r.ms) / Number(r.requests)) : null })),
        };
    } catch { return null; }
}

async function siteTrafficOf(store, range, host) {
    if (!store || !store.db || !host) return null;
    const q = (sql) => store.db.prepare(sql).all(range.from, range.to, host);
    try {
        const [daily, sources, pages, countries, devices] = await Promise.all([
            q('SELECT day, who, kind, SUM(requests) AS requests, SUM(errors) AS errors, SUM(ms) AS ms FROM report_traffic_days WHERE day BETWEEN ?::date AND ?::date AND host = ? GROUP BY day, who, kind'),
            q('SELECT source, SUM(requests) AS requests FROM report_traffic_sources WHERE day BETWEEN ?::date AND ?::date AND host = ? GROUP BY source ORDER BY SUM(requests) DESC LIMIT 12'),
            q("SELECT path, SUM(requests) AS requests FROM report_traffic_days WHERE day BETWEEN ?::date AND ?::date AND host = ? AND who = 'person' AND kind = 'page' GROUP BY path ORDER BY SUM(requests) DESC LIMIT 12"),
            q('SELECT country, people, SUM(requests) AS requests FROM report_traffic_countries WHERE day BETWEEN ?::date AND ?::date AND host = ? GROUP BY country, people ORDER BY SUM(requests) DESC LIMIT 30'),
            q('SELECT device, SUM(requests) AS requests FROM report_traffic_clients WHERE day BETWEEN ?::date AND ?::date AND host = ? GROUP BY device ORDER BY SUM(requests) DESC LIMIT 12'),
        ]);
        const dateOf = (value) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
        const people = daily.filter((row) => row.who === 'person' && row.kind === 'page');
        const bots = daily.filter((row) => row.who !== 'person' && row.who !== 'own');
        const series = (rows) => Array.from({ length: range.days }, (_, i) => {
            const date = day(Date.parse(`${range.from}T00:00:00Z`) + i * DAY);
            const observed = daily.some((row) => dateOf(row.day) === date);
            return { day: date, n: observed ? sum(rows.filter((row) => dateOf(row.day) === date).map((row) => row.requests)) : null };
        });
        const requests = sum(daily.map((row) => row.requests));
        return {
            people_requests: daily.length ? sum(people.map((row) => row.requests)) : null,
            bot_requests: daily.length ? sum(bots.map((row) => row.requests)) : null,
            people_daily: daily.length ? series(people) : null,
            bots_daily: daily.length ? series(bots) : null,
            errors: daily.length ? sum(daily.map((row) => row.errors)) : null,
            avg_ms: requests ? Math.round(sum(daily.map((row) => row.ms)) / requests) : null,
            sources: sources.map((row) => ({ source: row.source, requests: Number(row.requests) || 0 })),
            pages: pages.map((row) => ({ path: row.path, requests: Number(row.requests) || 0 })),
            countries: countries.filter((row) => row.people === true).map((row) => ({ country: row.country, requests: Number(row.requests) || 0 })),
            devices: devices.map((row) => ({ device: row.device, requests: Number(row.requests) || 0 })),
        };
    } catch { return null; }
}

module.exports = { periodOf, networkOf, trafficOf, siteTrafficOf, FIXED, WINDOWS };
