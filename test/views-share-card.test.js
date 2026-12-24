'use strict';
// A share card for a creator's views (plan card 56): on /views behind REPORT_VIEWS_SHARE_CARD, off by default. The rules
// under test: off shows no card; on, the card and its share text carry the creator's own totals rounded down, never an
// exact count, a viewer, item, site or crawler name; under 10 stays "Under 10"; a count Media did not send is left out,
// never a zero; Media down or an empty window shows no card; the shared link is the signed-out /views, not this page.
//   node test/views-share-card.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const { roughCount, roughHours, shareCard } = require('../server/views/creator-views');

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
const as = (tok) => ({ headers: { cookie: `ov_token=${tok}` } });

const TOTALS = { views: 12345, bot_views: 25, impressions: 1000, watched: 347, people: 81, watch_seconds: 9000 };

function fakeViews({ down = false, totals = TOTALS } = {}) {
    return {
        async aggregate(q) {
            if (down) return null;
            const window = { from: '2026-12-10', to: '2026-12-16', real: true };
            if (q.offset_days) return { ...window, rows: [], totals };
            if (q.scope === 'creator') return { ...window, rows: [{ id: q.id }], totals, daily: [{ day: '2026-12-16', views: 12345 }], bots: [{ agent: 'GPTBot', views: 4 }] };
            if (q.scope === 'site') return { ...window, rows: [{ id: 'live', site: 'openvibe.live', views: 300 }], totals };
            return { ...window, rows: [{ id: 'live:clip:secret-item', service: 'live', kind: 'clip', item_id: 'secret-item', creator: CREATOR, views: 300 }], totals };
        },
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}), retention: async () => null,
    };
}

