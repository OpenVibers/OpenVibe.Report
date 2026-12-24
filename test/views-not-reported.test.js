'use strict';
// Plan card 56 (W3-USAGE-01): /views and /views/i say when the numbers were read, and a count Media did not send reads
// "Not reported", never a dash that looks like a zero. A real 0 stays 0. An answer with no counts at all is not
// "nothing counted", and Media down shows no read time. A 0 beside a count Media did not send shows both; totals
// Media left out keep the rows it did measure; the read time is when the counts came back, not a slower read beside them.
// The creator's public /u section says the same, for the counts the creator chose to share and no others.
//   node test/views-not-reported.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done, stubFetch } = require('./helpers/boot');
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
// /u needs a subject shaped like a real one (a ULID), resolved through Network.
const PUBLIC_MAKER = 'usr_01J0000000000000000000000C';
const publicMaker = token({ sub: '8', subject_id: PUBLIC_MAKER, username: 'maker', display_name: 'Maker' });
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

// Media without totals but with measured rows: sites, top items, days and hours all came back.
function noTotalsViews() {
    const window = { from: '2026-12-11', to: '2026-12-17', real: true };
    const daily = [{ day: '2026-12-16', views: 30, watched: 6 }, { day: '2026-12-17', views: 12, watched: 2 }];
    return {
        async aggregate(q) {
            if (q.offset_days) return { ...window, rows: [] };
            if (q.scope === 'creator') return { ...window, rows: [{ id: q.id }], daily, hours: HOURS };
            if (q.scope === 'site') return { ...window, rows: [{ id: 'openvibe.live', site: 'openvibe.live', views: 40, people: 9 }] };
            if (q.scope === 'item' && q.id) return { ...window, rows: [{ id: `live:clip:${q.id}`, service: 'live', kind: 'clip', item_id: q.id, creator: CREATOR }], daily };
            if (q.scope === 'item') return { ...window, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', creator: CREATOR, views: 40, people: 9, watched: 8 }] };
            return null;
        },
        async retention() { return null; },
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}),
    };
}

const form = (tok, body) => ({ method: 'POST', body, headers: { cookie: `ov_token=${tok}`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: 'https://openvibe.report' } });
// Network resolves the public handle to the creator's verified subject; anything else is the usual stub.
function namesFetch() {
    const fallback = stubFetch();
    return async (url, options) => {
        const m = /^\/api\/v1\/users\/names\/([^/]+)$/.exec(new URL(String(url)).pathname);
        if (m) return decodeURIComponent(m[1]).toLowerCase() === 'maker' ? Response.json({ subject_id: PUBLIC_MAKER, current: 'maker', display_name: 'Maker' }) : new Response(null, { status: 404 });
        return fallback(url, options);
    };
}

/**
 * Media's answers held until the test lets each one go, with a clock the test moves: the counts come back at one
 * moment and a slower read beside them later, without waiting on a timer.
 */
function heldViews(base) {
    const held = [];
    const waiting = [];
    const wake = () => { for (const w of waiting.splice(0)) if (held.length >= w.n) w.resolve(); else waiting.push(w); };
    return {
        held,
        asked: (n) => new Promise((resolve) => { waiting.push({ n, resolve }); wake(); }),
        aggregate(q, opts) {
            // The optional live read (VIEWS_LIVE_NOW=1) answers nothing at once; it is not a count read.
            if (opts && opts.extra && opts.extra.now) return Promise.resolve(null);
            return new Promise((resolve) => { held.push({ q, release: () => resolve(base.aggregate(q, opts)) }); wake(); });
        },
        retention: async () => null,
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}),
    };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
