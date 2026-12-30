'use strict';

/**
 * OpenVibe.Report — process entry. `node server/index.js`
 * Listens on PORT (5080) behind nginx (deploy/).
 */
const { createApp } = require('./app');
const { createAnalyticsJobs } = require('./jobs/analytics');
const { createAiUsageJobs } = require('./jobs/ai-usage');
const { createTrafficJobs } = require('./jobs/traffic');
const { gracefulStop } = require('openvibe-sdk/service');

/**
 * The process stop (openvibe-sdk/service): the HTTP drain runs, then the jobs stop and the database closes.
 * Exported so a test can inject `exit` and `signals: false`.
 */
function createLifecycle({ server, exit, signals, ctx } = {}) {
    const jobs = ctx && ctx.jobs;
    const store = ctx && ctx.store;
    let jobsStopped = Promise.resolve();
    return gracefulStop({
        name: 'OpenVibe.Report',
        server,
        deadlineExitCode: 0,
        exit,
        signals,
        deadlineMs: 10_000,
        // Stop admitting background work at once, and let it settle while the
        // independent four-second HTTP drain runs. Close the database only
        // after both the drain and the background rollbacks have finished.
        stop: [() => {
            jobsStopped = Promise.resolve(jobs ? jobs.stop() : undefined);
            jobsStopped.catch(() => {}); // close phase observes any rejection
        }, () => (ctx && ctx.searchIndex ? ctx.searchIndex.stop() : undefined)],
        close: [() => jobsStopped, () => (store ? store.close() : undefined)],
    });
}

/** The same group the process lifecycle stops; do not release the pool while one is still settling. */
function combineJobs(jobs, ...others) {
    return { ...jobs, stop: async () => {
        const settled = await Promise.allSettled([jobs, ...others].map((job) => Promise.resolve().then(() => job.stop())));
        const failed = settled.find((r) => r.status === 'rejected');
        if (failed) throw failed.reason;
    } };
}

/**
 * What Report asks OpenVibe.Events for, by the address that takes it: the two account topics, and each finished stream
 * (channel analytics and the daily open dataset), and each AI call (the AI meter, server/analytics/ai-usage.js). Nobody had
 * asked for the streams before 2026-12-26, nor for the AI calls before 2026-12-30, so all of these stayed empty while the
 * code that counts them waited for its first event. A topic this list names must be one the intake counts, and the other
 * way round (test/subscriptions.test.js).
 */
function subscriptionsOf(config) {
    const common = {
        eventsUrl: config.events.url, secret: config.events.secrets[0] || '', networkInternalUrl: config.networkInternalUrl,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
    };
    const at = (path) => `http://127.0.0.1:${config.port}${path}`;
    return [
        { ...common, endpoint: at('/internal/account-events') },
        { ...common, endpoint: at('/internal/events'), topics: ['live.stream.ended', 'ai.call.recorded'] },
    ];
}

async function start() {
    const { app, ctx } = await createApp();
    const { config } = ctx;

    const jobs = createAnalyticsJobs({ config, analytics: ctx.analytics, shadow: ctx.shadow, network: ctx.network, now: ctx.now, log: ctx.log });
    // The AI meter's job (plan L40/L41): the daily roll-ups, off under drill mode.
    const aiUsageJobs = createAiUsageJobs({ config, store: ctx.store, now: ctx.now, log: ctx.log });
    // Traffic (plan AD.40): every site's requests from the host's nginx log, people and bots apart.
    const trafficJobs = createTrafficJobs({ config, store: ctx.store, log: ctx.log });
    const allJobs = combineJobs(jobs, aiUsageJobs, trafficJobs);
    ctx.jobs = allJobs;
    jobs.start();
    aiUsageJobs.start();
    trafficJobs.start();
    // The Rundown topic pages in OpenVibe.Search: a sweep a minute after boot and every hour.
    if (!config.drill && ctx.searchIndex) ctx.searchIndex.start();
    // Account export and deletion (plan 7.10): the two account topics at OpenVibe.Events, delivered to
    // /internal/account-events (server/app.js). Idempotent; off under drill, without a database, or without the
    // Events URL, the delivery secret and the client secret (the SDK says which is missing).
    const { startSubscriptions } = require('openvibe-sdk/account-data');
    const subs = config.drill || !ctx.store ? [] : subscriptionsOf(config).map((s) => startSubscriptions({ ...s, log: ctx.log || console })).filter(Boolean);
    if (subs.length) { const stopJobs = ctx.jobs.stop; ctx.jobs.stop = async () => { for (const s of subs) s.stop(); await stopJobs(); }; }

    // Socket activation (2026-10-31): systemd's .socket unit holds the listener across restarts, so a deploy
    // queues requests in the kernel instead of answering 502. Without the socket unit, the usual listen.
    const socketActivated = process.env.LISTEN_FDS === '1' && Number(process.env.LISTEN_PID) === process.pid;
    const server = app.listen(...(socketActivated ? [{ fd: 3 }] : [config.port, config.host]), () => {
        console.log(`[OpenVibe.Report] ${config.nodeEnv} on http://${config.host}:${config.port} (public ${config.baseUrl}) (source ${config.source}; network ${config.networkUrl}, live ${config.liveUrl}, billing ${config.billing.url})`);
    });
    server.keepAliveTimeout = 65_000;
    createLifecycle({ server, ctx });
    return { server, ctx };
}

if (require.main === module) {
    start().catch((err) => {
        console.error('[OpenVibe.Report] failed to start:', err);
        process.exit(1);
    });
}

module.exports = { start, createLifecycle, combineJobs, subscriptionsOf };
