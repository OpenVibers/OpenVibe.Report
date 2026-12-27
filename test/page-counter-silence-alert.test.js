'use strict';

const assert = require('node:assert/strict');
const { createPageCounterWatch } = require('../server/jobs/page-counter-watch');

(async () => {
    let time = Date.parse('2026-12-27T12:00:00Z');
    let pageviews = 10;
    let requests = 100;
    let gauge;
    const watch = createPageCounterWatch({
        now: () => time,
        network: { stats: async () => ({ pageviews_daily: [{ day: new Date(time).toISOString().slice(0, 10), n: pageviews }] }) },
        store: { db: { prepare: () => ({ all: async () => [{ requests }] }) } },
        metrics: { gauge: (spec) => { gauge = spec; } },
        log: { error: () => {} },
    });
    await watch.runOnce();
    time += 46 * 60 * 1000;
    requests += 99;
    assert.equal((await watch.runOnce()).silent, false, 'low request volume does not imply a silent counter');
    requests += 1;
    assert.equal((await watch.runOnce()).silent, true, '45 minutes and 100 new requests signal a silent counter');
    assert.equal(gauge.collect()[0].value, 1, 'Prometheus receives the alert state');
    pageviews += 1;
    assert.equal((await watch.runOnce()).silent, false, 'a new browser count clears the alert');
    assert.equal(gauge.collect()[0].value, 0);
    const unavailable = createPageCounterWatch({
        now: () => time,
        network: { stats: async () => null },
        store: { db: { prepare: () => ({ all: async () => [{ requests }] }) } },
        metrics: { gauge: (spec) => { gauge = spec; } },
    });
    assert.equal((await unavailable.runOnce()).skipped, 'incomplete_source', 'a missing Network answer is unknown');
    assert.equal(gauge.collect()[0].value, 0, 'unknown source data does not leave a stale silence alert');
    console.log('page-counter-silence-alert: stalled browser count with active server requests');
})().catch((error) => { console.error(error); process.exitCode = 1; });
