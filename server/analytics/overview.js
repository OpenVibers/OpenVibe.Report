'use strict';

// The overview uses only existing aggregate counts. A visitor is distinct within one site and one UTC day;
// the source cannot tell whether the same person came on another day or another site.
const DAY = 86400000;
const FIXED = { today: 1, week: 7, month: 28, quarter: 90, year: 365 };
const day = (t) => new Date(t).toISOString().slice(0, 10);
const integer = (v) => v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
const sum = (rows) => rows.reduce((n, value) => n + Number(value || 0), 0);
const change = (now, before) => now != null && before >= 100 ? Math.round((now - before) * 100 / before) : null;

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
    return { period, from, to, days, previous, compare, sourceDays: period === 'custom' ? 365 : FIXED[period] };
}

function networkOf(stats, range) {
    if (!stats) return null;
    const custom = range.period === 'custom';
    const inRange = (point, span) => point && point.day >= span.from && point.day <= span.to;
    const viewGap = (span) => span.from <= '2026-12-26' && span.to >= '2026-12-26';
    const sites = (stats.sites || []).map((site) => {
        const views = Array.isArray(site.daily) ? site.daily.filter((p) => inRange(p, range)) : [];
        const visitors = Array.isArray(site.visitors_daily) ? site.visitors_daily.filter((p) => inRange(p, range)) : [];
        const observed = (points, expected) => points && points.length === expected && points.every((p) => integer(p.n) != null)
            ? sum(points.map((p) => p.n)) : null;
        return {
            ...site,
            pageviews: custom ? observed(views, range.days) : site.pageviews,
            pageviews_prev: custom ? null : site.pageviews_prev,
            unique_visitors: custom ? observed(visitors, range.days) : site.unique_visitors,
            visitors_prev: custom ? null : site.visitors_prev,
            daily: custom ? views : site.daily,
            visitors_daily: (custom ? visitors : site.visitors_daily || []).map((p) => p.day === '2026-12-26' ? { ...p, n: null, gap: true } : p),
            change_pct: !range.compare || custom || viewGap(range) || viewGap(range.previous) || integer(site.pageviews_prev) < 100 ? null : site.change_pct,
        };
    });
    const measured = (key) => sites.filter((s) => integer(s[key]) != null);
    const visitors = measured('unique_visitors').filter((s) => Array.isArray(s.visitors_daily));
    const visitorPrev = measured('visitors_prev').filter((s) => Array.isArray(s.visitors_daily));
    const views = measured('pageviews');
    const viewsPrev = measured('pageviews_prev');
    const visitorDays = [];
    for (let i = 0; i < range.days; i += 1) {
        const date = day(Date.parse(`${range.from}T00:00:00Z`) + i * DAY);
        const counted = sites.filter((s) => Array.isArray(s.visitors_daily) && s.visitors_daily.some((p) => p.day === date));
        const values = counted.map((s) => s.visitors_daily.find((p) => p.day === date).n);
        visitorDays.push({ day: date, n: date === '2026-12-26' || !values.length || values.some((v) => integer(v) == null) ? null : sum(values), gap: date === '2026-12-26' });
    }
    const viewDays = (custom ? (stats.pageviews_daily || []).filter((p) => inRange(p, range)) : stats.pageviews_daily || [])
        .map((p) => p.day === '2026-12-26' ? { ...p, n: null, gap: true } : p);
    return {
        sites,
        visitors: visitors.length ? sum(visitors.map((s) => s.unique_visitors)) : null,
        visitors_prev: visitorPrev.length ? sum(visitorPrev.map((s) => s.visitors_prev)) : null,
        visitors_daily: visitorDays,
        visitors_sites_counted: visitors.length,
        pageviews: custom ? observed((stats.pageviews_daily || []).filter((p) => inRange(p, range)), range.days) : integer(stats.totals && stats.totals.pageviews),
        pageviews_prev: viewsPrev.length && !viewGap(range) && !viewGap(range.previous)
            ? (custom ? sum(viewsPrev.map((s) => s.pageviews_prev)) : integer(stats.totals && stats.totals.pageviews_prev)) : null,
        pageviews_daily: viewDays,
        pageviews_gap: viewGap(range) || viewGap(range.previous),
        accounts: custom ? {
            ...stats.accounts,
            new: Array.isArray(stats.accounts && stats.accounts.daily)
                ? sum(stats.accounts.daily.filter((p) => inRange(p, range)).map((p) => p.n)) : null,
            prev: null,
            daily: (stats.accounts && stats.accounts.daily || []).filter((p) => inRange(p, range)),
        } : stats.accounts,
        source_at: stats.generated_at || null,
        visitor_change_pct: viewGap(range) || viewGap(range.previous) ? null
            : change(visitors.length ? sum(visitors.map((s) => s.unique_visitors)) : null,
                visitorPrev.length ? sum(visitorPrev.map((s) => s.visitors_prev)) : null),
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

module.exports = { periodOf, networkOf, trafficOf, siteTrafficOf, FIXED };
