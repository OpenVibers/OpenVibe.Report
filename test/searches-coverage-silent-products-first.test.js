'use strict';
const assert = require('node:assert/strict');
const { boot } = require('./helpers/boot');

(async () => {
    // Search's /trending/stats counts every domain of a product; by_site is capped and may omit it.
    const product = (product, name, domains, searches) => ({ product, name, domains, searches });
    const rows = [product('chat', 'OpenVibe.Chat', ['openvibe.chat', 'openvibe.party'], 8),
        product('deals', 'OpenVibe.Deals', ['openvibe.deals'], 0), product('live', 'OpenVibe.Live', ['openvibe.live'], 1)];
    let coverage = { products: 3, counting: 2, silent: ['deals'], by_product: rows };
    const asked = [];
    const t = await boot({ searchTrends: { stats: async (days) => {
        asked.push(days); return { days, by_day: [], by_site: [{ site: 'openvibe.party', searches: 8 }], top: [], coverage };
    } } });
    const read = async (days) => {
        const res = await t.get('/searches?days=' + days);
        assert.equal(res.status, 200);
        const section = res.text.match(/<section aria-labelledby="rp-coverage-h">([\s\S]*?)<\/section>/);
        assert.ok(section, 'the public searches page renders product coverage');
        assert.match(res.text, /<style>\.rp-search-coverage \{ display: grid;/, 'the coverage styles ship with /searches, not the home stylesheet');
        return section[1];
    };
    try {
        const html = await read(1);
        assert.match(html, /2 of 3 products counted searches/);
        assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]), ['https://openvibe.deals', 'https://openvibe.chat', 'https://openvibe.live']);
        assert.match(html, /OpenVibe\.Deals<\/a>.*?0 searches/);
        assert.match(html, /OpenVibe\.Chat<\/a>.*?8 searches/);
        assert.match(html, /OpenVibe\.Live<\/a>.*?1 search</);
        coverage = { products: 1, counting: 1, silent: [], by_product: [rows[0]] };
        assert.doesNotMatch(await read(7), /<h3>Silent products/);
        coverage = { products: 1, counting: 0, silent: ['deals'], by_product: [rows[1]] };
        assert.doesNotMatch(await read(7), /<h3>Products counting searches/);
        for (coverage of [null, undefined, { products: 3, counting: 2, silent: ['deals'], by_product: [] }]) {
            const unknown = await read(7);
            assert.match(unknown, /coverage is unavailable/i);
            assert.doesNotMatch(unknown, /0 of|href=|Silent products/);
        }
        assert.deepEqual(asked, [1, 7, 7, 7, 7, 7]);
        console.log('searches coverage: silent first, product links/counts, all/none/missing, selected window passed');
    } finally { await t.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
