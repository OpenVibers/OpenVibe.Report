'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const h = require('openvibe-shared/browser-harness');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot } = require('./helpers/boot');
const pace = require('../server/views/chart-pace');
const trafficViews = require('../server/views/traffic');

if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
    console.log('chart-pace-chrome: skipped (no Chrome)');
    process.exit(0);
}

const today = '2026-12-19';
const utc = (t) => Date.parse(`${today}T${t}Z`);
const beforeDay = utc('05:59:59.000');
const quarterDay = utc('06:00:00.000');
const beforeHour = utc('12:14:59.000');
const halfHour = utc('12:30:00.000');
const pageviews = [{ day: '2026-12-17', n: 100 }, { day: '2026-12-18', n: 80 }, { day: today, n: 25 }];
const actor = 'usr_01JTESTCREATOR00000000000000';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function browserToken() {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: now, exp: now + 600,
        sub: '7', subject_id: actor, username: 'maker', display_name: 'Maker' });
    return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}

(async () => {
    let clock = beforeDay;
    assert.deepEqual(pace.bucket(today, { chartNow: beforeDay }), { state: 'waiting', factor: 0 });
    assert.deepEqual(pace.bucket(today, { chartNow: quarterDay }), { state: 'pace', factor: 4 });
    assert.deepEqual(pace.bucket(today, { chartNow: halfHour, observedAt: beforeDay }), { state: 'waiting', factor: 0 });
    assert.deepEqual(pace.bucket(`${today}T12`, { period: 'hour', chartNow: beforeHour }), { state: 'waiting', factor: 0 });
    assert.deepEqual(pace.bucket(`${today}T12:00:00.000Z`, { period: 'hour', chartNow: halfHour }), { state: 'pace', factor: 2 });
    assert.deepEqual(pace.bucket('2026-12-18', { chartNow: quarterDay }), { state: 'complete', factor: 1 });
    assert.equal(pace.bucketStart('2026-02-30', 'day'), NaN);

    const traffic = { host: 'openvibe.live', files: [], pages: [], bots: [], totals: { total: 30, people: 30, bots: 0, by_who: { person: 30 } },
        hourly: [{ day: `${today}T11:00:00.000Z`, label: '11:00', person: 24 },
            { day: `${today}T12:00:00.000Z`, label: '12:00', person: 6 }] };
    const holdTraffic = trafficViews.siteView({ data: traffic, days: 1, chartNow: beforeHour });
    assert.doesNotMatch(holdTraffic, /data-period="2026-12-19T12:/);
    assert.match(holdTraffic, /12:00 <small>so far<\/small><\/span><b>6<\/b>/);
    const pacedTraffic = trafficViews.siteView({ data: traffic, days: 1, chartNow: halfHour });
    assert.match(pacedTraffic, /6 so far; on pace for 12/);
    assert.match(pacedTraffic, /tf-w-person rp-chart-pace/);

    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'fixture',
        networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const viewsData = {
        async aggregate(q) {
            const totals = { views: 205, watched: 41, people: 40, engaged: 40, bot_views: 10 };
            return { from: '2026-12-17', to: today, totals,
                rows: q.scope === 'item' ? [{ id: 'fixture', creator: actor }] : [],
                daily: pageviews.map((p) => ({ day: p.day, views: p.n, watched: p.n / 5, bot_views: p.day === today ? 3 : 5 })),
                hours: [{ hour: `${today}T10`, views: 24, engaged: 5 }, { hour: `${today}T11`, views: 20, engaged: 4 },
                    { hour: `${today}T12`, views: 6, engaged: 1 }],
                bots: [{ agent: 'example-bot', views: 10 }],
            };
        },
        top: async () => null, counts: async () => ({}),
    };
    const sample = () => ({ generated_at: new Date(clock).toISOString(), window_days: 7,
        totals: { pageviews: 205, pageviews_prev: 20, accounts: 15 },
        pageviews_daily: pageviews, accounts: { total: 15, daily: pageviews.map((p) => ({ day: p.day, n: 5 })) },
        coins: { earned: 15, daily: pageviews.map((p) => ({ day: p.day, n: 5 })) },
        email: { sent: 15, failed: 0, daily: pageviews.map((p) => ({ day: p.day, sent: 5 })), by_kind: [] },
    });
    const t = await boot({ now: () => clock, analytics: { stats: async () => sample() }, sso, viewsData });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'report-pace-chrome-'));
    let browser;
    const bearer = browserToken();
    const item = '/views/i?service=live&kind=clip&id=fixture';
    try {
        const waiting = await t.get('/stats?days=7');
        assert.equal(waiting.status, 200);
        assert.equal(waiting.headers.get('cache-control'), 'public, max-age=1');
        assert.doesNotMatch(waiting.text, /data-date="2026-12-19"/);
        assert.match(waiting.text, /Current UTC day appears once its first quarter has passed/);
        clock = quarterDay;
        const quarter = await t.get('/stats?days=7');
        assert.match(quarter.text, /25 so far; on pace for 100/);
        clock = beforeHour;
        const before = await t.get(item, { headers: { cookie: `ov_token=${bearer}` } });
        assert.equal(before.status, 200);
        assert.doesNotMatch(before.text, /data-hour="2026-12-19T12"/);
        assert.match(before.text, /12:00 UTC<\/th><td>6<\/td><td>1<\/td>/);
        clock = halfHour;
        const csv = await t.get('/datasets/network-daily.csv?days=7');
        assert.equal(csv.status, 200);
        assert.match(csv.text, /^2026-12-19,25,5$/m, 'dataset stays at the actual counts');
        const raw = await t.get('/api/v1/stats?days=7');
        assert.equal(raw.json().pageviews_daily.at(-1).n, 25);
        browser = await h.launch({ tmpDir: tmp });
        for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
            const context = await browser.newContext();
            const p = await h.openPage(browser, context, { width, height: 900, block: ['https://*'] });
            try {
                await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
                // The real app defaults to manual, so emulating the system scheme alone is not a theme change.
                const themeId = theme === 'light' ? 'daylight' : 'vibe';
                await p.send('Network.setCookie', { name: 'ov_theme_id', value: themeId, url: t.base });
                await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `try {
                    localStorage.setItem('ov_theme', JSON.stringify({ id: ${JSON.stringify(themeId)} }));
                    localStorage.setItem('ov_display', JSON.stringify({ scheme: 'manual', seasonal: 'off' }));
                } catch {}` });
                await p.send('Network.setCookie', { name: 'ov_token', value: bearer, url: t.base });
                await p.goto(`${t.base}/stats?days=7`, { maxMs: 8000 });
                const day = await p.evaluate(`(() => {
                    const bar = document.querySelector('[aria-labelledby=rp-pv-h] rect[data-date="${today}"]');
                    const prior = document.querySelector('[aria-labelledby=rp-pv-h] rect[data-date="2026-12-18"]');
                    return { theme: document.documentElement.dataset.themeMode,
                        tooltip: bar?.querySelector('title')?.textContent, dash: bar && getComputedStyle(bar).strokeDasharray,
                        stroke: bar && getComputedStyle(bar).stroke, priorDash: prior && getComputedStyle(prior).strokeDasharray,
                        spark: document.querySelector('.rp-spark-pace title')?.textContent,
                        projected: document.querySelectorAll('.rp-bars rect.rp-chart-pace').length,
                        chartWidth: bar?.closest('figure').getBoundingClientRect().width,
                        viewport: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth };
                })()`);
                assert.equal(day.theme, theme);
                assert.match(day.tooltip, /25 so far; on pace for 48/);
                assert.match(day.spark, /25 so far; on pace for 48/);
                assert.notEqual(day.dash, 'none');
                assert.notEqual(day.stroke, 'none');
                assert.equal(day.priorDash, 'none');
                assert.equal(day.projected, 4);
                assert.ok(day.chartWidth <= width && day.viewport === width && day.overflow <= 1, `daily chart fits ${width}: ${JSON.stringify(day)}`);
                await p.goto(`${t.base}${item}`, { maxMs: 8000 });
                const hour = await p.evaluate(`(() => {
                    const bar = document.querySelector('.rp-vw-h[data-hour="${today}T12"]');
                    const table = [...document.querySelectorAll('.rp-vw-hours-table tbody tr')].at(-1);
                    const daily = document.querySelector('.rp-vw-days g[data-date="${today}"] title');
                    return { tooltip: bar?.title, border: bar && getComputedStyle(bar).borderTopStyle,
                        table: [...(table?.querySelectorAll('td') || [])].map(td => td.textContent),
                        daily: daily?.textContent, bots: document.querySelector('.rp-vw-botspark .rp-spark-pace title')?.textContent,
                        chartWidth: bar?.closest('figure').getBoundingClientRect().width,
                        overflow: document.documentElement.scrollWidth - innerWidth };
                })()`);
                assert.match(hour.tooltip, /6 views, 1 engaged so far; on pace for 12 views/);
                assert.equal(hour.border, 'dashed');
                assert.deepEqual(hour.table, ['6', '1']);
                assert.match(hour.daily, /25 views, 5 watched so far; on pace for 48 views/);
                assert.match(hour.bots, /3 looks so far; on pace for 6/);
                assert.ok(hour.chartWidth <= width && hour.overflow <= 1, `hourly chart fits ${width}: ${JSON.stringify(hour)}`);
                console.log(`chart pace: ${width}px ${theme}, daily 25→48, hourly 6→12, actual tooltip and table, no overflow`);
            } finally {
                await p.close(); await context.dispose();
            }
        }
    } finally {
        if (browser) await browser.close();
        await t.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
