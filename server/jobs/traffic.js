'use strict';
/**
 * The traffic job (plan AD.40): every minute, what is new in the host's nginx log of every request
 * (server/traffic/collect.js), counted into report_traffic_days; once a day, counts older than the retention go.
 *
 * Off under drill mode (REPORT_DRILL=1), when REPORT_JOBS=0, without a database, and when there is no log file (a
 * laptop, a test). A failed pass logs one short line; the next pass reads from the same saved place.
 */
const { createTrafficCollector } = require('../traffic/collect');
const { createVerifier } = require('../traffic/verify');
const { createPageCounterWatch } = require('./page-counter-watch');

function createTrafficJobs({ config = {}, store = null, network = null, metrics = null, now = Date.now, log = console, collector = null } = {}) {
    const cfg = config.jobs || {};
    const c = collector || (store ? createTrafficCollector({ store, file: cfg.trafficLog, verify: createVerifier(), log, landings: config.trafficLandings === true }) : null);
    const pageCounter = createPageCounterWatch({ network, store, metrics, now, log });
    let timer = null, first = null, active = null;
    let stopping = false;
    let lastPrune = 0;

    async function runOnce() {
        if (!c) return { skipped: 'no_database' };
        if (config.drill) return { skipped: 'drill' };
        if (cfg.enabled === false) return { skipped: 'disabled' };
        if (stopping) return { skipped: 'stopped' };
        if (active) return { skipped: 'running' };
        active = (async () => {
            const out = await c.runOnce();
            if (!out.skipped && !out.error) await pageCounter.runOnce().catch((error) => {
                log.error?.('Page-counter watch could not read both aggregate sources', error);
            });
            if (!stopping && Date.now() - lastPrune > 24 * 60 * 60 * 1000 && !out.skipped && !out.error) {
                lastPrune = Date.now();
                await c.prune(cfg.trafficRetentionDays || 400).catch(() => {});
            }
            return out;
        })().finally(() => { active = null; });
        return active;
    }

    function start() {
        if (timer || !c || config.drill || cfg.enabled === false || !cfg.trafficLog) return null;
        stopping = false;
        const every = Math.max(15_000, Number(cfg.trafficIntervalMs) || 60_000);
        timer = setInterval(() => { runOnce().catch(() => {}); }, every);
        if (typeof timer.unref === 'function') timer.unref();
        first = setTimeout(() => { first = null; runOnce().catch(() => {}); }, 5_000);
        if (typeof first.unref === 'function') first.unref();
        return timer;
    }

    async function stop() {
        stopping = true;
        if (timer) { clearInterval(timer); timer = null; }
        if (first) { clearTimeout(first); first = null; }
        if (c && typeof c.stop === 'function') await c.stop();
        if (active) await active;
    }

    return { start, stop, runOnce };
}

module.exports = { createTrafficJobs };
