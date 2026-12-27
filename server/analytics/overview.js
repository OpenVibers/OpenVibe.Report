'use strict';

// The overview uses only existing aggregate counts. A visitor is distinct within one site and one UTC day;
// the source cannot tell whether the same person came on another day or another site.
const DAY = 86400000;
const FIXED = { today: 1, week: 7, month: 28, quarter: 90, year: 365 };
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
    return { period, from, to, days, previous, compare, sourceDays: period === 'custom' ? 365 : FIXED[period] };
}

// The total of a daily series over a span: one integer for every day of it, or unknown. A day twice, a day missing or a
// hidden count makes the whole span unknown rather than a smaller number.
function spanTotal(points, span) {
    if (!Array.isArray(points)) return null;
    const seen = new Map();
    for (const p of points) {
        if (!p || p.day < span.from || p.day > span.to) continue;
        if (seen.has(p.day)) return null;
        seen.set(p.day, integer(p.n));
    }
    if (seen.size !== span.days || [...seen.values()].some((v) => v == null)) return null;
    return sum([...seen.values()]);
}

function networkOf(stats, range) {
    if (!stats) return null;
    const custom = range.period === 'custom';
    const before = { ...range.previous, days: range.days };
    // A fixed period's totals are Network's window to the day Network made them. A copy from an earlier UTC day (a cache
    // kept over midnight) covers another window, so its totals are unknown here; daily points keep their own dates.
    const sourceDay = stats.generated_at && Number.isFinite(Date.parse(stats.generated_at)) ? day(Date.parse(stats.generated_at)) : null;
    const dated = custom || sourceDay === range.to;
    const known = (value) => dated ? value : null;
    const inRange = (point, span) => point && point.day >= span.from && point.day <= span.to;
    const viewGap = (span) => span.from <= '2026-12-26' && span.to >= '2026-12-26';
    const gap = viewGap(range) || viewGap(range.previous);
    const sites = (stats.sites || []).map((site) => {
        const views = Array.isArray(site.daily) ? site.daily.filter((p) => inRange(p, range)) : [];
        const visitors = Array.isArray(site.visitors_daily) ? site.visitors_daily.filter((p) => inRange(p, range)) : [];
        const pageviews = custom ? spanTotal(site.daily, range) : known(site.pageviews);
        const pageviewsPrev = custom ? spanTotal(site.daily, before) : known(site.pageviews_prev);
        return {
            ...site,
            pageviews,
            pageviews_prev: pageviewsPrev,
            unique_visitors: custom ? spanTotal(site.visitors_daily, range) : known(site.unique_visitors),
            visitors_prev: custom ? spanTotal(site.visitors_daily, before) : known(site.visitors_prev),
            daily: custom ? views : site.daily,
            visitors_daily: custom ? visitors : site.visitors_daily,
            change_pct: gap ? null : custom ? change(pageviews, pageviewsPrev) : known(site.change_pct),
        };
    });
    const measured = (key) => sites.filter((s) => integer(s[key]) != null);
    const visitors = measured('unique_visitors').filter((s) => Array.isArray(s.visitors_daily));
    const visitorPrev = (custom ? visitors : measured('visitors_prev').filter((s) => Array.isArray(s.visitors_daily)));
    const views = measured('pageviews');
    // A custom comparison is made over the same sites; a site counted now but not before leaves it unknown.
    const prevOver = (rows, key) => !rows.length || rows.some((s) => integer(s[key]) == null) ? null : sum(rows.map((s) => s[key]));
    const visitorTotal = visitors.length ? sum(visitors.map((s) => s.unique_visitors)) : null;
    const visitorPrevTotal = custom ? prevOver(visitorPrev, 'visitors_prev')
        : visitorPrev.length ? sum(visitorPrev.map((s) => s.visitors_prev)) : null;
    const visitorDays = [];
    for (let i = 0; i < range.days; i += 1) {
        const date = day(Date.parse(`${range.from}T00:00:00Z`) + i * DAY);
        const counted = sites.filter((s) => Array.isArray(s.visitors_daily) && s.visitors_daily.some((p) => p.day === date));
        const values = counted.map((s) => s.visitors_daily.filter((p) => p.day === date));
        visitorDays.push({ day: date, n: !values.length || values.some((v) => v.length !== 1 || integer(v[0].n) == null)
            ? null : sum(values.map((v) => v[0].n)) });
    }
    const viewDays = (custom ? (stats.pageviews_daily || []).filter((p) => inRange(p, range)) : stats.pageviews_daily || [])
        .map((p) => p.day === '2026-12-26' ? { ...p, n: null, gap: true } : p);
    const accounts = stats.accounts || null;
    const accountDays = accounts && Array.isArray(accounts.daily) ? accounts.daily : null;
    return {
        sites,
        visitors: visitorTotal,
        visitors_prev: visitorPrevTotal,
        visitors_daily: visitorDays,
        visitors_sites_counted: visitors.length,
        pageviews: custom ? (views.length ? sum(views.map((s) => s.pageviews)) : null) : known(integer(stats.totals && stats.totals.pageviews)),
        pageviews_prev: gap ? null : custom ? prevOver(views, 'pageviews_prev')
            : measured('pageviews_prev').length ? known(integer(stats.totals && stats.totals.pageviews_prev)) : null,
        pageviews_daily: viewDays,
        pageviews_gap: gap,
        accounts: custom ? {
            ...accounts,
            new: spanTotal(accountDays, range),
            prev: spanTotal(accountDays, before),
            daily: (accountDays || []).filter((p) => inRange(p, range)),
        } : accounts && { ...accounts, new: known(accounts.new), prev: known(accounts.prev) },
        source_at: stats.generated_at || null,
        source_dated: dated,
        visitor_change_pct: change(visitorTotal, visitorPrevTotal),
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

module.exports = { periodOf, networkOf, trafficOf, FIXED };
