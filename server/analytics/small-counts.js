'use strict';

/**
 * Small counts in Report's open data (plan 109): one rule for every public surface.
 *
 * A page-view or tool-open count of one to four is withheld (null): a tiny count can point at one person's visit.
 * Zero and five-and-up are published. Other counts (accounts, coins, live totals) keep the source's own numbers.
 *
 * Withholding a cell is not enough when the totals it adds into stay visible: a site with `pageviews: 43` and
 * `daily: [3, 40]` would give the 3 back as 43 - 40. So a total is published only when none of its parts is
 * withheld; every visible number is then a sum of visible cells, and no difference of them rebuilds a hidden one.
 * The parts, as OpenVibe.Network and Report's own query build them:
 *
 *   site/tool  pageviews      every day of its `daily` (the window)
 *              pageviews_prev the window before it
 *              opens_24h      today's day (UTC, from generated_at)
 *              opens_7d       today and the six days before
 *              opens_prev_7d  the seven days before those
 *   network    pageviews_daily[day]  every site's count on that day
 *              totals.pageviews      every site's pageviews and every network day
 *              totals.pageviews_prev every site's pageviews_prev
 *
 * The answers are read together: ?days=7|30|90 is open to anyone, and so is the same answer on an earlier day. A
 * total over days before this answer's own `daily` holds days another answer publishes one by one: the week before a
 * seven-day answer is in the thirty-day `daily`, the thirty days before a thirty-day answer are in the ninety-day one,
 * and every window before is the `daily` of the same answer one window earlier (the ninety days before today were the
 * ninety-day `daily` of ninety days ago). A small day withheld there is given back by that total minus its published
 * days, and its withheld state cannot be seen from this answer. So such a total is withheld (present and null):
 * `pageviews_prev` always, `opens_prev_7d` unless its seven days lie inside the window. A change against it is
 * withheld with it (see hidePct).
 *
 * A percentage is withheld when either side is withheld, or when it would give a small side back (see hidePct).
 * Running the rule twice changes nothing.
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

/**
 * A change and the side it is shown beside give the other side back (prev = now / (1 + pct / 100)). So a change is
 * withheld when its current side is not shown, its earlier side is withheld (present and null), or its earlier side
 * lies outside this answer's days (`earlierOutside`): that side, rebuilt from the change, is the same cross-window
 * total as a sent one. When the answer leaves an earlier side inside the window out altogether (not withheld, just
 * not sent), the change is withheld only when the side it gives back is a small count: a change rounded to a whole
 * percent rebuilds a one-to-four side far closer than half a view, so rounding it to the nearest view finds every one
 * of them. A change that gives back no number (0 now, -100%) discloses none.
 */
function hidePct(map, nowKey, prevKey, pctKey, earlierOutside = false) {
    if (!map || !has(map, pctKey) || map[pctKey] == null) return;
    const now = map[nowKey];
    if (now == null || earlierOutside) { map[pctKey] = null; return; }
    if (has(map, prevKey)) { if (map[prevKey] == null) map[pctKey] = null; return; }
    const ratio = 1 + Number(map[pctKey]) / 100;
    if (!Number.isFinite(ratio)) { map[pctKey] = null; return; }
    if (Number(now) === 0 && ratio === 0) return;
    const implied = Number(now) / ratio;
    if (!Number.isFinite(implied) || Math.round(implied) < MIN_PUBLISHED) map[pctKey] = null;
}

/**
 * The withheld days of a series: a row whose count is not publishable (one to four, or already withheld as null).
 * `undated` is set when such a row carries no usable day, so every range it might belong to is treated as hit.
 */
function hiddenDays() { return { days: new Set(), undated: false }; }
function markHidden(set, day) { if (isDay(day)) set.days.add(day); else set.undated = true; }
function anyHidden(set) { return set.undated || set.days.size > 0; }
function hiddenIn(set, from, to) {
    if (set.undated) return true;
    for (const d of set.days) if (d >= from && d <= to) return true;
    return false;
}

