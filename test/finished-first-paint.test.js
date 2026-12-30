'use strict';
// A response must already contain the finished shared bar and its icons before any script runs.
// shell.page({ firstPaint: true }) draws it (openvibe-shared 4.586.0); without the flag Shared prints its plain text bar
// (data-ov-server-nav, no icons, no mark) and this test fails.
// Shared stamps data-ov-hydrate with the bar's key (barKey()), not "true", so the client keeps only a matching bar.
const assert = require('node:assert/strict');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    await check('served pages have a finished bar and drawn icons before JavaScript', async () => {
        for (const [path, as] of [['/', null], ['/stats', null]]) {
            const r = await t.get(path, as ? { as } : undefined);
            assert.equal(r.status, 200, path);
            const nav = /<nav class="openvibe-navbar[^\"]*"[^>]*data-ov-hydrate="[^"]+"[^>]*>([\s\S]*?)<\/nav>/.exec(r.text);
            assert.ok(nav, `${path}: server bar can hydrate`);
            assert.match(nav[1], /class="ov-mark[^\"]*"[^>]*><svg/, `${path}: mark is inline`);
            assert.match(nav[1], /id="openvibe-burger"[^>]*>[\s\S]*?<svg/, `${path}: menu icon is inline`);
            assert.match(nav[1], /class="openvibe-navbar-links"[\s\S]*?<svg/, `${path}: link icons are inline`);
            assert.doesNotMatch(r.text, /<i\b(?=[^>]*data-ov-(?:icon|brand)=)[^>]*>\s*<\/i>/, `${path}: no empty page icon`);
        }
    });
    await t.close();
    done();
})().catch(error => { console.error(error); process.exitCode = 1; });
