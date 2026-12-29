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
    assert.strictEqual(own.includes('type="checkbox" role="switch" name="money"'), open);
    // Closed (or Billing silent): the form keeps what the person published, so turning on another section does not take money back.
    assert.strictEqual(own.includes('<input type="hidden" name="money" value="true">'), !open);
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
    done();
    console.log('payments-closed-pages: closed and open pages pass');
})().catch((err) => { console.error(err); process.exitCode = 1; });
