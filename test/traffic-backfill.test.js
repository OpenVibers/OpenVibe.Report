'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const { boot, check, done } = require('./helpers/boot');
const { createTrafficCollector } = require('../server/traffic/collect');
const { backfill } = require('../scripts/traffic-backfill');

const start = Date.parse('2026-12-17T12:09:00Z');
const end = Date.parse('2026-12-21T22:37:00Z');
const line = (time, url = '/') => JSON.stringify({
    t: time, h: 'openvibe.report', m: 'GET', u: url, s: 200, b: 20, rt: 0.01,
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36',
    cc: 'US', a: '198.51.100.7',
}) + '\n';

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-traffic-backfill-test-'));
    const file = path.join(dir, 'ov-traffic.log');
    const outsideBefore = line('2026-12-17T12:08:59Z');
    const outsideAfter = line('2026-12-21T22:37:00Z');
    const first = line('2026-12-17T12:09:00Z', '/llms.txt');
    const ordinary = line('2026-12-17T12:58:00Z') + line('2026-12-18T00:20:00Z');
    const last = line('2026-12-21T22:36:59Z', '/loops.md');
    const totals = { '2026-12-17': 2, '2026-12-18': 1, '2026-12-21': 1 };
    fs.writeFileSync(file + '.2.gz', gzipSync(outsideBefore + first.trimEnd()));
    fs.writeFileSync(file + '.1', 'not JSON\n' + ordinary.trimEnd());
    fs.writeFileSync(file, last + outsideAfter + line('2026-12-21T22:05:00Z').trimEnd());
    let ctx;

    try {
        await check('dry run counts full records from gzip, plain rotation and the active file without a database', async () => {
            assert.deepEqual(await backfill({ file }), { days: totals, written: 0, skipped: 0 });
            const result = spawnSync(process.execPath, ['scripts/traffic-backfill.js', '--dry-run', '--log', file], {
                encoding: 'utf8', env: { ...process.env, DATABASE_URL: '', DATABASE_DIRECT_URL: '' },
            });
            assert.equal(result.status, 0, result.stderr);
            assert.match(result.stdout, /2026-12-17 2\n2026-12-18 1\n2026-12-21 1/);
            assert.match(result.stdout, /No database connection or writes/);
            await assert.rejects(backfill({ file, from: start - 1 }), /inside the Dec 17–21 traffic gap/);
            await assert.rejects(backfill({ file, to: end + 1 }), /inside the Dec 17–21 traffic gap/);
            await assert.rejects(backfill({ file, from: start + 1 }), /partial hours/);
        });

        const fixture = await boot({ db: true });
        ctx = fixture;
        const { store } = fixture.ctx;
        const prep = (sql) => store.db.prepare(sql);
        const rows = async (table) => Number((await prep('SELECT COALESCE(SUM(requests), 0) AS count FROM ' + table).get()).count);
        const checkpoints = () => prep("SELECT source, inode, position, lines FROM report_traffic_cursor WHERE source = 'nginx' OR source LIKE 'nginx-backfill:%' ORDER BY source").all();
        const liveFile = path.join(dir, 'live.log');
        fs.writeFileSync(liveFile, outsideBefore + outsideAfter);
        const collector = createTrafficCollector({ store, file: liveFile, recent: null });
        assert.equal((await collector.runOnce()).lines, 2);
        const [live] = await checkpoints();
        const apply = (range = {}) => backfill({ file, apply: true, store, ...range });

        await check('an empty intervening rotation is rejected before totals are written', async () => {
            const rotated = fs.readFileSync(file + '.1');
            fs.writeFileSync(file + '.1', '');
            try {
                await assert.rejects(apply(), /empty.*rotation/i);
                assert.equal(await rows('report_traffic_days'), 2);
                assert.deepEqual(await checkpoints(), [live]);
            } finally {
                fs.writeFileSync(file + '.1', rotated);
            }
        });

        await check('missing archive coverage cannot leave any count or checkpoint behind', async () => {
            fs.renameSync(file + '.2.gz', file + '.missing');
            try {
                await assert.rejects(apply(), /do not span/);
                assert.equal(await rows('report_traffic_days'), 2);
                assert.deepEqual(await checkpoints(), [live]);
            } finally {
                fs.renameSync(file + '.missing', file + '.2.gz');
            }
        });

        await check('a write failure rolls the hourly checkpoint and all of its dimensions back', async () => {
            await prep('ALTER TABLE report_traffic_ai_days RENAME TO report_traffic_ai_days_hidden').run();
            try {
                await assert.rejects(apply(), /report_traffic_ai_days/);
                assert.equal(await rows('report_traffic_days'), 2);
                assert.equal(await rows('report_traffic_hours'), 2);
                assert.deepEqual(await checkpoints(), [live]);
            } finally {
                await prep('ALTER TABLE report_traffic_ai_days_hidden RENAME TO report_traffic_ai_days').run();
            }
        });

        await check('partial boundary hours preserve live traffic and overlapping reruns count each recovered hour once', async () => {
            const midnight = Date.parse('2026-12-18T00:00:00Z');
            assert.deepEqual(await apply({ to: midnight }), { days: { '2026-12-17': 2 }, written: 2, skipped: 0 });
            const calls = await Promise.all([apply(), apply()]);
            assert.deepEqual(calls.map(({ written }) => written).sort(), [0, 2]);
            for (const result of calls) assert.deepEqual(result.days, totals);
            assert.deepEqual(await apply(), { days: totals, written: 0, skipped: 4 });
            assert.equal(await rows('report_traffic_days'), 6);
            assert.equal(await rows('report_traffic_hours'), 6);
            assert.equal(await rows('report_traffic_sources'), 4);
            assert.equal(await rows('report_traffic_countries'), 6);
            assert.equal(await rows('report_traffic_clients'), 4);
            assert.equal(await rows('report_traffic_ai_days'), 2);
            const final = await checkpoints();
            assert.deepEqual(final[0], live, 'backfill never advances the live cursor');
            assert.deepEqual(final.slice(1).map(({ lines }) => Number(lines)), [2, 1, 1]);
        });

        await check('retry recovers a newly completed record without recounting the hour', async () => {
            fs.appendFileSync(file, '\n');
            assert.deepEqual(await apply(), { days: { ...totals, '2026-12-21': 2 }, written: 1, skipped: 4 });
            assert.equal(await rows('report_traffic_hours'), 7);
            assert.deepEqual(await apply(), { days: { ...totals, '2026-12-21': 2 }, written: 0, skipped: 5 });
        });

        for (const order of ['legacy live first', 'live first', 'archive first']) {
            await check(order + ' reconciles both incident boundaries and the full hour across restart and rotation', async () => {
                await prep(`TRUNCATE report_traffic_cursor, report_traffic_days, report_traffic_hours,
                    report_traffic_sources, report_traffic_countries, report_traffic_clients, report_traffic_ai_days`).run();
                const log = path.join(dir, order + '.log');
                const fullHour = line('2026-12-18T00:20:00Z');
                const oldContents = outsideBefore + first + fullHour + fullHour + last + outsideAfter;
                fs.writeFileSync(log, oldContents);
                const runLive = (options) => createTrafficCollector({ store, file: log, recent: null, ...options }).runOnce();
                const replay = () => backfill({ file: log, apply: true, store });

                if (order === 'archive first') {
                    assert.equal((await replay()).written, 4);
                    assert.equal((await runLive({ maxBytes: Buffer.byteLength(outsideBefore + first) })).lines, 2);
                } else {
                    assert.equal((await runLive()).lines, 6);
                    if (order === 'legacy live first') {
                        await prep("DELETE FROM report_traffic_cursor WHERE source <> 'nginx'").run();
                    }
                }
                fs.renameSync(log, log + '.1');
                fs.writeFileSync(log, line('2026-12-21T22:38:00Z'));
                if (order === 'legacy live first') assert.equal((await replay()).written, 0);
                const next = await runLive();
                assert.equal(next.lines, order === 'archive first' ? 5 : 1);
                fs.writeFileSync(log + '.2.gz', gzipSync(fs.readFileSync(log + '.1')));
                fs.renameSync(log, log + '.1');
                fs.writeFileSync(log, '');
                assert.equal((await replay()).written, 0);
                assert.deepEqual((await prep(`SELECT SUM(requests) AS count FROM report_traffic_hours GROUP BY hour ORDER BY hour`).all())
                    .map(({ count }) => Number(count)), [2, 2, 3]);
                assert.equal(await rows('report_traffic_days'), 7);
                assert.equal(await rows('report_traffic_ai_days'), 2);
                assert.equal((await runLive()).lines, 0);
            });
        }

        await check('legacy live that resumed from byte 0 and later rotations moved on leaves no hour unrecoverable', async () => {
            await prep(`TRUNCATE report_traffic_cursor, report_traffic_days, report_traffic_hours,
                report_traffic_sources, report_traffic_countries, report_traffic_clients, report_traffic_ai_days`).run();
            const log = path.join(dir, 'resumed.log');
            // logrotate with delaycompress: .N.gz → .N+1.gz, .1 → .2.gz, the active file → .1, a new active file.
            const rotate = (contents) => {
                for (let n = 13; n >= 2; n--) {
                    if (fs.existsSync(log + '.' + n + '.gz')) fs.renameSync(log + '.' + n + '.gz', log + '.' + (n + 1) + '.gz');
                }
                if (fs.existsSync(log + '.1')) {
                    fs.writeFileSync(log + '.2.gz', gzipSync(fs.readFileSync(log + '.1')));
                    // Kept, not unlinked, so the filesystem cannot hand its inode to the next active file.
                    fs.renameSync(log + '.1', log + '.retired.' + fs.readdirSync(dir).length);
                }
                fs.renameSync(log, log + '.1');
                fs.writeFileSync(log, contents);
            };
            // The pre-backfill collector: no receipts and no seeding mark survive its passes.
            const legacyLive = async () => {
                const result = await createTrafficCollector({ store, file: log, recent: null }).runOnce();
                await prep("DELETE FROM report_traffic_cursor WHERE source <> 'nginx'").run();
                return result.lines;
            };
            const fullHour = line('2026-12-18T00:20:00Z');
            fs.writeFileSync(log, outsideBefore);
            assert.equal(await legacyLive(), 1);
            // The outage: every pass failed, so the cursor stayed in this file while nginx kept writing and rotating.
            fs.appendFileSync(log, first + fullHour + fullHour);
            rotate(line('2026-12-19T10:00:00Z') + line('2026-12-21T04:30:00Z'));
            rotate(line('2026-12-21T04:50:00Z') + last);
            // On resuming, neither inode matched the cursor, so the collector read the Dec 21 file from byte 0.
            assert.equal(await legacyLive(), 2);
            fs.appendFileSync(log, outsideAfter);
            assert.equal(await legacyLive(), 1);
            rotate(line('2026-12-22T10:00:00Z'));
            assert.equal(await legacyLive(), 1);
            rotate(line('2026-12-23T10:00:00Z'));
            assert.equal(await legacyLive(), 1);
            assert.ok(fs.existsSync(log + '.2.gz') && fs.existsSync(log + '.4.gz'), 'the Dec 21 file is now a gzip rotation');

            const replay = () => backfill({ file: log, apply: true, store });
            assert.deepEqual(await replay(), {
                days: { '2026-12-17': 1, '2026-12-18': 2, '2026-12-19': 1, '2026-12-21': 3 }, written: 5, skipped: 2,
            });
            const byHour = async () => (await prep('SELECT hour, SUM(requests) AS count FROM report_traffic_hours GROUP BY hour ORDER BY hour').all())
                .map(({ hour, count }) => [new Date(hour).toISOString(), Number(count)]);
            const expected = [
                ['2026-12-17T12:00:00.000Z', 2], ['2026-12-18T00:00:00.000Z', 2], ['2026-12-19T10:00:00.000Z', 1],
                ['2026-12-21T04:00:00.000Z', 2], ['2026-12-21T22:00:00.000Z', 2],
                ['2026-12-22T10:00:00.000Z', 1], ['2026-12-23T10:00:00.000Z', 1],
            ];
            assert.deepEqual(await byHour(), expected);
            assert.equal((await replay()).written, 0);
            assert.equal((await createTrafficCollector({ store, file: log, recent: null }).runOnce()).lines, 0);
            assert.deepEqual(await byHour(), expected);
        });

        await check('a pass without a record of the gap neither takes the replay lock nor reads an old rotation, however many lines it has', async () => {
            await prep(`TRUNCATE report_traffic_cursor, report_traffic_days, report_traffic_hours,
                report_traffic_sources, report_traffic_countries, report_traffic_clients, report_traffic_ai_days`).run();
            const log = path.join(dir, 'busy.log');
            const later = line('2026-12-26T07:48:00Z', '/robots.txt');
            fs.writeFileSync(log, later);
            fs.writeFileSync(log + '.2.gz', 'not gzip: reading it would fail the pass');
            const live = createTrafficCollector({ store, file: log, recent: null, maxBytes: 256 * 1024 * 1024 });
            assert.equal((await live.runOnce()).lines, 1);
            fs.appendFileSync(log, later.repeat(200_000));   // a spread of this many arguments overflows the stack
            assert.equal((await live.runOnce()).lines, 200_000);
            assert.equal(await rows('report_traffic_days'), 200_001);
            assert.deepEqual((await prep("SELECT source FROM report_traffic_cursor").all()).map((r) => r.source), ['nginx']);
        });

        await check('a long read inside the transaction keeps its connection in use', async () => {
            const { createIncidentLedger } = require('../server/traffic/incident-backfill');
            const { trafficEntry } = require('../server/traffic/collect');
            let asked = 0;
            const quiet = { db: { prepare: (sql) => ({ get: async () => { asked += 1; assert.match(sql, /SELECT 1/); return {}; } }) } };
            const ledger = createIncidentLedger(quiet, trafficEntry, { keepAliveMs: 5 });
            assert.equal(await ledger.awake(async () => { while (asked < 3) await new Promise((r) => setImmediate(r)); return 'read'; }), 'read');
            const after = asked;
            await new Promise((r) => setTimeout(r, 25));
            assert.equal(asked, after, 'nothing is asked once the work is over');
        });

        await check('a pass whose crawler lookups take long keeps its connection in use, and counts', async () => {
            await prep(`TRUNCATE report_traffic_cursor, report_traffic_days, report_traffic_hours,
                report_traffic_sources, report_traffic_countries, report_traffic_clients, report_traffic_ai_days`).run();
            const log = path.join(dir, 'slow-lookup.log');
            fs.writeFileSync(log, line('2026-12-26T08:00:00Z').replace(/"ua":"[^"]*"/, '"ua":"Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"'));
            let asked = 0;
            const watched = { ...store, tx: store.tx, db: { ...store.db, prepare: (sql) => { if (/AS awake/.test(sql)) asked += 1; return store.db.prepare(sql); } } };
            const slow = createTrafficCollector({ store: watched, file: log, recent: null, keepAliveMs: 5,
                verify: async () => { while (asked < 3) await new Promise((r) => setTimeout(r, 2)); return 'yes'; } });
            assert.deepEqual(await slow.runOnce(), { lines: 1, rows: 1 });
            assert.ok(asked >= 3, 'the database was asked during the lookup');
            assert.equal(await rows('report_traffic_days'), 1);
        });

        await check('seeding the legacy receipts refuses logs that rotate while it reads them', async () => {
            await prep(`TRUNCATE report_traffic_cursor, report_traffic_days, report_traffic_hours,
                report_traffic_sources, report_traffic_countries, report_traffic_clients, report_traffic_ai_days`).run();
            const log = path.join(dir, 'moving.log');
            fs.writeFileSync(log, first + last);
            const live = createTrafficCollector({ store, file: log, recent: null });
            assert.equal((await live.runOnce()).lines, 2);
            await prep("DELETE FROM report_traffic_cursor WHERE source <> 'nginx'").run();
            const { createIncidentLedger } = require('../server/traffic/incident-backfill');
            const { trafficEntry } = require('../server/traffic/collect');
            const ledger = createIncidentLedger(store, trafficEntry, {
                afterRead: () => { fs.renameSync(log, log + '.1'); fs.writeFileSync(log, ''); },
            });
            await assert.rejects(store.tx(() => ledger.lock(log)), /rotated while/);
            assert.deepEqual((await prep("SELECT source FROM report_traffic_cursor WHERE source <> 'nginx'").all()), []);
        });
    } finally {
        if (ctx) await ctx.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    done();
})().catch((error) => { console.error(error); process.exit(1); });