/** Withholds each small cell of a day series and the cells `alsoHidden` names; records what it withheld. */
function hideSeries(series, hidden, alsoHidden = null) {
    if (!Array.isArray(series)) return series;
    return series.map((row) => {
        if (!row || typeof row !== 'object') return row;
        let n = publishCount(row.n);
        if (n != null && alsoHidden && (alsoHidden.undated || alsoHidden.days.has(row.day))) n = null;
        if (n == null) markHidden(hidden, row.day);
        return { ...row, n };
    });
}

/** The UTC day the answer was computed on: the day `opens_24h` and the rolling seven days end. Null when unknown. */
function todayOf(stats) {
    const at = stats && Date.parse(stats.generated_at);
    return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null;
}

/** The first day of the answer's own window (`window_days` ending today), or null when either is unknown. */
function windowStartOf(stats, today) {
    const days = Number(stats && stats.window_days);
    return today && Number.isInteger(days) && days > 0 ? shiftDay(today, -(days - 1)) : null;
}

/**
 * One site or tool: its small cells and every window total that holds one of them, or that reaches before the
 * window (its days are another answer's cells, not checked here). Returns what it withheld.
 */
function hideItem(item, today, windowStart) {
    const cells = hiddenDays();
    if (item.daily != null) item.daily = hideSeries(item.daily, cells);
    // A range ending today, without a known today, cannot be placed: any withheld day withholds it. A range before
    // today is published only when it is placed inside the window and holds no withheld day.
    const outside = (back, len) => back > 0 && (!today || !windowStart || shiftDay(today, -(back + len - 1)) < windowStart);
    const range = (back, len) => {
        if (outside(back, len)) return true;
        return today ? hiddenIn(cells, shiftDay(today, -(back + len - 1)), shiftDay(today, -back)) : anyHidden(cells);
    };
    const parts = {
        pageviews: anyHidden(cells),
        pageviews_prev: true,           // the window before: always before this answer's days
        opens_24h: range(0, 1),
        opens_7d: range(0, 7),
        opens_prev_7d: range(7, 7),
    };
    const withheld = { cells, pageviews: false };
    for (const [field, partHidden] of Object.entries(parts)) {
        if (!has(item, field)) continue;
        const shown = publishCount(item[field]);
        const out = partHidden ? null : shown;
        if (out == null && item[field] != null) withheld[field] = true;
        item[field] = out;
    }
    hidePct(item, 'pageviews', 'pageviews_prev', 'change_pct', true);
    hidePct(item, 'opens_7d', 'opens_prev_7d', 'growth_7d_pct', outside(7, 7));
    return withheld;
}

/** A copy of the open stats answer with every small page-view/tool count withheld, and every total that holds one. */
function hideSmallCounts(stats) {
    if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return stats;
    const out = JSON.parse(JSON.stringify(stats));
    const today = todayOf(out);
    const windowStart = windowStartOf(out, today);

    // The sites add up into the network's days and totals; the tools are counted on their own hosts and do not.
    const siteCells = hiddenDays();
    let siteTotalHidden = false;
    for (const key of ['sites', 'tools']) {
        for (const item of Array.isArray(out[key]) ? out[key] : []) {
            if (!item || typeof item !== 'object') continue;
            const withheld = hideItem(item, today, windowStart);
            if (key !== 'sites') continue;
            for (const d of withheld.cells.days) siteCells.days.add(d);
            if (withheld.cells.undated) siteCells.undated = true;
            if (withheld.pageviews || anyHidden(withheld.cells)) siteTotalHidden = true;
        }
    }

    const networkCells = hiddenDays();
    if (out.pageviews_daily != null) out.pageviews_daily = hideSeries(out.pageviews_daily, networkCells, siteCells);
    if (out.totals && typeof out.totals === 'object') {
        const totalHidden = siteTotalHidden || anyHidden(networkCells);
        if (has(out.totals, 'pageviews')) out.totals.pageviews = totalHidden ? null : publishCount(out.totals.pageviews);
        // The network's window before: every site's window before, so before this answer's days too.
        if (has(out.totals, 'pageviews_prev')) out.totals.pageviews_prev = null;
        hidePct(out.totals, 'pageviews', 'pageviews_prev', 'change_pct', true);
    }
    return out;
}

module.exports = { MIN_PUBLISHED, publishCount, hideSmallCounts };
