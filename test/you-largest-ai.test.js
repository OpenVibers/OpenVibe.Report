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
        await addCall({ at: '2026-10-28T09:00:00.000Z', attribution: '', model: null, provider: null, list_cost_usd: 0.05 });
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

        await check('when the AI reads fail on /you the page says they did not load, never "No AI calls"', async () => {
            const real = { forPerson: t.ctx.aiUsage.forPerson, largestForPerson: t.ctx.aiUsage.largestForPerson };
            const asAlice = { headers: { cookie: `ov_token=${alice}` } };
            try {
                // The database went away: both reads of the same ledger fail together.
                t.ctx.aiUsage.forPerson = async () => { throw new Error('database went away'); };
                t.ctx.aiUsage.largestForPerson = async () => { throw new Error('database went away'); };
                const both = await t.get('/you?days=7', asAlice);
                assert.strictEqual(both.status, 200, both.text);
                assert.ok(!/No AI calls in the last/.test(both.text), 'a failed read is not "no calls"');
                assert.match(both.text, /Your AI did not load/);
                assert.ok(largestPart(both.text).includes('did not load. Nothing is shown as a zero'), 'the largest jobs say they did not load');
                // Only the meter's totals failed: the largest jobs that did load are still shown.
                t.ctx.aiUsage.largestForPerson = real.largestForPerson;
                const one = await t.get('/you?days=7', asAlice);
                assert.ok(!/No AI calls in the last/.test(one.text));
                assert.ok(largestPart(one.text).includes('>gpt-5<'), 'the rows that loaded');
            } finally { Object.assign(t.ctx.aiUsage, real); }
            const back = await t.get('/you?days=7', asAlice);
            assert.ok(!/did not load/.test(back.text), 'a read that works shows no failure');
        });

        await check('zero-summary-largest-present: a zero summary with a largest row keeps the row and never says "No AI calls"', async () => {
            const real = { forPerson: t.ctx.aiUsage.forPerson };
            try {
                // The summary was read before a new call was recorded; the largest read came after it.
                t.ctx.aiUsage.forPerson = async () => ({ totals: { calls: 0 }, rows: [], by_paid_by: {}, insights: [] });
                const r = await t.get('/you?days=7', { headers: { cookie: `ov_token=${alice}` } });
                assert.strictEqual(r.status, 200, r.text);
                assert.ok(!/No AI calls in the last/.test(r.text), 'no contradictory empty statement');
                const part = largestPart(r.text);
                assert.ok(part.includes('>gpt-5<') && part.includes('$0.42'), 'the returned row is kept');
                assert.ok(part.includes('/api/v1/me/ai/largest'), 'and its JSON link');
            } finally { Object.assign(t.ctx.aiUsage, real); }
            const empty = { totals: { calls: 0 }, rows: [], by_paid_by: {}, insights: [] };
            const user = { username: 'alice', display_name: 'Alice' };
            const quiet = views.you({ user, days: 7, ai: empty, largest: { from: '2026-10-25', to: '2026-10-31', calls: [] } });
            assert.ok(/No AI calls in the last 7 days/.test(quiet), 'zero and no rows is still "No AI calls"');
            const failedBig = views.you({ user, days: 7, ai: empty, largest: { failed: true } });
            assert.ok(/No AI calls in the last 7 days/.test(failedBig) && !failedBig.includes('rp-you-big'), 'a failed largest read changes nothing here');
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
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
