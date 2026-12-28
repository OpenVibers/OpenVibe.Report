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

        await check('access-copy: only the public routes are described as needing no account', async () => {
            const items = [...block.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
            const free = items.filter((x) => /no account/i.test(x));
            assert.deepStrictEqual(free, ['The public numbers, the Rundown and the open API, no account needed'], JSON.stringify(items));
            assert.ok(!/every page/i.test(block), 'the block never says every page is open');
            assert.ok(items.includes('Sign in for your own stats, views and session reports, and to open a report someone shared only with chosen people'), JSON.stringify(items));
            assert.ok(items.includes('Staff pages need a staff account'), JSON.stringify(items));
            // And the routes the copy calls signed-in are: signed out, /me, /you and /views say so, privately.
            for (const path of ['/me', '/you', '/views']) {
                const res = await t.get(path);
                assert.match(String(res.headers.get('cache-control') || ''), /private, no-store/, `${path} is private signed out`);
                assert.match(res.text, /[Ss]ign in/, `${path} asks a signed-out visitor to sign in`);
            }
        });

        await check('export-copy: the data note names what the export carries, from its table map, and no sharing export', async () => {
            const { TABLES, EXTRA } = require('../server/identity/account-data');
            const esc = (x) => x.replace(/'/g, '&#39;');
            assert.match(block, /<p class="sc-note rp-costs-note">/);
            assert.match(block, /download a copy or delete your account in <a href="https:\/\/openvibe\.network\/my#accounts">your OpenVibe account<\/a>/);
            assert.ok(!/how you share them/.test(block), 'the note does not claim how you share your reports is in the copy');
            for (const x of [...TABLES, ...EXTRA]) assert.ok(x.says && (block.includes(x.says) || block.includes(esc(x.says))), `the note names ${x.file}`);
            assert.match(block, /Report adds your agent session reports, the dated list of what changed in each report, the audience your new reports start with, your Show my real numbers choice, your AI usage records, your AI usage day totals, your own stats with what you chose to publish, your saved Report views and the numbers of your ended streams to the copy\. Who each report is shared with is not in the copy\./);
            assert.match(block, /Deleting the account erases all of it here, the sharing of your reports included\./);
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
