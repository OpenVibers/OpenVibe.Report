'use strict';
// Public stats HTML, its Markdown twin and the summary API all quote only the
// public item and site lists. A missing service token must not trigger a
// request for a restricted creator list (including the optional Chat rows).
const assert = require('assert');
const { boot, check, done, jsonResponse } = require('./helpers/boot');
const { createViewsClient } = require('../server/data/views');

(async () => {
    const asked = [];
    const media = async (url, init = {}) => {
        const u = new URL(String(url));
        assert.strictEqual(u.origin, 'http://media.test');
        assert.strictEqual(u.pathname, '/api/v1/views/aggregate');
        const scope = u.searchParams.get('scope');
        const id = u.searchParams.get('id');
        const days = Number(u.searchParams.get('days'));
        const authenticated = new Headers(init.headers).has('Authorization');
        asked.push({ scope, id, days, authenticated });
        if (scope === 'creator' && !id && !authenticated) {
            return jsonResponse({ code: 'views.creators' }, 403);
        }
        const row = scope === 'item'
            ? { id: 'media:vod:42', service: 'media', kind: 'vod', item_id: '42', views: 120, engaged: 40, previews: 60, preview_share: 0.5 }
            : scope === 'creator'
                ? { id, creator: id, views: 120, engaged: 40, previews: 60, preview_share: 0.5 }
                : { id: 'network', site: 'network', views: 120, engaged: 40, previews: 60, preview_share: 0.5 };
        return jsonResponse({ scope, days, rows: [row], totals: { views: 120, engaged: 40 } });
    };
    const viewsData = createViewsClient({
        config: { mediaUrl: 'http://media.test' },
        fetchImpl: media, tokenProvider: async () => null, log: { warn() {} },
    });
    const t = await boot({ viewsData });
    try {
        for (const [path, days, kind] of [
            ['/stats?days=7', 7, 'html'],
            ['/stats.md?days=30', 30, 'markdown'],
            ['/api/v1/views/top?days=90', 90, 'json'],
        ]) {
            await check(path + ' reads items and sites, never a refused creator list', async () => {
                const before = asked.length;
                const r = await t.get(path);
                const calls = asked.slice(before);
                assert.strictEqual(r.status, 200, r.text);
                assert.ok(!calls.some((q) => q.scope === 'creator' && !q.id && !q.authenticated), 'no unauthenticated creator-list request');
                assert.deepStrictEqual(calls.map((q) => q.scope).sort(), ['item', 'site'], 'both public dimensions were read');
                assert.ok(calls.every((q) => q.days === days && !q.authenticated), 'correct public time range');
                if (kind === 'json') {
                    const body = r.json();
                    assert.deepStrictEqual(Object.keys(body).sort(), ['days', 'items', 'sites']);
                    assert.strictEqual(body.items.rows[0].views, 120);
                    assert.strictEqual(body.sites.rows[0].views, 120);
                } else {
                    assert.match(r.text, /Top items/);
                    assert.match(r.text, /Site engagement is in the site table below/);
                    assert.match(r.text, kind === 'html' ? /OpenVibe\.Network<\/span><\/td>(<td>[^<]*<\/td>)*<td>120<\/td><td>50%<\/td>/ : /OpenVibe\.Network \|[^\n]*\| 120 \| 50% \|/, 'the Media-only site row itself is on the page, with its measures');
                    assert.doesNotMatch(r.text, /Top creators|rp-v-creator/);
                }
            });
        }
        await check('a named public channel keeps its own counts', async () => {
            const before = asked.length;
            const r = await t.get('/c/goosely');
            assert.strictEqual(r.status, 200, r.text);
            assert.deepStrictEqual(asked.slice(before), [{ scope: 'creator', id: 'goosely', days: 30, authenticated: false }]);
            assert.match(r.text, /Views and engaged viewers/);
            assert.match(r.text, /Creator views/);
            assert.doesNotMatch(r.text, /Top creators/);
        });
    } finally { await t.close(); }
    done();
})().catch((error) => { console.error(error); process.exit(1); });
