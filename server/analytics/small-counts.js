'use strict';

/**
 * Small counts in Report's open data (plan 109): one rule for every public surface.
 *
 * A page-view or tool-open count of one to four is withheld (null): a tiny count can point at one person's visit.
 * Zero and five-and-up are published. Other counts (accounts, coins, live totals) keep the source's own numbers.
 *
 * A total is always published, and it leaves out what is withheld: a site with `daily: [3, 40]` shows `[null, 40]` and
 * the total 40, never 43, so no difference of the numbers gives the 3 back. That is how OpenVibe.Network adds its own
 * answer up (server/stats/open.js: "the total is the sum of the rows the page shows"), for this window and for the
 * windows before it, and so does Report's own answer (query.js reportStats). An answer from either keeps every total it
 * has. The window before is not in an answer's days, so only its source can leave a small day out of it. A small day that
 * is in the answer leaves every sum it is part of here:
 *
 *   site/tool  pageviews      every day of its `daily` (the window)
 *              opens_24h      today's day (UTC, from generated_at)
 *              opens_7d       today and the six days before
 *              opens_prev_7d  the seven days before those, as far as the window holds them
 *   network    pageviews_daily[day]  every site's count on that day
 *              totals.pageviews      every site's pageviews
 *
 * 2026-12-26: before, a total was withheld as soon as one of its parts was. With sixty sites and thirty days there is
 * always a small day somewhere, so every network day, every total and most sites came out empty, and the feed's card
 * read "Page views, 30 days: 0".
 *
 * A percentage follows the two published sides (see showPct). Running the rule twice changes nothing.
 */
const MIN_PUBLISHED = 5;
const DAY_MS = 86_400_000;
const has = (o, k) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k);
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));
const shiftDay = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * DAY_MS).toISOString().slice(0, 10);

function publishCount(v) {
    if (v == null || v === '' || !Number.isFinite(Number(v))) return null;
    const n = Number(v);
    if (n === 0) return 0;
    return n >= MIN_PUBLISHED ? n : null;
}

/** The change between two published sides, as OpenVibe.Network rounds it; null when there is nothing to compare with. */
function change(now, before) { return now != null && before > 0 ? Math.round(((now - before) / before) * 100) : null; }

/**
 * A change and the side it is shown beside give the other side back (prev = now / (1 + pct / 100)). So where a side lost
 * a withheld part (`cut`), the change is worked out again from the two sides as published. When the earlier side was not
 * sent, the source's change stays unless the side it gives back is a one-to-four count.
 */
function showPct(map, nowKey, prevKey, pctKey, cut) {
    if (!map || !has(map, pctKey) || map[pctKey] == null) return;
    const now = map[nowKey];
    if (now == null) { map[pctKey] = null; return; }
    if (has(map, prevKey)) { if (map[prevKey] == null || cut) map[pctKey] = change(now, map[prevKey]); return; }
    if (cut) { map[pctKey] = null; return; }
    const ratio = 1 + Number(map[pctKey]) / 100;
    if (!Number.isFinite(ratio)) { map[pctKey] = null; return; }
    if (Number(now) === 0 && ratio === 0) return;
    const implied = Number(now) / ratio;
    if (!Number.isFinite(implied) || Math.round(implied) < MIN_PUBLISHED) map[pctKey] = null;
}

/**
 * A total without the part that is withheld from it. What is left is a count like any other: one to four hides. When
 * nothing but withheld counts was in it, it is unknown (null), never a zero that reads as measured.
 */
function without(total, part) {
    if (total == null || total === '' || !Number.isFinite(Number(total))) return null;
    const left = Math.max(0, Number(total) - part);
    return part > 0 && left === 0 ? null : publishCount(left);
}

/** A series with its small days withheld, and what was withheld on which day (`undated`: a row without a usable day). */
function hideSeries(series, taken = null) {
    const hidden = { days: new Map(), undated: 0 };
    if (!Array.isArray(series)) return { series, hidden };
    const out = series.map((row) => {
        if (!row || typeof row !== 'object') return row;
        const raw = row.n == null || row.n === '' || !Number.isFinite(Number(row.n)) ? null : Number(row.n);
        const n = raw == null ? null : without(raw, taken ? taken.get(row.day) || 0 : 0);
        if (raw != null && n == null) {
            if (isDay(row.day)) hidden.days.set(row.day, (hidden.days.get(row.day) || 0) + raw); else hidden.undated += raw;
        }
        return { ...row, n };
    });
    return { series: out, hidden };
}