const cardOf = (html) => {
    const m = /<section class="rp-vw-sec" aria-labelledby="rp-vw-card-h">[\s\S]*?<\/section>/.exec(html);
    return m ? m[0] : '';
};
const textOf = (card) => {
    const m = /data-text="([^"]*)"/.exec(card);
    return m ? m[1] : '';
};

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const now = () => Date.parse('2026-12-17T12:00:00Z');
    const off = await boot({ sso, viewsData: fakeViews(), now });
    const on = await boot({ sso, viewsData: fakeViews(), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    const down = await boot({ sso, viewsData: fakeViews({ down: true }), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    const empty = await boot({ sso, viewsData: fakeViews({ totals: { views: 0, watched: 0 } }), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    const silent = await boot({ sso, viewsData: fakeViews({ totals: null }), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    const seenOnly = await boot({ sso, viewsData: fakeViews({ totals: { views: 0, bot_views: 0, impressions: 500, watched: 0, people: 0, watch_seconds: 0 } }), now, env: { REPORT_VIEWS_SHARE_CARD: '1' } });
    try {
        await check('rounding: always down, never exact, a floor under 10, absent stays absent', async () => {
            const said = [0, 1, 9, 10, 47, 347, 999, 1000, 1234, 9999, 12345, 123456, 1500000, 2345678901].map(roughCount);
            assert.deepStrictEqual(said, ['Under 10', 'Under 10', 'Under 10', '10+', '40+', '300+', '900+', '1K+', '1.2K+', '9.9K+', '12K+', '120K+', '1.5M+', '2.3B+']);
            assert.strictEqual(roughCount(null), null);
            assert.strictEqual(roughCount(''), null);
            assert.strictEqual(roughCount(-3), null);
            assert.deepStrictEqual([null, 0, 3599, 3600, 9000, 45 * 3600].map(roughHours), [null, 'Under 1', 'Under 1', '1+', '2+', '40+']);
        });

        await check('off by default: /views shows no share card', async () => {
            const page = await off.get('/views?days=7', as(creator));
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('rp-vw-card'), 'no card while it is off');
        });

        await check('on: the card and its share text are rounded down, with no names or ids', async () => {
            const page = await on.get('/views?days=7', as(creator));
            assert.strictEqual(page.status, 200);
            assert.strictEqual(page.headers.get('cache-control'), 'private, no-store');
            const card = cardOf(page.text);
            assert.ok(card, 'the card is on the page');
            assert.ok(card.includes('<dt>Public views</dt><dd>12K+</dd>'));
            assert.ok(card.includes('<dt>Watched</dt><dd>300+</dd>'));
            assert.ok(card.includes('<dt>Hours watched</dt><dd>2+</dd>'));
            assert.ok(card.includes('Last 7 days on OpenVibe'));
            assert.strictEqual(textOf(card), 'Maker, last 7 days on OpenVibe: 12K+ public views, 300+ watched, 2+ hours watched.');
            assert.ok(card.includes('data-url="https://openvibe.report/views"'), 'the link is the signed-out page, not the private one');
            for (const leak of ['12,345', '12345', '347', '81', '2 h 30 m', CREATOR, 'secret-item', 'GPTBot', 'openvibe.live', 'maker@', '/views/i']) {
                assert.ok(!card.includes(leak), `no ${leak} on the card`);
            }
        });

        await check('a count Media did not send is left out, never a zero', async () => {
            const card = shareCard({ totals: { views: 5, watched: null } }, { name: 'Maker', days: 30 });
            assert.ok(card.includes('<dt>Public views</dt><dd>Under 10</dd>'));
            assert.ok(!card.includes('Watched') && !card.includes('Hours watched'));
            assert.strictEqual(textOf(card), 'Maker, last 30 days on OpenVibe: under 10 public views.');
            assert.strictEqual(shareCard({ totals: {} }, { name: 'Maker', days: 30 }), '');
            assert.strictEqual(textOf(shareCard({ totals: { watch_seconds: 60 } }, { name: 'Maker', days: 7 })), 'Maker, last 7 days on OpenVibe: under 1 hour watched.');
        });

        await check('Media down or nothing counted: no card', async () => {
            const d = await down.get('/views', as(creator));
            assert.strictEqual(d.status, 503);
            assert.ok(!d.text.includes('rp-vw-card'));
            const e = await empty.get('/views', as(creator));
            assert.strictEqual(e.status, 200);
            assert.ok(!e.text.includes('rp-vw-card'));
        });

        await check('no totals from Media: the page reads Not reported and shows no card, never a card of zeros', async () => {
            // Main's rule: a doc without totals is not Media down and not zero; the page renders and the totals read Not
            // reported. The card shares nothing it was not sent, so there is no card.
            const page = await silent.get('/views', as(creator));
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('Not reported'));
            assert.ok(!page.text.includes('rp-vw-card'), 'no card without a reported count');
            const card = shareCard({ totals: { views: null, watched: 47, watch_seconds: undefined } }, { name: 'Maker', days: 7 });
            assert.ok(!card.includes('Public views') && !card.includes('Hours watched') && !card.includes('Not reported'));
            assert.strictEqual(textOf(card), 'Maker, last 7 days on OpenVibe: 40+ watched.');
        });

        await check('impressions-only-no-share-card: no card until a shareable count is above zero', async () => {
            // Impressions (or people) alone make the page non-empty, but the card shares only views, watched and hours:
            // three zeros would read as "Under 10" and "Under 1", a card about nothing.
            const page = await seenOnly.get('/views', as(creator));
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('rp-vw-card'), 'no card when every shareable count is zero');
            assert.strictEqual(shareCard({ totals: { views: 0, watched: 0, watch_seconds: 0, impressions: 500, people: 3 } }, { name: 'Maker', days: 30 }), '');
            assert.strictEqual(shareCard({ totals: { views: 0, watched: null } }, { name: 'Maker', days: 30 }), '');
            assert.strictEqual(shareCard({ totals: { views: '0', watched: -1, watch_seconds: 0 } }, { name: 'Maker', days: 30 }), '');
            assert.ok(shareCard({ totals: { views: 1, watched: 0 } }, { name: 'Maker', days: 30 }).includes('rp-vw-card'), 'one positive count is enough');
        });

        await check('no name in the session: the card names nobody, never "you" (it is read by someone else)', async () => {
            const nameless = token({ sub: '8', subject_id: CREATOR });
            const page = await on.get('/views?days=7', as(nameless));
            assert.strictEqual(page.status, 200);
            const card = cardOf(page.text);
            assert.ok(card, 'the card is on the page');
            assert.strictEqual(textOf(card), 'Last 7 days on OpenVibe: 12K+ public views, 300+ watched, 2+ hours watched.');
            assert.ok(card.includes('data-title="Views on OpenVibe"'));
            assert.ok(!/\byou\b/i.test(card.replace(/Nothing is sent until you press Share\./, '')), 'no "you" in what is shared');
            assert.strictEqual(textOf(shareCard({ totals: { views: 50 } }, { name: '  ', days: 30 })), 'Last 30 days on OpenVibe: 50+ public views.');
        });

        await check('signed out: no card', async () => {
            const r = await on.get('/views');
            assert.strictEqual(r.status, 200);
            assert.ok(!r.text.includes('rp-vw-card'));
        });
    } finally {
        await off.close(); await on.close(); await down.close(); await empty.close(); await silent.close(); await seenOnly.close();
        done();
    }
})();
