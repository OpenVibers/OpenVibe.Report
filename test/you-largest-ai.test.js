'use strict';
/**
 * Your largest AI jobs on /you (plan 107): the costliest single calls of the chosen days, read from the raw AI
 * records of the person the session names. Each row shows the cost, model, site and day the meter recorded; a call
 * with no model or site says "Not named", a call with no recorded cost is not listed, another person's calls never
 * appear, and a failed read says so instead of showing an empty table.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const ledger = require('../server/analytics/ai-usage');
const views = require('../server/views');

const NOW = Date.parse('2026-10-31T12:00:00.000Z');
const A = 'usr_01JTESTPERSONA0000000000000';
const B = 'usr_01JTESTPERSONB0000000000000';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network', 'openvibe.report'], iat: now, exp: now + 3600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const alice = token({ sub: '1', subject_id: A, username: 'alice', display_name: 'Alice' });
const sso = createSsoClient({
    site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
    networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    log: { warn() {}, info() {}, log() {}, error() {} },
});
const analytics = { source: 'network', channel: async () => null, stats: async () => null, metrics: async () => null, reportStats: () => null };

/** The "Your largest AI jobs" part of a page, up to the next section. */
const largestPart = (html) => {
    const at = html.indexOf('id="rp-you-big"');
    return at < 0 ? '' : html.slice(at, html.indexOf('</section>', at));
};

