'use strict';

// Prompt cards in real Chrome at 390 px: the homepage cards fit without sideways scroll, every assistant link is at
// least a 44 px tap target, and the links wrap inside their card instead of overflowing.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');

if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
    console.log('prompt-cards-chrome: skipped (no Chrome)');
    process.exit(0);
}

(async () => {
    const t = await boot();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-report-prompts-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        const context = await browser.newContext();
        const p = await h.openPage(browser, context, { width: 390, height: 844 });
        await p.goto(`${t.base}/`, { maxMs: 10000 });
        const out = await p.evaluate(`(() => {
            const links = [...document.querySelectorAll('.rp-prompt-link')];
            const rects = links.map((a) => { const r = a.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right) }; });
            const block = document.querySelector('.rp-prompts').getBoundingClientRect();
            return {
                count: links.length,
                rects,
                rows: new Set(rects.map((r) => r.top)).size,
                blockLeft: Math.round(block.left),
                blockRight: Math.round(block.right),
                vw: innerWidth,
                overflow: document.documentElement.scrollWidth - innerWidth,
            };
        })()`);
        assert.ok(out.count >= 3, `home prompt cards render assistant links (got ${out.count})`);
        assert.strictEqual(out.rows, out.count > 0 ? out.rows : 0);
        for (const r of out.rects) {
            assert.ok(r.w >= 44 && r.h >= 44, `prompt link is at least 44 x 44 px (${r.w}x${r.h})`);
        }
        assert.ok(out.overflow <= 1, `home has no horizontal overflow at 390 px (${out.overflow})`);
        assert.ok(out.blockLeft >= 0 && out.blockRight <= out.vw + 1, `prompt block fits the 390 px viewport (${out.blockLeft}-${out.blockRight})`);
        assert.ok(out.rows >= 2, `assistant links wrap on 390 px (${out.rows} rows for ${out.count} links)`);
        await p.close(); await context.dispose();
        console.log(`prompt-cards-chrome: 390 px tap targets >= 44 px, ${out.rows} link rows, no overflow`);
    } finally {
        await browser.close();
        await t.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
})().catch((e) => { console.error(e); process.exit(1); });
