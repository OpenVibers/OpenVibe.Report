'use strict';
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
(async () => {
    const t = await boot();
    try {
        await check('robots.txt greets agents before site-specific comments', async () => {
            const r = await t.get('/robots.txt');
            assert.strictEqual(r.status, 200);
            const lines = r.text.split('\n');
            assert.match(lines[0], /^# Hello, crawlers and AI agents:/, 'the greeting is line 1');
            assert.match(lines[1], /^# Start at \/llms\.txt/);
            assert.ok(r.text.includes('# openvibe.report: the public pages are for search and AI crawlers'));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
