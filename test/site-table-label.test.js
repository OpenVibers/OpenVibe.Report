'use strict';

// Two sites may share a display label. The browser table must keep each row's own link, mark and curve through a
// filter and a sort, and the page must keep every Media site measure, with or without a Network row.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');
const views = require('../server/views');

const mediaRows = [{ id: 'network', site: 'network', views: 120, engaged: 40, previews: 60, preview_share: 0.5, peak_concurrent: 3 }];
const page = (sites, rows) => views.stats({ days: 30, stats: { window_days: 30, totals: {}, sites }, views: { sites: { rows } } });
const dataOf = (html) => JSON.parse(/<script id="rp-site-data" type="application\/json">([^<]+)<\/script>/.exec(html)[1]);

// A site only Media counted keeps its row and every measure (Network lists no sites).
let html = page([], mediaRows);
let rows = dataOf(html);
assert.strictEqual(rows.length, 1, 'a Media-only site is a row');
assert.deepStrictEqual([rows[0].mediaViews, rows[0].engaged, rows[0].previewShare, rows[0].peak], [120, 40, 50, 3]);
assert.ok(/<td>120<\/td><td>40<\/td><td>50%<\/td><td>3<\/td>/.test(html), 'the no-script table shows the measures');
assert.ok(html.includes('Site engagement is in the site table below.'), 'the notice points at a table that exists');

// A matching Network row keeps all of them as well, not only the engaged count.
html = page([{ id: 'network', name: 'OpenVibe.Network', host: 'openvibe.network', url: 'https://openvibe.network/', pageviews: 900, unique_visitors: 70 }], mediaRows);
rows = dataOf(html);
assert.strictEqual(rows.length, 1);
assert.deepStrictEqual([rows[0].views, rows[0].mediaViews, rows[0].engaged, rows[0].previewShare, rows[0].peak], [900, 120, 40, 50, 3]);

// No Media sites and no Network sites: no notice without a table.
assert.ok(!page([], []).includes('Site engagement is in the site table below.'));

// The browser script, run in a DOM, on the page's own markup and the shared table.
html = page([
    { id: 'alpha', name: 'Same Label', host: 'alpha.example', url: 'https://alpha.example/', pageviews: 10, daily: [{ day: '2026-12-20', n: 1 }, { day: '2026-12-21', n: 2 }] },
    { id: 'beta', name: 'Same Label', host: 'beta.example', url: 'https://beta.example/', pageviews: 20 },
], []);
const { window, document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
globalThis.document = document;
globalThis.window = window;
// The DOM stub has no table-row `cells`; the browser does, and the earlier script read it.
if (!('cells' in window.HTMLElement.prototype)) Object.defineProperty(window.HTMLElement.prototype, 'cells', { get() { return this.children; } });
window.OVMetrics = require(path.join(__dirname, '..', 'node_modules/openvibe-shared/ov-metrics.js'));
new Function(fs.readFileSync(path.join(__dirname, '..', 'public/js/stats-sites.js'), 'utf8'))();
document.dispatchEvent(new window.Event('DOMContentLoaded'));
const links = () => [...document.querySelectorAll('#rp-site-table tbody tr .rp-site-link')].map((a) => a.getAttribute('href'));
assert.deepStrictEqual(links(), ['https://beta.example/', 'https://alpha.example/'], 'unfiltered, sorted by page views: each row keeps its own link');
const search = document.getElementById('rp-site-search');
for (const [query, href] of [['beta', 'https://beta.example/'], ['alpha', 'https://alpha.example/']]) {
    search.value = query;
    search.dispatchEvent(new window.Event('input'));
    assert.deepStrictEqual(links(), [href], `filtering by ${query} keeps the ${query} link`);
}
search.value = '';
search.dispatchEvent(new window.Event('input'));
document.querySelector('#rp-site-table th[data-key="views"] button').click();
assert.deepStrictEqual(links(), ['https://alpha.example/', 'https://beta.example/'], 'sorting keeps each row\'s link');
console.log('site-table-label: same-label sites keep their own link; Media measures survive');
