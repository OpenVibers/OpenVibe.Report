'use strict';

// Only callers with additive UTC bucket data opt in. Never infer a date from a
// positional array, turn unknown into a count, or change the data tables/exports.
const lengths = { day: 86400000, hour: 3600000 };
const QUARTER = 0.25;
function bucketStart(key, period) {
    if (typeof key !== 'string') return NaN;
    if (period === 'day' && /^\d{4}-\d\d-\d\d$/.test(key)) {
        const t = Date.parse(key + 'T00:00:00.000Z');
        return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === key ? t : NaN;
    }
    if (period === 'hour' && /^\d{4}-\d\d-\d\dT\d\d(?::00:00(?:\.000)?Z)?$/.test(key)) {
        const t = Date.parse(key.slice(0, 13) + ':00:00.000Z');
        return Number.isFinite(t) && new Date(t).toISOString().slice(0, 13) === key.slice(0, 13) ? t : NaN;
    }
    return NaN;
}
function bucket(key, { period = 'day', chartNow = Date.now(), observedAt = null } = {}) {
    const start = bucketStart(key, period), length = lengths[period];
    if (!Number.isFinite(start) || !Number.isFinite(chartNow)) return { state: 'unknown', factor: 1 };
    if (start > chartNow) return { state: 'future', factor: 0 };
    if (start + length <= chartNow) return { state: 'complete', factor: 1 };
    const reported = typeof observedAt === 'number' ? observedAt
        : typeof observedAt === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(observedAt) ? Date.parse(observedAt) : NaN;
    const elapsed = Math.min(chartNow, Number.isFinite(reported) ? reported : chartNow) - start;
    return elapsed >= length * QUARTER ? { state: 'pace', factor: length / elapsed } : { state: 'waiting', factor: 0 };
}
const visible = (b) => b.state !== 'waiting' && b.state !== 'future';
const plotted = (actual, b) => Math.max(0, actual) * b.factor;
const estimate = (actual, b) => Math.round(plotted(actual, b));
const note = (state, period = 'day') => state === 'pace'
    ? `Dashed: current UTC ${period} at its pace. The tooltip gives the count so far.`
    : state === 'waiting' ? `Current UTC ${period} appears once its first quarter has passed.` : '';
const todayNote = (buckets, period = 'day') => note(buckets.find((b) => b.state === 'pace' || b.state === 'waiting')?.state, period);

module.exports = { bucketStart, bucket, visible, plotted, estimate, todayNote };
