'use strict';
const assert = require('assert');
const views = require('../server/views');
const { boot, check, done } = require('./helpers/boot');

const recap = { recap: {
    stream: { id: 7, title: 'A stream', duration_seconds: 300 },
    streamer: { username: 'goosely' },
    viewers: { avg: 4 }, chat: { messages: 5 }, love: { tips: 3 },
} };
const doc = {
    person: { username: 'goosely', display_name: 'Goosely' },
    published: { money: true, activity: true },
    sections: { money: { transactions: 3, settled_bits: 1200 }, activity: {} },
    generated_at: '2026-12-26T00:00:00Z',
};
const stats = { revenue: { transactions: 3, days: 30 } };

for (const open of [false, true]) {
    const options = { paymentsOpen: open };
    const own = views.me({ user: { username: 'goosely' }, doc, ...options });
    const pub = views.publicStats({ doc, ...options });
    const stream = views.you({ user: { username: 'goosely' }, stats, ...options });
    const after = views.recap({ recap, ...options });
    for (const html of [own, pub]) assert.strictEqual(html.includes('Vibes earned'), open);
    assert.strictEqual(own.includes('name="money"'), open);
    assert.strictEqual(stream.includes('payments in Vibes'), open);
    assert.strictEqual(after.includes('rp-tile-l">Tips<'), open);
    if (!open) assert.ok(own.includes('1 section is public'), 'hidden money does not add to the public count');
}

(async () => {
    const data = { recap };
    for (const open of [false, true]) {
        const t = await boot({ data, billing: { paymentsOpen: async () => open } });
        try {
            await check(`after-show route, payments ${open ? 'open' : 'closed'}`, async () => {
                const r = await t.get('/after-show/7');
                assert.strictEqual(r.status, 200);
                assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
                assert.strictEqual(r.text.includes('rp-tile-l">Tips<'), open);
            });
        } finally { await t.close(); }
    }
    // The public JSON twin of /u/<name>: closed (or failing) payments leave the money out; open keeps it.
    const express = require('express');
    const { createApi } = require('../server/http/api');
    const { SECTIONS } = require('../server/me-stats');
    const anyPublished = (p) => SECTIONS.some((k) => p && p[k] === true);
    const snapshot = (published) => ({ ...doc, published: { sites: false, activity: false, made: false, ai: false, money: false, ...published } });
    const answers = [
        ['closed', async () => false, false], ['open', async () => true, true],
        ['failing', async () => { throw new Error('billing down'); }, false], ['not explicit', async () => 'true', false],
    ];
    for (const [label, paymentsOpen, open] of answers) {
        for (const published of [{ money: true, activity: true }, { money: true }]) {
            const app = express();
            app.use('/api/v1', createApi({ network: {}, live: {}, billing: { paymentsOpen }, log: { error() {}, warn() {} },
                meStats: { publicFor: async () => snapshot(published), anyPublished } }));
            const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
            try {
                await check(`/api/v1/u/:name/stats, payments ${label}, published ${Object.keys(published).join('+')}`, async () => {
                    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/u/goosely/stats`);
                    if (!open && !published.activity) {
                        assert.strictEqual(r.status, 404, 'money alone is no public answer while payments are closed');
                        assert.ok(!(await r.text()).includes('1200'));
                        return;
                    }
                    assert.strictEqual(r.status, 200);
                    const body = await r.json();
                    assert.strictEqual('money' in body.sections, open);
                    assert.strictEqual(body.published.money, open);
                    assert.strictEqual(JSON.stringify(body).includes('1200'), open);
                    if (published.activity) assert.ok(body.sections.activity && body.published.activity === true, 'other sections stay');
                });
            } finally { await new Promise((resolve) => server.close(resolve)); }
        }
    }
    done();
    console.log('payments-closed-pages: closed and open pages pass');
})().catch((err) => { console.error(err); process.exitCode = 1; });
