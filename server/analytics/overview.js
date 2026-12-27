'use strict';

// The overview uses only existing aggregate counts. A visitor is distinct within one site and one UTC day;
// the source cannot tell whether the same person came on another day or another site.
const DAY = 86400000;
const FIXED = { today: 1, week: 7, month: 30, quarter: 90 };
// The windows the counting source answers (Network's /api/v1/stats and Report's own tables: 7, 30 or 90; anything else
// is answered as 30). A period of another length is read from the smallest of them whose daily points reach back to the
// period before, else from the longest; what that does not reach stays unknown.
const WINDOWS = [7, 30, 90];
const day = (t) => new Date(t).toISOString().slice(0, 10);
const integer = (v) => (typeof v === 'number' || typeof v === 'string' && v.trim()) && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null;
const sum = (rows) => rows.reduce((n, value) => n + Number(value || 0), 0);
const change = (now, before) => now != null && before > 0 ? Math.round((now - before) * 100 / before) : null;

function periodOf(query = {}, now = Date.now()) {
    const today = day(now);
    const raw = String(query.period || '');
    const legacy = Number(query.days);
    const year = raw === 'year' || !raw && legacy === 365;
    const period = FIXED[raw] ? raw : raw === 'custom' || year ? 'custom'
        : legacy === 1 ? 'today' : legacy === 7 ? 'week' : legacy === 90 ? 'quarter' : 'month';
    let from, to;
    if (period === 'custom') {
        from = year ? day(now - 364 * DAY) : String(query.from || ''); to = year ? today : String(query.to || '');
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

// Fixed 7/30/90-day windows use the published source totals, never a sum of their sparse charts.
// Today's count is a single daily point when the counter supplies a longer window. Own dates
// add only published days; a missing/suppressed day makes the sum a lower bound, not zero.
function freshWindow(stats, range) {
    const at = stats && stats.generated_at ? Date.parse(stats.generated_at) : NaN;
    return range.period !== 'custom' && Number(stats.window_days) === range.days && Number.isFinite(at) && day(at) === range.to;
}

function spanDays(span, days) {
    return Array.from({ length: days }, (_, i) => day(Date.parse(`${span.from}T00:00:00Z`) + i * DAY));
}

function publishedSpan(points, span, days, { small = false, allowPartial = false } = {}) {
    const dates = spanDays(span, days);
    if (!Array.isArray(points)) return { value: null, partial: true, daily: dates.map(day => ({ day, n: null })) };
    const byDay = new Map(), duplicate = new Set();
    for (const point of points) {
        if (!point || !dates.includes(point.day)) continue;
        if (byDay.has(point.day)) duplicate.add(point.day);
        const value = integer(point.n);
        byDay.set(point.day, small && value > 0 && value < 5 ? null : value);
    }
    const daily = dates.map(day => ({ day, n: duplicate.has(day) ? null : byDay.get(day) ?? null }));
    const known = daily.filter(p => p.n != null);
    const partial = known.length !== daily.length;
    // Duplicate dates are an ambiguous source answer, not another published observation.
    const value = duplicate.size || !known.length || partial && !allowPartial ? null : sum(known.map(p => p.n));
    return { value, partial, daily };
}

// A comparison covers the same sites and complete spans on both sides. Lower bounds do not imply
// an exact percentage. A site without a daily visitor curve still has the source's window total.
function paired(sites, key, prevKey, partialKey, prevPartialKey, allowPartial = false) {
    const counted = sites.filter(s => integer(s[key]) != null);
    const partial = allowPartial && (counted.length !== sites.length || counted.some(s => s[partialKey]));
    const beforeKnown = counted.length && counted.every(s => integer(s[prevKey]) != null && !s[prevPartialKey]);
    return {
        counted,
        now: counted.length ? sum(counted.map(s => s[key])) : null,
        before: beforeKnown ? sum(counted.map(s => s[prevKey])) : null,
        partial,
    };
}

function networkOf(stats, range) {
    if (!stats) return null;
    const fixed = freshWindow(stats, range);
    const own = range.period === 'custom';
    const fromDays = own || range.period === 'today' && !fixed;
    const viewGap = span => span.from <= '2026-12-26' && span.to >= '2026-12-26';
    const gap = viewGap(range) || viewGap(range.previous);
    const before = { ...range.previous, days: range.days };
    const points = (rows, span = range, small = false) => publishedSpan(rows, span, range.days, { small, allowPartial: own });
    const sites = (stats.sites || []).map(site => {
        const views = points(site.daily, range, true), visitors = points(site.visitors_daily);
        const previousViews = points(site.daily, before, true), previousVisitors = points(site.visitors_daily, before);
        const pageviews = fixed ? integer(site.pageviews) : fromDays ? views.value : null;
        const pageviewsPrev = fixed ? integer(site.pageviews_prev) : fromDays ? previousViews.value : null;
        const people = fixed ? integer(site.unique_visitors) : fromDays ? visitors.value : null;
        const peoplePrev = fixed ? integer(site.visitors_prev) : fromDays ? previousVisitors.value : null;
        return {
            ...site, pageviews, pageviews_prev: pageviewsPrev, unique_visitors: people, visitors_prev: peoplePrev,
            pageviews_partial: own && views.partial, pageviews_prev_partial: own && previousViews.partial,
            visitors_partial: own && visitors.partial, visitors_prev_partial: own && previousVisitors.partial,
            daily: views.daily, visitors_daily: visitors.daily,
            change_pct: !range.compare || gap || own && (views.partial || previousViews.partial) ? null
                : fixed && integer(site.pageviews) != null && site.change_pct != null ? Number(site.change_pct) : change(pageviews, pageviewsPrev),
        };
    });
    const visitors = paired(sites, 'unique_visitors', 'visitors_prev', 'visitors_partial', 'visitors_prev_partial', own);
    const views = paired(sites, 'pageviews', 'pageviews_prev', 'pageviews_partial', 'pageviews_prev_partial', own);
    const visitorDays = spanDays(range, range.days).map(date => {
        const values = sites.map(s => s.visitors_daily.find(p => p.day === date)?.n).filter(v => v != null);
        return { day: date, n: values.length ? sum(values) : null };
    });
    const viewSeries = points(stats.pageviews_daily, range, true);
    const viewDays = viewSeries.daily.map(p => p.day === '2026-12-26' ? { ...p, n: null, gap: true } : p);
    const totals = stats.totals || {};
    const accountDays = stats.accounts && stats.accounts.daily;
    const newAccounts = points(accountDays), prevAccounts = points(accountDays, before);
    const accountModel = stats.accounts ? { ...stats.accounts,
        new: fixed ? integer(stats.accounts.new) : fromDays ? newAccounts.value : null,
        prev: range.compare ? fixed ? integer(stats.accounts.prev) : fromDays && !prevAccounts.partial ? prevAccounts.value : null : null,
        partial: own && newAccounts.partial, daily: newAccounts.daily } : null;
    return {
        sites,
        visitors: visitors.now, visitors_prev: range.compare && !visitors.partial ? visitors.before : null,
        visitors_partial: visitors.partial,
        visitors_daily: visitorDays, visitors_sites_counted: visitors.counted.length,
        pageviews: fixed ? integer(totals.pageviews) : fromDays ? views.now : null,
        pageviews_prev: !range.compare || gap || views.partial ? null : fixed ? integer(totals.pageviews_prev) : fromDays ? views.before : null,
        pageviews_partial: views.partial, pageviews_daily: viewDays, pageviews_gap: gap,
        accounts: accountModel, source_at: stats.generated_at || null,
        visitor_change_pct: range.compare && !visitors.partial ? change(visitors.now, visitors.before) : null,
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
            return { day: date, n: daily.some(r => isoDay(r.day) === date) ? sum(rows.filter((r) => isoDay(r.day) === date).map((r) => r.requests)) : null };
        });
        const healthDays = Array.from({ length: range.days }, (_, i) => {
            const date = day(Date.parse(`${range.from}T00:00:00Z`) + i * DAY);
            const rows = daily.filter((r) => isoDay(r.day) === date);
            const requests = sum(rows.map((r) => r.requests));
            return { day: date, errors: rows.length ? sum(rows.map((r) => r.errors)) : null,
                avg_ms: requests ? Math.round(sum(rows.map((r) => r.ms)) / requests) : null };
        });
        const requests = sum(daily.map(r => r.requests));
        return {
            errors: daily.length ? sum(daily.map(r => r.errors)) : null,
            avg_ms: requests ? Math.round(sum(daily.map(r => r.ms)) / requests) : null,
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
        const healthDays = spanDays(range, range.days).map(date => {
            const rows = daily.filter(r => dateOf(r.day) === date), total = sum(rows.map(r => r.requests));
            return { day: date, errors: rows.length ? sum(rows.map(r => r.errors)) : null, avg_ms: total ? Math.round(sum(rows.map(r => r.ms)) / total) : null };
        });
        return {
            errors_daily: daily.length ? healthDays.map(r => ({ day: r.day, n: r.errors })) : null,
            speed_daily: daily.length ? healthDays.map(r => ({ day: r.day, n: r.avg_ms })) : null,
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
