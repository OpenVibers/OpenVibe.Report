'use strict';

/**
 * Small counts in Report's open data (plan 109): one rule for every public surface.
 *
 * A page-view or tool-open count of one to four is withheld (null): a tiny count can point at one person's visit.
 * Zero and five-and-up are published. Other counts (accounts, coins, live totals) keep the source's own numbers.
 */
const MIN_PUBLISHED = 5;

function publishCount(v) {
    if (v == null || v === '' || !Number.isFinite(Number(v))) return null;
    const n = Number(v);
    if (n === 0) return 0;
    return n >= MIN_PUBLISHED ? n : null;
}

function hidePct(map, nowKey, prevKey, pctKey) {
    if (!map || !Object.prototype.hasOwnProperty.call(map, pctKey)) return;
    const nowHidden = Object.prototype.hasOwnProperty.call(map, nowKey) && map[nowKey] == null;
    const prevHidden = Object.prototype.hasOwnProperty.call(map, prevKey) && map[prevKey] == null;
    if (nowHidden || prevHidden) map[pctKey] = null;
}

function hideSeries(series) {
    return Array.isArray(series) ? series.map((row) => (row && typeof row === 'object' ? { ...row, n: publishCount(row.n) } : row)) : series;
}

/** A copy of the open stats answer with every small page-view/tool count withheld. Idempotent. */
function hideSmallCounts(stats) {
    if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return stats;
    const out = JSON.parse(JSON.stringify(stats));
    if (out.totals && typeof out.totals === 'object') {
        out.totals.pageviews = publishCount(out.totals.pageviews);
        out.totals.pageviews_prev = publishCount(out.totals.pageviews_prev);
        hidePct(out.totals, 'pageviews', 'pageviews_prev', 'change_pct');
    }
    if (out.pageviews_daily != null) out.pageviews_daily = hideSeries(out.pageviews_daily);
    for (const key of ['sites', 'tools']) {
        for (const item of Array.isArray(out[key]) ? out[key] : []) {
            if (!item || typeof item !== 'object') continue;
            for (const field of ['pageviews', 'pageviews_prev', 'opens_24h', 'opens_7d', 'opens_prev_7d']) {
                if (Object.prototype.hasOwnProperty.call(item, field)) item[field] = publishCount(item[field]);
            }
            hidePct(item, 'pageviews', 'pageviews_prev', 'change_pct');
            hidePct(item, 'opens_7d', 'opens_prev_7d', 'growth_7d_pct');
            if (item.daily != null) item.daily = hideSeries(item.daily);
        }
    }
    return out;
}

module.exports = { MIN_PUBLISHED, publishCount, hideSmallCounts };
