'use strict';
/**
 * The AI meter's job (plan L40 and L41): the daily roll-ups of the usage records, and the pruning of the raw records
 * after 90 days. The roll-ups are kept for good. Each pass also erases what a deletion applied by an earlier release
 * left (server/identity/account-data.js eraseEarlier): that release erased the session reports only.
 *
 * The job stays off under drill mode (REPORT_DRILL=1) and off when REPORT_JOBS=0, so a drill never changes the
 * numbers. A failed pass logs one short line and the next pass retries; the last good roll-up stays in place.
 */
const aiUsage = require('../analytics/ai-usage');
const { eraseEarlier } = require('../identity/account-data');

function createAiUsageJobs({ config = {}, store = null, now = () => Date.now(), log = console } = {}) {
    const cfg = config.jobs || {};
    let timer = null;
    let active = null;
    let stopping = false;

    async function runOnce() {
        if (!store) return { skipped: 'no_database' };
        if (config.drill) return { skipped: 'drill' };
        if (cfg.enabled === false) return { skipped: 'disabled' };
        if (stopping) return { skipped: 'stopped' };
        if (active) return { skipped: 'running' };
        active = (async () => {
            try {
                // First, so the roll-up never counts them again: what a deletion applied by an earlier release left.
                const earlier = await eraseEarlier(store.db);
                if (stopping) return { skipped: 'stopped' };
                const rolled = await aiUsage.rollup(store, { days: cfg.aiUsageRollupDays || 14 });
                if (stopping) return { skipped: 'stopped' };
                const pruned = await aiUsage.prune(store, { now: now(), days: cfg.aiUsageRetentionDays || aiUsage.RAW_RETENTION_DAYS });
                return { days: rolled.days, rows: rolled.rows, raw_pruned: pruned.raw, events_pruned: pruned.events, earlier_erased: earlier };
            } catch (err) {
                const msg = String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 200);
                log.warn('[OpenVibe.Report] the AI meter roll-up failed: ' + msg);
                return { error: msg };
            }
        })().finally(() => { active = null; });
        return active;
    }

    function start() {
        if (timer) return timer;
        if (config.drill) return null;          // a drill never changes the numbers
        if (cfg.enabled === false) return null;
        stopping = false;
        const every = Math.max(60_000, Number(cfg.aiUsageIntervalMs) || 60 * 60_000);
        timer = setInterval(() => { runOnce().catch(() => {}); }, every);
        if (typeof timer.unref === 'function') timer.unref();
        return timer;
    }

    async function stop() {
        stopping = true;
        if (timer) { clearInterval(timer); timer = null; }
        if (active) await active;
    }

    return { start, stop, runOnce };
}

module.exports = { createAiUsageJobs };
