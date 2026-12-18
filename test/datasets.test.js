'use strict';

// Open data on OpenVibe.Report: /datasets, its JSON and CSV downloads under CC BY 4.0, Dataset JSON-LD, the
// Markdown twin and the discovery links. Rows come from the same open stats answer as /stats; missing numbers stay
// blank, never zero; a source that does not answer is a 404, not made-up data.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { csvCell, toCsv } = require('../server/datasets');

const STATS = {
    generated_at: '2026-10-28T12:00:00.000Z',
    window_days: 7,
    totals: { pageviews: 120, sites_open: 2 },
    pageviews_daily: [
        { day: '2026-10-26', n: 40 },
        { day: '2026-10-27', n: 50 },
        { day: '2026-10-28', n: 30 },
    ],
    accounts: { total: 4, new: 2, daily: [{ day: '2026-10-27', n: 1 }, { day: '2026-10-28', n: 1 }] },
    sites: [{ name: 'OpenVibe.Live', host: 'openvibe.live', pageviews: 80 }],
    note: 'Counts only, never about a person.',
};

const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1])).flatMap((b) => b['@graph'] || [b]);

(async () => {
    const t = await boot({ data: { stats: STATS } });
    try {
        await check('datasets page: answer-first page, merged daily rows, CC BY 4.0 and Dataset JSON-LD', async () => {
            const r = await t.get('/datasets');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type') || '', /^text\/html/);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
            assert.ok(r.text.includes("OpenVibe's daily numbers, free to reuse"), 'answer-first title');
            assert.ok(r.text.includes('2026-10-26') && r.text.includes('2026-10-28'), 'daily rows');
            assert.ok(r.text.includes('Download JSON') && r.text.includes('/datasets/network-daily.json?days=30'), 'JSON link');
            assert.ok(r.text.includes('Download CSV') && r.text.includes('/datasets/network-daily.csv?days=30'), 'CSV link');
            assert.ok(r.text.includes('https://creativecommons.org/licenses/by/4.0/'), 'license named and linked');
            const ds = jsonLd(r.text).find((x) => x['@type'] === 'Dataset');
            assert.ok(ds, 'Dataset JSON-LD');
            assert.strictEqual(ds.license, 'https://creativecommons.org/licenses/by/4.0/');
            assert.ok(Array.isArray(ds.distribution) && ds.distribution.length === 2, 'two distributions');
            assert.ok(ds.distribution.some((d) => d.encodingFormat === 'application/json' && d.contentUrl === 'https://openvibe.report/datasets/network-daily.json?days=30'));
            assert.ok(ds.distribution.some((d) => d.encodingFormat === 'text/csv' && d.contentUrl === 'https://openvibe.report/datasets/network-daily.csv?days=30'));
            assert.strictEqual(ds.dateModified, '2026-10-28T12:00:00.000Z');
            assert.strictEqual(ds.isAccessibleForFree, true);
        });

        await check('JSON and CSV downloads carry the same rows, types and windows', async () => {
            const j = await t.get('/datasets/network-daily.json?days=7');
            assert.strictEqual(j.status, 200);
            assert.match(j.headers.get('content-type') || '', /^application\/json/);
            assert.strictEqual(j.headers.get('cache-control'), 'public, max-age=120');
            assert.match(j.headers.get('content-disposition') || '', /attachment; filename="openvibe-network-daily-7d\.json"/);
            const ds = JSON.parse(j.text);
            assert.strictEqual(ds.id, 'openvibe-network-daily');
            assert.strictEqual(ds.license, 'https://creativecommons.org/licenses/by/4.0/');
            assert.strictEqual(ds.window_days, 7);
            assert.deepStrictEqual(ds.columns, ['date', 'page_views', 'new_accounts']);
            assert.deepStrictEqual(ds.rows, [
                { date: '2026-10-26', page_views: 40, new_accounts: null },
                { date: '2026-10-27', page_views: 50, new_accounts: 1 },
                { date: '2026-10-28', page_views: 30, new_accounts: 1 },
            ], 'rows are merged by date and missing numbers stay null');

            const c = await t.get('/datasets/network-daily.csv?days=7');
            assert.strictEqual(c.status, 200);
            assert.match(c.headers.get('content-type') || '', /^text\/csv/);
            assert.match(c.headers.get('content-disposition') || '', /attachment; filename="openvibe-network-daily-7d\.csv"/);
            assert.strictEqual(c.text, 'date,page_views,new_accounts\r\n2026-10-26,40,\r\n2026-10-27,50,1\r\n2026-10-28,30,1\r\n');

            const old = await t.get('/datasets/network-daily.json?days=365');
            assert.strictEqual(JSON.parse(old.text).window_days, 30, 'days outside 7/30/90 fall back to 30');
            assert.ok(t.fetchImpl.calls.some((u) => u.endsWith('/api/v1/stats?days=30')), 'the 30-day window was read');
        });

        await check('Markdown twin, Link header, Accept negotiation, sitemap and llms links', async () => {
            const page = await t.get('/datasets?days=7');
            assert.match(page.headers.get('link') || '', /text\/markdown/, 'Link header names the twin');
            const twin = await t.get('/datasets.md?days=7');
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-type') || '', /^text\/markdown/);
            assert.ok(twin.text.includes("OpenVibe's daily numbers"), 'twin carries the page answer');
            assert.ok(twin.text.includes('Download JSON') && twin.text.includes('CC BY 4.0'), 'twin carries the links and license');
            const acc = await t.get('/datasets', { headers: { accept: 'text/markdown' } });
            assert.match(acc.headers.get('content-type') || '', /^text\/markdown/);
            assert.match(acc.headers.get('vary') || '', /Accept/i);
            const sitemap = await t.get('/sitemap.xml');
            assert.ok(sitemap.text.includes('<loc>https://openvibe.report/datasets</loc>'), 'sitemap lists /datasets');
            const llms = await t.get('/llms.txt');
            assert.ok(llms.text.includes('https://openvibe.report/datasets.md'), 'llms names the twin');
            assert.ok(llms.text.includes('https://openvibe.report/datasets/network-daily.json?days=30'), 'llms names JSON download');
            assert.ok(llms.text.includes('https://openvibe.report/datasets/network-daily.csv?days=30'), 'llms names CSV download');
            const full = await t.get('/llms-full.txt');
            assert.ok(full.text.includes('### Open datasets') && full.text.includes('URL: https://openvibe.report/datasets'), 'llms-full describes the dataset page');
        });

        await check('stats page links the downloads but keeps CC BY only on the daily dataset', async () => {
            const r = await t.get('/stats?days=7');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('/datasets?days=7'), 'stats links to the downloads');
            const ds = jsonLd(r.text).find((x) => x['@type'] === 'Dataset');
            assert.ok(ds && ds.license === undefined, 'the broad stats Dataset (AI results, Rundown topics too) names no CC BY license');
            assert.ok(!JSON.stringify(ds).includes('creativecommons.org/licenses/by/4.0'), 'CC BY is not applied to the broad dataset');
        });

        await check('CSV cells are safe for spreadsheets and escaped', () => {
            assert.strictEqual(csvCell('=SUM(A1)'), "'=SUM(A1)");
            assert.strictEqual(csvCell('a,b'), '"a,b"');
            assert.strictEqual(csvCell('a"b'), '"a""b"');
            assert.strictEqual(csvCell(null), '');
            const csv = toCsv({ columns: ['a', 'b'], rows: [{ a: '+1', b: 'x\ny' }] });
            assert.strictEqual(csv, "a,b\r\n'+1,\"x\ny\"\r\n");
        });
    } finally { await t.close(); }

    await check('a source with no daily series gives a page with no rows and valid empty downloads', async () => {
        const bare = await boot({ data: { stats: { generated_at: '2026-10-28T12:00:00.000Z', window_days: 30, totals: { pageviews: 0 }, sites: [] } } });
        try {
            const page = await bare.get('/datasets');
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('No daily series yet for this window'));
            const j = await bare.get('/datasets/network-daily.json');
            assert.strictEqual(j.status, 200);
            assert.deepStrictEqual(JSON.parse(j.text).rows, []);
            const c = await bare.get('/datasets/network-daily.csv');
            assert.strictEqual(c.status, 200);
            assert.strictEqual(c.text, 'date,page_views,new_accounts\r\n');
        } finally { await bare.close(); }
    });

    await check('a source that does not answer makes the page and downloads 404', async () => {
        const down = await boot({ data: { stats: null } });
        try {
            assert.strictEqual((await down.get('/datasets')).status, 404);
            assert.strictEqual((await down.get('/datasets/network-daily.json')).status, 404);
            assert.strictEqual((await down.get('/datasets/network-daily.csv')).status, 404);
        } finally { await down.close(); }
    });
    done();
})().catch((e) => { console.error(e); process.exit(1); });
