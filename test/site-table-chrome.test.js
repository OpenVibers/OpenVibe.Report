'use strict';

// The site table in a real headless Chrome, through Shared's DevTools harness (no Playwright, which neither this repo
// nor CI installs): 390, 1280 and 1900 px in dark and light, no sideways scroll, marks, the gap note, search and sort.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');

// Real Chrome through the shared harness (no Playwright): a machine without Chrome skips, the Chrome CI lane fails.
if (!h.findChrome()) { console.log('site-table-chrome: skipped (no Chrome)'); process.exit(0); }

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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-table-chrome-'));
    let browser;
    try {
        const script = await t.get('/js/stats-sites.js');
        assert.equal(script.status, 200, 'site table script is served by the app');
        browser = await h.launch({ tmpDir: dir });
        const names = (p) => p.evaluate(`[...document.querySelectorAll('#rp-site-table tbody tr .rp-site-link')].map((a) => a.textContent)`);
        for (const width of [390, 1280, 1900]) for (const theme of ['dark', 'light']) {
            const context = await browser.newContext();
            const p = await h.openPage(browser, context, { width, height: 900, block: ['https://*'] });
            try {
                await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
                const themeId = theme === 'dark' ? 'vibe' : 'daylight';
                await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('ov_theme',JSON.stringify({id:${JSON.stringify(themeId)}}));localStorage.setItem('ov_display',JSON.stringify({scheme:'manual',seasonal:'off'}));` });
                await p.goto(`${t.base}/stats?days=30`, { maxMs: 15000, quietMs: 100, minMs: 50 });
                await h.eventually(async () => assert.ok(await p.evaluate(`!!document.querySelector('#rp-site-table .rp-site-link img')`), 'the shared table is drawn'), { timeout: 15000 });
                const initial = await p.evaluate(`(() => ({ width: document.documentElement.scrollWidth,
                    names: [...document.querySelectorAll('#rp-site-table tbody tr .rp-site-link')].map((a) => a.textContent),
                    columns: [...document.querySelectorAll('#rp-site-table th')].map((th) => th.textContent),
                    gap: document.querySelectorAll('#rp-site-table [title*="Dec 26"]').length,
                    marks: document.querySelectorAll('#rp-site-table .rp-site-link img').length }))()`);
                assert.ok(initial.width <= width + 1, `${width} ${theme}: horizontal overflow ${initial.width}`);
                assert.deepEqual(initial.names, ['OpenVibe.Video', 'OpenVibe.Live']);
                assert.ok(initial.columns.includes('Engaged') && initial.columns.includes('Daily opens'));
                assert.ok(initial.gap >= 2, 'each curve says when it has a gap');
                assert.equal(initial.marks, 2);
                const errors = p.state.errors.filter((e) => e.source === 'exception').map((e) => e.text);
                assert.deepEqual(errors, [], `${width} ${theme}: browser errors`);
                if (process.env.OV_PROOF_DIR) {
                    const shot = await p.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
                    fs.writeFileSync(path.join(process.env.OV_PROOF_DIR, `report-site-table-${width}-${theme}.png`), Buffer.from(shot.data, 'base64'));
                }
                if (width === 390 && theme === 'dark') {
                    const type = (value) => p.evaluate(`(() => { const s = document.getElementById('rp-site-search'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
                    await type('live');
                    assert.deepEqual(await names(p), ['OpenVibe.Live']);
                    await type('');
                    await p.evaluate(`[...document.querySelectorAll('#rp-site-table th button')].find((b) => b.firstChild && b.firstChild.textContent.trim() === 'Site').click()`);
                    await h.eventually(async () => assert.deepEqual(await names(p), ['OpenVibe.Live', 'OpenVibe.Video']), { timeout: 2000 });
                }
            } finally { await p.close(); await context.dispose(); }
        }
        console.log('site-table-chrome: 390, 1280, 1900 dark/light; no overflow; search, sort, marks and gap');
    } finally {
        if (browser) await browser.close();
        await t.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