/** The UTC day the answer was computed on: the day `opens_24h` and the rolling seven days end. Null when unknown. */
function todayOf(stats) {
    const at = stats && Date.parse(stats.generated_at);
    return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null;
}

/** One site or tool: its small days, and every sum without them. Returns the withheld days and what its total lost. */
function hideItem(item, today) {
    const { series, hidden } = hideSeries(item.daily);
    if (item.daily != null) item.daily = series;
    const all = [...hidden.days.values()].reduce((a, n) => a + n, 0) + hidden.undated;
    /** What was withheld from `back` days ago over `len` days; a day that cannot be placed counts in every range. */
    const inRange = (back, len) => {
        if (!today) return all;
        const from = shiftDay(today, -(back + len - 1)), to = shiftDay(today, -back);
        return [...hidden.days].reduce((a, [d, n]) => a + (d >= from && d <= to ? n : 0), hidden.undated);
    };
    const lost = { days: hidden.days, total: 0 };
    const cut = {};
    const parts = { pageviews: all, pageviews_prev: 0, opens_24h: inRange(0, 1), opens_7d: inRange(0, 7), opens_prev_7d: inRange(7, 7) };
    for (const [field, part] of Object.entries(parts)) {
        if (!has(item, field)) continue;
        const raw = item[field];
        item[field] = without(raw, part);
        cut[field] = item[field] !== raw;
        if (field === 'pageviews' && raw != null && Number.isFinite(Number(raw))) lost.total = Number(raw) - (item[field] || 0);
    }
    // A tool has no window total: its change is its seven days' one.
    const week = cut.opens_7d || cut.opens_prev_7d;
    if (has(item, 'pageviews')) showPct(item, 'pageviews', 'pageviews_prev', 'change_pct', cut.pageviews || cut.pageviews_prev);
    else showPct(item, 'opens_7d', 'opens_prev_7d', 'change_pct', week);
    showPct(item, 'opens_7d', 'opens_prev_7d', 'growth_7d_pct', week);
    return lost;
}

/** A copy of the open stats answer with every small page-view/tool count withheld, and every total without them. */
function hideSmallCounts(stats) {
    if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return stats;
    const out = JSON.parse(JSON.stringify(stats));
    const today = todayOf(out);

    // The sites add up into the network's days and totals; the tools are counted on their own hosts and do not.
    const siteDays = new Map();
    let siteTotals = 0;
    for (const key of ['sites', 'tools']) {
        for (const item of Array.isArray(out[key]) ? out[key] : []) {
            if (!item || typeof item !== 'object') continue;
            const lost = hideItem(item, today);
            if (key !== 'sites') continue;
            for (const [d, n] of lost.days) siteDays.set(d, (siteDays.get(d) || 0) + n);
            siteTotals += lost.total;
        }
    }

    let networkDays = 0;
    if (out.pageviews_daily != null) {
        const { series, hidden } = hideSeries(out.pageviews_daily, siteDays);
        out.pageviews_daily = series;
        // An answer without its sites: the small network days leave the total here instead of through a site.
        if (!Array.isArray(out.sites) || !out.sites.length) networkDays = [...hidden.days.values()].reduce((a, n) => a + n, 0) + hidden.undated;
    }
    if (out.totals && typeof out.totals === 'object') {
        const { pageviews: now, pageviews_prev: before } = out.totals;
        if (has(out.totals, 'pageviews')) out.totals.pageviews = without(out.totals.pageviews, siteTotals + networkDays);
        if (has(out.totals, 'pageviews_prev')) out.totals.pageviews_prev = publishCount(out.totals.pageviews_prev);
        showPct(out.totals, 'pageviews', 'pageviews_prev', 'change_pct', out.totals.pageviews !== now || out.totals.pageviews_prev !== before);
    }
    return out;
}

module.exports = { MIN_PUBLISHED, publishCount, hideSmallCounts };
