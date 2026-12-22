'use strict';
// A creator's own views as a CSV (plan card 56, "authorized private CSV"): /views.csv behind REPORT_VIEWS_CSV, off by
// default. The rules under test: off is a plain 404 with no link and nothing read; signed out reads nothing; signed in
// reads only the person's own subject, as real numbers, and answers private, no-store, with no viewer, item or site id;
// a count Media did not send is an empty cell, never a zero; HEAD carries the same private headers; Media down is a 503.
//   node test/views-csv.test.js
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const { meCsv, itemCsv } = require('../server/views-docs');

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
const as = (tok, extra = {}) => ({ headers: { cookie: `ov_token=${tok}` }, ...extra });
const stranger = token({ sub: '8', subject_id: 'usr_01JOTHER0000000000000000000', username: 'other' });
const admin = token({ sub: '9', subject_id: 'usr_01JADMIN0000000000000000000', username: 'admin', role: 'admin' });

const TOTALS = { views: 500, bot_views: 25, impressions: 1000, watched: 100, people: 80, watch_seconds: 7260 };
const DAILY = [
    { day: '2026-12-15', views: 150, bot_views: 6, impressions: 400, previews: 9, opens: 3, plays: 80, watched: 30, people: 24, engaged: 12, completed: 4, watch_seconds: 2100, peak_concurrent: null },
    // Media sent no real side for this day and a bad count: both stay empty, never 0.
    { day: '2026-12-16', views: 250, watched: '7', peak_concurrent: 5 },
    { day: '=HYPERLINK("x")', views: 1 },
];

