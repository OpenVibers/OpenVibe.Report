'use strict';

const assert = require('assert');
const { createViewsClient } = require('../server/data/views');
const { jsonResponse } = require('./helpers/boot');

(async () => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        const u = new URL(String(url));
        const real = u.searchParams.get('real') === '1';
        const scope = u.searchParams.get('scope');
        calls.push({ scope, real, authorized: new Headers(init.headers).has('authorization') });
        if (scope === 'item') return jsonResponse({ scope, rows: [{ id: 'media:vod:1', views: 50, peak_concurrent: null }], totals: { views: 50 } });
        if (real) return jsonResponse({ scope, real: true, rows: [
            { id: 'live', site: 'live', views: 100, engaged: 40, previews: 12, people: 30, creator: 'private' },
            { id: 'video', site: 'video', views: 200, engaged: 1, previews: 0, people: 1 },
        ], totals: { views: 300 } });
        return jsonResponse({ scope, real: false, rows: [
            { id: 'video', site: 'video', views: 200, peak_concurrent: null },
            { id: 'live', site: 'live', views: 100, peak_concurrent: 3 },
        ], totals: { views: 300 } });
    };
    const client = createViewsClient({ config: { mediaUrl: 'http://media.test' }, fetchImpl, tokenProvider: async () => 'service-test-token' });
    const top = await client.top(30);
    assert.deepStrictEqual(calls.map((c) => [c.scope, c.real, c.authorized]), [
        ['item', false, false], ['site', false, false], ['site', true, true],
    ]);
    assert.deepStrictEqual(top.items.rows[0], { id: 'media:vod:1', views: 50, peak_concurrent: null });
    assert.deepStrictEqual(top.sites.rows.map((r) => [r.site, r.views, r.engaged, r.previews, r.peak_concurrent]), [
        ['video', 200, null, 0, null], ['live', 100, 40, 12, 3],
    ]);
    assert.ok(!('people' in top.sites.rows[1]) && !('creator' in top.sites.rows[1]), 'real identity and viewer fields stay out of the public answer');
    console.log('site aggregates publish only eligible counts: ok');
})().catch((error) => { console.error(error); process.exit(1); });
