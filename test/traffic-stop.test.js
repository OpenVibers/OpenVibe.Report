'use strict';
// A local Report app and persistent scratch PGlite; fake crawler lookup only.
// Stop with a request in flight and a held traffic transaction, then reopen.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { createDb } = require('openvibe-sdk/db');
const { createStore, MIGRATIONS } = require('../server/db');
const { createTrafficCollector } = require('../server/traffic/collect');
const { createTrafficJobs } = require('../server/jobs/traffic');
const { createLifecycle, combineJobs } = require('../server/index');
const { createVerifier } = require('../server/traffic/verify');
const { createApp } = require('../server/app');
const configLib = require('../server/config');
const { stubFetch } = require('./helpers/boot');

const quiet = { log() {}, info() {}, warn() {}, error() {} };
const line = (t, ua, u) => JSON.stringify({ t, h: 'openvibe.report', m: 'GET', u, s: 200, b: 10, rt: 0.01, ua, a: '192.0.2.1' }) + '\n';
const person = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0 Safari/537.36';
const crawler = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const snapshot = async (store) => ({
    cursor: (await store.db.prepare('SELECT source, inode, position, lines FROM report_traffic_cursor ORDER BY source').all())
        .map((r) => [r.source, r.inode, Number(r.position), Number(r.lines)]),
    totals: (await store.db.prepare('SELECT COALESCE(SUM(requests), 0) AS n FROM report_traffic_days').get()).n.toString(),
});

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-stop-'));
    const file = path.join(dir, 'traffic.log'), dbDir = path.join(dir, 'db');
    const env = { NODE_ENV: 'test', BASE_URL: 'https://openvibe.report', REPORT_API_RATE_LIMIT_PER_MIN: '100000' };
    const config = configLib.load(env);
    const open = async () => {
        const db = createDb({ pglite: dbDir, service: 'report-stop-test', log: quiet });
        await db.migrate({ dir: MIGRATIONS, log: quiet });
        return createStore(db);
    };
    let store = await open(), second = null, server = null, built = null, pass = null, lifecycle = null;
    const held = deferred(), lookupStarted = deferred(), requestStarted = deferred();
    let fallback, exited = [], passSettled = false;
    try {
        const seed = createTrafficCollector({ store, file, recent: null, verify: async () => 'yes', log: quiet });
        fs.writeFileSync(file, line('2026-12-26T12:00:00Z', person, '/before'));
        assert.strictEqual((await seed.runOnce()).lines, 1);
        const before = await snapshot(store);
        // An incident-window line takes the ledger path and writes its receipt
        // before the crawler lookup. Cancellation must roll that write back too.
        fs.appendFileSync(file, line('2026-12-20T12:00:00Z', crawler, '/slow') + line('2026-12-26T12:01:00Z', person, '/after'));
        let recent = 0;
        const slow = createTrafficCollector({ store, file, recent: { add() { recent++; } }, log: quiet, keepAliveMs: 20,
            verify: async () => { lookupStarted.resolve(); return held.promise; } });
        const jobs = createTrafficJobs({ config: { jobs: { trafficLog: file } }, store, collector: slow, log: quiet });
        built = await createApp({ config, env, store, fetchImpl: stubFetch(), log: quiet, releaseEnv: { RELEASE_COMMIT: '0000000' } });
        built.ctx.jobs = combineJobs({ async stop() {} }, { async stop() {} }, jobs);
        server = http.createServer((req, res) => {
            if (req.url === '/fixture-slow-request') {
                requestStarted.resolve();
                setTimeout(() => res.end('finished'), 3600);
            } else built.app(req, res);
        });
        lifecycle = createLifecycle({ ctx: built.ctx, server, signals: false, exit: (code) => exited.push(code) });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        pass = jobs.runOnce().then((r) => { passSettled = true; return r; });
        fallback = setTimeout(() => held.resolve('yes'), 6500);
        await lookupStarted.promise;
        const response = fetch('http://127.0.0.1:' + server.address().port + '/fixture-slow-request').then((r) => r.text());
        await requestStarted.promise;
        const at = Date.now();
        assert.strictEqual(await lifecycle.stop(), 0);
        assert.ok(Date.now() - at < 5000, 'stop must not wait for the slow lookup');
        assert.deepStrictEqual(exited, [0]);
        assert.strictEqual(await response, 'finished', 'in-flight HTTP request gets its four seconds');
        assert.ok(passSettled, 'transaction settled before lifecycle exit');
        assert.deepStrictEqual(await pass, { skipped: 'stopped' });
        assert.deepStrictEqual(await jobs.runOnce(), { skipped: 'stopped' }, 'no new pass admitted after stop');
        assert.strictEqual(recent, 0, 'a rolled-back pass must not appear in recent counts');
        clearTimeout(fallback);
        held.resolve('yes'); // Even an uncooperative lookup's late result must not write anything.
        second = await open();
        assert.deepStrictEqual(await snapshot(second), before, 'cursor, incident receipts and counts rolled back');
        const restarted = createTrafficCollector({ store: second, file, recent: null, verify: async () => 'yes', log: quiet });
        assert.strictEqual((await restarted.runOnce()).lines, 2);
        const after = await snapshot(second);
        assert.strictEqual(after.totals, '3');
        assert.strictEqual((await restarted.runOnce()).lines, 0);
        assert.deepStrictEqual(await snapshot(second), after, 'restart counted each line exactly once');
        // The real verifier's cancellation also stops the next lookup, even if
        // the injected first lookup only answers after cancellation.
        const dnsAnswer = deferred();
        let forward = 0;
        const verify = createVerifier({ dns: {
            reverse: () => dnsAnswer.promise,
            resolve4: async () => { forward++; return ['192.0.2.1']; },
        } });
        const cancel = new AbortController();
        const checked = verify('192.0.2.1', ['.test.example'], { signal: cancel.signal });
        cancel.abort();
        await assert.rejects(checked, (err) => err.name === 'AbortError');
        dnsAnswer.resolve(['lookup.test.example']);
        await new Promise(setImmediate);
        assert.strictEqual(forward, 0, 'cancelled lookup cannot start a second lookup');
        assert.strictEqual(await verify('192.0.2.1', ['.test.example']), 'yes', 'cancelled result was not cached as an answer');
        console.log('traffic stop: slow lookup cancelled, rollback before close, HTTP drain, restart exactly once');
    } finally {
        clearTimeout(fallback);
        held.resolve('yes');
        if (pass) await pass.catch(() => {});
        if (built) built.ctx.metricsStop();
        if (server && server.listening) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
        if (second) await second.close().catch(() => {});
        else await store.close().catch(() => {});
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((e) => { console.error(e.stack || e); process.exitCode = 1; });