function fakeViews({ down = false } = {}) {
    const asked = [];
    return {
        asked,
        async aggregate(q, opts) {
            asked.push({ ...q, real: !!(opts && opts.real) });
            if (down) return null;
            const window = { from: '2026-12-10', to: '2026-12-16', real: true };
            if (q.offset_days) return { ...window, rows: [], totals: TOTALS };
            if (q.scope === 'creator') return { ...window, rows: [{ id: q.id }], totals: TOTALS, daily: DAILY, bots: [{ agent: 'GPTBot', views: 4 }] };
            if (q.scope === 'site') return { ...window, rows: [{ id: 'live', site: 'openvibe.live', views: 300 }], totals: TOTALS };
            return { ...window, rows: [{ id: 'live:clip:secret-item', service: 'live', kind: 'clip', item_id: 'secret-item', creator: CREATOR, views: 300 }], totals: TOTALS, daily: DAILY, bots: [{ agent: 'GPTBot', views: 4 }] };
        },
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}), retention: async () => null,
    };
}

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const now = () => Date.parse('2026-12-17T12:00:00Z');
    const offViews = fakeViews();
    const onViews = fakeViews();
    const off = await boot({ sso, viewsData: offViews, now });
    const on = await boot({ sso, viewsData: onViews, now, env: { REPORT_VIEWS_CSV: '1' } });
    const down = await boot({ sso, viewsData: fakeViews({ down: true }), now, env: { REPORT_VIEWS_CSV: '1' } });
    try {
        await check('off by default: a 404, no link on /views, and the download reads nothing', async () => {
            const before = offViews.asked.length;
            const r = await off.get('/views.csv?days=7', as(creator));
            assert.strictEqual(r.status, 404);
            assert.ok(!String(r.headers.get('content-type')).includes('text/csv'));
            assert.strictEqual(offViews.asked.length, before, 'nothing is read while it is off');
            const page = await off.get('/views?days=7', as(creator));
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('/views.csv'), 'no download link while it is off');
        });

        await check('signed out: 401, private, nothing read', async () => {
            const before = onViews.asked.length;
            const r = await on.get('/views.csv');
            assert.strictEqual(r.status, 401);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.strictEqual(onViews.asked.length, before);
        });

        await check('signed in: their own days as CSV, private and never cached, no ids', async () => {
            const r = await on.get('/views.csv?days=7', as(creator));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.headers.get('content-type'), /^text\/csv; charset=utf-8/);
            assert.strictEqual(r.headers.get('content-disposition'), 'attachment; filename="openvibe-views-7d-to-2026-12-16.csv"');
            const reads = onViews.asked.filter((q) => q.scope === 'creator' || q.creator);
            assert.ok(reads.length && reads.every((q) => q.real && (q.id === CREATOR || q.creator === CREATOR) && q.days === 7), 'only their own subject, as real numbers');
            assert.ok(!onViews.asked.some((q) => q.now), 'the live count is not part of a download');
            assert.strictEqual(r.text, [
                'day,public_views,crawler_views,seen_in_feeds,previews,opens,plays,watched,new_viewers_by_item,engaged,finished,watch_seconds,peak_concurrent',
                '2026-12-15,150,6,400,9,3,80,30,24,12,4,2100,',
                '2026-12-16,250,,,,,,,,,,,5',
                '',
            ].join('\r\n'));
            for (const leak of [CREATOR, 'secret-item', 'GPTBot', 'openvibe.live', 'HYPERLINK']) assert.ok(!r.text.includes(leak), `no ${leak} in the file`);
        });

        await check('HEAD carries the same private headers', async () => {
            const r = await on.get('/views.csv?days=30', as(creator, { method: 'HEAD' }));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.headers.get('content-disposition'), /^attachment; filename="openvibe-views-30d/);
        });

        await check('on: /views offers the download for the range shown', async () => {
            const page = await on.get('/views?days=90', as(creator));
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('<a class="rp-btn is-quiet" href="/views.csv?days=90" download>Download CSV</a>'));
        });

        await check('Media down: a plain 503, private, and no link on the page', async () => {
            const r = await down.get('/views.csv', as(creator));
            assert.strictEqual(r.status, 503);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            const page = await down.get('/views', as(creator));
            assert.ok(!page.text.includes('/views.csv'));
        });

        await check('per-item CSV off: 404, no link on /views/i, and nothing read', async () => {
            const before = offViews.asked.length;
            const r = await off.get('/views/i.csv?service=live&kind=clip&id=secret-item&days=7', as(creator));
            assert.strictEqual(r.status, 404);
            assert.ok(!String(r.headers.get('content-type')).includes('text/csv'));
            assert.strictEqual(offViews.asked.length, before);
            const page = await off.get('/views/i?service=live&kind=clip&id=secret-item&days=7', as(creator));
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('/views/i.csv'), 'no per-item download link while it is off');
        });

        await check('per-item CSV signed out: 401, private, nothing read', async () => {
            const before = onViews.asked.length;
            const r = await on.get('/views/i.csv?service=live&kind=clip&id=secret-item&days=7');
            assert.strictEqual(r.status, 401);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.strictEqual(onViews.asked.length, before);
        });

        await check('per-item CSV creator: private CSV, no ids', async () => {
            const before = onViews.asked.length;
            const r = await on.get('/views/i.csv?service=live&kind=clip&id=secret-item&days=7', as(creator));
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.headers.get('content-type'), /^text\/csv; charset=utf-8/);
            assert.strictEqual(r.headers.get('content-disposition'), 'attachment; filename="openvibe-views-item-7d-to-2026-12-16.csv"');
            const itemReads = onViews.asked.slice(before).filter((q) => q.scope === 'item');
            assert.ok(itemReads.length && itemReads.every((q) => q.real && q.service === 'live' && q.kind === 'clip' && q.id === 'secret-item' && q.days === 7));
            assert.strictEqual(r.text, [
                'day,public_views,crawler_views,seen_in_feeds,previews,opens,plays,watched,new_viewers_by_item,engaged,finished,watch_seconds,peak_concurrent',
                '2026-12-15,150,6,400,9,3,80,30,24,12,4,2100,',
                '2026-12-16,250,,,,,,,,,,,5',
                '',
            ].join('\r\n'));
            for (const leak of [CREATOR, 'secret-item', 'GPTBot', 'openvibe.live', 'HYPERLINK']) assert.ok(!r.text.includes(leak), `no ${leak} in the file`);
            const page = await on.get('/views/i?service=live&kind=clip&id=secret-item&days=7', as(creator));
            assert.ok(page.text.includes('href="/views/i.csv?service=live&amp;kind=clip&amp;id=secret-item&amp;days=7"'), 'item page offers the download');
        });

        await check('per-item CSV admin gets it, a stranger gets 404', async () => {
            const ok = await on.get('/views/i.csv?service=live&kind=clip&id=secret-item&days=7', as(admin));
            assert.strictEqual(ok.status, 200);
            assert.match(ok.headers.get('content-type'), /^text\/csv/);
            const no = await on.get('/views/i.csv?service=live&kind=clip&id=secret-item&days=7', as(stranger));
            assert.strictEqual(no.status, 404);
            assert.ok(!String(no.headers.get('content-type')).includes('text/csv'));
            assert.ok(!no.text.includes('secret-item'));
        });

        await check('per-item CSV HEAD and Media down', async () => {
            const h = await on.get('/views/i.csv?service=live&kind=clip&id=secret-item&days=30', as(creator, { method: 'HEAD' }));
            assert.strictEqual(h.status, 200);
            assert.strictEqual(h.headers.get('cache-control'), 'private, no-store');
            assert.match(h.headers.get('content-disposition'), /^attachment; filename="openvibe-views-item-30d/);
            const d = await down.get('/views/i.csv?service=live&kind=clip&id=secret-item&days=7', as(creator));
            assert.strictEqual(d.status, 503);
            assert.strictEqual(d.headers.get('cache-control'), 'private, no-store');
            const page = await down.get('/views/i?service=live&kind=clip&id=secret-item&days=7', as(creator));
            assert.ok(!page.text.includes('/views/i.csv'));
        });

        await check('itemCsv: no days is the header alone', async () => {
            assert.strictEqual(itemCsv(null).split('\r\n')[1], '');
            assert.strictEqual(itemCsv({ by_day: [] }).split('\r\n').length, 2);
        });

        await check('meCsv: no days is the header alone', async () => {
            assert.strictEqual(meCsv(null).split('\r\n')[1], '');
            assert.strictEqual(meCsv({ by_day: [] }).split('\r\n').length, 2);
        });
    } finally {
        await off.close(); await on.close(); await down.close();
        done();
    }
})();
