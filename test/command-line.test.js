'use strict';
// Task AO: the public llms.txt has a Command line section with working curl | jq recipes.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    try {
        await check('llms.txt carries Command line recipes and every referenced endpoint answers', async () => {
            const r = await t.get('/llms.txt');
            assert.strictEqual(r.status, 200, r.text);
            assert.ok(r.text.includes('## Command line'), 'Command line section');
            for (const recipe of [
                "curl -fsS 'https://openvibe.report/api/v1/stats?days=7' | jq '{pageviews: .totals.pageviews, sites: .totals.sites_open}'",
                "curl -fsS 'https://openvibe.report/api/v1/rundown' | jq '.on_air | length'",
                "curl -fsS 'https://openvibe.report/api/v1/design-health' | jq '.sites | length'",
                "curl -fsS -H 'Accept: text/markdown' 'https://openvibe.report/state' | head -20",
            ]) assert.ok(r.text.includes(recipe), `missing recipe: ${recipe}`);
            for (const path of ['/api/v1/stats?days=7', '/api/v1/rundown', '/api/v1/design-health']) {
                assert.strictEqual((await t.get(path)).status, 200, path);
            }
            const twin = await t.get('/state', { headers: { accept: 'text/markdown' } });
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-type') || '', /^text\/markdown/);
            const full = await t.get('/llms-full.txt');
            assert.strictEqual(full.status, 200);
            assert.ok(full.text.includes('## Command line') && full.text.includes('### curl and jq recipes'), 'llms-full carries the command line section');
            assert.ok(full.text.includes("curl -fsS 'https://openvibe.report/api/v1/stats?days=7'"));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
