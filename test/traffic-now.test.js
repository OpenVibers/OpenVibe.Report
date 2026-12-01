'use strict';
/**
 * Bots right now (plan AD.40 step 4: "alerts when a bot hammers a site"): the last ten minutes per site and bot, in
 * memory; people and our own probes never counted; a line older than the window never counted; "heavy" past 600 a
 * minute. The collector feeds it, /traffic shows it as "Right now", /api/v1/traffic/now answers it, and the
 * report_traffic_bot_rpm gauge (the host's OpenVibeBotHammering alert) carries the bots at 60 a minute and over.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { createNowWindow, shared } = require('../server/traffic/now');
const { createTrafficCollector } = require('../server/traffic/collect');

const GPT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)';
const PERSON = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

(async () => {
    await check('the window: ten minutes per site and bot, people and our own left out, old lines never counted', async () => {
        let clock = Date.parse('2026-12-01T03:00:00Z');
        const w = createNowWindow({ now: () => clock });
        const bot = (o) => ({ t: clock - 30_000, host: 'git.openvibe.codes', who: 'ai_crawler', agent: 'Meta AI crawler', status: 200, ...o });
        for (let i = 0; i < 7000; i += 1) w.add(bot({ status: i % 100 === 0 ? 503 : i % 50 === 0 ? 429 : 200 }));
        w.add(bot({ who: 'person', agent: '' }));
        w.add(bot({ who: 'own', agent: 'OpenVibe probe' }));
        w.add(bot({ t: clock - 11 * 60_000 }));
        w.add(bot({ host: 'openvibe.deals', agent: 'AhrefsBot', who: 'seo' }));
        const [top, second] = w.top();
        assert.deepStrictEqual([top.host, top.agent, top.requests, top.rpm, top.heavy], ['git.openvibe.codes', 'Meta AI crawler', 7000, 700, true]);
        assert.strictEqual(top.errors, 70, 'a 5xx is an error');
        assert.strictEqual(top.refused, 70, 'a 429 is refused (a 404 would be missing, not refused)');
        assert.deepStrictEqual([second.agent, second.requests, second.heavy], ['AhrefsBot', 1, false]);
        assert.strictEqual(w.top().length, 2, 'people, our own probes and the old line are not there');
        assert.deepStrictEqual(w.top({ minRpm: 60 }).map((b) => b.agent), ['Meta AI crawler'], 'the gauge keeps only the busy ones');
        clock += 11 * 60_000;
        assert.deepStrictEqual(w.top(), [], 'eleven minutes later it has all gone');
    });

    const t = await boot({ db: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-traffic-now-'));
    const file = path.join(dir, 'ov-traffic.log');
    try {
        await check('the collector feeds the window from the lines it reads', async () => {
            const w = createNowWindow();
            const c = createTrafficCollector({ store: t.ctx.store, file, recent: w, log: { warn: () => {} } });
            const now = new Date().toISOString();
            const line = (ua, h = 'openvibe.video') => JSON.stringify({ t: now, h, m: 'GET', u: '/', s: 200, b: 10, rt: 0.01, ua, ref: '', cc: 'US', a: '198.51.100.7' }) + '\n';
            fs.writeFileSync(file, line(GPT) + line(GPT) + line(PERSON));
            await c.runOnce();
            assert.deepStrictEqual(w.top().map((b) => [b.host, b.agent, b.requests]), [['openvibe.video', 'GPTBot', 2]]);
        });

        await check('the page, the API and the gauge show it; a heavy bot is marked', async () => {
            const at = Date.now() - 20_000;
            for (let i = 0; i < 6100; i += 1) shared.add({ t: at, host: 'openvibe.deals', who: 'ai_crawler', agent: 'ElevenLabs crawler', status: 200 });
            shared.add({ t: at, host: 'openvibe.tv', who: 'search', agent: 'Googlebot', status: 200 });
            const page = await t.get('/traffic');
            assert.strictEqual(page.status, 200);
            assert.match(page.text, /Right now/);
            assert.match(page.text, /ElevenLabs crawler<\/a>[\s\S]*?openvibe\.deals<\/a>[\s\S]*?610 <span class="tf-flag is-bad">Heavy<\/span>/);
            const api = (await t.get('/api/v1/traffic/now')).json();
            assert.strictEqual(api.window_minutes, 10);
            assert.strictEqual(api.heavy_rpm, 600);
            assert.deepStrictEqual(api.bots.slice(0, 2).map((b) => [b.agent, b.rpm, b.heavy]), [['ElevenLabs crawler', 610, true], ['Googlebot', 0.1, false]]);
            const metrics = await t.get('/metrics');
            assert.strictEqual(metrics.status, 200);
            assert.match(metrics.text, /report_traffic_bot_rpm\{host="openvibe\.deals",agent="ElevenLabs crawler",who="ai_crawler"\} 610/);
            assert.doesNotMatch(metrics.text, /report_traffic_bot_rpm\{[^}]*Googlebot/, 'a quiet bot is no series');
        });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        await t.close();
    }
    done();
})();
