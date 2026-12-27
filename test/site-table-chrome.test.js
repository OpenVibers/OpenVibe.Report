'use strict';

// The site table in a real headless Chrome, through Shared's DevTools harness (no Playwright, which neither this repo
// nor CI installs): 390, 1280 and 1900 px in dark and light, no sideways scroll, marks, the gap note, search and sort.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');

if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
    console.log('site-table-chrome: skipped (no Chrome)');
    process.exit(0);
}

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
    } }, viewsData: { top: async () => ({ items: { rows: [] }, sites: { rows: [{ site: 'video', engaged: 22 }] } }), counts: async () => ({}) } });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'report-site-table-chrome-'));
    let browser;
    try {
        const script = await t.get('/js/stats-sites.js');
        assert.equal(script.status, 200, 'site table script is served by the app');
        browser = await h.launch({ tmpDir: tmp });
        for (const width of [390, 1280, 1900]) for (const theme of ['dark', 'light']) {
            const context = await browser.newContext();
            const page = await h.openPage(browser, context, { width, height: 900, block: ['https://*'] });
            try {
                await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
                await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `try {
                    localStorage.setItem('ov_theme', JSON.stringify({ id: ${JSON.stringify(theme === 'dark' ? 'vibe' : 'daylight')} }));
                    localStorage.setItem('ov_display', JSON.stringify({ scheme: 'manual', seasonal: 'off' }));
                } catch {}` });
                await page.goto(`${t.base}/stats?days=30`, { maxMs: 15000 });
                const initial = await page.evaluate(`(() => ({ width: document.documentElement.scrollWidth,
                    drawn: !!document.querySelector('#rp-site-table .ovm-table-wrap tbody tr'),
                    names: [...document.querySelectorAll('#rp-site-table tbody tr .rp-site-link')].map((a) => a.textContent),
                    columns: [...document.querySelectorAll('#rp-site-table th')].map((th) => th.textContent),
                    gap: document.querySelectorAll('.rp-site-gap').length,
                    marks: document.querySelectorAll('#rp-site-table .rp-site-link img').length }))()`);
                assert.ok(initial.drawn, `${width} ${theme}: the shared table drew the rows`);
                assert.ok(initial.width <= width + 1, `${width} ${theme}: horizontal overflow ${initial.width}`);
                assert.deepEqual(initial.names, ['OpenVibe.Video', 'OpenVibe.Live']);
                assert.ok(initial.columns.includes('Engaged') && initial.columns.includes('Daily opens'));
                assert.equal(initial.gap, 2);
                assert.equal(initial.marks, 2);
                const errors = page.state.errors.filter((e) => e.source === 'exception');
                assert.deepEqual(errors, [], `${width} ${theme}: browser errors`);
                if (width === 390 && theme === 'dark') {
                    const names = `[...document.querySelectorAll('#rp-site-table .rp-site-link')].map((a) => a.textContent)`;
                    const searched = await page.evaluate(`(() => { const s = document.getElementById('rp-site-search');
                        s.value = 'live'; s.dispatchEvent(new Event('input', { bubbles: true })); return ${names}; })()`);
                    assert.deepEqual(searched, ['OpenVibe.Live']);
                    const sorted = await page.evaluate(`(async () => { const s = document.getElementById('rp-site-search');
                        s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true }));
                        [...document.querySelectorAll('#rp-site-table th button')].find((b) => b.textContent === 'Site').click();
                        await new Promise((resolve) => queueMicrotask(resolve));
                        return ${names}; })()`);
                    assert.deepEqual(sorted, ['OpenVibe.Live', 'OpenVibe.Video']);
                }
            } finally { await page.close(); }
        }
        console.log('site-table-chrome: 390, 1280, 1900 dark/light; no overflow; search, sort, marks and gap');
    } finally {
        if (browser) await browser.close();
        await t.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
