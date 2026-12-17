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
            ['/stats?days=7', "Every OpenVibe site's numbers over 7 days: 77,408 page views in 7 days, 496 accounts, 38 of 38 services up, 1,037,412 requests in 24 hours."],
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
        await check('stats share text carries the live public figures and omits unknown ones', async () => {
            const full = await boot({ data: {
                stats: {
                    generated_at: '2026-10-28T12:00:00.000Z', window_days: 30,
                    totals: { pageviews: 123456, accounts: 999, services: { up: 40, checked: 41 }, requests_24h: 7654321 },
                    accounts: { total: 5000, new: 17 },
                    live: { live_now: 12, watching: 345 },
                    coins: { earned: 98765 },
                },
            } });
            try {
                const r = await full.get('/stats?days=30');
                assert.strictEqual(r.status, 200);
                const button = /<button[^>]*data-ov-share-sheet[^>]*>/.exec(r.text);
                assert.ok(button, 'share button exists');
                const text = attr(button[0], 'data-text');
                for (const fig of ['123,456 page views in 30 days', '5,000 accounts', '40 of 41 services up', '7,654,321 requests in 24 hours', '12 live now (345 watching)', '98,765 OpenCoins earned', FRONT_DOOR]) {
                    assert.ok(text.includes(fig), `share text has the real figure: ${fig} (${text})`);
                }
                assert.ok(!text.includes('999 accounts'), 'the totals fallback account count is replaced by the source accounts total');
            } finally { await full.close(); }
            const sparse = await boot({ data: { stats: { generated_at: '2026-10-28T12:00:00.000Z', window_days: 7, totals: { pageviews: 0 } } } });
            try {
                const r = await sparse.get('/stats?days=7');
                const button = /<button[^>]*data-ov-share-sheet[^>]*>/.exec(r.text);
                const text = attr(button[0], 'data-text');
                assert.ok(text.includes('0 page views in 7 days'), 'a reported zero stays zero');
                assert.ok(!text.includes('accounts') && !text.includes('services up') && !text.includes('—'), 'unknown figures are omitted, never shown as a dash');
                assert.ok(text.includes(FRONT_DOOR), 'the front door is still there');
            } finally { await sparse.close(); }
        });

        await check('nonpublic session reports share neutral text, never their summary', async () => {
            const views = require('../server/views');
            const summary = 'The secret migration plan for Acme Corp, with private URLs and costs.';
            const rep = { id: 'rps_01HHHHHHHHHHHHHHHHHHHHHHHHHH', source: 'codes', outcome: 'done', summary, task: { title: 'Private session' }, timeline: [], outputs: [], proof: {} };
            for (const audience of ['private', 'link', 'people']) {
                const html = views.sessionReport({ report: rep, audience, isOwner: true });
                const button = /<button[^>]*data-ov-share-sheet[^>]*>/.exec(html);
                assert.ok(button, `${audience}: share button exists`);
                const text = attr(button[0], 'data-text');
                assert.ok(!text.includes(summary) && !text.includes('Acme Corp'), `${audience}: restricted summary is not in share text`);
                assert.ok(text.includes('An OpenVibe agent session report'), `${audience}: neutral text is used`);
                assert.ok(text.includes(FRONT_DOOR), `${audience}: the front door is included`);
            }
            const pub = views.sessionReport({ report: rep, audience: 'public', isOwner: false });
            const pubButton = /<button[^>]*data-ov-share-sheet[^>]*>/.exec(pub);
            assert.ok(attr(pubButton[0], 'data-text').includes(summary), 'a public report may share its public summary');
        });

        await check('share attributes escape quotes and never inject markup', async () => {
            const r = await t.get('/stats?days=7');
            assert.ok(!/data-text="[^"]*<script/i.test(r.text), 'no markup in data-text');
            const views = require('../server/views');
            const rep = { id: 'rps_01IIIIIIIIIIIIIIIIIIIIIIIIII', source: 'codes', outcome: 'done', summary: 'x " onclick="alert(1) <script>', task: { title: 'q " onclick="x' }, timeline: [], outputs: [], proof: {} };
            const html = views.sessionReport({ report: rep, audience: 'public', isOwner: false });
            const button = /<button[^>]*data-ov-share-sheet[^>]*>/.exec(html);
            assert.ok(button, 'share button exists');
            assert.ok(!/<script/i.test(button[0]), 'no script tag injected into the share button');
            assert.ok(!/data-text="[^"]*" onclick=/.test(button[0]), 'quotes in share text cannot break out into an attribute');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
