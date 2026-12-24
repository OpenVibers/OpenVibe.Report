'use strict';
/**
 * What crawlers bring back (12-23): per company, the pages its bots read beside the visits its products sent, from
 * the same log (the collector's bot rows and people's referrers). A name used from an address that is not the
 * company's is left out of its reads; a read that fails leaves the section out instead of saying "sent 0".
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { ROWS } = require('../server/traffic/agents');
const { sourceOf, SOURCE_NAMES } = require('../server/traffic/sources');
const { COMPANIES } = require('../server/traffic/companies');
const { createTrafficCollector } = require('../server/traffic/collect');
const trafficQuery = require('../server/traffic/query');

const today = new Date().toISOString().slice(0, 10);
const at = (sec) => `${today}T00:00:${String(sec % 60).padStart(2, '0')}+00:00`;
const line = (o) => JSON.stringify({ t: at(o.sec || 1), h: o.h || 'openvibe.live', m: 'GET', u: o.u || '/', s: o.s || 200, b: o.b || 1000, rt: 0.01,
    ua: o.ua, ref: o.ref || '', cc: 'US', a: o.a || '198.51.100.7' }) + '\n';
const UA = {
    person: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
    google: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    gpt: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)',
    apple: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15 (Applebot/0.1)',
};
// Only these addresses are the companies' own; any other address claiming Googlebot or GPTBot is not.
const verify = async (address) => (address === '66.249.66.1' || address === '203.0.113.9' ? 'yes' : 'no');

(async () => {
    await check('every bot and product a company names is one the collector gives', async () => {
        const agents = new Set(ROWS.map((r) => r[0]));
        assert.strictEqual(sourceOf('https://gemini.google.com/app', 'openvibe.live'), 'Gemini', 'Gemini is not Google search');
        for (const c of COMPANIES) {
            for (const a of c.agents) assert.ok(agents.has(a), `${c.company}: no bot named ${a} in agents.js`);
            for (const s of c.sources) {
                if (s.includes('.')) assert.strictEqual(sourceOf(`https://www.${s}/x`, 'openvibe.live'), s, `${c.company}: ${s} is not what sourceOf gives`);
                else assert.ok(SOURCE_NAMES.has(s), `${c.company}: no source named ${s} in sources.js`);
            }
        }
    });

    const t = await boot({ db: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-traffic-returns-'));
    const file = path.join(dir, 'ov-traffic.log');
    const collector = createTrafficCollector({ store: t.ctx.store, file, verify, log: { warn: () => {} }, recent: null });
    let broken = null;
    try {
        fs.writeFileSync(file,
            line({ u: '/', ua: UA.gpt, a: '203.0.113.9', b: 5000, sec: 1 }) + line({ u: '/c/alice', ua: UA.gpt, a: '203.0.113.9', b: 5000, sec: 2 })
            + line({ u: '/c/bob', ua: UA.gpt, a: '203.0.113.9', sec: 3 }) + line({ u: '/robots.txt', ua: UA.gpt, a: '203.0.113.9', sec: 4 })
            + line({ u: '/', ua: UA.google, a: '66.249.66.1', sec: 5 })
            + line({ u: '/c/carol', ua: UA.google, a: '192.0.2.50', sec: 6 }) + line({ u: '/c/dave', ua: UA.google, a: '192.0.2.50', sec: 7 })
            + line({ u: '/', ua: UA.person, ref: 'https://chatgpt.com/c/abc', sec: 8 }) + line({ u: '/c/alice', ua: UA.person, ref: 'https://chatgpt.com/', sec: 9 })
            + line({ u: '/c/bob', ua: UA.person, ref: 'https://openvibe.live/', sec: 10 })
            + line({ u: '/', ua: UA.person, ref: 'https://www.google.com/', sec: 11 }) + line({ u: '/', ua: UA.person, ref: 'https://gemini.google.com/app', sec: 12 })
            + line({ u: '/', ua: UA.apple, sec: 13 }));
        assert.strictEqual((await collector.runOnce()).lines, 13);

        await check('per company: pages its bots read beside the visits its products sent', async () => {
            const out = await trafficQuery.returns(t.ctx.store, { days: 7 });
            const by = Object.fromEntries(out.companies.map((c) => [c.company, c]));
            assert.deepStrictEqual(Object.keys(by), ['OpenAI', 'Google'], 'busiest reader first; Apple, with no product to set beside it, is not listed');
            assert.strictEqual(by.OpenAI.pages, 3, 'pages only: robots.txt is a request, not a page');
            assert.strictEqual(by.OpenAI.requests, 4);
            assert.strictEqual(by.OpenAI.bytes, 12000);
            assert.strictEqual(by.OpenAI.sent, 2, 'two visits from ChatGPT; a page opened from the same site is not one');
            assert.strictEqual(by.OpenAI.pages_per_visit, 2);
            assert.deepStrictEqual(by.OpenAI.bots, ['GPTBot']);
            assert.strictEqual(by.Google.pages, 1, 'the two from an address that is not Google are left out');
            assert.strictEqual(by.Google.claimed_elsewhere, 2);
            assert.strictEqual(by.Google.pages_proven, 1);
            assert.strictEqual(by.Google.sent, 2, 'Google search and Gemini');
            assert.deepStrictEqual(by.Google.sources, ['Google', 'Gemini']);
        });

        await check('the page says it in words; the API answers the same numbers', async () => {
            const page = await t.get('/traffic');
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('What crawlers bring back'), 'the section is on /traffic');
            assert.ok(/OpenAI[\s\S]*3 pages[\s\S]*2 visits/.test(page.text), 'OpenAI read 3 pages, sent 2 visits');
            assert.ok(page.text.includes('2 more used its name from elsewhere, left out'));
            const api = await t.get('/api/v1/traffic/returns?days=7');
            assert.strictEqual(api.status, 200);
            assert.strictEqual(api.json().companies[0].company, 'OpenAI');
            const all = await t.get('/api/v1/traffic?days=7');
            assert.deepStrictEqual(all.json().returns, api.json().companies, '/api/v1/traffic carries the same list');
        });

        // A store whose referrer read fails: the rest of the page still answers, this section is not "sent 0".
        const store = t.ctx.store;
        const failing = { ...store, db: { ...store.db, prepare: (sql) => (sql.includes('source IN (') ? { all: async () => { throw new Error('read failed'); } } : store.db.prepare(sql)) } };
        broken = await boot({ store: failing });
        await check('a read that fails leaves the section out, never zeros', async () => {
            const s = await trafficQuery.summary(failing, { days: 7 });
            assert.strictEqual(s.returns, null);
            assert.ok(s.totals.total > 0, 'the rest of the summary still answers');
            const page = await broken.get('/traffic');
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('Who visits OpenVibe') && !page.text.includes('What crawlers bring back'));
            const api = await broken.get('/api/v1/traffic/returns');
            assert.strictEqual(api.status, 503, 'the API says it could not read, not an empty list');
        });
    } finally {
        if (broken) await broken.close();
        await t.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
