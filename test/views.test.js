'use strict';
// Views in Report: the room quotes OpenVibe.Media's one view store (GET /api/v1/views/aggregate), never derives a
// number. Per item, per creator and per site, with the Feed-preview share and a live stream's peak concurrent.
const assert = require('assert');
const http = require('http');
const express = require('express');
const { createViewsClient } = require('../server/data/views');
const views = require('../server/views');

(async () => {
    const calls = [];
    const source = {
        scope: 'item', days: 7, from: '2026-11-06', to: '2026-11-12',
        rows: [{ id: 'media:vod:42', service: 'media', kind: 'vod', item_id: '42', site: 'network', creator: 'nadia', views: 120, engaged: 40, previews: 60, preview_share: 0.5, peak_concurrent: null }],
        totals: { views: 120, engaged: 40, previews: 60, preview_share: 0.5, peak_concurrent: null },
    };
    const fetchImpl = async (url) => {
        calls.push(String(url));
        if (String(url).includes('offline.test')) return { ok: false };
        return { ok: true, json: async () => source };
    };
    const client = createViewsClient({ config: { mediaUrl: 'http://media.test' }, fetchImpl });
    const out = await client.item({ service: 'media', kind: 'vod', id: '42', days: 7 });
    assert.strictEqual(out.rows[0].views, 120);
    assert.ok(calls[0].startsWith('http://media.test/api/v1/views/aggregate?'));
    assert.ok(calls[0].includes('scope=item') && calls[0].includes('days=7'));
    await client.item({ service: 'media', kind: 'vod', id: '42', days: 7 });
    assert.strictEqual(calls.length, 1, 'a second read is cached');
    const top = await client.top(7);
    assert.strictEqual(top.items.rows.length, 1);
    assert.strictEqual(top.sites.rows.length, 1);
    assert.deepStrictEqual(Object.keys(top).sort(), ['days', 'items', 'sites']);
    assert.deepStrictEqual(calls.slice(1).map((url) => new URL(url).searchParams.get('scope')).sort(), ['item', 'site']);
    const down = createViewsClient({ config: { mediaUrl: 'http://offline.test' }, fetchImpl });
    assert.strictEqual(await down.creator('nadia', 7), null, 'a source that does not answer is null, not a zero');

    // The room's tables show public dimensions and the preview share, even if a stale caller passes creator rows.
    const html = views.stats({
        stats: { totals: { pageviews: 10 }, window_days: 7, sites: [] },
        days: 7,
        views: {
            items: source,
            creators: { rows: [{ id: 'nadia', creator: 'nadia', views: 120, engaged: 40, previews: 60, preview_share: 0.5, peak_concurrent: null }] },
            sites: { rows: [{ id: 'network', site: 'network', views: 120, engaged: 40, previews: 60, preview_share: 0.5, peak_concurrent: 3 }] },
        },
    });
    assert.ok(html.includes('Views and engaged viewers'), 'the room has a views section');
    assert.ok(html.includes('Top items') && html.includes('Site engagement is in the site table below.'));
    const siteRow = JSON.parse(/<script id="rp-site-data" type="application\/json">([^<]+)<\/script>/.exec(html)[1]);
    assert.deepStrictEqual(siteRow.map((r) => [r.id, r.mediaViews, r.engaged, r.previewShare, r.peak]), [['network', 120, 40, 50, 3]],
        'media-site-measures-survive: Media\'s site row is kept with every measure when Network lists no sites');
    assert.ok(html.includes('<td>120</td><td>40</td><td>50%</td><td>3</td>'), 'and the table shows them');
    assert.ok(!html.includes('Top creators') && !html.includes('rp-v-creator'));
    const legacyOnly = views.stats({
        stats: { totals: { pageviews: 10 }, window_days: 7, sites: [] },
        days: 7,
        views: { creators: source },
    });
    assert.ok(!legacyOnly.includes('id="rp-views-h"'), 'creator rows alone do not leave an empty summary heading');
    assert.ok(html.includes('From previews') && html.includes('60'), 'the Feed preview count is the number Media gave');
    assert.ok(html.includes('Peak live'));

    // Chat (12-16): the window split and the days, counts only; no answer, no section (never a zero).
    const chatHtml = views.stats({
        stats: { totals: { pageviews: 10 }, window_days: 7, sites: [] },
        days: 7,
        chatViews: {
            totals: { opens: 40 },
            people: { total: 9, new: 4, returning: 5, chat: { chatters: 3, lurkers: 6 } },
            daily: [{ day: '2026-12-16', opens: 10, people: 2, chats: 1 }, { day: '2026-12-15', opens: 30, people: 7, chats: 2 }],
        },
    });
    assert.ok(chatHtml.includes('id="rp-chat-h"') && chatHtml.includes('Lurkers'), 'the Chat section with the split');
    assert.ok(chatHtml.includes('class="rp-tile-l">Lurkers</span><b class="rp-tile-v">6</b>') && chatHtml.includes('datetime="2026-12-16">Wed, Dec 16</time>'), 'window lurkers and the daily rows');
    assert.ok(!html.includes('id="rp-chat-h"'), 'no Chat answer: no section, never a zero');

    // Email (plan §AB.38): Network's open numbers' email part, by kind in words and by day; nothing when nothing was sent.
    const mailHtml = views.stats({ stats: { totals: {}, window_days: 7, sites: [], email: { sent: 286, failed: 2,
        by_kind: [{ kind: 'Operator alert', sent: 284, failed: 0 }, { kind: 'Email check <b>x</b>', sent: 2, failed: 2 }],
        daily: [{ day: '2026-11-13', sent: 40, failed: 0 }, { day: '2026-11-14', sent: 246, failed: 2 }] } }, days: 7 });
    assert.ok(mailHtml.includes('id="email"') && mailHtml.includes('>Email</h2>'), 'an Email section, linkable as #email');
    assert.ok(mailHtml.includes('class="rp-tile-l">Sent</span><b class="rp-tile-v">286</b>') && mailHtml.includes('class="rp-tile-l">Failed</span><b class="rp-tile-v">2</b>') && mailHtml.includes('class="rp-tile-l">Sent OK</span><b class="rp-tile-v">99.3%</b>'));
    assert.ok(mailHtml.includes('Operator alert') && mailHtml.includes('Email check &lt;b&gt;x&lt;/b&gt;'), 'kinds in words, as text');
    assert.ok(mailHtml.includes('Emails sent a day'), 'a bar a day');
    assert.ok(!views.stats({ stats: { totals: {}, window_days: 7, sites: [], email: { sent: 0, failed: 0, by_kind: [], daily: [] } }, days: 7 }).includes('id="email"'), 'nothing sent: no section');
    assert.ok(!views.stats({ stats: { totals: {}, window_days: 7, sites: [] }, days: 7 }).includes('id="email"'), 'no email part: no section');

    const channel = views.channel({ username: 'nadia', recaps: { recaps: [] }, views: { scope: 'creator', id: 'nadia', rows: source.rows } });
    assert.ok(channel.includes('Views and engaged viewers'), 'a creator page shows their numbers');

    // The API answers from the same source.
    const fake = { item: async () => source, creator: async () => source, site: async () => source, top: async () => ({ days: 30, items: source, sites: source }) };
    const app = express();
    app.use('/api/v1', require('../server/http/api').createApi({ viewsData: fake, network: null, live: null, config: {} }));
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let r = await fetch(`${base}/views?scope=item&service=media&kind=vod&id=42&days=7`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).rows[0].views, 120);
    r = await fetch(`${base}/views?scope=creator&id=nadia&days=30`);
    assert.strictEqual(r.status, 200);
    r = await fetch(`${base}/views/top?days=30`);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(Object.keys(await r.json()).sort(), ['days', 'items', 'sites']);
    r = await fetch(`${base}/views?scope=item&id=42`);
    assert.strictEqual(r.status, 404);
    server.close();
    console.log('report views: ok');
})().catch((error) => { console.error(error); process.exit(1); });
