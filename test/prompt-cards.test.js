'use strict';

// Prompt cards (Task AJ follow-on, plan-seo §6): the home, /stats and /datasets offer plain questions with
// deep links to the reader's own assistant, each carrying the canonical page URL and nothing sent to OpenVibe.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');

const ASSISTANTS = [
    ['ChatGPT', 'https://chatgpt.com/?q='],
    ['Claude', 'https://claude.ai/new?q='],
    ['Perplexity', 'https://www.perplexity.ai/search?q='],
];

(async () => {
    const t = await boot();
    try {
        for (const [path, canonicalPath, question] of [
            ['/', 'https://openvibe.report/', 'Summarize the latest OpenVibe numbers and what streamers talked about this week'],
            ['/stats?days=7', 'https://openvibe.report/stats?days=7', 'Which OpenVibe sites got the most page views in the last 7 days?'],
            ['/datasets?days=30', 'https://openvibe.report/datasets?days=30', "explain OpenVibe's daily numbers for the last 30 days"],
        ]) {
            await check(`GET ${path}: prompt cards and encoded assistant deep links`, async () => {
                const r = await t.get(path);
                assert.strictEqual(r.status, 200);
                assert.ok(r.text.includes('id="rp-prompts-h"') && r.text.includes('Ask your assistant'), 'prompt block is rendered');
                assert.ok(r.text.includes('nothing is sent to OpenVibe'), 'the page says nothing is sent');
                const links = [...r.text.matchAll(/<a class="rp-prompt-link"([^>]*)>([^<]+)<\/a>/g)];
                assert.ok(links.length >= 3, `at least one card with three assistant links (got ${links.length})`);
                for (const [name, base] of ASSISTANTS) {
                    const link = links.find((m) => m[2] === name);
                    assert.ok(link, `${name} link exists`);
                    const attrs = link[1];
                    assert.match(attrs, /target="_blank"/, `${name} opens in a new tab`);
                    assert.match(attrs, /rel="noopener noreferrer"/, `${name} link is safe`);
                    const href = /href="([^"]+)"/.exec(attrs)[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
                    assert.ok(href.startsWith(base), `${name} deep link uses ${base}`);
                    const query = decodeURIComponent(href.slice(base.length));
                    assert.ok(query.includes(`Read ${canonicalPath}`), `${name} prompt carries the canonical page URL`);
                    assert.ok(query.includes(question), `${name} prompt carries the question`);
                    assert.ok(!/[\u0000-\u001f]/.test(query), `${name} prompt is clean text`);
                }
            });
        }
        await check('home CSS stays inside its budget after the prompt cards', () => {
            const bytes = fs.statSync(path.join(__dirname, '..', 'public', 'css', 'app.css')).size;
            assert.ok(bytes > 60_000, `the home stylesheet is present (${bytes} B)`);
            assert.ok(bytes <= 64 * 1024, `home CSS ${bytes} B is within the 64 KiB budget (65,536 B)`);
        });
        await check('prompt links are escaped attributes and no user/query input reaches them', async () => {
            const r = await t.get('/stats?days=7%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E');
            assert.strictEqual(r.status, 200);
            assert.ok(!r.text.includes('<script>alert(1)</script>'), 'no reflected script');
            assert.ok(r.text.includes('https://openvibe.report/stats?days=7'), 'invalid days fall back to the fixed window');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
