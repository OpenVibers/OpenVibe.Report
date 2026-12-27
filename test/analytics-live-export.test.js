'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createNowWindow } = require('../server/traffic/now');
const { csv } = require('../server/analytics/export');
const { boot } = require('./helpers/boot');

(async () => {
    let now = Date.parse('2026-12-27T12:00:00Z');
    const recent = createNowWindow({ now: () => now });
    recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'search' });
    assert.deepEqual(recent.activity().pages, [], 'small page groups stay private');
    for (let i = 0; i < 3; i += 1) recent.add({ t: now, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    assert.deepEqual(recent.activity().pages, [{ host: 'openvibe.video', path: '/watch/*', requests: 5 }]);
    assert.equal(recent.activity().people_here_now, null, 'request counts never claim current presence');
    now += 11 * 60 * 1000;
    assert.deepEqual(recent.activity().pages, [], 'expired requests leave the moving window');

    // partial-minute-expiry: one request at 12:00:01 and four at 12:00:46, read at 12:10:30. The 12:00:01 request has
    // left the ten-minute window, so only four remain inside it and the group must stay hidden.
    let clock = Date.parse('2026-12-27T12:00:01Z');
    const partial = createNowWindow({ now: () => clock });
    partial.add({ t: clock, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    clock = Date.parse('2026-12-27T12:00:46Z');
    for (let i = 0; i < 4; i += 1) partial.add({ t: clock, host: 'openvibe.video', path: '/watch/*', kind: 'page', who: 'person' });
    assert.deepEqual(partial.activity().pages, [{ host: 'openvibe.video', path: '/watch/*', requests: 5 }]);
    clock = Date.parse('2026-12-27T12:10:30Z');
    assert.equal(partial.activity().pages.length, 0, 'an expired request in a part-expired minute never lifts a group to five');

    // bot-refresh: the page shows bots A 7; the next answer has bots B 9 and a new page/time. Every list follows it.
    const element = (id) => ({ id, textContent: '', children: [],
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = nodes; } });
    const text = (node) => (node.children.length ? node.children.map(text).join(' ') : node.textContent);
    const els = { 'rp-live-pages': element('rp-live-pages'), 'rp-live-read': element('rp-live-read'), 'rp-live-bots': element('rp-live-bots') };
    els['rp-live-bots'].children = [{ ...element(), textContent: 'a.example · search 7', children: [] }];
    let tick = null;
    const answer = { read_at: '2026-12-27T12:01:00.000Z',
        pages: [{ host: 'openvibe.video', path: '/new', requests: 6 }], bots: [{ host: 'b.example', who: 'ai_crawler', requests: 9 }] };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/stats-live.js'), 'utf8'), {
        document: { hidden: false, getElementById: (id) => els[id] || null, createElement: () => element(), addEventListener() {} },
        fetch: async () => ({ ok: true, json: async () => answer }), AbortController,
        setInterval: (fn) => { tick = fn; }, Number,
    });
    await tick();
    assert.equal(els['rp-live-read'].textContent, '2026-12-27T12:01:00.000Z');
    assert.deepEqual(els['rp-live-pages'].children.map(text), ['openvibe.video/new 6']);
    assert.deepEqual(els['rp-live-bots'].children.map(text), ['b.example · ai_crawler 9'], 'the bot list shows the latest answer');
    assert.equal(csv([{ path: '/a,"b', requests: null }], ['path', 'requests']), 'path,requests\n"/a,""b",\n');

    const today = Date.parse('2026-12-27T12:00:00Z');
    const daily = Array.from({ length: 30 }, (_, i) => ({ day: new Date(today - (29 - i) * 86400000).toISOString().slice(0, 10), n: 100 }));
    const stats = { window_days: 30, generated_at: new Date(today).toISOString(),
        totals: { pageviews: 3000, pageviews_prev: 2600 }, pageviews_daily: daily,
        accounts: { new: 80, prev: 60, daily: daily.map((p) => ({ day: p.day, n: 3 })) },
        sites: [{ id: 'media-hub', name: 'OpenVibe.Video', host: 'openvibe.video', pageviews: 3000,
            pageviews_prev: 2600, change_pct: 8, unique_visitors: 1500, visitors_prev: 1300,
            daily, visitors_daily: daily.map((p) => ({ day: p.day, n: 50 })) }] };
    const app = await boot({ now: () => today, data: { stats } });
    try {
        const overview = await app.get('/api/v1/analytics/overview?period=month');
        assert.equal(overview.status, 200);
        assert.equal(overview.json().metrics.visitor_days, 1500);
        assert.deepEqual(overview.json().tables.media_items, [], 'the visible item table has an export even when Media has no rows');
        assert.equal(overview.json().tables.page_views.find((p) => p.day === '2026-12-26').n, null,
            'the API chart retains the same Dec 26 gap as the page');
        const site = await app.get('/api/v1/analytics/sites/media-hub?period=month');
        assert.equal(site.status, 200);
        assert.equal(site.json().site.name, 'OpenVibe.Video');
        const rows = await app.get('/api/v1/analytics/overview?period=month&table=sites&format=csv');
        assert.equal(rows.status, 200);
        assert.match(rows.text, /^id,name,visitor_days,page_views,change_pct,engaged,visitor_days_partial,page_views_partial\n/);
        assert.match(rows.text, /"OpenVibe.Video","1500","3000"/);
        assert.equal((await app.get('/api/v1/analytics/overview?table=absent&format=csv')).status, 400);
        assert.equal((await app.get('/api/v1/analytics/sites/absent')).status, 404);
        const live = await app.get('/stats/live');
        assert.equal(live.status, 200);
        assert.match(live.text, /A request is not a person/);
        assert.match(live.text, /<ol id="rp-live-bots"/, 'the bot list is a refresh target');
        assert.equal((await app.get('/api/v1/analytics/live?format=csv')).status, 200);
        const bots = await app.get('/api/v1/analytics/live?table=bots&format=csv');
        assert.equal(bots.status, 200);
        assert.match(bots.text, /^host,who,requests\n/);
        assert.equal((await app.get('/api/v1/analytics/live?table=unknown')).status, 400);
    } finally { await app.close(); }
    console.log('analytics-live-export: bounded aggregate activity and matching JSON/CSV');
})().catch((err) => { console.error(err); process.exitCode = 1; });
