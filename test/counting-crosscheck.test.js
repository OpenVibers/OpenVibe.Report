'use strict';

const assert = require('node:assert/strict');
const { boot } = require('./helpers/boot');

(async () => {
    const app = await boot();
    try {
        const page = await app.get('/stats/counting');
        assert.equal(page.status, 200);
        assert.match(page.text, /Network page views/);
        assert.match(page.text, /Nginx page requests/);
        assert.match(page.text, /different coverage|different questions/);
        const json = await app.get('/api/v1/analytics/counting');
        assert.equal(json.status, 200);
        assert.equal(json.json().day, '2026-12-25');
        assert.equal(json.json().rows.find((row) => row.site === 'OpenVibe.Live').difference, -3393);
        const csv = await app.get('/api/v1/analytics/counting?format=csv');
        assert.equal(csv.status, 200);
        assert.match(csv.text, /^site,network_page_views,server_page_requests,difference\n/);
    } finally { await app.close(); }
    console.log('counting-crosscheck: dated browser and nginx counts with JSON and CSV');
})().catch((error) => { console.error(error); process.exitCode = 1; });
