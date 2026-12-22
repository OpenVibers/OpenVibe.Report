'use strict';
// Plan card 56 (W3-USAGE-01): /views and /views/i say when the numbers were read, and a count Media did not send reads
// "Not reported", never a dash that looks like a zero. A real 0 stays 0. An answer with no counts at all is not
// "nothing counted", and Media down shows no read time.
//   node test/views-not-reported.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const { publicViewsSection } = require('../server/views/creator-views');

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

// Media sent no watched count, and a real 0 for impressions.
const PARTIAL = { views: 500, impressions: 0, previews: 80, opens: 20, plays: 300, bot_views: 25, people: 80, engaged: 40, completed: 10, watch_seconds: 7260 };
const ZERO = { views: 0, impressions: 0, previews: 0, opens: 0, plays: 0, bot_views: 0, watched: 0, people: 0, engaged: 0, completed: 0, watch_seconds: 0 };
const HOURS = [{ hour: '2026-12-17T09', views: 0, engaged: 0 }, { hour: '2026-12-17T10', views: null, engaged: null }, { hour: '2026-12-17T11', views: 4, engaged: 1 }];

function fakeViews({ totals = PARTIAL, down = false } = {}) {
    return {
        async aggregate(q, opts) {
            if (down) return null;
            const extra = (opts && opts.extra) || {};
            const window = { from: '2026-12-11', to: '2026-12-17', real: true };
            if (q.offset_days) return { ...window, rows: [{ id: 'x', creator: CREATOR }], totals: {} };
            if (q.scope === 'creator') return { ...window, rows: [{ id: q.id }], totals, daily: [], ...(extra.by_hour ? { hours: HOURS } : {}) };
            if (q.scope === 'site') return { ...window, rows: [], totals };
            if (q.scope === 'item' && q.id) return { ...window, rows: [{ id: `live:clip:${q.id}`, service: 'live', kind: 'clip', item_id: q.id, creator: CREATOR }], totals, daily: [] };
            if (q.scope === 'item') return { ...window, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', creator: CREATOR, views: 300 }], totals };
            return null;
        },
        async retention() { return null; },
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}),
    };
}

const tileValue = (html, label) => {
    const m = new RegExp(`<span class="rp-tile-l">${label}</span><b class="rp-tile-v">(.*?)</b>`).exec(html);
    return m ? m[1] : null;
};
const stepValue = (html, label) => {
    const m = new RegExp(`<b>${label}</b><span class="rp-vw-step-n">(.*?)</span>(?:<span class="rp-pill|</div>)`).exec(html);
    return m ? m[1] : null;
};
const NR = '<span class="rp-vw-nr">Not reported</span>';
const UPDATED = 'Updated <time datetime="2026-12-17T12:00:00.000Z" data-ov-time="day">Dec 17, 12:00 UTC</time> from OpenVibe.Media.';

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const now = () => Date.parse('2026-12-17T12:00:00Z');
    const apps = [];
    const start = async (views) => { const app = await boot({ sso, viewsData: views, now }); apps.push(app); return app; };
    try {
        const partial = await start(fakeViews());

        await check('/views: says when the numbers were read and the window they cover', async () => {
            const r = await partial.get('/views?days=7', as(creator));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.ok(r.text.includes(UPDATED), 'the read time, as a <time> the reader\'s clock can rewrite');
            assert.ok(r.text.includes('They cover 2026-12-11 to 2026-12-17, by UTC day.'));
            assert.ok(r.text.includes(`${NR} means no number came back; 0 means none were counted.`), 'the page says what each one means');
        });

        await check('/views: a count Media did not send reads Not reported; a real 0 stays 0', async () => {
            const html = (await partial.get('/views?days=7', as(creator))).text;
            assert.strictEqual(tileValue(html, 'Watched'), NR, 'the Watched tile is not a dash');
            assert.strictEqual(tileValue(html, 'Public views'), '500');
            assert.strictEqual(stepValue(html, 'Watched'), NR, 'the missing activity count is named, not dropped');
            assert.strictEqual(stepValue(html, 'Seen in feeds'), '0', 'a confirmed zero is a 0');
            assert.ok(html.includes(`<th scope="row">Dec 17, 10:00 UTC</th><td>${NR}</td><td>${NR}</td>`), 'an hour with no answer');
            assert.ok(html.includes('<th scope="row">Dec 17, 9:00 UTC</th><td>0</td><td>0</td>'), 'an hour with a real 0');
            assert.ok(html.includes('Dec 17, 10:00 UTC: views not reported'), 'the chart words say so too');
            assert.ok(html.includes(`<small>${NR} new viewers · ${NR} watched</small>`), 'a top item without counts');
            assert.ok(!html.includes('>—<'), 'no dash stands in for a count');
        });

        await check('/views/i: the same read time and Not reported on one item', async () => {
            const r = await partial.get('/views/i?service=live&kind=clip&id=12&days=7', as(creator));
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes(UPDATED));
            assert.ok(!r.text.includes('They cover'), 'the window is already in the line above');
            assert.strictEqual(tileValue(r.text, 'Watched'), NR);
            assert.strictEqual(stepValue(r.text, 'Watched'), NR);
            assert.strictEqual(stepValue(r.text, 'Seen in feeds'), '0');
        });

        await check('an answer with no counts at all is not "nothing counted"', async () => {
            const silent = await start(fakeViews({ totals: {} }));
            const html = (await silent.get('/views', as(creator))).text;
            assert.ok(html.includes('OpenVibe.Media answered but sent no counts for this window. That is not the same as zero'));
            assert.ok(!html.includes('Nothing of yours was counted'), 'no invented zero');
        });

        await check('all counts a real 0: nothing counted, said plainly', async () => {
            const zero = await start(fakeViews({ totals: ZERO }));
            const html = (await zero.get('/views', as(creator))).text;
            assert.ok(html.includes('Nothing of yours was counted in this window yet.'));
            assert.ok(!html.includes('sent no counts'));
            assert.ok(html.includes(UPDATED), 'a confirmed zero still says when it was read');
        });

        await check('Media down: no read time is claimed', async () => {
            const down = await start(fakeViews({ down: true }));
            const r = await down.get('/views', as(creator));
            assert.strictEqual(r.status, 503);
            assert.ok(!r.text.includes('Updated <time'), 'nothing was read');
            assert.ok(!r.text.includes('rp-vw-fresh'));
        });

        await check('the shared /u section still leaves a missing count out', () => {
            const html = publicViewsSection({ from: '2026-12-11', to: '2026-12-17', totals: PARTIAL }, { username: 'maker', chartNow: now() });
            assert.strictEqual(stepValue(html, 'Watched'), null);
            assert.strictEqual(stepValue(html, 'Seen in feeds'), '0');
        });
    } finally {
        for (const app of apps) await app.close();
    }
    done();
})();
