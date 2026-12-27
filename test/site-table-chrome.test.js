'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('/home/workstation/openvibe/work/OpenVibe.Games/node_modules/playwright');
const { boot } = require('./helpers/boot');

(async () => {
    const now = Date.parse('2026-12-27T08:00:00Z');
    const daily = [
        { day: '2026-12-24', n: 8 }, { day: '2026-12-25', n: 10 },
        { day: '2026-12-26', n: 2 }, { day: '2026-12-27', n: 1 },
    ];
    const t = await boot({ now: () => now, data: { stats: {
        generated_at: new Date(now).toISOString(), window_days: 30, totals: { pageviews: 100 },
        sites: [
            { id: 'media-hub', name: 'OpenVibe.Video', host: 'openvibe.video', url: 'https://openvibe.video/', icon: 'video', pageviews: 100, unique_visitors: 30, change_pct: 10, daily },
            { id: 'live', name: 'OpenVibe.Live', host: 'openvibe.live', url: 'https://openvibe.live/', icon: 'live', pageviews: 80, unique_visitors: 25, change_pct: -5, daily },
        ],
    } }, viewsData: { top: async () => ({ items: { rows: [] }, sites: { rows: [{ site: 'video', engaged: 22, views: 40 }] } }), counts: async () => ({}) } });
    let browser;
    try {
        const script = await t.get('/js/stats-sites.js');
        assert.equal(script.status, 200, 'site table script is served by the app');
        browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
        for (const width of [390, 1280, 1900]) for (const theme of ['dark', 'light']) {
            const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
            const errors = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.route('**/*.js*', (route) => {
                const pathname = new URL(route.request().url()).pathname;
                const root = pathname.startsWith('/shared/') ? '../node_modules/openvibe-shared' : '../public';
                const file = path.resolve(__dirname, root, pathname.slice(pathname.startsWith('/shared/') ? 8 : 1));
                return fs.existsSync(file) ? route.fulfill({ path: file, contentType: 'application/javascript' }) : route.continue();
            });
            await page.addInitScript((scheme) => {
                localStorage.setItem('ov_theme', JSON.stringify({ id: scheme === 'dark' ? 'vibe' : 'daylight' }));
                localStorage.setItem('ov_display', JSON.stringify({ scheme: 'manual', seasonal: 'off' }));
            }, theme);
            await page.goto(`${t.base}/stats?days=30`, { waitUntil: 'commit', timeout: 60000 });
            await page.waitForSelector('#rp-site-table .ovm-table-wrap tbody tr', { timeout: 15000 });
            const initial = await page.evaluate(() => ({ width: document.documentElement.scrollWidth,
                names: [...document.querySelectorAll('#rp-site-table tbody tr .rp-site-link')].map((a) => a.textContent),
                columns: [...document.querySelectorAll('#rp-site-table th')].map((th) => th.textContent),
                gap: document.querySelectorAll('.rp-site-gap').length,
                marks: document.querySelectorAll('#rp-site-table .rp-site-link img').length }));
            assert.ok(initial.width <= width + 1, `${width} ${theme}: horizontal overflow ${initial.width}`);
            assert.deepEqual(initial.names, ['OpenVibe.Video', 'OpenVibe.Live']);
            assert.ok(initial.columns.includes('Engaged viewers') && initial.columns.includes('Page views') && initial.columns.includes('Video views') && initial.columns.includes('Daily opens'));
            assert.equal(initial.gap, 2);
            assert.equal(initial.marks, 2);
            assert.deepEqual(errors, [], `${width} ${theme}: browser errors`);
            await page.screenshot({ path: `/tmp/report-site-table-${width}-${theme}.png`, fullPage: true });
            await page.goto(`${t.base}/stats/counting`, { waitUntil: 'commit', timeout: 60000 });
            await page.waitForSelector('h1', { timeout: 15000 });
            const countingWidth = await page.evaluate(() => document.documentElement.scrollWidth);
            assert.ok(countingWidth <= width + 1, `${width} ${theme}: counting page overflow ${countingWidth}`);
            assert.deepEqual(errors, [], `${width} ${theme}: counting page browser errors`);
            await page.screenshot({ path: `/tmp/report-counting-${width}-${theme}.png`, fullPage: true });
            await page.goto(`${t.base}/stats?days=30`, { waitUntil: 'commit', timeout: 60000 });
            await page.waitForSelector('#rp-site-table .ovm-table-wrap tbody tr', { timeout: 15000 });
            if (width === 390 && theme === 'dark') {
                await page.locator('#rp-site-search').fill('live');
                assert.deepEqual(await page.locator('#rp-site-table .rp-site-link').allTextContents(), ['OpenVibe.Live']);
                await page.locator('#rp-site-search').fill('');
                await page.locator('#rp-site-table').getByRole('button', { name: 'Site', exact: true }).click();
                assert.deepEqual(await page.locator('#rp-site-table .rp-site-link').allTextContents(), ['OpenVibe.Live', 'OpenVibe.Video']);
            }
            await page.close();
        }
        console.log('site-table-chrome: 390, 1280, 1900 dark/light; no overflow; search, sort, marks and gap');
    } finally {
        if (browser) await browser.close();
        await t.close();
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
