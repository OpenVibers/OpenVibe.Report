'use strict';
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

// Plan 336: the front door says what Report costs, which parts are licensed to run yourself, what the hosted site adds,
// and where a person downloads or deletes their data.
(async () => {
    const t = await boot();
    try {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200, r.text);
        const start = r.text.indexOf('<details class="rp-fold rp-fold-block" id="costs" open>');
        const block = start < 0 ? '' : r.text.slice(start, r.text.indexOf('</details>', start));

        await check('the home has a "What it costs" fold, open in the page and closed on a phone', async () => {
            assert.ok(start > 0, 'the costs fold is on the home');
            assert.match(block, /<h2 id="rp-costs-h">What it costs<\/h2>/);
            assert.ok(r.text.includes('document.getElementById("costs")'), 'the fold closes on a phone');
            assert.strictEqual((r.text.match(/id="costs"/g) || []).length, 1, 'one element carries the id');
        });

        await check('two free tiers: the hosted site and your own server', async () => {
            const tiers = [...block.matchAll(/<b class="sc-tier-name">([^<]+)<\/b><p class="sc-price">([^<]+)</g)].map((m) => [m[1], m[2]]);
            assert.deepStrictEqual(tiers, [['Here, on openvibe.report', 'Free'], ['On your own server', 'Free']]);
            assert.match(block, /We run the server, keep it up to date and read the other OpenVibe sites for you/);
            assert.match(block, /You run it and keep it up yourself/);
        });

        await check('the licences are the ones the installed code carries', async () => {
            const own = require('../package.json').license.replace(/-only$/, '');
            assert.ok(block.includes(`Report&#39;s code is open under ${own}`) || block.includes(`Report's code is open under ${own}`), 'Report\'s own licence');
            for (const lib of ['openvibe-shared', 'openvibe-sdk', 'openvibe-contracts']) {
                const lic = require(`${lib}/package.json`).license.replace(/-only$/, '');
                assert.match(block, new RegExp(`Built on [^<]*${lib}[^<(]*\\(${lic.replace(/[.]/g, '\\.')}\\)`), `${lib} with ${lic}`);
            }
            assert.match(block, /href="https:\/\/github\.com\/OpenVibers\/OpenVibe\.Report"[^>]*>[\s\S]*?Get the code/);
        });

        await check('it links to account export and deletion on OpenVibe.Network', async () => {
            assert.match(block, /<p class="sc-note rp-costs-note">/);
            assert.match(block, /download a copy or delete your account in <a href="https:\/\/openvibe\.network\/my#accounts">your OpenVibe account<\/a>/);
            assert.match(block, /Report adds your session reports and how you share them to the copy, and erases them with the account/);
        });
        await check('on touch the tier buttons and the account link are 44 px targets', async () => {
            const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
            assert.match(css, /@media \(pointer: coarse\) \{\s*#costs \.sc-tier-act \.sc-btn \{ min-height: 44px; \}/);
            assert.match(css, /\.rp-costs-note a::after \{[^}]*top: -14px; bottom: -14px;/);
        });
    } finally {
        await done(t);
    }
})().catch((e) => { console.error(e); process.exit(1); });
