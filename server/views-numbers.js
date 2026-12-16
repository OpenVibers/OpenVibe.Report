'use strict';

/**
 * The numbers Report derives from what OpenVibe.Media gives (12-16, the creator analytics API): never invented, each
 * is a share or a change of Media's own totals, and the funnel is Media's five stages in order — impressions ->
 * views -> watched -> engaged -> completed — with the ratio between each stage and the one before it.
 */

const round1 = (x) => Math.round(x * 10) / 10;

/** part / whole as a percentage (one decimal), or null when the whole is zero or not a number. */
function pctOf(part, whole) {
    const p = Number(part);
    const w = Number(whole);
    if (!Number.isFinite(p) || !Number.isFinite(w) || w <= 0) return null;
    return round1((p / w) * 100);
}

/** For each numeric field of the current totals, the change from the previous totals in % (null when no previous). */
function changePct(current, previous) {
    const out = {};
    for (const [k, v] of Object.entries(current || {})) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const p = previous && typeof previous[k] === 'number' && Number.isFinite(previous[k]) ? previous[k] : null;
        out[k] = p == null || p === 0 ? null : round1(((v - p) / p) * 100);
    }
    return out;
}

const FUNNEL_STAGES = ['impressions', 'views', 'watched', 'engaged', 'completed'];

/** The funnel with each stage's value, its share of the stage before (rate_pct), the previous value and change. */
function funnelOf(current, previous) {
    const cur = current || {};
    const prev = previous || {};
    const valueOf = (src, key) => (src && typeof src[key] === 'number' && Number.isFinite(src[key]) ? src[key] : null);
    return FUNNEL_STAGES.map((stage, i) => {
        const value = valueOf(cur, stage);
        const previousValue = valueOf(prev, stage);
        const step = { stage, value };
        if (i > 0) step.rate_pct = pctOf(value, valueOf(cur, FUNNEL_STAGES[i - 1]));
        step.previous = previousValue;
        step.change_pct = value != null && previousValue != null && previousValue !== 0
            ? round1(((value - previousValue) / previousValue) * 100) : null;
        return step;
    });
}

/** Rows with the share of the total's views each one takes (share_pct). */
function withViewShare(rows, totalViews) {
    return (Array.isArray(rows) ? rows : []).map((row) => ({ ...row, share_pct: pctOf(row.views, totalViews) }));
}

module.exports = { pctOf, changePct, funnelOf, withViewShare, FUNNEL_STAGES };
