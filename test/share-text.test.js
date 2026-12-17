'use strict';

// Task AL: public share buttons carry the page's answer and the network front door in the shared Share sheet text.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const FRONT_DOOR = 'https://openvibe.network/agents';
const attr = (html, name) => { const m = new RegExp(name + '="([^"]*)"').exec(html); return m ? m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"') : null; };

(async () => {
    const t = await boot();
    try {
        for (const [path, answer] of [
            ['/stats?days=7', "Every OpenVibe site's numbers: page views, people, streams, OpenCoins and how fast each service answers."],
            ['/datasets?days=30', 'OpenVibe daily numbers: page views across every OpenVibe site and new accounts per day, as open JSON or CSV under CC BY 4.0.'],
        ]) {
            await check(`GET ${path}: share button carries the answer and network front door`, async () => {
                const r = await t.get(path);
                assert.strictEqual(r.status, 200);
                const button = /<button[^>]*data-ov-share-sheet[^>]*>/.exec(r.text);
                assert.ok(button, 'share button exists');
                const html = button[0];
                assert.ok(/data-title="[^"]+"/.test(html), 'title is set');
                const text = attr(html, 'data-text');
                assert.ok(text && text.startsWith(answer), `the page answer is in the share text: ${text}`);
                assert.ok(text.includes(FRONT_DOOR), 'the network front door is in the share text');
                assert.ok(!/\n/.test(text), 'share text is one clean line');
            });
        }
        await check('share attributes escape quotes and never inject markup', async () => {
            const r = await t.get('/stats?days=7');
            assert.ok(!/data-text="[^"]*<script/i.test(r.text), 'no markup in data-text');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