const isCounts = (q) => q.scope === 'creator' && !q.offset_days;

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
            assert.ok(html.includes('OpenVibe.Media answered but sent no totals for this window. That is not the same as zero'));
            assert.ok(!html.includes('Nothing of yours was counted'), 'no invented zero');
        });

        await check('all counts a real 0: nothing counted, said plainly', async () => {
            const zero = await start(fakeViews({ totals: ZERO }));
            const html = (await zero.get('/views', as(creator))).text;
            assert.ok(html.includes('Nothing of yours was counted in this window yet.'));
            assert.ok(!html.includes('sent no totals'));
            assert.ok(html.includes(UPDATED), 'a confirmed zero still says when it was read');
        });

        await check('views-not-reported::mixed-zero-and-missing: a real 0 beside a missing count is not "nothing counted"', async () => {
            const { watched, ...rest } = ZERO;
            assert.strictEqual(watched, 0);
            const mixed = await start(fakeViews({ totals: rest }));
            const html = (await mixed.get('/views', as(creator))).text;
            assert.ok(!html.includes('Nothing of yours was counted'), 'a count Media did not send is not a confirmed 0');
            assert.strictEqual(tileValue(html, 'Public views'), '0', 'the confirmed 0 is shown as 0');
            assert.strictEqual(tileValue(html, 'Watched'), NR, 'the missing count is shown as Not reported');
            assert.strictEqual(stepValue(html, 'Seen in feeds'), '0');
            assert.strictEqual(stepValue(html, 'Watched'), NR);
        });

        await check('views-not-reported::partial-summary-keeps-breakdowns: no totals, the measured rows still show', async () => {
            const app = await start(noTotalsViews());
            const r = await app.get('/views?days=7', as(creator));
            assert.strictEqual(r.status, 200, 'Media answered; it is not down');
            assert.ok(r.text.includes(UPDATED), 'what came back says when it was read');
            assert.ok(r.text.includes('OpenVibe.Media answered but sent no totals for this window. That is not the same as zero'));
            assert.ok(!r.text.includes('Nothing of yours was counted') && !r.text.includes('did not answer just now'));
            assert.strictEqual(tileValue(r.text, 'Public views'), NR, 'the total is unknown, not 0');
            assert.strictEqual(tileValue(r.text, 'Watched'), NR);
            assert.ok(r.text.includes('<span class="rp-vw-site">openvibe.live</span>'), 'the site row Media measured');
            assert.ok(r.text.includes('<span class="rp-vw-sp"></span>') && !/<span class="rp-vw-sp">0%<\/span>/.test(r.text), 'no total, so no share; never 0 %');
            assert.ok(r.text.includes(`<small>9 new viewers · 8 watched</small>`), 'the top item Media measured');
            assert.ok(r.text.includes('2026-12-16: 30 views, 6 watched'), 'the days Media measured');
            assert.ok(r.text.includes('<th scope="row">Dec 17, 11:00 UTC</th><td>4</td><td>1</td>'), 'the hours Media measured');

            const item = await app.get('/views/i?service=live&kind=clip&id=12&days=7', as(creator));
            assert.strictEqual(item.status, 200, 'one item without totals is not down either');
            assert.strictEqual(tileValue(item.text, 'Public views'), NR);
            assert.ok(item.text.includes('2026-12-16: 30 views, 6 watched'));
        });

        await check('views-not-reported::read-time-precedes-slower-companion: Updated is when the counts came back', async () => {
            let clock = Date.parse('2026-12-17T11:59:00Z');
            const views = heldViews(fakeViews());
            const app = await boot({ sso, viewsData: views, now: () => clock });
            apps.push(app);

            const page = app.get('/views?days=7', as(creator));
            await views.asked(4);
            clock = Date.parse('2026-12-17T12:00:00Z');
            views.held.find((h) => isCounts(h.q)).release();
            await turn();
            clock = Date.parse('2026-12-17T12:02:00Z');
            for (const h of views.held.filter((x) => !isCounts(x.q))) h.release();
            const html = (await page).text;
            assert.ok(html.includes(UPDATED), 'the counts were read at 12:00');
            assert.ok(!html.includes('2026-12-17T12:02:00.000Z'), 'the slower read beside them does not move the read time');

            clock = Date.parse('2026-12-17T11:59:00Z');
            const itemPage = app.get('/views/i?service=live&kind=clip&id=12&days=7', as(creator));
            await views.asked(5);
            clock = Date.parse('2026-12-17T12:00:00Z');
            views.held[4].release();
            await views.asked(7);
            clock = Date.parse('2026-12-17T12:02:00Z');
            for (const h of views.held.slice(5)) h.release();
            const item = await itemPage;
            assert.strictEqual(item.status, 200);
            assert.ok(item.text.includes(UPDATED), 'one item: the counts were read at 12:00');
            assert.ok(!item.text.includes('2026-12-17T12:02:00.000Z'));
        });

        await check('Media down: no read time is claimed', async () => {
            const down = await start(fakeViews({ down: true }));
            const r = await down.get('/views', as(creator));
            assert.strictEqual(r.status, 503);
            assert.ok(!r.text.includes('Updated <time'), 'nothing was read');
            assert.ok(!r.text.includes('rp-vw-fresh'));
        });

        await check('views-not-reported::public-u: a shared count Media did not send reads Not reported; an unshared one stays out', () => {
            const html = publicViewsSection({ from: '2026-12-11', to: '2026-12-17', read_at: now(), totals: PARTIAL }, { username: 'maker', chartNow: now() });
            assert.ok(html.includes(UPDATED), 'the same read time as the creator\'s own pages');
            assert.ok(html.includes(`${NR} means no number came back; 0 means none were counted.`));
            assert.ok(!html.includes('They cover'), 'the window is already in the line above');
            assert.strictEqual(stepValue(html, 'Watched'), NR, 'a shared count Media did not send is named, not dropped');
            assert.strictEqual(tileValue(html, 'Watched'), NR);
            assert.strictEqual(stepValue(html, 'Seen in feeds'), '0', 'a real 0 stays 0');
            for (const label of ['Previews', 'Opens', 'Plays']) assert.strictEqual(stepValue(html, label), null, `${label} was never shared, so it is not shown`);
            const { previews, opens, plays, ...shared } = PARTIAL;
            assert.ok(previews && opens && plays);
            const without = publicViewsSection({ from: '2026-12-11', to: '2026-12-17', read_at: now(), totals: shared }, { username: 'maker', chartNow: now() });
            for (const label of ['Previews', 'Opens', 'Plays']) assert.strictEqual(stepValue(without, label), null, `${label} missing is not "Not reported" either`);
            const down = publicViewsSection(null, { username: 'maker', chartNow: now() });
            assert.ok(!down.includes('rp-vw-fresh') && !down.includes('Updated <time'), 'Media down: no read time');
        });

        await check('views-not-reported::public-u-page: /u/<name> says when the shared numbers were read', async () => {
            const app = await boot({ db: true, sso, viewsData: fakeViews(), fetchImpl: namesFetch(), now });
            apps.push(app);
            const on = await app.get('/views/show-real', form(publicMaker, 'days=30&show_real=false&show_real=true'));
            assert.strictEqual(on.status, 303, 'the creator turned the sharing on');
            const r = await app.get('/u/maker');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.ok(r.text.includes('id="rp-u-views"'));
            assert.ok(r.text.includes(UPDATED), 'the read time is when Media answered');
            assert.strictEqual(stepValue(r.text, 'Watched'), NR);
            assert.strictEqual(stepValue(r.text, 'Previews'), null, 'still only the shared counts');
        });
    } finally {
        for (const app of apps) await app.close();
    }
    done();
})();
