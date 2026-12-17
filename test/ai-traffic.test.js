'use strict';
/**
 * AI referrals and verified crawlers (12-17, M17; plan-seo-agents section 5): the daily AI table —
 * referrals by referrer host and utm_source, Markdown twin fetches (.md or Accept), llms.txt and
 * mcp.json fetches, and crawlers proven by published address lists (a user agent alone never counts).
 * Plus the /api/v1/ai-traffic shape the traffic page's "AI and agents" section reads.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { sourceOf, AI_SOURCES } = require('../server/traffic/sources');
const { classify } = require('../server/traffic/agents');
const { createVerifier, parsePrefixList, ipInCidr } = require('../server/traffic/verify');
const { createTrafficCollector } = require('../server/traffic/collect');
const trafficQuery = require('../server/traffic/query');

const today = new Date().toISOString().slice(0, 10);
const at = (sec) => `${today}T00:00:${String(sec % 60).padStart(2, '0')}+00:00`;
const line = (o) => JSON.stringify({ t: at(o.sec || 1), h: o.h || 'openvibe.codes', m: o.m || 'GET', u: o.u || '/', s: o.s || 200, b: o.b || 100, rt: 0.012,
    ua: o.ua || '', ref: o.ref || '', cc: o.cc || 'US', a: o.a || '198.51.100.7', ...(o.q ? { q: o.q } : {}), ...(o.acc ? { acc: o.acc } : {}) }) + '\n';
const UA = {
    person: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
    google: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    gpt: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)',
    perplexity: 'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://www.perplexity.ai/perplexitybot)',
    chatgpt: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
};

(async () => {
    await check('referrals: You and Phind are AI sources; utm_source=chatgpt.com counts with no referrer', async () => {
        assert.strictEqual(sourceOf('https://you.com/search?q=x', 'openvibe.live'), 'You.com');
        assert.strictEqual(sourceOf('https://www.phind.com/search?q=x', 'openvibe.live'), 'Phind');
        assert.strictEqual(sourceOf('', 'openvibe.live', 'utm_source=chatgpt.com'), 'ChatGPT');
        assert.strictEqual(sourceOf('https://openvibe.live/c/alice', 'openvibe.live', 'x=1&utm_source=chatgpt.com'), 'ChatGPT', 'a copied chat link keeps its campaign');
        assert.strictEqual(sourceOf('', 'openvibe.live', 'utm_source=somewhere-else'), 'Direct', 'an unmapped campaign is not a source');
        assert.strictEqual(sourceOf('https://www.google.com/search?q=x', 'openvibe.live', 'utm_source=chatgpt.com'), 'Google', 'a referrer that names its source outranks a campaign tag (signal, not verification)');
        assert.ok(AI_SOURCES.has('You.com') && AI_SOURCES.has('Phind') && AI_SOURCES.has('ChatGPT'));
    });

    await check('published ranges: the recorded publisher JSON parses (ipv4Prefix/ipv6Prefix); membership by prefix', async () => {
        // Recorded copies of each publisher's JSON shape (checked 12-17: {creationTime, prefixes:[{ipv4Prefix|ipv6Prefix}]}).
        const RECORDED = {
            'https://openai.com/gptbot.json': { creationTime: '2026-01-01T00:00:00.000Z', prefixes: [{ ipv4Prefix: '203.0.113.0/24' }, { ipv6Prefix: '2001:db8:1::/48' }] },
            'https://openai.com/searchbot.json': { creationTime: '2026-01-01T00:00:00.000Z', prefixes: [{ ipv4Prefix: '198.51.100.0/25' }] },
            'https://openai.com/chatgpt-user.json': { creationTime: '2026-01-01T00:00:00.000Z', prefixes: [{ ipv4Prefix: '192.0.2.0/24' }] },
            'https://www.perplexity.ai/perplexitybot.json': { creationTime: '2026-01-01T00:00:00.000Z', prefixes: [{ ipv4Prefix: '192.0.2.128/25' }] },
            'https://claude.com/crawling/bots.json': { creationTime: '2026-12-08T00:00:00Z', prefixes: [{ ipv4Prefix: '216.73.216.0/22' }, { ipv4Prefix: '34.162.230.222/32' }] },
        };
        assert.deepStrictEqual(parsePrefixList(JSON.stringify(RECORDED['https://openai.com/gptbot.json'])), ['203.0.113.0/24', '2001:db8:1::/48']);
        assert.deepStrictEqual(parsePrefixList('198.51.100.0/24\n2001:db8:1::/48 junk'), ['198.51.100.0/24', '2001:db8:1::/48']);
        assert.strictEqual(ipInCidr('203.0.113.9', '203.0.113.0/24'), true);
        assert.strictEqual(ipInCidr('203.0.114.9', '203.0.113.0/24'), false);
        assert.strictEqual(ipInCidr('2001:db8::1', '2001:db8::/32'), true);
        assert.strictEqual(ipInCidr('2001:db9::1', '2001:db8::/32'), false);
        assert.strictEqual(ipInCidr('203.0.113.9', '2001:db8::/32'), false, 'families never mix');
        const fetched = [];
        const verify = createVerifier({ fetchImpl: async (url) => { fetched.push(url); return RECORDED[url] ? { ok: true, text: async () => JSON.stringify(RECORDED[url]) } : { ok: false, status: 404 }; } });
        assert.strictEqual(await verify('203.0.113.9', { cidr: 'openai-gptbot' }), 'yes');
        assert.strictEqual(await verify('203.0.113.9', { cidr: 'openai-search' }), '', 'each OpenAI bot has its own list');
        assert.strictEqual(await verify('198.51.100.9', { cidr: 'openai-search' }), 'yes');
        assert.strictEqual(await verify('192.0.2.9', { cidr: 'openai-user' }), 'yes');
        assert.strictEqual(await verify('192.0.2.129', { cidr: 'perplexity' }), 'yes');
        assert.strictEqual(await verify('198.51.100.9', { cidr: 'openai-gptbot' }), '', 'outside the published ranges: unverified, never guessed');
        assert.ok(fetched.includes('https://openai.com/gptbot.json') && fetched.includes('https://www.perplexity.ai/perplexitybot.json'), 'the checked URLs are the ones fetched');
        // Anthropic publishes one combined list (claude.com/crawling/bots.json, checked 12-17): its bots
        // carry the cidr claim and prove from inside the ranges, claimed-only outside them.
        assert.deepStrictEqual(classify('Mozilla/5.0 (compatible; ClaudeBot/1.0; +https://www.anthropic.com)').verify, { cidr: 'anthropic' });
        assert.deepStrictEqual(classify('Mozilla/5.0 (compatible; Claude-SearchBot/1.0)').verify, { cidr: 'anthropic' });
        assert.deepStrictEqual(classify('Mozilla/5.0 (compatible; Claude-User/1.0)').verify, { cidr: 'anthropic' });
        assert.strictEqual(await verify('216.73.217.9', { cidr: 'anthropic' }), 'yes', 'inside 216.73.216.0/22');
        assert.strictEqual(await verify('34.162.230.222', { cidr: 'anthropic' }), 'yes');
        assert.strictEqual(await verify('203.0.113.9', { cidr: 'anthropic' }), '', 'outside Anthropic ranges: unverified');
        assert.ok(fetched.includes('https://claude.com/crawling/bots.json'), 'Anthropic list at its published URL');
    });

    const t = await boot({ db: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-ai-traffic-'));
    const file = path.join(dir, 'ov-traffic.log');
    const dns = { reverse: async () => ['host.evil.example'], resolve4: async () => [], resolve6: async () => [] };
    const RECORDED = {
        'https://openai.com/gptbot.json': { creationTime: '2026-01-01T00:00:00.000Z', prefixes: [{ ipv4Prefix: '203.0.113.0/24' }] },
        'https://openai.com/chatgpt-user.json': { creationTime: '2026-01-01T00:00:00.000Z', prefixes: [{ ipv4Prefix: '192.0.2.0/24' }] },
        'https://www.perplexity.ai/perplexitybot.json': { creationTime: '2026-01-01T00:00:00.000Z', prefixes: [{ ipv4Prefix: '192.0.2.128/25' }] },
    };
    const collector = createTrafficCollector({ store: t.ctx.store, file,
        verify: createVerifier({ dns, fetchImpl: async (url) => RECORDED[url] ? { ok: true, text: async () => JSON.stringify(RECORDED[url]) } : { ok: false, status: 404 } }), log: { warn: () => {} } });
    try {
        await check('the collector tallies referrals, twins, llms/mcp fetches and proven crawlers by site and day', async () => {
            fs.writeFileSync(file,
                line({ u: '/', ua: UA.person, ref: 'https://chatgpt.com/c/abc', sec: 1 })
                + line({ u: '/loops', ua: UA.person, q: 'utm_source=chatgpt.com', sec: 2 })
                + line({ u: '/llms.txt', ua: UA.gpt, a: '203.0.113.9', sec: 3 })
                + line({ u: '/docs/whip.md', ua: UA.perplexity, a: '192.0.2.129', sec: 4 })
                + line({ u: '/c/alice', ua: UA.chatgpt, a: '192.0.2.9', sec: 8 })
                + line({ u: '/loops', ua: UA.person, acc: 'text/markdown', sec: 5 })
                + line({ u: '/.well-known/mcp.json', ua: UA.person, sec: 6 })
                + line({ u: '/robots.txt', ua: UA.google, a: '203.0.113.9', sec: 7 }));
            const out = await collector.runOnce();
            assert.strictEqual(out.lines, 8);
            const ai = await trafficQuery.aiTraffic(t.ctx.store, { days: 30 });
            const get = (kind, name) => ai.kinds.find((k) => k.kind === kind && k.name === name);
            assert.strictEqual(get('referral', 'ChatGPT').total, 2, 'referrer plus utm_source');
            assert.strictEqual(get('twin', 'markdown').total, 2, 'the .md path and the Accept fetch');
            assert.strictEqual(get('llms', '/llms.txt').total, 1);
            assert.strictEqual(get('mcp', 'mcp.json').total, 1);
            assert.strictEqual(get('crawler', 'GPTBot').total, 1, 'in the published ranges');
            assert.strictEqual(get('crawler', 'PerplexityBot').total, 1);
            assert.strictEqual(get('crawler', 'ChatGPT-User').total, 1, 'the assistant fetcher, proven by OpenAI ranges, counts too');
            assert.strictEqual(get('crawler', 'Googlebot'), undefined, 'a spoofed Googlebot from elsewhere is not verified, so not counted here');
            assert.strictEqual(get('referral', 'ChatGPT').series.length, 30, 'the series is zero-filled over the window');
            assert.strictEqual(get('referral', 'ChatGPT').series.at(-1).n, 2, 'today carries the count');
            assert.strictEqual(ai.sites[0].host, 'openvibe.codes');
            assert.strictEqual(ai.totals.crawler, 3);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
