'use strict';

// State of OpenVibe: the weekly page on Report, its dated facts and Markdown-first twin, sitemap/llms discovery.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    try {
        await check('GET /state: answer-first weekly page with dated facts, topics and Article JSON-LD', async () => {
            const r = await t.get('/state');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type') || '', /^text\/html/);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
            assert.match(r.headers.get('link') || '', /text\/markdown/, 'HTML names its Markdown twin');
            assert.ok(r.text.includes('<link rel="canonical" href="https://openvibe.report/state">'), 'canonical');
            assert.match(r.text, /<meta name="robots" content="index, follow">/);
            assert.ok(r.text.includes('State of OpenVibe') && r.text.includes('week ending Oct 28, 2026'), 'weekly heading and date');
            assert.ok(r.text.includes('77,408') && r.text.includes('page views'), 'dated page views fact');
            assert.ok(r.text.includes('<time datetime="2026-10-28T12:00:00.000Z">Oct 28, 2026</time>'), 'fact date is marked up');
            assert.ok(r.text.includes('A lead take') || r.text.includes('Seattle'), 'lead and/or top topics from the Rundown');
            const ld = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flatMap((b) => b['@graph'] || [b]);
            const article = ld.find((x) => x['@type'] === 'Article');
            assert.ok(article && article.headline.includes('State of OpenVibe') && article.url === 'https://openvibe.report/state', 'Article JSON-LD');
        });

        await check('Markdown twin and Accept negotiation', async () => {
            const twin = await t.get('/state.md');
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-type') || '', /^text\/markdown/);
            assert.ok(twin.text.includes('State of OpenVibe') && twin.text.includes('77,408'), 'twin carries the answer and numbers');
            const acc = await t.get('/state', { headers: { accept: 'text/markdown' } });
            assert.match(acc.headers.get('content-type') || '', /^text\/markdown/);
            assert.match(acc.headers.get('vary') || '', /Accept/i);
        });

        await check('sitemap and llms list the weekly state page', async () => {
            const sitemap = await t.get('/sitemap.xml');
            assert.ok(sitemap.text.includes('<loc>https://openvibe.report/state</loc>'), 'sitemap lists /state');
            const llms = await t.get('/llms.txt');
            assert.ok(llms.text.includes('https://openvibe.report/state'), 'llms names State of OpenVibe');
            assert.ok(llms.text.includes('/state.md'), 'llms names its twin');
            const full = await t.get('/llms-full.txt');
            assert.ok(full.text.includes('State of OpenVibe') && full.text.includes('/state'), 'llms-full describes it');
        });
    } finally { await t.close(); }

    await check('a stats source that answers nothing makes /state a 404, not invented numbers', async () => {
        const down = await boot({ data: { stats: null } });
        try {
            assert.strictEqual((await down.get('/state')).status, 404);
            assert.strictEqual((await down.get('/state.md')).status, 404);
        } finally { await down.close(); }
    });
    done();
})().catch((e) => { console.error(e); process.exit(1); });
