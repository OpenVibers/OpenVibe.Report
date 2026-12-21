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
    fs.writeFileSync(file + '.2.gz', gzipSync(outsideBefore + first));
    fs.writeFileSync(file + '.1', ordinary + 'not JSON\n');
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
        const checkpoints = () => prep('SELECT source, inode, position, lines FROM report_traffic_cursor ORDER BY source').all();
        const liveFile = path.join(dir, 'live.log');
        fs.writeFileSync(liveFile, outsideBefore + outsideAfter);
        const collector = createTrafficCollector({ store, file: liveFile, recent: null });
        assert.equal((await collector.runOnce()).lines, 2);
        const [live] = await checkpoints();
        const apply = (range = {}) => backfill({ file, apply: true, store, ...range });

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
    } finally {
        if (ctx) await ctx.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    done();
})().catch((error) => { console.error(error); process.exit(1); });
