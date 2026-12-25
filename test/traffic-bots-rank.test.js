'use strict';
/**
 * /api/v1/traffic's bot list ranked before its limit (Network's Crawlers page, OpenVibe.Network#1732: "which ones are
 * pulling the most bandwidth"). The list holds at most 100 agents. ?sort=bytes ranks by bandwidth before that limit, so
 * an agent with few requests and the most bytes is still in it; bots_sort says the order used and bots_count how many
 * agents the window holds, counted by the same statement as the rows.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ db: true });
    try {
        const db = t.ctx.store.db;
        const today = new Date().toISOString().slice(0, 10);
        const row = (host, who, agent, requests, bytes, kind = 'page') => db.prepare(`INSERT INTO report_traffic_days (day, host, who, agent, verified, kind, path, requests, ok, redirects, missing, refused, errors, bytes, ms)
            VALUES (?::date, ?, ?, ?, '', ?, '/', ?, ?, 0, 0, 0, 0, ?, 0)`).run(today, host, who, agent, kind, requests, requests, bytes);
        const name = (i) => `Bot${String(i).padStart(3, '0')}`;
        const traffic = async (qs) => {
            const r = await t.get(`/api/v1/traffic?days=7${qs}`);
            assert.strictEqual(r.status, 200);
            return r.json();
        };

        // 100 busy agents of 1 KB each, one of them spread over two sites and two kinds (still one agent), people beside
        // them (never in the list), and Bot101: one request, 1 GB.
        for (let i = 1; i <= 100; i++) await row('openvibe.live', 'bot', name(i), 1000 + i, 1000);
        await row('openvibe.tv', 'bot', name(50), 5, 10, 'file');
        await row('openvibe.live', 'person', '', 99999, 99999999999);
        await row('openvibe.live', 'bot', name(101), 1, 1e9);

        await check('101 agents, ranked by bytes: Bot101 (1 GB, one request) leads the 100, and the count says 101', async () => {
            const j = await traffic('&sort=bytes');
            assert.strictEqual(j.bots.length, 100);
            assert.deepStrictEqual([j.bots[0].agent, j.bots[0].bytes, j.bots[0].requests], ['Bot101', 1e9, 1]);
            assert.strictEqual(j.bots_sort, 'bytes');
            assert.strictEqual(j.bots_count, 101, 'one agent outside the list');
            assert.ok(j.bots.every((b) => b.who !== 'person'));
            for (let i = 1; i < j.bots.length; i++) assert.ok(j.bots[i - 1].bytes >= j.bots[i].bytes, `ranked by bytes at ${i}`);
        });

        await check('101 agents, ranked by requests (the default, and any other word): Bot101 is the one left out, and the count says so', async () => {
            for (const qs of ['', '&sort=requests', '&sort=bogus', '&sort[]=bytes']) {
                const j = await traffic(qs);
                assert.strictEqual(j.bots.length, 100, qs);
                assert.strictEqual(j.bots_sort, 'requests', qs);
                assert.strictEqual(j.bots_count, 101, qs);
                assert.ok(!j.bots.some((b) => b.agent === 'Bot101'), `${qs}: the least requests is outside the 100`);
                assert.strictEqual(j.bots[0].agent, 'Bot100', qs);
            }
        });

        await check('exactly 100 agents: the count says 100, so the list is every one, in either order', async () => {
            await db.prepare(`DELETE FROM report_traffic_days WHERE agent = 'Bot101'`).run();
            for (const qs of ['&sort=bytes', '&sort=requests']) {
                const j = await traffic(qs);
                assert.deepStrictEqual([j.bots.length, j.bots_count], [100, 100], qs);
            }
        });

        await check('no agent in the window: an empty list and a count of 0', async () => {
            await db.prepare(`DELETE FROM report_traffic_days WHERE who <> 'person'`).run();
            const j = await traffic('&sort=bytes');
            assert.deepStrictEqual([j.bots, j.bots_count, j.bots_sort], [[], 0, 'bytes']);
        });
    } finally {
        await t.close();
    }
    done();
})();
