'use strict';
/**
 * Your AI accounts on /you (plan 107): each key or plan that paid for the person's calls, what those calls were worth
 * at the prices they were priced with, what the meter says was charged, and where the prices came from (source and
 * days). Read from the raw AI records of the person the session names, never from the address; a call without a price
 * is counted apart and never shown as $0; a failed read says so instead of an empty table.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const ledger = require('../server/analytics/ai-usage');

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
const bob = token({ sub: '2', subject_id: B, username: 'bob', display_name: 'Bob' });
const sso = createSsoClient({
    site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
    networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    log: { warn() {}, info() {}, log() {}, error() {} },
});

/** The "Your AI accounts" section of a page, or '' when there is none. */
const section = (html) => { const m = html.match(/<section aria-labelledby="rp-you-acc">[\s\S]*?<\/section>/); return m ? m[0] : ''; };
/** The table's rows as [account, calls, worth, charged, prices], in page order. */
const rowsOf = (html) => [...html.matchAll(/<tr><th scope="row"[^>]*>([^<]*)<\/th>((?:<td[^>]*>[^<]*<\/td>)+)<\/tr>/g)]
    .map((m) => [m[1], ...[...m[2].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((c) => c[1])]);

(async () => {
    const t = await boot({ db: true, now: () => NOW, sso });
    const store = t.ctx.store;
    let seq = 0;
    const addCall = (p = {}) => store.tx((tx) => ledger.recordUsage(tx, {
        system: 'ai', run_id: `run_${String(++seq).padStart(4, '0')}`, subject: A, attribution: 'site:design', surface: 'ai.generate',
        provider: 'anthropic', model: 'claude-sonnet-4-5', paid_by: 'plan', paid_by_detail: 'claude-max', input: 100, output: 10,
        list_cost_usd: 0.25, charged_usd: 0, fee_usd: 0, price_source: 'models', price_date: '2026-10-20', outcome: 'succeeded',
        at: '2026-10-30T10:00:00.000Z', ...p,
    }));
    try {
        // Alice: two plan calls priced from typed model rows on two days; one OpenVibe-key call on flat rates with a fee;
        // one own-key call on AI's list and one with no price; a call from the release before prices were sent (no
        // source, no cost, no detail); a plan call older than the 90 days the raw records keep. Bob's org key.
        await addCall({ at: '2026-10-29T10:00:00.000Z', list_cost_usd: 0.3, price_date: '2026-10-20' });
        await addCall({ at: '2026-10-30T10:00:00.000Z', list_cost_usd: 0.2, price_date: '2026-10-28' });
        await addCall({ paid_by: 'openvibe_key', paid_by_detail: null, list_cost_usd: 0.05, charged_usd: 0.06, fee_usd: 0.01, price_source: 'flat', price_date: '2026-10-01' });
        await addCall({ paid_by: 'own_key', paid_by_detail: 'anthropic ...a1b2', list_cost_usd: 0.01, price_source: 'pricing', price_date: '2026-10-15' });
        await addCall({ paid_by: 'own_key', paid_by_detail: 'anthropic ...a1b2', list_cost_usd: 0, price_source: '', price_date: null });
        await addCall({ paid_by: 'own_machine', paid_by_detail: null, list_cost_usd: 0, price_source: '', price_date: null });
        await addCall({ at: '2026-07-01T10:00:00.000Z', list_cost_usd: 7, price_date: '2026-06-30' });
        await addCall({ subject: B, paid_by: 'org_key', paid_by_detail: 'bob-org', list_cost_usd: 9, charged_usd: 9, price_source: 'pricing', price_date: '2026-10-30' });

        await check('the meter read: per account, priced apart from unpriced, raw window from the 90-day floor', async () => {
            const read = await t.ctx.aiUsage.accountsForPerson({ subject: A, from: '2026-01-01' });
            assert.strictEqual(read.source, 'raw');
            assert.strictEqual(read.from, '2026-08-02', 'the raw records start 90 days before today');
            assert.strictEqual(read.to, '2026-10-31');
            assert.strictEqual(read.read_at, new Date(NOW).toISOString());
            assert.deepStrictEqual(read.accounts.map((a) => [a.paid_by, a.detail, a.calls, a.priced_calls, a.unpriced_calls, a.value_usd, a.charged_usd, a.fee_usd]), [
                ['plan', 'claude-max', 2, 2, 0, 0.5, 0, 0],
                ['openvibe_key', null, 1, 1, 0, 0.05, 0.06, 0.01],
                ['own_key', 'anthropic ...a1b2', 2, 1, 1, 0.01, 0, 0],
                ['own_machine', null, 1, 0, 1, null, 0, 0],
            ], 'the July call is past the floor; an unpriced call is not a $0 value');
            assert.deepStrictEqual(read.accounts[0].prices, [{ source: 'models', calls: 2, first_day: '2026-10-20', last_day: '2026-10-28' }]);
            assert.deepStrictEqual(read.accounts[3].prices, []);
            assert.ok(!JSON.stringify(read).includes('bob-org'), 'another person never appears');
        });

        await check('/you shows each account, its worth, the charge and where the prices came from', async () => {
            const r = await t.get(`/you?days=30&subject=${B}`, { headers: { cookie: `ov_token=${alice}` } });
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            const html = section(r.text);
            assert.ok(html, 'the section is on the page');
            assert.deepStrictEqual(rowsOf(html), [
                ['Your plan · claude-max', '2', '$0.50', '$0', 'Typed model prices (2026-10-20 to 2026-10-28)'],
                ['The OpenVibe key', '1', '$0.05', '$0.06 incl. $0.01 fee', 'Flat rates (2026-10-01)'],
                ['Your own keys · anthropic ...a1b2', '2', '$0.01 (1 call not priced)', '$0', 'AI’s price list (2026-10-15)'],
                ['Your own machine', '1', 'No price', '$0', 'No price'],
            ]);
            assert.ok(html.includes("From Report's AI meter, 2026-10-02 to 2026-10-31 (UTC)"), 'the window');
            assert.ok(html.includes('Read 2026-10-31 12:00 UTC.'), 'the read time');
            assert.ok(html.includes('OpenVibe.Billing keeps the receipts'));
            for (const leak of ['bob-org', '$9']) assert.ok(!r.text.includes(leak), 'the address cannot name another person: ' + leak);
        });

        await check('two people at once each see only their own accounts', async () => {
            const [ra, rb] = await Promise.all([
                t.get('/you?days=7', { headers: { cookie: `ov_token=${alice}` } }),
                t.get('/you?days=7', { headers: { cookie: `ov_token=${bob}` } }),
            ]);
            assert.deepStrictEqual(rowsOf(section(rb.text)).map((x) => x[0]), ['Your organisation’s key · bob-org']);
            assert.ok(!section(ra.text).includes('bob-org'));
            assert.strictEqual(rowsOf(section(ra.text)).length, 4);
        });

        await check('a call OpenVibe.AI could not price is not priced, whatever price_source it carries', async () => {
            // OpenVibe.AI's pricesOf() answers 'no cache price' whenever a cache card is not typed, also when there is
            // no rate card at all (a free provider, an own key with no AI_PRICING_JSON): the tokens are then $0.
            // A card whose own source is unverified:unpriced answers 'unpriced'. Neither is a $0 price.
            const D = 'usr_01JTESTPERSOND0000000000000';
            await addCall({ subject: D, paid_by: 'own_key', paid_by_detail: 'openai ...c3d4', list_cost_usd: 0, price_source: 'no cache price', price_date: '2026-10-25' });
            await addCall({ subject: D, paid_by: 'own_key', paid_by_detail: 'openai ...c3d4', list_cost_usd: 0, price_source: 'unpriced', price_date: null });
            await addCall({ subject: D, paid_by: 'own_key', paid_by_detail: 'openai ...c3d4', list_cost_usd: 0.04, price_source: 'no cache price', price_date: '2026-10-21' });
            await addCall({ subject: D, paid_by: 'free_tier', paid_by_detail: 'gemini <b>free</b>', list_cost_usd: 0, price_source: 'no cache price', price_date: null });
            // A typed $0 price is a price.
            await addCall({ subject: D, paid_by: 'plan', paid_by_detail: 'claude-max', list_cost_usd: 0, price_source: 'models', price_date: '2026-10-19' });
            const read = await t.ctx.aiUsage.accountsForPerson({ subject: D });
            const by = Object.fromEntries(read.accounts.map((a) => [a.paid_by, a]));
            assert.deepStrictEqual([by.own_key.calls, by.own_key.priced_calls, by.own_key.unpriced_calls, by.own_key.value_usd], [3, 1, 2, 0.04]);
            assert.deepStrictEqual(by.own_key.prices, [{ source: 'no cache price', calls: 1, first_day: '2026-10-21', last_day: '2026-10-21' }], 'the dates are the priced calls\u2019 own');
            assert.deepStrictEqual([by.free_tier.priced_calls, by.free_tier.unpriced_calls, by.free_tier.value_usd, by.free_tier.prices], [0, 1, null, []]);
            assert.deepStrictEqual([by.plan.priced_calls, by.plan.value_usd], [1, 0]);
            const dave = token({ sub: '4', subject_id: D, username: 'dave', display_name: 'Dave' });
            const html = section((await t.get('/you', { headers: { cookie: `ov_token=${dave}` } })).text);
            const rows = Object.fromEntries(rowsOf(html).map((x) => [x[0], x]));
            assert.deepStrictEqual(rows['Your own keys · openai ...c3d4'].slice(2), ['$0.04 (2 calls not priced)', '$0', 'Prices without a typed cache price (2026-10-21)']);
            assert.deepStrictEqual(rows['Free tiers · gemini &lt;b&gt;free&lt;/b&gt;'].slice(2), ['No price', '$0', 'No price']);
            assert.ok(!html.includes('<b>free'), 'a key name is text, never markup');
        });

        await check('the accounts read keeps main\u2019s note on what counts as priced beside the one shared rule', async () => {
            // The rule moved into PRICED_SQL; the reason why 'no cache price' and 'unpriced' are priced only by a cost
            // stays written where the accounts table applies it, so a later edit of the rule sees why.
            const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server/analytics/ai-usage.js'), 'utf8');
            const at = src.indexOf('async function personAccounts(');
            const body = src.slice(at, src.indexOf('\n}\n', at));
            assert.ok(body.includes("// Priced: a typed source (a $0 typed price is a price) or a recorded cost. OpenVibe.AI also names 'no cache"), 'the priced rule is explained');
            assert.ok(body.includes("// price' and 'unpriced' when it had no rate card or an unpriced one; those calls are only priced by a cost."), 'the unpriced sources are named');
            assert.ok(/const pricedSql = PRICED_SQL;/.test(body), 'the accounts table and the meter\u2019s evidence share one rule');
        });

        await check('one rule on /you: the accounts table and the meter\u2019s evidence agree on which calls were priced', async () => {
            // The two tables on one page judge a call the same way: typed source or a recorded cost is priced, nothing else.
            const E = 'usr_01JTESTPERSONE0000000000000';
            await addCall({ subject: E, paid_by: 'own_key', paid_by_detail: 'openai ...e5f6', model: 'm-zero', input: 0, output: 0, list_cost_usd: 0, price_source: 'no cache price', price_date: null });
            await addCall({ subject: E, paid_by: 'own_key', paid_by_detail: 'openai ...e5f6', model: 'm-cost', list_cost_usd: 0.03, price_source: 'unpriced', price_date: '2026-10-29' });
            await addCall({ subject: E, paid_by: 'own_key', paid_by_detail: 'openai ...e5f6', model: 'm-typed', list_cost_usd: 0, price_source: 'flat', price_date: '2026-10-29' });
            const window = { subject: E, from: '2026-10-25', to: '2026-10-31' };
            const acc = await t.ctx.aiUsage.accountsForPerson(window);
            const byModel = await t.ctx.aiUsage.forPerson({ ...window, group: 'model' });
            assert.deepStrictEqual(acc.accounts.map((a) => [a.calls, a.priced_calls, a.unpriced_calls]), [[3, 2, 1]]);
            assert.strictEqual(byModel.evidence.totals.unpriced_calls, acc.accounts[0].unpriced_calls, 'the same count of unpriced calls');
            assert.strictEqual(byModel.evidence.rows['m-zero'].unpriced_calls, 1, 'a $0 under no typed source is not a verified $0');
            assert.strictEqual(byModel.evidence.rows['m-cost'].unpriced_calls, 0, 'a recorded cost is a price, whatever the label');
            assert.strictEqual(byModel.evidence.rows['m-typed'].unpriced_calls, 0, 'a typed $0 is a price');
            const erin = token({ sub: '5', subject_id: E, username: 'erin', display_name: 'Erin' });
            const html = (await t.get('/you?days=7', { headers: { cookie: `ov_token=${erin}` } })).text;
            const models = html.slice(html.indexOf('By model'));
            assert.ok(/data-label="Model"[^>]*>m-zero<[\s\S]*?data-label="Cost">No price</.test(models), 'the model table says No price for it');
            assert.ok(rowsOf(section(html))[0][2].includes('(1 call not priced)'), 'and so does the accounts table');
        });

        await check('one window on /you: the accounts read is told the page\u2019s days and clock, its read time is the answer\u2019s', async () => {
            // The page fixes its window just before UTC midnight; each meter read lands after it.
            let clock = Date.parse('2026-10-30T23:59:59.900Z');
            const meter = ledger.createAiUsage({ store, now: () => clock });
            const asked = [];
            const late = (fn) => async (opts) => { asked.push({ ...opts }); clock = Date.parse('2026-10-31T00:00:00.500Z'); return fn(opts); };
            const stub = { forPerson: late(meter.forPerson), accountsForPerson: late(meter.accountsForPerson) };
            const f = await boot({ now: () => clock, sso, aiUsage: stub });
            try {
                const r = await f.get('/you?days=7', { headers: { cookie: `ov_token=${alice}` } });
                assert.strictEqual(r.status, 200, r.text);
                const acc = asked.find((a) => !a.group);
                assert.ok(acc, 'the accounts were read');
                assert.deepStrictEqual([acc.from, acc.to, acc.now], ['2026-10-24', '2026-10-30', Date.parse('2026-10-30T23:59:59.900Z')], 'the same days and clock as the meter reads beside it');
                for (const a of asked.filter((x) => x.group)) assert.strictEqual(a.to, acc.to, 'every read ends on the same day');
                const html = section(r.text);
                assert.ok(html.includes("From Report's AI meter, 2026-10-24 to 2026-10-30 (UTC)"), html);
                assert.ok(html.includes('Read 2026-10-31 00:00 UTC.'), 'the read time is when the meter answered');
            } finally { await f.close(); }
        });

        await check('no calls in the window: no accounts section', async () => {
            const carol = token({ sub: '3', subject_id: 'usr_01JTESTPERSONC0000000000000', username: 'carol', display_name: 'Carol' });
            const r = await t.get('/you', { headers: { cookie: `ov_token=${carol}` } });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(section(r.text), '');
        });
    } finally { await t.close(); }

    await check('a failed read says so and shows no table, never an empty or zero one', async () => {
        const stub = {
            async forPerson({ group }) { return { group, source: 'raw', rows: [], totals: { calls: 1 }, by_paid_by: {}, insights: [] }; },
            async accountsForPerson() { throw new Error('database gone'); },
        };
        const f = await boot({ now: () => NOW, sso, aiUsage: stub });
        try {
            const r = await f.get('/you', { headers: { cookie: `ov_token=${alice}` } });
            assert.strictEqual(r.status, 200, r.text);
            const html = section(r.text);
            assert.ok(html.includes('did not load. Nothing is shown as a zero'), html);
            assert.ok(!html.includes('<table'), 'no table when the read failed');
        } finally { await f.close(); }
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
