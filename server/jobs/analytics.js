'use strict';

/**
 * The two background jobs (server/index.js starts them; tests never do):
 *
 *   ingest   pull Network's open stats into Report's tables every REPORT_INGEST_INTERVAL_MS and at boot
 *   shadow   compare the same window from Network and Report every REPORT_SHADOW_INTERVAL_MS and at boot: one
 *            Network answer is taken in and compared, so a rolling number that moved between two reads (the last
 *            24 hours' requests, today's pageviews) is not a difference
 *
 *   prune    drop the raw event copies (every topic) older than REPORT_EVENTS_RETENTION_DAYS, every
 *            REPORT_EVENTS_PRUNE_INTERVAL_MS and at boot; only when that is set (server/analytics/raw-events.js)
 *
 * No job runs when REPORT_JOBS=0. A failed pass logs one short line and leaves the last good data in place;
 * the next pass retries. Overlapping passes in one process are skipped.
 */
const rawEvents = require('../analytics/raw-events');

function createAnalyticsJobs({ config = {}, analytics = null, shadow = null, network = null, now = () => Date.now(), log = console } = {}) {
    const cfg = config.jobs || {};
    const timers = [];
    let stopping = false;
    let ingestBusy = false;
    let shadowBusy = false;
    let pruneBusy = false;

    async function runIngest() {
        if (stopping || !analytics || ingestBusy) return null;
        ingestBusy = true;
        try {
            const out = [];
            for (const days of cfg.ingestWindows || [7, 30, 90]) {
                if (stopping) break;
                out.push(await analytics.ingestNetwork({ days }));
            }
            if (out.length && out.every((x) => x && x.ok === false && x.reason === 'network_did_not_answer')) log.warn('[OpenVibe.Report] ingest: Network did not answer; keeping the last numbers');
            return out;
        } catch (err) {
            log.warn(`[OpenVibe.Report] ingest failed: ${String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 200)}`);
            return null;
        } finally { ingestBusy = false; }
    }

    async function runShadow() {
        if (stopping || !shadow || shadowBusy) return null;
        shadowBusy = true;
        try {
            const days = cfg.shadowWindowDays || 7;
            // One Network answer for both sides: taken in first, then compared. Two reads minutes apart never agree on the
            // rolling numbers, so most passes were "differences" that were only the clock (11-03: 382 of 579 passes in a
            // week, 46-58 numbers each, while the equal passes fell between them). A number Report does not reproduce from
            // that same answer is still a difference.
            let stats;
            if (network && typeof network.stats === 'function' && analytics) {
                stats = await network.stats(days);
                if (stopping) return null;
                if (stats) await analytics.ingestStats(stats);
            }
            if (stopping) return null;
            const out = await shadow.compare(stats ? { days, stats } : { days });
            if (out && out.status === 'differences') log.warn(`[OpenVibe.Report] shadow: ${out.differences} difference(s) over ${cfg.shadowWindowDays || 7} days`);
            return out;
        } catch (err) {
            log.warn(`[OpenVibe.Report] shadow failed: ${String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 200)}`);
            return null;
        } finally { shadowBusy = false; }
    }

    async function runPrune() {
        const days = rawEvents.retentionDays(cfg.eventsRetentionDays);
        if (stopping || !days || !analytics || !analytics.store || pruneBusy) return null;
        pruneBusy = true;
        try {
            const out = await rawEvents.pruneEvents(analytics.store, { days, now: now() });
            if (out.pruned) log.log(`[OpenVibe.Report] prune: ${out.pruned} raw event(s) older than ${out.days} days`);
            return out;
        } catch (err) {
            log.warn(`[OpenVibe.Report] prune failed: ${String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 200)}`);
            return null;
        } finally { pruneBusy = false; }
    }

    function every(ms, fn) {
        const t = setInterval(fn, ms);
        if (typeof t.unref === 'function') t.unref();
        timers.push(t);
    }

    function start() {
        if (!cfg.enabled) return false;
        stopping = false;
        if (cfg.onBoot) {
            const t = setTimeout(async () => { await runIngest(); await runShadow(); await runPrune(); }, 2_000);
            if (typeof t.unref === 'function') t.unref();
            timers.push(t);
        }
        every(cfg.ingestIntervalMs || 5 * 60_000, runIngest);
        every(cfg.shadowIntervalMs || 15 * 60_000, runShadow);
        if (rawEvents.retentionDays(cfg.eventsRetentionDays)) every(cfg.eventsPruneIntervalMs || 6 * 60 * 60_000, runPrune);
        return true;
    }

    async function stop() {
        stopping = true;
        while (timers.length) { const t = timers.pop(); clearTimeout(t); clearInterval(t); }
        // Let an in-flight pass finish before the database closes (gracefulStop awaits this step).
        const until = Date.now() + 5_000;
        while ((ingestBusy || shadowBusy || pruneBusy) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    }

    return { start, stop, runIngest, runShadow, runPrune };
}

module.exports = { createAnalyticsJobs };