(async () => {
    const t = await boot({ db: true, now: () => NOW, sso, analytics });
    const store = t.ctx.store;
    let seq = 0;
    const addCall = (p = {}) => store.tx((tx) => ledger.recordUsage(tx, {
        system: 'ai', run_id: `run_${String(++seq).padStart(4, '0')}`, subject: A,
        attribution: 'site:design', surface: 'ai.generate', provider: 'anthropic', model: 'claude-sonnet-4-5',
        paid_by: 'own_key', input: 100, output: 10, list_cost_usd: 0.01, price_source: 'models', at: '2026-10-31T10:00:00.000Z',
        ...p,
    }));
    try {
        await addCall({ at: '2026-10-30T09:00:00.000Z', attribution: 'site:codes', model: 'gpt-5', provider: 'openai', input: 40000, output: 12000, list_cost_usd: 0.42 });
        await addCall({ at: '2026-10-29T09:00:00.000Z', list_cost_usd: 0.0021 });
        await addCall({ at: '2026-10-28T09:00:00.000Z', attribution: '', model: null, provider: null, paid_by: 'openvibe_key', list_cost_usd: 0.05, charged_usd: 0.06, fee_usd: 0.01 });
        await addCall({ at: '2026-10-27T09:00:00.000Z', model: 'free-model', list_cost_usd: 0 });
        await addCall({ at: '2026-10-10T09:00:00.000Z', model: 'old-in-30-days', list_cost_usd: 0.9 });
        await addCall({ subject: B, at: '2026-10-31T11:00:00.000Z', model: 'gemini-bob', attribution: 'site:bobsite', list_cost_usd: 9 });

        await check('the costliest calls of the person, costliest first, as recorded', async () => {
            const r = await ledger.personLargest(store, { subject: A, from: '2026-10-25', now: NOW });
            assert.strictEqual(r.from, '2026-10-25');
            assert.strictEqual(r.to, '2026-10-31');
            assert.deepStrictEqual(r.calls.map((c) => c.cost_usd), [0.42, 0.05, 0.0021], 'a call with no cost is not a job');
            assert.deepStrictEqual(r.calls[0], { day: '2026-10-30', site: 'codes', model: 'gpt-5', provider: 'openai', cost_usd: 0.42, charged_usd: 0, input_tokens: 40000, output_tokens: 12000, cached_tokens: 0 });
            assert.strictEqual(r.calls[1].model, null, 'no model is no model');
            assert.strictEqual(r.calls[1].site, null, 'no site is no site');
            assert.ok(!JSON.stringify(r).includes('gemini-bob'), 'another person is never in it');
            assert.strictEqual((await ledger.personLargest(store, { subject: A, from: '2026-10-25', limit: 1, now: NOW })).calls.length, 1);
            await assert.rejects(() => ledger.personLargest(store, { from: '2026-10-25', now: NOW }), TypeError);
        });

        await check('the raw records only reach back 90 days, and the answer says where it starts', async () => {
            const r = await ledger.personLargest(store, { subject: A, from: '2026-01-01', now: NOW });
            assert.strictEqual(r.from, '2026-08-02');
        });

        await check('/you shows the 7-day jobs with model, site and day, and only the session\'s own', async () => {
            const r = await t.get('/you?days=7&subject=' + B, { headers: { cookie: `ov_token=${alice}` } });
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            const part = largestPart(r.text);
            assert.ok(part.includes('Your largest AI jobs'), 'the part is there');
            const order = ['$0.42', '$0.05', '$0.0021'].map((x) => part.indexOf(x));
            assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'costliest first: ' + order);
            assert.ok(part.includes('>gpt-5<') && part.includes('>codes<') && part.includes('>Oct 30<') && part.includes('>52k<'), 'model, site, day and tokens');
            assert.ok(part.includes('>Not named<'), 'a call that named no model or site says so');
            assert.ok(part.includes('from Oct 25 to Oct 31 (UTC)'), 'the window it read');
            assert.ok(!part.includes('free-model') && !part.includes('old-in-30-days'), 'no zero-cost call and nothing outside the days');
            assert.ok(!r.text.includes('gemini-bob') && !r.text.includes('bobsite'), 'a subject in the address changes nothing');
        });

        await check('list cost and the actual charge are two labelled columns, as the meter recorded each', async () => {
            const r = await t.get('/you?days=7', { headers: { cookie: `ov_token=${alice}` } });
            const part = largestPart(r.text);
            assert.ok(part.includes('>List cost</th>') && part.includes('>Charged</th>'), 'both columns are named');
            assert.ok(!part.includes('>Cost</th>'), 'no bare "Cost" that could be either');
            assert.ok(part.includes('data-label="List cost">$0.05<') && part.includes('data-label="Charged">$0.06<'), 'the OpenVibe-key call: worth $0.05, charged $0.06');
            assert.ok(part.includes('data-label="List cost">$0.42<') && /data-label="Charged">\$0</.test(part), 'an own-key call: worth $0.42, charged $0');
            assert.ok(part.includes('List cost is what the call was worth') && part.includes('Charged is what the meter recorded as charged'), 'the words say which is which');
        });

        await check('summary-unavailable-largest-present: a failed summary says so and keeps the largest jobs', async () => {
            const real = t.ctx.aiUsage.forPerson;
            t.ctx.aiUsage.forPerson = async () => { throw new Error('database gone'); };
            try {
                const r = await t.get('/you?days=7', { headers: { cookie: `ov_token=${alice}` } });
                assert.strictEqual(r.status, 200, r.text);
                assert.ok(!r.text.includes('No AI calls'), 'a failed read is not "none"');
                assert.ok(r.text.includes('Your AI summary did not load. Nothing is shown as a zero'), 'it says the summary did not load');
                const part = largestPart(r.text);
                assert.ok(part.includes('$0.42') && part.includes('>gpt-5<'), 'the largest jobs it did read are still shown');
            } finally {
                t.ctx.aiUsage.forPerson = real;
            }
            // The same in the view: summary failed, largest jobs answered.
            const html = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai: { failed: true }, largest: { from: '2026-10-25', to: '2026-10-31', calls: [{ day: '2026-10-30', model: 'gpt-5', site: 'codes', cost_usd: 0.42, charged_usd: 0 }] } });
            assert.ok(!html.includes('No AI calls') && largestPart(html).includes('>gpt-5<'));
            // Both failed: each says so; neither is a zero.
            const both = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai: { failed: true }, largest: { failed: true } });
            assert.ok(both.includes('Your AI summary did not load') && largestPart(both).includes('Your largest jobs did not load'));
        });

        await check('a summary with no calls still shows jobs the raw records answered', async () => {
            const html = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai: { totals: { calls: 0 }, rows: [] }, largest: { from: '2026-10-25', to: '2026-10-31', calls: [{ day: '2026-10-30', model: 'gpt-5', site: 'codes', cost_usd: 0.42, charged_usd: 0 }] } });
            assert.ok(largestPart(html).includes('>gpt-5<'), 'the returned row is not dropped');
            const quiet = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai: { totals: { calls: 0 }, rows: [] }, largest: { from: '2026-10-25', to: '2026-10-31', calls: [] } });
            assert.ok(quiet.includes('No AI calls in the last 7 days') && largestPart(quiet) === '', 'nothing at all says nothing twice');
        });

        await check('zero-summary-valid-largest: a zero summary with a largest row never says "No AI calls" above it', async () => {
            const user = { username: 'alice', display_name: 'Alice' };
            const empty = { totals: { calls: 0 }, rows: [], by_paid_by: {}, insights: [] };
            const row = { day: '2026-10-30', model: 'gpt-5', site: 'codes', cost_usd: 0.42, charged_usd: 0 };
            const html = views.you({ user, days: 7, ai: empty, largest: { from: '2026-10-25', to: '2026-10-31', calls: [row] } });
            assert.ok(!html.includes('No AI calls'), 'no empty statement above a call');
            assert.ok(html.includes('The summary of the last 7 days has not counted these calls yet'), 'it says the summary is out of step');
            assert.ok(largestPart(html).includes('>gpt-5<') && largestPart(html).includes('$0.42'), 'the row is kept');
            const noTotals = views.you({ user, days: 7, ai: null, largest: { from: '2026-10-25', to: '2026-10-31', calls: [row] } });
            assert.ok(!noTotals.includes('No AI calls') && largestPart(noTotals).includes('>gpt-5<'), 'no totals at all is the same');
            // Through the page: the summary read answered zero, the largest read after it found the calls.
            const real = t.ctx.aiUsage.forPerson;
            t.ctx.aiUsage.forPerson = async () => empty;
            try {
                const r = await t.get('/you?days=7', { headers: { cookie: `ov_token=${alice}` } });
                assert.strictEqual(r.status, 200, r.text);
                assert.ok(!r.text.includes('No AI calls'), 'no contradictory empty statement');
                assert.ok(largestPart(r.text).includes('>gpt-5<'), 'the returned row is kept');
                assert.ok(largestPart(r.text).includes('/api/v1/me/ai/largest?from=2026-10-25&amp;to=2026-10-31'), 'and its JSON link');
            } finally {
                t.ctx.aiUsage.forPerson = real;
            }
            // Zero and no rows stays "No AI calls"; a failed largest read beside it says that read failed.
            const quiet = views.you({ user, days: 7, ai: empty, largest: { from: '2026-10-25', to: '2026-10-31', calls: [] } });
            assert.ok(quiet.includes('No AI calls in the last 7 days') && !quiet.includes('has not counted'));
            const failedBig = views.you({ user, days: 7, ai: empty, largest: { failed: true } });
            assert.ok(failedBig.includes('No AI calls in the last 7 days') && largestPart(failedBig).includes('did not load'));
        });

        await check('a read that failed says so; no recorded cost says so', async () => {
            const ai = { totals: { calls: 2 }, rows: [], by_paid_by: {}, insights: [] };
            const failed = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai, largest: { failed: true } });
            assert.ok(largestPart(failed).includes('did not load. Nothing is shown as a zero'));
            assert.ok(!largestPart(failed).includes('<table'), 'no empty table');
            const none = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai, largest: { from: '2026-10-25', to: '2026-10-31', calls: [] } });
            assert.ok(largestPart(none).includes('No call from Oct 25 to Oct 31 (UTC) has a cost recorded yet.'));
            const unwired = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai });
            assert.strictEqual(largestPart(unwired), '', 'not read, not shown');
            // Main's /you rule (Your AI accounts): a part that is not wired is null and shows nothing.
            const unread = views.you({ user: { username: 'alice', display_name: 'Alice' }, days: 7, ai, largest: null });
            assert.strictEqual(largestPart(unread), '', 'null is not wired, not a failed read');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
