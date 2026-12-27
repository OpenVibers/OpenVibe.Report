'use strict';

const assert = require('assert');
const { createViewsClient } = require('../server/data/views');
const { jsonResponse } = require('./helpers/boot');

const WINDOW = { days: 30, from: '2026-11-28', to: '2026-12-27' };

// A Media stub: the public answer counts WINDOW; `realWindow` is what the real (service) answer says it counted.
function stubMedia(realWindow = WINDOW) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        const u = new URL(String(url));
        const real = u.searchParams.get('real') === '1';
        const scope = u.searchParams.get('scope');
        calls.push({ scope, real, authorized: new Headers(init.headers).has('authorization') });
        if (scope === 'item') return jsonResponse({ scope, id: null, ...WINDOW, rows: [{ id: 'media:vod:1', views: 50, peak_concurrent: null }], totals: { views: 50 } });
        if (real) return jsonResponse({ scope: 'site', id: null, ...realWindow, real: true, rows: [
            { id: 'live', site: 'live', views: 100, engaged: 25, previews: 50, people: 30, creator: 'private' },
            { id: 'video', site: 'video', views: 200, engaged: 1, previews: 0, people: 1 },
        ], totals: { views: 300 } });
        return jsonResponse({ scope, id: null, ...WINDOW, real: false, rows: [
            { id: 'video', site: 'video', views: 200, peak_concurrent: null },
            { id: 'live', site: 'live', views: 10, peak_concurrent: 3 },
        ], totals: { views: 210 } });
    };
    return { calls, client: createViewsClient({ config: { mediaUrl: 'http://media.test' }, fetchImpl, tokenProvider: async () => 'service-test-token' }) };
}
const siteCounts = (top) => top.sites.rows.map((r) => [r.site, r.views, r.engaged, r.previews, r.peak_concurrent]);

(async () => {
    const { calls, client } = stubMedia();
    const top = await client.top(30);
    assert.deepStrictEqual(calls.map((c) => [c.scope, c.real, c.authorized]), [
        ['item', false, false], ['site', false, false], ['site', true, true],
    ]);
    assert.deepStrictEqual(top.items.rows[0], { id: 'media:vod:1', views: 50, peak_concurrent: null });
    assert.deepStrictEqual(siteCounts(top), [['video', 200, null, 0, null], ['live', 10, 25, 50, 3]]);
    assert.ok(!('people' in top.sites.rows[1]) && !('creator' in top.sites.rows[1]), 'real identity and viewer fields stay out of the public answer');

    // The real answer counted another window (the public copy is cached, the real one is not): never grafted.
    const shifted = await stubMedia({ days: 30, from: '2026-11-29', to: '2026-12-28' }).client.top(30);
    assert.deepStrictEqual(siteCounts(shifted), [['video', 200, null, null, null], ['live', 10, null, null, 3]], 'another window leaves engagement unknown');
    const otherDays = await stubMedia({ days: 7, from: '2026-12-21', to: '2026-12-27' }).client.top(30);
    assert.deepStrictEqual(siteCounts(otherDays), [['video', 200, null, null, null], ['live', 10, null, null, 3]], 'another length leaves engagement unknown');
    const unsaid = await stubMedia({ days: 30 }).client.top(30);
    assert.deepStrictEqual(siteCounts(unsaid), [['video', 200, null, null, null], ['live', 10, null, null, 3]], 'an answer without its from/to days is not joined');

    // The real answer is about another scope (an item, say): never joined to sites by a matching id.
    const mixed = createViewsClient({
        config: { mediaUrl: 'http://media.test' }, tokenProvider: async () => 'service-test-token',
        fetchImpl: async (url) => {
            const u = new URL(String(url));
            if (u.searchParams.get('real') === '1') return jsonResponse({ scope: 'item', id: null, ...WINDOW, real: true, rows: [{ id: 'live', site: 'live', views: 10, engaged: 25, previews: 50 }] });
            if (u.searchParams.get('scope') === 'item') return jsonResponse({ scope: 'item', id: null, ...WINDOW, rows: [] });
            return jsonResponse({ scope: 'site', id: null, ...WINDOW, real: false, rows: [{ id: 'live', site: 'live', views: 10, peak_concurrent: 3 }] });
        },
    });
    assert.deepStrictEqual(siteCounts(await mixed.top(30)), [['live', 10, null, null, 3]], 'an item-scope answer is not a site answer');
    console.log('site aggregates publish only eligible counts of the same window: ok');
})().catch((error) => { console.error(error); process.exit(1); });
