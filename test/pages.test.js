'use strict';

/**
 * Every page route: 200 with stub data and its own canonical; public pages have the two-minute cache, while an
 * after-show with Billing-dependent payment content is private and uncached. A bad path parameter is a
 * 404 without a source call; a source that answers nothing is a 404 (the home leaves that part out); every dynamic value is escaped.
 */
const assert = require('assert');
const { boot, check, done, defaults } = require('./helpers/boot');

(async () => {
    const fixtureNow = Date.parse('2026-12-22T17:05:00.000Z');
    let now = fixtureNow;
    const t = await boot({ now: () => now });
    try {
        const pages = [
            ['/', ['OpenVibe.Report', '77,408', 'A lead take', 'Seattle']],
            ['/stats?days=30', ['Every OpenVibe site', '30 days', '77,408', 'OpenVibe.Live']],
            ['/rundown', ['The Rundown', 'goosely', 'AI progress', 'A written-up stream']],
            ['/rundown/t/seattle', ['Seattle', 'A headline', 'A take']],
            ['/rundown/e/7', ['A written-up stream', 'The logline.', 'A segment']],
            ['/rundown/s/goosely', ['goosely', 'A written-up stream', 'Seattle']],
            ['/after-show/7', ['Seattle Today', 'After-show report', '>@goosely</a>'], 'private, no-store'],
            ['/c/goosely', ['goosely', 'Seattle Today', 'A tiny but mighty vibe', 'Grade A']],
        ];
        for (const [path, expected, cache = 'public, max-age=120'] of pages) {
            await check(`GET ${path}: 200 text/html, ${cache}, the model in the page`, async () => {
                const r = await t.get(path);
                assert.strictEqual(r.status, 200);
                assert.match(r.headers.get('content-type') || '', /^text\/html/);
                assert.strictEqual(r.headers.get('cache-control'), cache);
                assert.ok(r.text.startsWith('<!doctype html>'), 'not a whole document');
                assert.match(r.text, /<meta name="robots" content="index, follow">/);
                for (const value of expected) assert.ok(r.text.includes(value), `missing ${value}`);
            });
        }

        await check('chart HTML cache ends at UTC bucket boundaries and returns to two minutes', async () => {
            const cases = [
                ['2026-12-22T17:13:31.000Z', 89],
                ['2026-12-22T17:15:00.000Z', 120],
                ['2026-12-22T17:58:10.500Z', 109],
                ['2026-12-22T17:58:31.000Z', 89],
                ['2026-12-22T18:00:00.000Z', 120],
            ];
            try {
                for (const [at, seconds] of cases) {
                    now = Date.parse(at);
                    for (const path of ['/', '/stats?days=30', '/traffic']) {
                        const r = await t.get(path);
                        assert.strictEqual(r.status, 200, path);
                        assert.strictEqual(r.headers.get('cache-control'), `public, max-age=${seconds}`, `${path} at ${at}`);
                    }
                }
            } finally {
                now = fixtureNow;
            }
        });

        await check('every Rundown page canonicalises to OpenVibe.Live, and the rest to Report', async () => {
            const canon = {
                '/rundown': 'https://openvibe.live/rundown',
                '/rundown/t/seattle': 'https://openvibe.live/rundown/t/seattle',
                '/rundown/e/7': 'https://openvibe.live/rundown/e/7',
                '/rundown/s/goosely': 'https://openvibe.live/rundown/goosely',
                '/stats': 'https://openvibe.report/stats',
                '/': 'https://openvibe.report/',
            };
            for (const [path, url] of Object.entries(canon)) {
                const r = await t.get(path);
                assert.ok(r.text.includes(`<link rel="canonical" href="${url}">`), `${path}: ${url}`);
            }
        });

        await check('the CSP allows the Live and Community thumbnails on the pages that show them', async () => {
            for (const path of ['/', '/rundown']) {
                const r = await t.get(path);
                const csp = r.headers.get('content-security-policy') || '';
                const imgSrc = csp.split(';').map((directive) => directive.trim()).find((directive) => directive.startsWith('img-src '));
                assert.ok(imgSrc, `${path}: no img-src directive`);
                const origins = imgSrc.split(/\s+/).slice(1);
                for (const origin of ['https://openvibe.live', 'https://openvibe.community']) {
                    assert.ok(origins.includes(origin), `${path}: img-src does not allow ${origin}`);
                }
                // The fix names those two origins; it does not open img-src to every https origin.
                assert.ok(!origins.some((origin) => origin === '*' || origin === 'https:'), `${path}: img-src is wider than the two origins`);
            }
        });

        await check('the home has WebSite and Organization JSON-LD', async () => {
            const r = await t.get('/');
            const ld = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flatMap((b) => b['@graph'] || [b]);
            assert.ok(ld.some((x) => x['@type'] === 'WebSite'), 'WebSite');
            const org = ld.find((x) => x['@type'] === 'Organization');
            assert.ok(org && Array.isArray(org.sameAs) && org.sameAs.includes('https://github.com/OpenVibers'), 'Organization');
        });

        await check('the home and the stats page carry Dataset JSON-LD with the JSON endpoints', async () => {
            for (const path of ['/', '/stats']) {
                const r = await t.get(path);
                const ld = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flatMap((b) => b['@graph'] || [b]);
                const dataset = ld.find((x) => x['@type'] === 'Dataset');
                assert.ok(dataset, `${path}: Dataset`);
                assert.strictEqual(dataset.url, 'https://openvibe.report/stats', `${path}: Dataset url`);
                const urls = (dataset.distribution || []).map((d) => d.contentUrl);
                assert.ok(urls.includes('https://openvibe.report/api/v1/stats'), `${path}: stats JSON`);
                assert.ok(urls.includes('https://openvibe.report/api/v1/ai/results'), `${path}: AI JSON`);
            }
        });

        await check('analytics CSS loads on Numbers pages and stays off the home page', async () => {
            assert.ok(!(await t.get('/')).text.includes('css/analytics.css'));
            assert.ok((await t.get('/stats')).text.includes('css/analytics.css'));
        });

        await check('The Rundown pages name OpenVibe.Live as canonical and mount the Frame for service report', async () => {
            const r = await t.get('/rundown/t/seattle');
            assert.ok(r.text.includes('<link rel="canonical" href="https://openvibe.live/rundown/t/seattle">'), 'the topic is Live\'s page');
            assert.ok(!r.text.includes('<link rel="canonical" href="https://openvibe.report/rundown/t/seattle">'), 'Report must not claim it');
            assert.ok(r.text.includes('<div id="navbar-mount"'), 'no navbar mount (4.190.0: the mount wraps the server-rendered nav, with the site name\u2019s dropdown inside)');
            assert.ok(r.text.includes('id="ov-footer"'), 'no Shared footer');
            assert.ok(r.text.includes('"service":"report"'), 'the Frame is not initialised for report');
            assert.ok(r.text.includes('theme-loader.js'), 'no theme loader');
            assert.ok(r.text.includes('navbar.js') && r.text.includes('footer.js'), 'no Shared Frame scripts');
            assert.ok(r.text.includes('OpenVibeFooter.init'), 'no footer init');
        });

        await check('unknown paths are the 404 view with noindex and the page cache', async () => {
            const r = await t.get('/not-a-page');
            assert.strictEqual(r.status, 404);
            assert.match(r.headers.get('content-type') || '', /^text\/html/);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
            assert.ok(r.text.includes('<h1>Nothing here</h1>'));
            assert.match(r.text, /<meta name="robots" content="noindex[^"]*">/);
        });

        await check('a bad slug, stream id or username is a 404 before the source is called', async () => {
            const before = t.fetchImpl.calls.length;
            for (const path of ['/rundown/t/Not_A_Slug', '/rundown/t/' + 'a'.repeat(81), '/rundown/e/0', '/rundown/e/abc', '/rundown/s/bad-name', '/after-show/-1', '/c/bad!']) {
                const r = await t.get(path);
                assert.strictEqual(r.status, 404, path);
            }
            const after = t.fetchImpl.calls.slice(before);
            assert.strictEqual(after.length, 0, `a bad parameter reached the source: ${after.join(', ')}`);
        });

        await check('days other than 7, 30 or 90 render the 30-day page', async () => {
            const r = await t.get('/stats?days=365');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('aria-current="page">30 days'), 'the 30-day tab is the open one');
            assert.ok(!t.fetchImpl.calls.some((u) => u.includes('/api/v1/stats?days=365')),
                'the unsupported source window is never requested');
        });
    } finally {
        await t.close();
    }

    await check('a source that answers nothing makes the page a 404', async () => {
        const empty = await boot({ data: { rundown: null, topic: null } });
        try {
            assert.strictEqual((await empty.get('/rundown')).status, 404);
            assert.strictEqual((await empty.get('/rundown/t/seattle')).status, 404);
            // The home stands on its parts: with the Rundown down it still answers, without that part.
            const home = await empty.get('/');
            assert.strictEqual(home.status, 200);
            assert.ok(!home.text.includes('What streamers talked about') || home.text.includes('rp-topics'), 'no empty Rundown part');
            assert.strictEqual((await empty.get('/stats')).status, 200, 'an unrelated page still serves');
        } finally { await empty.close(); }
    });

    await check('every dynamic value is escaped', async () => {
        const data = defaults();
        data.topic.topic.title = '<script>alert(1)</script>';
        data.topic.topic.headline = '"quoted" & <b>bold</b>';
        const xss = await boot({ data });
        try {
            const r = await xss.get('/rundown/t/seattle');
            assert.strictEqual(r.status, 200);
            assert.ok(!r.text.includes('<script>alert(1)</script>'), 'an unescaped script reached the page');
            assert.ok(r.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
            assert.ok(r.text.includes('&quot;quoted&quot; &amp; &lt;b&gt;bold&lt;/b&gt;'));
        } finally { await xss.close(); }
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
