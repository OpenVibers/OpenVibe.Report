'use strict';
/**
 * Your largest AI jobs as JSON (plan 107): GET /api/v1/me/ai/largest, and the "As JSON" link under the /you table.
 *
 * Signed out is a private 401 and a service principal is not a session; the subject is the session's, never the
 * query's; two people asking at once each get their own calls; a bad limit or day is a 422; a read that failed is a
 * 500, never an empty list; the page's link opens the same window and the same rows the table shows.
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
const bob = token({ sub: '2', subject_id: B, username: 'bob', display_name: 'Bob' });
const service = token({ sub: 'svc:operator', actor_type: 'service', subject_id: A, username: 'operator' });
const sso = createSsoClient({
    site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
    networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    log: { warn() {}, info() {}, log() {}, error() {} },
});
const analytics = { source: 'network', channel: async () => null, stats: async () => null, metrics: async () => null, reportStats: () => null };
const asAlice = { headers: { cookie: `ov_token=${alice}` } };

/** The "Your largest AI jobs" part of a page, up to the next section. */
const largestPart = (html) => {
    const at = html.indexOf('id="rp-you-big"');
    return at < 0 ? '' : html.slice(at, html.indexOf('</section>', at));
};
const jsonHref = (part) => {
    const m = /<a class="rp-more" href="([^"]+)">As JSON<\/a>/.exec(part);
    return m ? m[1].replace(/&amp;/g, '&') : null;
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
        for (let i = 0; i < 6; i += 1) await addCall({ at: `2026-10-2${6 + (i % 4)}T09:00:00.000Z`, list_cost_usd: 0.01 + i / 1000 });
        await addCall({ at: '2026-10-27T09:00:00.000Z', model: 'free-model', list_cost_usd: 0 });
        await addCall({ at: '2026-10-10T09:00:00.000Z', model: 'before-oct-25', list_cost_usd: 0.9 });
        await addCall({ subject: B, at: '2026-10-31T11:00:00.000Z', model: 'gemini-bob', attribution: 'site:bobsite', list_cost_usd: 9 });

        await check('signed out is a private 401, and a service token is not a session', async () => {
            const out = await t.get('/api/v1/me/ai/largest');
            assert.strictEqual(out.status, 401, out.text);
            assert.strictEqual(out.json().code, 'auth.sign_in_required');
            assert.strictEqual(out.headers.get('cache-control'), 'private, no-store');
            const svc = await t.get('/api/v1/me/ai/largest', { headers: { authorization: 'Bearer ' + service } });
            assert.strictEqual(svc.status, 401, 'a service principal is not a person');
        });

        await check('the session\'s own costliest calls, five by default, private and never cached', async () => {
            const r = await t.get('/api/v1/me/ai/largest?from=2026-10-25&subject=' + B, asAlice);
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            const body = r.json();
            assert.strictEqual(body.from, '2026-10-25');
            assert.strictEqual(body.to, '2026-10-31');
            assert.strictEqual(body.source, 'raw');
            assert.deepStrictEqual(body.calls.map((c) => c.cost_usd), [0.42, 0.015, 0.014, 0.013, 0.012]);
            assert.deepStrictEqual(body.calls[0], { day: '2026-10-30', site: 'codes', model: 'gpt-5', provider: 'openai', cost_usd: 0.42, charged_usd: 0, input_tokens: 40000, output_tokens: 12000, cached_tokens: 0 });
            const text = JSON.stringify(body);
            for (const leak of ['gemini-bob', 'bobsite', B, 'free-model', 'before-oct-25']) assert.ok(!text.includes(leak), 'not in the answer: ' + leak);
            assert.strictEqual((await t.get('/api/v1/me/ai/largest?limit=10', asAlice)).json().calls.length, 8, 'every costed call in 30 days, at most 10');
            assert.strictEqual((await t.get('/api/v1/me/ai/largest?limit=1', asAlice)).json().calls.length, 1);
            const bearer = await t.get('/api/v1/me/ai/largest?from=2026-10-25', { headers: { authorization: 'Bearer ' + alice } });
            assert.deepStrictEqual(bearer.json(), body, 'a bearer session is a session too');
        });

        await check('two people asking at once each get their own calls', async () => {
            const [a, b] = await Promise.all([
                t.get('/api/v1/me/ai/largest', asAlice),
                t.get('/api/v1/me/ai/largest', { headers: { cookie: `ov_token=${bob}` } }),
            ]);
            assert.deepStrictEqual(a.json().calls.slice(0, 2).map((c) => c.model), ['before-oct-25', 'gpt-5'], 'Alice reads only Alice, 30 days by default');
            assert.deepStrictEqual(b.json().calls.map((c) => c.model), ['gemini-bob'], 'Bob reads only Bob');
        });

        await check('a bad limit or day is a 422 problem+json', async () => {
            for (const q of ['limit=0', 'limit=11', 'limit=abc', 'limit=2.5', 'limit=', 'from=nope', 'from=2026-11-01&to=2026-10-01']) {
                const r = await t.get('/api/v1/me/ai/largest?' + q, asAlice);
                assert.strictEqual(r.status, 422, q);
                assert.match(r.headers.get('content-type') || '', /^application\/problem\+json/);
                assert.strictEqual(r.json().code, 'ai.invalid', q);
                assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            }
        });

        await check('a window that ends before the kept single calls is a 422, never an empty list of a window that cannot be', async () => {
            // The single calls are kept 90 days (from 2026-08-02 here); calls older than that were pruned, not absent.
            for (const q of ['from=2026-01-01&to=2026-03-01', 'to=2026-08-01']) {
                const r = await t.get('/api/v1/me/ai/largest?' + q, asAlice);
                assert.strictEqual(r.status, 422, q + ' ' + r.text);
                assert.strictEqual(r.json().code, 'ai.invalid', q);
                assert.match(r.json().detail, /2026-08-02/, 'the answer says where the kept calls start');
                assert.ok(!('calls' in r.json()), 'no list');
            }
            const edge = await t.get('/api/v1/me/ai/largest?from=2026-01-01&to=2026-08-02', asAlice);
            assert.strictEqual(edge.status, 200, edge.text);
            assert.deepStrictEqual([edge.json().from, edge.json().to], ['2026-08-02', '2026-08-02'], 'a window that reaches the kept days starts where they start');
        });

        await check('a read that failed is a 500, never an empty list', async () => {
            const real = t.ctx.aiUsage.largestForPerson;
            t.ctx.aiUsage.largestForPerson = async () => { throw new Error('database went away'); };
            try {
                const r = await t.get('/api/v1/me/ai/largest', asAlice);
                assert.strictEqual(r.status, 500, r.text);
                assert.strictEqual(r.json().code, 'report.ai_usage_failed');
                assert.ok(!('calls' in r.json()), 'no list');
                assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            } finally { t.ctx.aiUsage.largestForPerson = real; }
        });

        await check('/you links "As JSON" under the table, and the link answers the rows the table shows', async () => {
            const page = await t.get('/you?days=7', asAlice);
            assert.strictEqual(page.status, 200, page.text);
            const part = largestPart(page.text);
            const href = jsonHref(part);
            assert.strictEqual(href, '/api/v1/me/ai/largest?from=2026-10-25&to=2026-10-31', 'the same window as the table');
            assert.ok(part.indexOf('</table>') < part.indexOf('As JSON'), 'under the table');
            const r = await t.get(href, asAlice);
            assert.strictEqual(r.status, 200, r.text);
            const shown = (part.match(/\$0\.\d+/g) || []);
            assert.deepStrictEqual(r.json().calls.map((c) => `$${c.cost_usd >= 0.01 ? c.cost_usd.toFixed(2) : c.cost_usd.toFixed(4)}`), shown, 'the same calls, in the same order');
        });

        await check('no link when the table is not shown', async () => {
            const ai = { totals: { calls: 2 }, rows: [], by_paid_by: {}, insights: [] };
            const user = { username: 'alice', display_name: 'Alice' };
            assert.strictEqual(jsonHref(largestPart(views.you({ user, days: 7, ai, largest: { failed: true } }))), null, 'a failed read');
            assert.strictEqual(jsonHref(largestPart(views.you({ user, days: 7, ai, largest: { from: '2026-10-25', to: '2026-10-31', calls: [] } }))), null, 'no costed call');
        });
    } finally {
        await t.close();
    }

    await check('with no database the route says so', async () => {
        const bare = await boot({ now: () => NOW, sso, analytics });
        try {
            const r = await bare.get('/api/v1/me/ai/largest', asAlice);
            assert.strictEqual(r.status, 503, r.text);
            assert.strictEqual(r.json().code, 'report.no_database');
        } finally { await bare.close(); }
    });
    done();
})().catch((err) => { console.error(err); process.exit(1); });
