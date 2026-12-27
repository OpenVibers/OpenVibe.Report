'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');
const { fixture } = require('./helpers/chat-numbers');

if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
    console.log('chat-numbers-chrome: skipped (no Chrome)');
    process.exit(0);
}
(async () => {
    const t = await boot(fixture());
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'report-chat-numbers-'));
    let browser;
    try {
        browser = await h.launch({ tmpDir: tmp });
        for (const width of [390, 1280, 1900]) for (const theme of ['light', 'dark']) {
            const context = await browser.newContext();
            const p = await h.openPage(browser, context, { width, height: 900, block: ['https://*'] });
            try {
                const themeId = theme === 'light' ? 'daylight' : 'vibe';
                await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
                await p.send('Network.setCookie', { name: 'ov_theme_id', value: themeId, url: t.base });
                await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `try {
                    localStorage.setItem('ov_theme', JSON.stringify({ id: ${JSON.stringify(themeId)} }));
                    localStorage.setItem('ov_display', JSON.stringify({ scheme: 'manual', seasonal: 'off' }));
                } catch {}` });
                await p.goto(`${t.base}/stats?days=30`, { maxMs: 10000 });
                const measure = await p.evaluate(`(() => {
                    const s = document.querySelector('[aria-labelledby=rp-chat-h]');
                    const chart = s.querySelector('.rp-daily-chart');
                    const tile = [...s.querySelectorAll('.rp-tile')].map(e => {
                        const r=e.getBoundingClientRect(), a=e.querySelector('.rp-tile-l').getBoundingClientRect(), b=e.querySelector('.rp-tile-v').getBoundingClientRect();
                        return { x:r.x, y:r.y, w:r.width, h:r.height, labelBottom:a.bottom, valueTop:b.top,
                            overflow:e.scrollWidth-e.clientWidth, spark:!!e.querySelector('.rp-spark') };
                    });
                    const table=s.querySelector('details'); const bar=chart.querySelector('rect[data-date="2026-12-26"]');
                    const line=chart.querySelector('path.rp-daily-people.rp-chart-pace');
                    const prior=chart.querySelector('rect[data-date="2026-12-25"]');
                    const hit=[...chart.querySelectorAll('.rp-daily-target')].at(-1);
                    return { tile, theme:document.documentElement.dataset.themeMode,
                        sectionWidth:s.getBoundingClientRect().width, chartWidth:chart.getBoundingClientRect().width,
                        overflow:document.documentElement.scrollWidth-innerWidth, tableOpen:table.open,
                        scrollWidth:document.querySelector('main').scrollWidth, buttonHeight:table.querySelector('summary').getBoundingClientRect().height,
                        tooltip:hit.querySelector('title').textContent, keyboard:hit.tabIndex, aria:hit.getAttribute('aria-label'),
                        barDash:getComputedStyle(bar).strokeDasharray, lineDash:line&&getComputedStyle(line).strokeDasharray,
                        previousDash:getComputedStyle(prior).strokeDasharray,
                        emailCards:document.querySelectorAll('#email .rp-tile').length };
                })()`);
                assert.equal(measure.theme, theme);
                assert.equal(measure.tile.length,4);
                assert.equal(new Set(measure.tile.map(x=>Math.round(x.x))).size,width===390?2:4, 'two by two on phone, equal row on wide screens');
                assert.equal(new Set(measure.tile.map(x=>Math.round(x.y))).size,width===390?2:1);
                for (const tile of measure.tile) assert.ok(tile.labelBottom <= tile.valueTop + .5 && tile.overflow <= 1, 'label and value do not overlap or overflow');
                assert.deepEqual(measure.tile.map(t=>t.spark),[true,true,true,false], 'no invented lurker curve');
                assert.ok(measure.sectionWidth >= width-42 && measure.chartWidth >= width-42, `use full available width: ${width} ${JSON.stringify(measure)}`);
                assert.ok(measure.overflow <= 1 && measure.scrollWidth <= width+1,'no horizontal scrolling');
                assert.equal(measure.tableOpen,false);
                assert.ok(measure.buttonHeight >= 44);
                assert.match(measure.tooltip,/opens 12 so far; on pace for 24; new people 3 so far; on pace for 6; chatters 1 so far/);
                assert.equal(measure.aria,measure.tooltip); assert.equal(measure.keyboard,0);
                assert.notEqual(measure.barDash,'none'); assert.ok(measure.lineDash && measure.lineDash!=='none'); assert.equal(measure.previousDash,'none');
                assert.equal(measure.emailCards,3);
                assert.ok(await p.evaluate(`(() => { const button=document.querySelector('[aria-labelledby=rp-chat-h] details summary'); button.focus(); return document.activeElement === button; })()`),'disclosure receives keyboard focus');
                await p.send('Input.dispatchKeyEvent', { type:'keyDown', key:' ', code:'Space', windowsVirtualKeyCode:32, text:' ' });
                await p.send('Input.dispatchKeyEvent', { type:'keyUp', key:' ', code:'Space', windowsVirtualKeyCode:32 });
                await h.eventually(async () => assert.equal(await p.evaluate(`document.querySelector('[aria-labelledby=rp-chat-h] details').open`),true,'keyboard disclosure opens'));
                const opened = await p.evaluate(`(() => {
                    const s=document.querySelector('[aria-labelledby=rp-chat-h]'), details=s.querySelector('details'), tab=details.querySelector('[role=table]');
                    return { open:details.open, text:tab.textContent, first:tab.querySelector('time')?.textContent,
                        dates:[...tab.querySelectorAll('time')].map(t=>t.getAttribute('datetime')),
                        quiet:tab.querySelector('.rp-quiet-days').textContent, overflow:document.documentElement.scrollWidth-innerWidth,
                        tableWidth:tab.getBoundingClientRect().width };
                })()`);
                assert.equal(opened.open,true,'keyboard disclosure opens');
                assert.equal(opened.first,'Sat, Dec 26');
                assert.equal(opened.quiet,'10 quiet days, Dec 14 to 23');
                assert.deepEqual(opened.dates,['2026-12-26','2026-12-25','2026-12-24','2026-12-13']);
                assert.ok(opened.overflow <= 1 && opened.tableWidth <= width,'expanded table still fits');
                console.log(`chat-numbers-chrome: ${width} ${theme}, chart ${Math.round(measure.chartWidth)}px, ${new Set(measure.tile.map(x=>Math.round(x.x))).size} columns, table ${Math.round(opened.tableWidth)}px, overflow ${opened.overflow}px`);
            } finally { await p.close(); await context.dispose(); }
        }
    } finally { if (browser) await browser.close(); await t.close(); fs.rmSync(tmp,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
