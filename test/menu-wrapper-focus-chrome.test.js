'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const h = require('openvibe-shared/browser-harness');
const { boot } = require('./helpers/boot');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('menu-wrapper-focus-chrome: skipped (no Chrome; set CHROME_BIN)'); process.exit(0); }
(async () => {
    const t = await boot();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'menu-ring-'));
    const b = await h.launch({ tmpDir: dir });
    try {
        const p = await h.openPage(b, await b.newContext(), { width: 1280, height: 900 });
        await p.goto(t.base + '/');
        await h.eventually(async () => {
            assert.ok(await p.evaluate("typeof window.OpenVibeNavbar?.openSearch === 'function'"), 'the Report frame is ready');
        });
        // Open the Sites menu deliberately; the test is about its keyboard focus ring,
        // not the page's responsive navbar buttons or the menu's last-selected tab.
        await p.evaluate("window.OpenVibeNavbar.openSearch('', 'sites')");
        await h.eventually(async () => {
            assert.ok(await p.evaluate(`(() => {
                const input = document.querySelector('.ovs.is-open .ovs-input');
                return !!input && input.getClientRects().length > 0 && getComputedStyle(input).visibility === 'visible';
            })()`), 'the shared menu opened with a visible search field');
        });
        await p.evaluate(`(() => {
            const panel = document.querySelector('.ovs.is-open .ovs-panel');
            panel.tabIndex = -1;
            panel.focus({ preventScroll: true });
        })()`);
        const key = async (k, code, vk) => {
            await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
            await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
        };
        const shadow = () => p.evaluate("getComputedStyle(document.querySelector('.ovs.is-open .ovs-bar')).boxShadow");
        await h.eventually(async () => {
            assert.ok(await p.evaluate(`(() => {
                const bar = document.querySelector('.ovs.is-open .ovs-bar');
                return document.activeElement.matches('.ovs.is-open .ovs-panel') &&
                    !bar.getAnimations().some((a) => a.transitionProperty === 'box-shadow' && (a.pending || a.playState === 'running'));
            })()`), 'keyboard traversal starts inside the open menu, before the ring');
        });
        const before = await shadow();
        let reached = false;
        for (let i = 0; i < 12 && !reached; i++) {
            await key('Tab', 'Tab', 9);
            reached = await p.evaluate("document.activeElement.matches('.ovs.is-open .ovs-input')");
        }
        assert.ok(reached, 'Tab reaches the menu input');
        await h.eventually(async () => {
            const focused = await shadow();
            assert.notStrictEqual(focused, before, `wrapper ring appears on keyboard focus (before ${before}, focused ${focused})`);
            assert.ok(focused && focused !== 'none' && /rgb/.test(focused), `wrapper ring has a visible shadow: ${focused}`);
            assert.ok(!/^rgba\([^)]*,\s*0\)$/.test(focused), `wrapper ring is not transparent: ${focused}`);
        });
        await p.evaluate("document.querySelector('.ovs-input').blur()");
        await h.eventually(async () => {
            const blurred = await shadow();
            assert.strictEqual(blurred, before, `wrapper ring returns on blur (before ${before}, blurred ${blurred})`);
        });
        await p.close();
        console.log('menu-wrapper-focus-chrome: rest, keyboard focus and blur measured');
    } finally { await b.close(); await t.close(); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { process.stderr.write(String(e.stack || e) + '\n'); process.exit(1); });
