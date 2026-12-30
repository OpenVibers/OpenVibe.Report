'use strict';
/**
 * The AI meter's job (plan L40 and L41): the daily roll-ups of the usage records, and the pruning of the raw records
 * after 90 days. The roll-ups are kept for good. Each pass also erases what a deletion applied by an earlier release
 * left (server/identity/account-data.js eraseEarlier): that release erased the session reports only.
 *
 * The first pass runs a minute after a start (unless REPORT_JOBS_ON_BOOT=0), then one every ten minutes
 * (REPORT_AI_USAGE_INTERVAL_MS): counted from the start alone, a pass came an hour after a deploy, so on a day with a
 * deploy every half hour the open totals stayed at zero (12-30: 274 raw calls, no roll-up). A pass with 100,000 raw
 * records and ten minutes of new calls takes well under a second.
 *
 * Never two passes at once: one at a time in a process (active), and across the processes of a deploy every
 * transaction that rewrites a day holds ROLLUP_LOCK (server/analytics/ai-usage.js); a pass that finds it held ends
 * with { skipped: 'locked' }. A stopping process leaves after the day in hand.
 *
 * The job stays off under drill mode (REPORT_DRILL=1) and off when REPORT_JOBS=0, so a drill never changes the
 * numbers. A failed pass logs one short line and the next pass retries; the last good roll-up stays in place.
 */
const aiUsage = require('../analytics/ai-usage');
const { eraseEarlier } = require('../identity/account-data');

const FIRST_PASS_MS = 60_000;
const INTERVAL_MS = 10 * 60_000;
const TIMERS = { setTimeout, clearTimeout, setInterval, clearInterval };

/** timers: the clock's four calls, so a test runs the schedule on a fake clock. */
function createAiUsageJobs({ config = {}, store = null, now = () => Date.now(), log = console, timers = TIMERS } = {}) {
    const cfg = config.jobs || {};
    let timer = null;
    let first = null;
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
                const rolled = await aiUsage.rollup(store, { days: cfg.aiUsageRollupDays || 14, shouldStop: () => stopping });
                if (stopping) return { skipped: 'stopped' };
                if (rolled.busy) return { skipped: 'locked', rows: rolled.rows };
                const pruned = await aiUsage.prune(store, { now: now(), days: cfg.aiUsageRetentionDays || aiUsage.RAW_RETENTION_DAYS, wait: false });
                if (pruned.busy) return { skipped: 'locked', rows: rolled.rows };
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
        const every = Math.max(60_000, Number(cfg.aiUsageIntervalMs) || INTERVAL_MS);
        timer = timers.setInterval(() => runOnce().catch(() => {}), every);
        if (timer && typeof timer.unref === 'function') timer.unref();
        if (cfg.onBoot !== false) {
            first = timers.setTimeout(() => { first = null; return runOnce().catch(() => {}); }, FIRST_PASS_MS);
            if (first && typeof first.unref === 'function') first.unref();
        }
        return timer;
    }

    async function stop() {
        stopping = true;
        if (first) { timers.clearTimeout(first); first = null; }
        if (timer) { timers.clearInterval(timer); timer = null; }
        if (active) await active;
    }

    return { start, stop, runOnce };
}

module.exports = { createAiUsageJobs, FIRST_PASS_MS, INTERVAL_MS };
