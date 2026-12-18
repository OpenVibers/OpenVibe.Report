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
        await p.evaluate(`(() => { const b = document.querySelector('.ovnav-orb') || document.querySelector('.ovs-orb'); if (b) b.click(); })()`);
        await p.evaluate('new Promise((r) => setTimeout(r, 400))');
        assert.ok(await p.evaluate("!!document.querySelector('.ovs-input')"), 'the shared menu opened');
        const key = async (k, code, vk) => {
            await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
            await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
        };
        const shadow = () => p.evaluate("getComputedStyle(document.querySelector('.ovs-bar')).boxShadow");
        await p.evaluate("document.activeElement && document.activeElement.blur()");
        await p.evaluate('new Promise((r) => setTimeout(r, 250))');
        const before = await shadow();
        let reached = false;
        for (let i = 0; i < 12 && !reached; i++) {
            await key('Tab', 'Tab', 9);
            reached = await p.evaluate("document.activeElement && document.activeElement.matches('.ovs-input')");
        }
        assert.ok(reached, 'Tab reaches the menu input');
        await p.evaluate('new Promise((r) => setTimeout(r, 150))');
        const focused = await shadow();
        assert.notStrictEqual(focused, before, `wrapper ring appears on keyboard focus (before ${before}, focused ${focused})`);
        assert.ok(focused && focused !== 'none' && /rgb/.test(focused), `wrapper ring has a visible shadow: ${focused}`);
        assert.ok(!/^rgba\([^)]*,\s*0\)$/.test(focused), `wrapper ring is not transparent: ${focused}`);
        await p.evaluate("document.querySelector('.ovs-input').blur()");
        await p.evaluate('new Promise((r) => setTimeout(r, 250))');
        const blurred = await shadow();
        assert.strictEqual(blurred, before, `wrapper ring returns on blur (before ${before}, blurred ${blurred})`);
        await p.close();
        console.log('menu-wrapper-focus-chrome: rest, keyboard focus and blur measured');
    } finally { await b.close(); await t.close(); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { process.stderr.write(String(e.stack || e) + '\n'); process.exit(1); });
