'use strict';
// The menu says "Numbers" and the page lives at /stats: the word people type leads there, with what they chose.
const assert = require('node:assert/strict');
const { boot } = require('./helpers/boot');
(async () => {
    const t = await boot({});
    try {
        const r = await fetch(`${t.base}/numbers?period=week`, { redirect: 'manual' });
        assert.deepEqual([r.status, r.headers.get('location')], [301, '/stats?period=week']);
        console.log('numbers-address: /numbers leads to /stats');
    } finally { await t.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
