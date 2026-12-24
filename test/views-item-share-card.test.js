'use strict';
// The views share card on one item's /views/i page (plan card 56), behind the same REPORT_VIEWS_SHARE_CARD switch as
// /views and off by default. The rules under test: off shows no card; on, only the item's own creator sees it (an admin
// reading someone else's item does not, and a stranger still gets the plain 404); the card and its share text say the
// item's kind ("Maker's clip") with its totals rounded down, never the item's id, an exact count, a viewer, site or
// crawler name; the shared link is the signed-out /views; Media down or nothing counted shows no card.
//   node test/views-item-share-card.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const { shareCard } = require('../server/views/creator-views');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: now, exp: now + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const CREATOR = 'usr_01JTESTCREATOR00000000000000';
const creator = token({ sub: '7', subject_id: CREATOR, username: 'maker', display_name: 'Maker' });
const nameless = token({ sub: '8', subject_id: CREATOR });
const admin = token({ sub: '9', subject_id: 'usr_01JADMIN0000000000000000000', username: 'admin', display_name: 'Admin', role: 'admin' });
const stranger = token({ sub: '10', subject_id: 'usr_01JSTRANGER000000000000000', username: 'other', display_name: 'Other' });
const as = (tok) => ({ headers: { cookie: `ov_token=${tok}` } });

const TOTALS = { views: 12345, bot_views: 25, impressions: 1000, watched: 347, people: 81, watch_seconds: 9000 };
const ITEM = '/views/i?service=live&kind=clip&id=secret-item&days=7';

function fakeViews({ down = false, totals = TOTALS } = {}) {
    return {
        async aggregate(q) {
            if (down) return null;
            const window = { from: '2026-12-10', to: '2026-12-16', real: true };
            if (q.offset_days) return { ...window, rows: [], totals };
            if (q.scope === 'site') return { ...window, rows: [{ id: 'live', site: 'openvibe.live', views: 300 }], totals };
            if (q.scope === 'creator') return { ...window, rows: [{ id: q.id }], totals };
            return { ...window, rows: [{ id: 'live:clip:secret-item', service: 'live', kind: 'clip', item_id: 'secret-item', creator: CREATOR, views: 300 }], totals, daily: [{ day: '2026-12-16', views: 12345 }], bots: [{ agent: 'GPTBot', views: 4 }] };
        },
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}), retention: async () => null,
    };
}

const cardOf = (html) => {
    const m = /<section class="rp-vw-sec" aria-labelledby="rp-vw-card-h">[\s\S]*?<\/section>/.exec(html);
    return m ? m[0] : '';
};
const attr = (card, name) => {
    const m = new RegExp(`${name}="([^"]*)"`).exec(card);
    return m ? m[1].replace(/&#39;/g, "'").replace(/&#x27;/g, "'") : '';
};

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const now = () => Date.parse('2026-12-17T12:00:00Z');
    const off = await boot({ sso, viewsData: fakeViews(), now });
    const on = await boot({ sso, viewsData: fakeViews(), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    const down = await boot({ sso, viewsData: fakeViews({ down: true }), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    const empty = await boot({ sso, viewsData: fakeViews({ totals: { views: 0, bot_views: 0, impressions: 40, watched: 0, people: 0, watch_seconds: 0 } }), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    try {
        await check('off by default: one item\'s page shows no share card', async () => {
            const page = await off.get(ITEM, as(creator));
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('rp-vw-card'), 'no card while it is off');
        });

        await check('on: the item\'s creator gets the card, rounded down, naming the kind and never the item', async () => {
            const page = await on.get(ITEM, as(creator));
            assert.strictEqual(page.status, 200);
            assert.strictEqual(page.headers.get('cache-control'), 'private, no-store');
            const card = cardOf(page.text);
            assert.ok(card, 'the card is on the page');
            assert.ok(card.includes('<dt>Public views</dt><dd>12K+</dd>'));
            assert.ok(card.includes('<dt>Watched</dt><dd>300+</dd>'));
            assert.ok(card.includes('<dt>Hours watched</dt><dd>2+</dd>'));
            assert.ok(card.includes('Last 7 days on OpenVibe'));
            assert.strictEqual(attr(card, 'data-text'), "Maker's clip, last 7 days on OpenVibe: 12K+ public views, 300+ watched, 2+ hours watched.");
            assert.strictEqual(attr(card, 'data-title'), "Maker's clip on OpenVibe");
            assert.strictEqual(attr(card, 'data-url'), 'https://openvibe.report/views', 'the link is the signed-out page, not this private one');
            for (const leak of ['secret-item', 'live:clip', '/views/i', '12,345', '12345', '347', '81', CREATOR, 'GPTBot', 'openvibe.live', 'OpenVibe.Live']) {
                assert.ok(!card.includes(leak), `no ${leak} on the card`);
            }
        });

        await check('an admin reading someone else\'s item sees the numbers but no card to share them', async () => {
            const page = await on.get(ITEM, as(admin));
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('Seen as an admin'));
            assert.ok(!page.text.includes('rp-vw-card'), 'an admin never shares a creator\'s numbers');
        });

        await check('a stranger still gets the plain 404 and no card; signed out shows no card', async () => {
            const page = await on.get(ITEM, as(stranger));
            assert.strictEqual(page.status, 404);
            assert.ok(!page.text.includes('rp-vw-card'));
            const out = await on.get(ITEM);
            assert.strictEqual(out.status, 200);
            assert.ok(!out.text.includes('rp-vw-card'));
        });

        await check('no name in the session: the card says "A clip", never "you"', async () => {
            const card = cardOf((await on.get(ITEM, as(nameless))).text);
            assert.ok(card, 'the card is on the page');
            assert.strictEqual(attr(card, 'data-text'), 'A clip, last 7 days on OpenVibe: 12K+ public views, 300+ watched, 2+ hours watched.');
            assert.strictEqual(attr(card, 'data-title'), 'A clip on OpenVibe');
            assert.ok(!/\byou\b/i.test(card.replace(/Nothing is sent until you press Share\./, '')), 'no "you" in what is shared');
            assert.strictEqual(attr(shareCard({ totals: { views: 50 } }, { name: '', days: 30, what: 'Item' }), 'data-text'), 'An item, last 30 days on OpenVibe: 50+ public views.');
        });

        await check('Media down or nothing shareable counted: no card', async () => {
            const d = await down.get(ITEM, as(creator));
            assert.strictEqual(d.status, 503);
            assert.ok(!d.text.includes('rp-vw-card'));
            const e = await empty.get(ITEM, as(creator));
            assert.strictEqual(e.status, 200);
            assert.ok(!e.text.includes('rp-vw-card'), 'impressions alone make no card');
        });

        await check('the /views card is unchanged by the item option', async () => {
            const card = shareCard({ totals: TOTALS }, { name: 'Maker', days: 7 });
            assert.strictEqual(attr(card, 'data-text'), 'Maker, last 7 days on OpenVibe: 12K+ public views, 300+ watched, 2+ hours watched.');
            assert.strictEqual(attr(card, 'data-title'), "Maker's views on OpenVibe");
        });
    } finally {
        await off.close(); await on.close(); await down.close(); await empty.close();
        done();
    }
})();
