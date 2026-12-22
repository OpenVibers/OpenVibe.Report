'use strict';

/**
 * The numbers Report derives from what OpenVibe.Media gives (12-16, the creator analytics API): never invented, each
 * is a share or a change of Media's own totals, and the funnel is Media's five stages in order — impressions ->
 * views -> watched -> engaged -> completed — with the ratio between each stage and the one before it.
 */

const round1 = (x) => Math.round(x * 10) / 10;
// Missing or withheld values are never coerced to 0: only an actual finite number is a count, while true 0 stays 0.
const finiteCount = (v) => {
    if (v == null || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

/** part / whole as a percentage (one decimal), or null when either is unknown or the whole is zero. */
function pctOf(part, whole) {
    const p = finiteCount(part);
    const w = finiteCount(whole);
    if (p === null || w === null || w <= 0) return null;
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

const COUNT_KEYS = new Set(['views', 'watched', 'people', 'bot_views', 'engaged', 'completed', 'impressions', 'previews', 'opens', 'plays',
    'watch_seconds', 'avg_watch_seconds', 'share_pct', 'rate_pct', 'change_pct', 'chats', 'peak_concurrent', 'live_now', 'new', 'returning', 'total']);
const validNumber = (v) => (v == null || (typeof v === 'number' && Number.isFinite(v) && v >= 0));

/** A totals object is usable when every present count is a finite non-negative number (null/withheld allowed). */
function validTotals(totals) {
    if (!totals || typeof totals !== 'object' || Array.isArray(totals)) return false;
    let any = false;
    for (const [k, v] of Object.entries(totals)) {
        if (v == null) continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return false;
        any = true;
    }
    return any;
}

/** Rows are usable when each is an object whose counts are non-negative finite numbers (null/withheld allowed). */
function validRows(rows) {
    return Array.isArray(rows) && rows.every((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
        for (const [k, v] of Object.entries(row)) {
            if (typeof v === 'number') { if (!Number.isFinite(v) || v < 0) return false; }
            else if (COUNT_KEYS.has(k) && v != null) return false;
        }
        return true;
    });
}

module.exports = { pctOf, changePct, funnelOf, withViewShare, FUNNEL_STAGES, validTotals, validRows };
