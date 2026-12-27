'use strict';

// A minute job checks whether browser page views advance while nginx still sees page requests.
const WAIT_MS = 45 * 60 * 1000;
const MIN_REQUESTS = 100;

function createPageCounterWatch({ network, store, metrics, now = Date.now, log = console } = {}) {
    let baseline = null;
    let state = 0;
    if (metrics) metrics.gauge({
        name: 'report_page_counter_silent',
        help: '1 when Network page views have not advanced for 45 minutes while at least 100 browser-like page requests arrived',
        collect: () => [{ labels: {}, value: state }],
    });

    async function runOnce() {
        if (!network || !store || !store.db) return { skipped: 'no_source' };
        const time = now();
        const day = new Date(time).toISOString().slice(0, 10);
        let answer, rows;
        try {
            [answer, rows] = await Promise.all([
                network.stats(7),
                store.db.prepare("SELECT COALESCE(SUM(requests), 0) AS requests FROM report_traffic_days WHERE day = ?::date AND who = 'person' AND kind = 'page'").all(day),
            ]);
        } catch (error) {
            baseline = null;
            state = 0;
            throw error;
        }
        const point = answer?.pageviews_daily?.find((row) => row.day === day);
        const pageviews = point?.n == null ? null : Number(point.n);
        const requests = Number(rows?.[0]?.requests);
        if (!Number.isFinite(pageviews) || !Number.isFinite(requests)) {
            baseline = null;
            state = 0;
            return { skipped: 'incomplete_source' };
        }
        if (!baseline || baseline.day !== day || pageviews > baseline.pageviews || requests < baseline.requests) {
            baseline = { day, time, pageviews, requests };
            state = 0;
            return { silent: false };
        }
        const silent = time - baseline.time >= WAIT_MS && requests - baseline.requests >= MIN_REQUESTS;
        if (silent && state !== 1) log.error?.('Network page counter has not advanced for 45 minutes while nginx page requests continued');
        state = silent ? 1 : 0;
        return { silent, pageviews, request_growth: requests - baseline.requests };
    }

    return { runOnce, state: () => state };
}

module.exports = { createPageCounterWatch };
