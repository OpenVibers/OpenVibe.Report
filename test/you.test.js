'use strict';
/**
 * You (plan L41 R1): a person's own numbers. Signed out, /you says what it is and offers a sign-in; signed in, it
 * reads their own channel's numbers, after-show reports, Billing's payment count and The Rundown, leads with one
 * sentence, and is never cached or indexed. Another person's token never shows someone else's numbers; a service's
 * token is not a session. Sign-in itself is openvibe-sdk/sso at /auth.
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: now, exp: now + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const goosely = token({ sub: '7', subject_id: 'usr_01JTESTGOOSELY0000000000000', username: 'goosely', display_name: 'goosely' });

(async () => {
    const asked = [];
    const analytics = {
        source: 'network',
        async channel(name, days) {
            asked.push([name, days]);
            return {
                channel: name, days, totals: { streams: 3, stream_seconds: 3 * 3600, peak_viewers: 41, avg_viewers: 12, unique_chatters: 9, messages: 230, watch_minutes: 2100 },
                daily: [{ day: '2026-10-29', watch_minutes: 900 }, { day: '2026-10-30', watch_minutes: 1200 }],
                streams: [], revenue: { days, transactions: 2, refunded_bits: 0 },
            };
        },
        stats: async () => null, metrics: async () => null, reportStats: () => null,
    };
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }), log: { warn() {}, info() {}, log() {}, error() {} } });
    // The AI ledger (plan L40/L41), answered by hand: the rows of the person the session names.
    const aiAsked = [];
    const aiUsage = {
        async forPerson({ subject, from, group }) {
            aiAsked.push({ subject, from, group });
            if (group === 'model') {
                return {
                    group, source: 'raw',
                    rows: [
                        { key: 'unknown', calls: 1, input_tokens: 50, output_tokens: 10, cost_usd: 0 },
                        { key: 'gemini-2.5-flash', calls: 2, input_tokens: 1200, output_tokens: 580, cost_usd: 0.0531 },
                    ],
                    totals: { calls: 3 },
                };
            }
            return {
                group, source: 'raw',
                rows: [{ key: '2026-10-30', calls: 1, cost_usd: 0.05 }, { key: '2026-10-31', calls: 2, cost_usd: 0.002 }],
                totals: { calls: 3, input_tokens: 1250, output_tokens: 590, cached_tokens: 800, cost_usd: 0.0531, fee_usd: 0.01, charged_usd: 0.06, saved_usd: 0.0017 },
                by_paid_by: { own_key: { calls: 2, charged_usd: 0, fee_usd: 0 }, openvibe_key: { calls: 1, charged_usd: 0.06, fee_usd: 0.01 } },
                insights: ['67% of your calls ran on your own keys, so no fee on those.', 'Your calls cost $0.06, including $0.01 in fees.'],
            };
        },
    };
    const t = await boot({ sso, analytics, aiUsage, billing: { paymentsOpen: async () => true } });
    try {
        await check('signed out: what it is, a sign-in back to /you, private and not indexed', async () => {
            const r = await t.get('/you');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            assert.ok(r.text.includes('Everything you do on OpenVibe, counted for you'));
            assert.ok(r.text.includes('href="/auth/login?next=%2Fyou"'));
            assert.strictEqual(asked.length, 0, 'nothing is read for nobody');
        });

        await check('signed in: their own numbers, a sentence first, then streams, money and The Rundown', async () => {
            const r = await t.get('/you?days=7', { headers: { cookie: `ov_token=${goosely}` } });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.deepStrictEqual(asked[asked.length - 1], ['goosely', 7], 'their own channel, the asked window');
            const html = r.text;
            assert.ok(html.includes('In the last 7 days, goosely, you streamed 3 times for 3 h, with up to 41 viewers at once, had 230 chat messages from 9 people, received 2 payments in Vibes and were written up in The Rundown 1 time.'), 'the sentence');
            assert.ok(html.includes('<h2 id="rp-you-st">Your streams</h2>') && html.includes('Most at once'));
            assert.ok(html.includes('href="/after-show/7"'), 'their after-show reports');
            assert.ok(html.includes('2 payments in Vibes reached you') && html.includes('https://billing.openvibe.network/'), 'money says where the amounts are');
            assert.ok(html.includes('<h2 id="rp-you-rd">In The Rundown</h2>') && html.includes('href="/rundown/t/seattle"'));
            assert.ok(html.includes('aria-current="page">7 days'));
            // Your AI (L40/L41): the person's own ledger, by the session's subject, never a query value.
            assert.deepStrictEqual(aiAsked[aiAsked.length - 1].subject, 'usr_01JTESTGOOSELY0000000000000', 'the session\'s own subject');
            assert.strictEqual(aiAsked[aiAsked.length - 1].from, new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10), 'the window asked for');
            assert.ok(html.includes('<h2 id="rp-you-ai">Your AI</h2>'));
            assert.ok(html.includes('67% of your calls ran on your own keys, so no fee on those.'), 'the first insight leads');
            assert.ok(html.includes('>From cache<') && html.includes('>39%<'), 'the share from cache: 800 of 2,050 input tokens');
            assert.ok(html.includes('<b>Your own keys</b> 2 calls'), 'who paid, in words');
            assert.ok(html.includes('<b>The OpenVibe key</b> 1 call') && html.includes('incl. $0.01 fee'));
            assert.ok(html.includes('href="https://ai.openvibe.services/you"'), 'where the keys are');
            // By model (plan 107): the same ledger, same subject and window, read by model; most calls first.
            const modelAsk = aiAsked.find((a) => a.group === 'model');
            assert.ok(modelAsk, 'the page asks the meter by model');
            assert.strictEqual(modelAsk.subject, 'usr_01JTESTGOOSELY0000000000000');
            assert.strictEqual(modelAsk.from, new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10), 'the same window');
            assert.ok(html.includes('<h3 class="rp-you-sub">By model</h3>') && html.includes('<caption>Your AI calls by model, most calls first</caption>'));
            const flash = html.indexOf('>gemini-2.5-flash<'), unnamed = html.indexOf('>Not named by the site<');
            assert.ok(flash > 0 && unnamed > flash, 'most calls first; a call without a model is named so, not dropped');
            assert.ok(html.includes('data-label="Tokens">1,780<'), 'tokens are input plus output, as the meter counted them');
            assert.ok(html.includes('data-label="Cost">$0.05<') && html.includes('data-label="Cost">$0<'), 'a true zero is $0, the meter\'s own cost');
            // Where the numbers come from, for which days, and when they were read.
            const today = new Date().toISOString().slice(0, 10);
            const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
            assert.ok(html.includes(`From Report\u2019s AI meter, ${fmtDay(modelAsk.from)} to ${fmtDay(today)} (UTC): each call as the meter recorded it. Read <time datetime="${today}`), 'source, window and read time');
            const before = await t.get('/you?days=7&subject=usr_01JSOMEONEELSE00000000000000', { headers: { cookie: `ov_token=${goosely}` } });
            assert.strictEqual(before.status, 200);
            assert.strictEqual(aiAsked[aiAsked.length - 1].subject, 'usr_01JTESTGOOSELY0000000000000', 'a subject in the address changes nothing');
            const pagesSrc = fs.readFileSync(path.join(__dirname, '..', 'server/http/pages.js'), 'utf8');
            assert.match(pagesSrc, /ctx\.aiUsage\.forPerson\(\{ subject, from, to, now: fixedAt, group: 'day' \}\)/, 'the page reads the ledger in-process, by the session\'s subject');
        });

        await check('only the parts with something in them: no streams or money, just The Rundown', async () => {
            const quiet = token({ sub: '8', subject_id: 'usr_01JTESTQUIET00000000000000', username: 'quiet', display_name: 'Quiet' });
            analytics.channel = async () => null;
            const r = await t.get('/you', { headers: { cookie: `ov_token=${quiet}` } });
            assert.ok(r.text.includes('In the last 30 days, Quiet, you were written up in The Rundown 1 time.'));
            assert.ok(!r.text.includes('Most at once') && !r.text.includes('id="rp-you-mo"'), 'no tiles without numbers, no money without payments');
        });

        await check('by model: a failed read says so, never an empty table; past twelve models, a counted More', async () => {
            const views = require('../server/views');
            const ai = { totals: { calls: 20, input_tokens: 100, output_tokens: 100 }, rows: [], by_paid_by: {}, insights: [], source: 'raw' };
            const failed = views.you({ user: { username: 'ai', display_name: 'Ai' }, days: 30, ai, aiModels: { failed: true } });
            assert.ok(failed.includes('Your AI by model did not load this time. Nothing is shown as a zero.'));
            assert.ok(!failed.includes('By model</h3>'), 'no table when the read failed');
            const rows = Array.from({ length: 14 }, (_, i) => ({ key: `model-${String(i).padStart(2, '0')}`, calls: 100 - i, input_tokens: 1, output_tokens: 1, cost_usd: 0 }));
            const many = views.you({ user: { username: 'ai', display_name: 'Ai' }, days: 30, ai, aiModels: { rows } });
            assert.ok(many.includes('>model-11<') && !many.includes('>model-12<'), 'twelve rows, most calls first');
            assert.ok(many.includes('2 more models with fewer calls: <a href="/api/v1/me/ai/usage?group=model">every model as JSON</a>.'));
            const windowed = views.you({ user: { username: 'ai', display_name: 'Ai' }, days: 7, ai, aiModels: { rows }, aiRead: { from: '2026-12-16', to: '2026-12-22', at: '2026-12-22T10:00:00Z' } });
            assert.ok(windowed.includes('href="/api/v1/me/ai/usage?group=model&amp;from=2026-12-16&amp;to=2026-12-22"'), 'the JSON covers the days on the page');
            assert.ok(windowed.includes('From Report\u2019s AI meter, Dec 16, 2026 to Dec 22, 2026 (UTC): each call as the meter recorded it.'));
            const none = views.you({ user: { username: 'ai', display_name: 'Ai' }, days: 30, ai: null, aiModels: { rows: [] } });
            assert.ok(!none.includes('By model') && !none.includes('did not load'), 'no calls, no table and no warning');
        });

        await check('partial-failure: one meter read fails, the other is shown; a failed read is not an empty one', async () => {
            const views = require('../server/views');
            const user = { username: 'ai', display_name: 'Ai' };
            const byModel = { source: 'raw', rows: [{ key: 'gpt-5', calls: 4, input_tokens: 400, output_tokens: 40, cost_usd: 0.02 }] };
            // The page itself: the day read throws, the model read answers.
            const real = aiUsage.forPerson;
            aiUsage.forPerson = async (opts) => {
                if (opts.group === 'day') throw new Error('meter down');
                return byModel;
            };
            try {
                const r = await t.get('/you?days=30', { headers: { cookie: `ov_token=${goosely}` } });
                assert.strictEqual(r.status, 200);
                assert.ok(!r.text.includes('No AI calls in the last'), 'a failed read never says there were no calls');
                assert.ok(r.text.includes('Your AI summary did not load. Nothing is shown as a zero; try again in a minute.'), 'the failed read is marked');
                assert.ok(r.text.includes('>gpt-5<') && r.text.includes('<h3 class="rp-you-sub">By model</h3>'), 'the read that answered is shown');
                // Both fail: said so, never 'no calls'.
                aiUsage.forPerson = async () => { throw new Error('meter down'); };
                const both = await t.get('/you?days=30', { headers: { cookie: `ov_token=${goosely}` } });
                assert.ok(both.text.includes('Your AI summary did not load.') && !both.text.includes('No AI calls in the last'));
            } finally { aiUsage.forPerson = real; }
            // The model read fails, the day read answers: the totals are shown and the table is marked as not loaded.
            const ai = { totals: { calls: 4, input_tokens: 400, output_tokens: 40 }, rows: [], by_paid_by: {}, insights: [], source: 'raw' };
            const modelsDown = views.you({ user, days: 30, ai, aiModels: { failed: true } });
            assert.ok(modelsDown.includes('>Calls<') && modelsDown.includes('Your AI by model did not load this time. Nothing is shown as a zero.'));
            // Both answered, the model read had no rows: that is said, apart from a failure.
            const emptyModels = views.you({ user, days: 30, ai, aiModels: { source: 'raw', rows: [] } });
            assert.ok(emptyModels.includes('By model, the meter has no calls for these days.') && !emptyModels.includes('did not load'));
            // The day read failed and the model read answered with no rows: a verified empty sibling, the failure marked.
            const dayDownEmpty = views.you({ user, days: 30, ai: { failed: true }, aiModels: { source: 'raw', rows: [] } });
            assert.ok(dayDownEmpty.includes('Your AI summary did not load.') && dayDownEmpty.includes('By model, the meter has no calls for these days.'));
            assert.ok(!dayDownEmpty.includes('No AI calls in the last'));
            // The day read answered with no calls and the model read failed: no calls, and the failed read still marked.
            const dayEmptyModelsDown = views.you({ user, days: 30, ai: { totals: { calls: 0 }, rows: [], by_paid_by: {}, insights: [], source: 'raw' }, aiModels: { failed: true } });
            assert.ok(dayEmptyModelsDown.includes('No AI calls in the last 30 days.'), 'the day read that answered is shown');
            assert.ok(dayEmptyModelsDown.includes('Your AI by model did not load this time. Nothing is shown as a zero.'), 'the failed model read is marked');
            // Both answered empty: the plain sentence, no warning.
            const bothEmpty = views.you({ user, days: 30, ai: { totals: { calls: 0 }, rows: [], by_paid_by: {}, insights: [], source: 'raw' }, aiModels: { source: 'raw', rows: [] } });
            assert.ok(bothEmpty.includes('No AI calls in the last 30 days.') && !bothEmpty.includes('did not load'));
            // Main's rule for a summary out of step with a sibling read: the day read answered none, the model read found
            // calls a moment later. It says the summary has not counted them, never "No AI calls" above a model row.
            const empty = { totals: { calls: 0 }, rows: [], by_paid_by: {}, insights: [], source: 'raw' };
            const behind = views.you({ user, days: 30, ai: empty, aiModels: byModel });
            assert.ok(behind.includes('The summary of the last 30 days has not counted these calls yet.') && !behind.includes('No AI calls in the last'));
            assert.ok(behind.includes('>gpt-5<'), 'the model row is kept');
            // By model and the largest jobs are two reads of their own: both show beside the totals, each failure said.
            const big = { from: '2026-12-01', to: '2026-12-30', calls: [{ day: '2026-12-20', model: 'gpt-5', site: 'codes', cost_usd: 0.42, charged_usd: 0 }] };
            const both2 = views.you({ user, days: 30, ai, aiModels: byModel, largest: big });
            assert.ok(both2.includes('<h3 class="rp-you-sub">By model</h3>') && both2.includes('id="rp-you-big"'), 'both tables');
            assert.ok(both2.indexOf('By model</h3>') < both2.indexOf('id="rp-you-big"'), 'by model first, then the largest jobs');
            const bothDown = views.you({ user, days: 30, ai, aiModels: { failed: true }, largest: { failed: true } });
            assert.ok(bothDown.includes('Your AI by model did not load this time.') && bothDown.includes('Your largest jobs did not load.'));
        });

        await check('largest jobs read the page\'s fixed window: both ends and the clock, like the other meter reads', async () => {
            const asked = [];
            const realLargest = aiUsage.largestForPerson;
            aiUsage.largestForPerson = async (opts) => { asked.push({ ...opts }); return { from: opts.from, to: opts.to, calls: [] }; };
            try {
                const r = await t.get('/you?days=7', { headers: { cookie: `ov_token=${goosely}` } });
                assert.strictEqual(r.status, 200);
                assert.strictEqual(asked.length, 1, 'one largest read');
                assert.strictEqual(asked[0].subject, 'usr_01JTESTGOOSELY0000000000000', 'the session\'s subject');
                assert.strictEqual(asked[0].to, new Date().toISOString().slice(0, 10), 'the page\'s last day');
                assert.strictEqual(asked[0].from, new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10), 'the page\'s first day');
                assert.ok(Number.isFinite(asked[0].now), 'the page\'s clock, fixed once');
            } finally { if (realLargest) aiUsage.largestForPerson = realLargest; else delete aiUsage.largestForPerson; }
        });

        await check('window-provenance: 7/30/90 page and its JSON keep one fixed window across UTC midnight, read time from the meter', async () => {
            const ledger = require('../server/analytics/ai-usage');
            const DAY = 86400000;
            const midnight = Math.ceil(Date.now() / DAY) * DAY;
            let clock = midnight - 300;
            const asked = [];
            // The meter's own window rule (personRange) on its own clock; each read takes a moment and crosses midnight.
            const meter = {
                async forPerson(opts) {
                    clock += 200;
                    asked.push({ ...opts });
                    const range = ledger.personRange({ from: opts.from, to: opts.to, now: opts.now != null ? opts.now : clock });
                    return {
                        group: opts.group, source: 'raw', range, read_at: new Date(clock).toISOString(),
                        rows: opts.group === 'model'
                            ? Array.from({ length: 13 }, (_, i) => ({ key: `m-${String(i).padStart(2, '0')}`, calls: 20 - i, input_tokens: 1, output_tokens: 1, cost_usd: 0.01 }))
                            : [{ key: range.to, calls: 3 }],
                        totals: { calls: 3, input_tokens: 10, output_tokens: 10, cost_usd: 0.01 }, by_paid_by: {}, insights: ['x'],
                    };
                },
            };
            const s2 = await boot({ sso, analytics, aiUsage: meter, now: () => clock });
            const tok = token({ sub: '7', subject_id: 'usr_01JTESTGOOSELY0000000000000', username: 'goosely', display_name: 'goosely', exp: Math.floor(midnight / 1000) + 3600 });
            try {
                for (const days of [7, 30, 90]) {
                    clock = midnight - 300;
                    asked.length = 0;
                    const pageDay = new Date(clock).toISOString().slice(0, 10);
                    const fromDay = new Date(clock - (days - 1) * DAY).toISOString().slice(0, 10);
                    const r = await s2.get(`/you?days=${days}`, { headers: { cookie: `ov_token=${tok}` } });
                    assert.strictEqual(r.status, 200, r.text.slice(0, 200));
                    const reads = asked.filter((a) => a.group === 'day' || a.group === 'model');
                    assert.strictEqual(reads.length, 2, 'two meter reads');
                    for (const a of reads) {
                        assert.strictEqual(a.from, fromDay, `${days}: the page's first day`);
                        assert.strictEqual(a.to, pageDay, `${days}: the page's last day, even when the read lands after midnight`);
                    }
                    assert.ok(clock > midnight, 'the reads did cross UTC midnight');
                    const q = `from=${fromDay}&amp;to=${pageDay}`;
                    assert.ok(r.text.includes(`href="/api/v1/me/ai/usage?${q}"`), `${days}: As JSON carries the page's window`);
                    assert.ok(r.text.includes(`href="/api/v1/me/ai/usage?group=model&amp;${q}"`), `${days}: every model as JSON carries it too`);
                    const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
                    assert.ok(r.text.includes(`From Report\u2019s AI meter, ${fmtDay(fromDay)} to ${fmtDay(pageDay)} (UTC)`), `${days}: the window shown is the one read`);
                    assert.ok(r.text.includes(`Read <time datetime="${new Date(clock).toISOString()}"`), `${days}: read time is when the meter answered, not when the page began`);
                    // Following the link after midnight answers the same days.
                    const href = `/api/v1/me/ai/usage?group=model&${q.replace('&amp;', '&')}`;
                    asked.length = 0;
                    const j = await s2.get(href, { headers: { cookie: `ov_token=${tok}` } });
                    assert.strictEqual(j.status, 200, j.text.slice(0, 200));
                    assert.strictEqual(asked[0].from, fromDay);
                    assert.strictEqual(asked[0].to, pageDay, `${days}: the JSON answers the page's last day, not the new one`);
                    const body = j.json();
                    assert.ok(!('range' in body) && !('read_at' in body) && !('evidence' in body), 'the JSON body stays the published contract');
                }
            } finally { await s2.close(); }
        });

        await check('someone with nothing yet gets a plain sentence', async () => {
            const views = require('../server/views');
            const html = views.you({ user: { username: 'new', display_name: 'New' }, days: 30 });
            assert.ok(html.includes('Nothing to count for you in the last 30 days yet. Go live, and every stream gets its own report here.'));
        });

        await check('a service token or a forged one is not a session', async () => {
            const svc = token({ sub: 'svc:live', actor_type: 'service', username: 'goosely' });
            assert.ok((await t.get('/you', { headers: { cookie: `ov_token=${svc}` } })).text.includes('Sign in to see yours'));
            const forged = goosely.slice(0, -4) + 'AAAA';
            assert.ok((await t.get('/you', { headers: { cookie: `ov_token=${forged}` } })).text.includes('Sign in to see yours'));
        });

        await check('sign-in lives at /auth, and the navbar knows it', async () => {
            const login = await t.get('/auth/login?next=/you');
            assert.strictEqual(login.status, 302);
            assert.match(login.headers.get('location'), /^https:\/\/openvibe\.network\/oauth\/authorize\?.*client_id=report/);
            const page = await t.get('/stats');
            assert.ok(page.text.includes('"loginUrl":"/auth/login?next={path}"') && page.text.includes('"href":"/you"'));
            assert.strictEqual(page.headers.get('cache-control'), 'public, max-age=120', 'public pages stay public');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
