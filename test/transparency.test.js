'use strict';
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ now: () => Date.parse('2026-12-22T16:00:00.000Z') });
    try {
        await check('GET /transparency renders Network report counts with the read time and "a few" for hidden counts', async () => {
            const r = await t.get('/transparency');
            assert.strictEqual(r.status, 200, r.text.slice(0, 300));
            assert.match(r.headers.get('content-type') || '', /^text\/html/);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
            assert.match(r.text, /<title>Transparency/);
            assert.ok(r.text.includes('https://openvibe.report/transparency'));
            assert.ok(r.text.includes('October 2026'));
            assert.ok(r.text.includes('September 2026'));
            assert.match(r.text, /Reports received:<\/strong> <span>12<\/span>/);
            assert.match(r.text, /harassment<\/span> <span>7<\/span>/);
            assert.match(r.text, /spam<\/span> <span>a few<\/span>/, 'a hidden reason is shown as a few');
            assert.match(r.text, /Reports received:<\/strong> <span>a few<\/span>/, 'a hidden total is shown as a few');
            assert.ok(!/Reports received:<\/strong> <span>0<\/span>/.test(r.text), 'a hidden count is never shown as 0');
            assert.match(r.text, /<time datetime="2026-12-22T16:00:00.000Z">Read Dec 22, 16:00 UTC<\/time>/);
        });

        await check('GET /transparency.md has the same counts and read time as a Markdown twin', async () => {
            const r = await t.get('/transparency.md');
            assert.strictEqual(r.status, 200, r.text.slice(0, 300));
            assert.ok(r.text.includes('Transparency'));
            assert.ok(r.text.includes('a few'));
            assert.ok(r.text.includes('Read Dec 22, 16:00 UTC'));
        });
    } finally {
        await t.close();
    }

    await check('a Network that does not answer makes /transparency a 404', async () => {
        const down = await boot({ data: { transparency: null } });
        try {
            assert.strictEqual((await down.get('/transparency')).status, 404);
        } finally {
            await down.close();
        }
    });
    done();
})();
