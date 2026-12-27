'use strict';
/**
 * A person's stats (the owner, 2026-11-09): /me, GET /api/v1/me/stats, the per-section publish switches, the public
 * /u/<name> page and GET /api/v1/u/:name/stats. The sources are stubbed: Network's cross-site history, Report's
 * analytics, the AI meter and session reports; the store is a real migrated PGlite, so the snapshot and the switches
 * are tested where they live.
 *
 * The rules under test: the subject is the session's and never a query value; a source that does not answer leaves its
 * section out (never a zero); a public reader sees only the published sections; a private person's API is a 404 and
 * their page is noindex; the public page carries real words, a heading, a canonical and Person JSON-LD.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done, stubFetch } = require('./helpers/boot');

let contracts = null;
try {
    contracts = require('openvibe-contracts');
    contracts.resolve('report.me-stats@1');
} catch { contracts = null; }

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: now, exp: now + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const goosely = token({ sub: '7', subject_id: 'usr_01J0000000000000000000000A', username: 'goosely', display_name: 'Goosely' });
const quiet = token({ sub: '8', subject_id: 'usr_01J0000000000000000000000B', username: 'quiet', display_name: 'Quiet' });

const NOW = Date.UTC(2026, 10, 9, 12, 0, 0); // 2026-11-09, a Monday
const viewed = [];
// When set, the next meter read waits on it: a /me visit whose reads are still running.
let holdNext = null;
const analytics = {
    source: 'network',
    async channel(name) {
        if (name === 'quiet') return null;
        return {
            channel: name, days: 30,
            totals: { streams: 3, stream_seconds: 9000, peak_viewers: 41, avg_viewers: 12, unique_chatters: 9, messages: 230, watch_minutes: 2100 },
            daily: [],
            revenue: { source: 'billing', currency: 'vibes-bits', days: 30, transactions: 2, settled_bits: 1200, refunded_bits: 0 },
        };
    },
    async stats() { return null; },
    metrics: async () => null,
    reportStats: () => null,
};
const aiUsage = {
    async forPerson({ subject, from, to, now, group }) {
        viewed.push({ subject, from, to, now, group });
        if (holdNext) { const hold = holdNext; holdNext = null; await hold; }
        if (subject === 'usr_01J0000000000000000000000B') return null;
        return {
            group, source: 'raw',
            rows: [{ key: '2026-11-08', calls: 12, cost_usd: 0.2 }, { key: '2026-11-09', calls: 9, cost_usd: 0.22 }],
            totals: { calls: 21, input_tokens: 30000, output_tokens: 18000, cached_tokens: 9000, cost_usd: 0.42, fee_usd: 0.02, charged_usd: 0.44, saved_usd: 0.01 },
            by_paid_by: { openvibe_key: { calls: 21, charged_usd: 0.44, fee_usd: 0.02 } },
            insights: ['Your calls cost $0.44, including $0.02 in fees.'],
            // The meter's evidence (plan 107): two of the 21 calls came without a price.
            evidence: { totals: { unpriced_calls: 2, untokened_calls: 0 }, rows: {}, by_paid_by: { openvibe_key: { unpriced_calls: 2, untokened_calls: 0 } } },
        };
    },
};
const sessionReports = {
    async listForOwner(owner) { return [{ id: 'rps_01JTESTREPORT0000000000000', owner, created_at: '2026-11-08T10:00:00Z', task: { title: 'A session' } }]; },
    async listPublic() { return []; },
    async defaultAudience() { return 'private'; },
};

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }), log: { warn() {}, info() {}, log() {}, error() {} } });
    const a = 'usr_01J0000000000000000000000A';
    const b = 'usr_01J0000000000000000000000B';
    const fallback = stubFetch();
    let nameLookups = 0;
    let active = { goosely: { subject_id: a, current: 'goosely', display_name: 'Goosely' }, quiet: { subject_id: b, current: 'quiet', display_name: 'Quiet' } };
    const fetchImpl = async (url, options) => {
        const match = new URL(url).pathname.match(/^\/api\/v1\/users\/names\/([^/]+)$/);
        const path = new URL(url).pathname;
        const linked = path.match(/^\/api\/(recap\/channel|rundown\/s)\/by-subject\/(usr_[A-Z0-9]+)$/);
        if (linked) {
            const id = linked[2];
            const person = Object.values(active).find((x) => x.subject_id === id);
            if (!person) return new Response(null, { status: 404 });
            return Response.json(linked[1] === 'recap/channel' ? { subject_id: id, recaps: [{ stream_id: id === a ? 71 : 72, title: id === a ? 'Original recap' : 'Replacement recap' }] }
                : { user: { subject_id: id, username: person.current }, episodes: [], topics: [], lines: [], crossovers: [] },
                { headers: { 'Cache-Control': 'private, no-store' } });
        }
        if (!match) return fallback(url, options);
        nameLookups++;
        const value = active[decodeURIComponent(match[1]).toLowerCase()];
        return value ? Response.json(value) : new Response(null, { status: 404 });
    };
    const shareNetwork = { async json({ json }) {
        const results = {};
        for (const id of json.subject_ids) {
            const p = Object.values(active).find((r) => r.subject_id === id);
            if (p) results[id] = { subject: { id }, username: p.current, display_name: p.display_name };
        }
        return { results };
    } };
    const t = await boot({
        db: true,
        fetchImpl,
        shareNetwork,
        now: () => NOW,
        sso,
        analytics,
        aiUsage,
        billing: { paymentsOpen: async () => true },
        sessionReports,
        env: { REPORT_NETWORK_USERNAMES: '1', OV_NETWORK_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) },
    });
    const auth = { cookie: `ov_token=${goosely}` };
    const publicApi = '/api/v1/u/goosely/stats';
    try {
        await check('signed out: the API is 401 and /me asks for a sign-in', async () => {
            const api = await t.get('/api/v1/me/stats');
            assert.strictEqual(api.status, 401);
            assert.strictEqual(api.json().code, 'auth.sign_in_required');
            const page = await t.get('/me');
            assert.strictEqual(page.status, 200);
            assert.strictEqual(page.headers.get('cache-control'), 'private, no-store');
            assert.ok(page.text.includes('Sign in to see yours'), 'the sign-in call to action');
            assert.match(page.text, /<meta name="robots" content="noindex, nofollow">/);
        });

        await check('signed in: one document with every section the sources answered for', async () => {
            const r = await t.get('/api/v1/me/stats?days=30', { headers: auth });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            const body = r.json();
            assert.strictEqual(body.person.username, 'goosely');
            assert.deepStrictEqual(body.window, { days: 30, from: '2026-10-11', to: '2026-11-09' });
            assert.deepStrictEqual(body.published, { sites: false, activity: false, made: false, ai: false, money: false });
            assert.strictEqual(body.sections.sites.month[0].service, 'live');
            assert.strictEqual(body.sections.sites.month[0].visits, 2);
            assert.strictEqual(body.sections.sites.week[0].visits, 2);
            assert.ok(body.sections.sites.top.length <= 8);
            assert.strictEqual(body.sections.activity.weeks.length, 12);
            assert.strictEqual(body.sections.activity.weeks[11].days.length, 7);
            assert.strictEqual(body.sections.activity.streak_days, 3, 'the 9th, 8th and 7th have history');
            assert.strictEqual(body.sections.ai.calls, 21);
            assert.strictEqual(body.sections.ai.tokens, 48000);
            assert.ok(!('evidence' in body.sections.ai), 'the evidence is the pages\u2019, never in the closed contract');
            assert.strictEqual(viewed[viewed.length - 1].to, '2026-11-09', 'the meter is told the window\u2019s last day');
            assert.strictEqual(viewed[viewed.length - 1].now, NOW, 'and the clock the window was fixed at');
            assert.strictEqual(body.sections.money.settled_bits, 1200);
            assert.strictEqual(body.sections.money.transactions, 2);
            assert.ok(body.sections.made.items.some((i) => i.key === 'streams' && i.count === 3));
            assert.ok(body.sections.made.items.some((i) => i.key === 'agent_reports' && i.count === 1));
            assert.strictEqual(viewed[viewed.length - 1].subject, 'usr_01J0000000000000000000000A', 'the session subject, not a query');
            if (contracts) {
                const v = contracts.validate('report.me-stats@1', body);
                assert.ok(v.valid, `report.me-stats@1: ${JSON.stringify(v.errors)}`);
            }
        });

        await check('/me: real words, a heading, each section, the switches and the numbers as text', async () => {
            const r = await t.get('/me?days=30', { headers: auth });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            for (const words of ['Share your stats', 'Private: only you see this page', 'Sites you used', 'Your activity', 'Things you made', 'Your AI', 'Vibes', 'this week', 'Visits by day, last twelve weeks', 'Every day as numbers', 'Live', 'Community', 'Chat']) {
                assert.ok(r.text.includes(words), `the page says ${words}`);
            }
            assert.ok(r.text.includes('Only you'), 'each switch says its private state');
            assert.ok(r.text.includes('action="/api/v1/me/stats/published"'), 'the publish form');
            assert.ok(r.text.includes('aria-label="Visits a week'), 'the chart carries its numbers for screen readers');
            assert.ok(r.text.includes('href="/api/v1/me/stats?days=30"'), 'the JSON link');
            const ai = r.text.slice(r.text.indexOf('id="rp-me-ai"'), r.text.indexOf('id="rp-share"'));
            assert.ok(ai.includes('<span class="rp-tile-l">Cost</span><b class="rp-tile-v">$0.42 + 2 unpriced</b>'), 'two calls without a price are not in the $0.42: ' + ai);
            assert.ok(ai.includes('href="/api/v1/me/ai/usage?from=2026-10-11&amp;to=2026-11-09"'), 'the AI JSON link answers the page\u2019s days');
        });

        await check('a source that does not answer leaves its section out, never a zero', async () => {
            const direct = await t.ctx.meStats.compute({ user: { subject_id: 'usr_01J0000000000000000000000B', username: 'quiet', display_name: 'Quiet' }, token: null, days: 7 });
            assert.ok(!direct.sections.sites && !direct.sections.activity, 'no history: no sites and no activity');
            assert.ok(!direct.sections.ai, 'no AI meter: no AI section');
            assert.ok(direct.note && /Network|analytics/.test(direct.note), 'the note says what did not answer');
            assert.ok(/AI meter did not answer/.test(direct.note), 'a meter that did not answer is said, never read as no AI calls');
        });

        await check('the switches: a JSON PUT sets the five public choices', async () => {
            const r = await t.get('/api/v1/me/stats?days=30', { headers: auth });
            assert.strictEqual(r.status, 200);
            const all = r.json();
            assert.ok(all.sections.ai, 'the owner sees AI');
            const put = await t.get('/api/v1/me/stats/published', {
                method: 'PUT',
                headers: { ...auth, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
                json: { published: { sites: true, activity: true, made: false, ai: false, money: false } },
            });
            assert.strictEqual(put.status, 200, put.text);
            const body = put.json();
            assert.deepStrictEqual(body.published, { sites: true, activity: true, made: false, ai: false, money: false });
            assert.ok(body.sections.sites && body.sections.activity);
            assert.ok(body.sections.ai && body.sections.money && body.sections.made, 'the owner still sees the sections they kept private');
        });

        await check('the public API and page carry only the published sections', async () => {
            const api = await t.get(publicApi);
            assert.strictEqual(api.status, 200);
            const body = api.json();
            assert.deepStrictEqual(body.published, { sites: true, activity: true, made: false, ai: false, money: false });
            assert.ok(body.sections.sites && body.sections.activity);
            assert.ok(!body.sections.ai && !body.sections.money && !body.sections.made, 'a stranger never sees an unpublished section');
            if (contracts) assert.ok(contracts.validate('report.me-stats@1', body).valid);
            const page = await t.get('/u/goosely');
            assert.strictEqual(page.status, 200);
            assert.match(page.text, /<meta name="robots" content="index, follow">/);
            assert.ok(page.text.includes('Goosely’s OpenVibe') || page.text.includes('Goosely\'s OpenVibe'));
            assert.ok(page.text.includes('"@type":"Person"'), 'Person JSON-LD');
            assert.ok(page.text.includes('canonical" href="https://openvibe.report/u/goosely"'));
            assert.ok(page.text.includes('Sites used') && page.text.includes('Activity'));
            assert.ok(!page.text.includes('Your AI') && !page.text.includes('Things made'), 'unpublished sections are absent');
            assert.ok(page.text.includes('Published'), 'the snapshot is dated');
        });

        await check('a visit still reading when the person unpublishes never publishes the section again', async () => {
            const owner = { subject_id: a, username: 'goosely', display_name: 'Goosely' };
            await t.ctx.meStats.setPublished({ user: owner, published: { sites: true, activity: true, made: false, ai: true, money: false } });
            assert.ok((await t.get(publicApi)).json().sections.ai, 'published first');
            let release;
            holdNext = new Promise((r) => { release = r; });
            const visit = t.ctx.meStats.compute({ user: owner, days: 30 });   // read the switches, now waits on the meter
            const off = await t.get('/api/v1/me/stats/published', {
                method: 'PUT',
                headers: { ...auth, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
                json: { published: { sites: true, activity: true, made: false, ai: false, money: false } },
            });
            assert.strictEqual(off.status, 200, off.text);
            release();
            const late = await visit;
            assert.strictEqual(late.published.ai, false, 'the late answer names the switches in force now');
            const pub = await t.get(publicApi);
            assert.strictEqual(pub.status, 200, pub.text);
            assert.ok(!pub.json().sections.ai, 'the withdrawn AI section stays private');
            assert.strictEqual(pub.json().published.ai, false);
            assert.doesNotMatch((await t.get('/u/goosely')).text, /id="rp-u-ai"/, 'and off the public page');
        });

        await check('a private person: the API is a 404 and the page is a noindex notice', async () => {
            const put = await t.get('/api/v1/me/stats/published', {
                method: 'PUT',
                headers: { ...auth, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
                json: { published: { sites: false, activity: false, made: false, ai: false, money: false } },
            });
            assert.strictEqual(put.status, 200);
            const api = await t.get(publicApi);
            assert.strictEqual(api.status, 404);
            assert.strictEqual(api.json().code, 'report.person_stats_not_found');
            const page = await t.get('/u/goosely');
            assert.strictEqual(page.status, 200);
            assert.match(page.text, /<meta name="robots" content="noindex, nofollow">/);
            assert.ok(page.text.includes('keeps their numbers private'));
            assert.ok(!page.text.includes('Visits, 30 days'), 'no numbers on a private page');
            const unknown = await t.get('/u/nobody');
            assert.strictEqual(unknown.status, 404);
        });

        await check('the page form saves all five switches, then /me shows them', async () => {
            const body = 'sites=true&activity=true&made=true&ai=true&money=true';
            const post = await t.get('/api/v1/me/stats/published', {
                method: 'POST',
                headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
                body,
            });
            assert.strictEqual(post.status, 303);
            assert.strictEqual(post.headers.get('location'), '/me');
            const page = await t.get('/u/goosely');
            assert.ok(page.text.includes('Things made') && page.text.includes('id="rp-u-ai"') && page.text.includes('Vibes'), 'all five published');
            const me = await t.get('/me', { headers: auth });
            assert.ok(me.text.includes('Public now'));
            const sitemap = await t.get('/sitemap.xml');
            assert.ok(sitemap.text.includes('https://openvibe.report/u/goosely'), 'the public page is in the sitemap');
        });

        await check('the switches are same-origin and the person is never taken from the query', async () => {
            const cross = await t.get('/api/v1/me/stats/published', {
                method: 'PUT',
                headers: { ...auth, 'content-type': 'application/json' },
                json: { published: { sites: true, activity: true, made: true, ai: true, money: true } },
            });
            assert.strictEqual(cross.status, 403);
            const bad = await t.get('/api/v1/me/stats/published', {
                method: 'PUT',
                headers: { ...auth, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
                json: { published: { sites: true } },
            });
            assert.strictEqual(bad.status, 422);
            const other = await t.get('/api/v1/me/stats?subject=usr_01J0000000000000000000000A', { headers: { cookie: `ov_token=${quiet}` } });
            assert.strictEqual(other.json().person.username, 'quiet');
            assert.strictEqual(viewed[viewed.length - 1].subject, 'usr_01J0000000000000000000000B');
        });
        await check('rename, aliases and reassignment never switch the account behind a published snapshot', async () => {
            const alias = { subject_id: a, current: 'gooselydev', display_name: 'GooselyDev' };
            active = { gooselydev: alias, goosely: alias, quiet: active.quiet };
            const old = await t.get('/u/goosely?from=old');
            assert.strictEqual(old.status, 302);
            assert.strictEqual(old.headers.get('cache-control'), 'private, no-store');
            assert.strictEqual(old.headers.get('location'), '/u/gooselydev?from=old');
            assert.strictEqual((await t.get(publicApi)).json().person.display_name, 'GooselyDev');
            const sitemap = await t.get('/sitemap.xml');
            assert.match(sitemap.text, /\/u\/gooselydev</);
            assert.doesNotMatch(sitemap.text, /\/u\/goosely</);
            const lookups = nameLookups;
            const durable = await t.get(`/people/${a}`);
            assert.strictEqual(durable.status, 200);
            assert.strictEqual(durable.headers.get('cache-control'), 'private, no-store');
            assert.strictEqual(durable.headers.get('location'), null);
            assert.match(durable.text, /GooselyDev/);
            assert.match(durable.text, /id="rp-u-sites"/);
            assert.strictEqual(nameLookups, lookups, 'a durable link never re-resolves a mutable handle');
            delete active.goosely;
            assert.strictEqual((await t.get('/u/goosely')).status, 404);
            active.goosely = { ...active.quiet, current: 'goosely', display_name: 'Goosely' };
            assert.strictEqual((await t.get(publicApi)).status, 404, 'the new owner did not publish the old owner’s data');
            assert.strictEqual((await t.get('/api/v1/u/gooselydev/stats')).status, 200);
            const stillOriginal = await t.get(`/people/${a}`);
            assert.match(stillOriginal.text, /GooselyDev/);
            assert.match(stillOriginal.text, /id="rp-u-sites"/);
            const privateStats = await t.get(`/people/${b}`);
            assert.strictEqual(privateStats.headers.get('cache-control'), 'private, no-store');
            assert.doesNotMatch(privateStats.text, /id="rp-u-sites"/);
            assert.strictEqual((await t.get('/people/usr_01J0000000000000000000000C')).status, 404);
            assert.match((await t.get('/c/gooselydev')).text, /Original recap/);
            assert.match((await t.get('/c/goosely')).text, /Replacement recap/);
            assert.strictEqual((await t.get('/api/v1/c/goosely')).json().subject_id, b);
            assert.strictEqual((await t.get('/rundown/s/gooselydev')).headers.get('cache-control'), 'private, no-store');
        });

        await check('a durable /people analytics fallback verifies the subject and names its verified-current handle', async () => {
            const c = 'usr_01J0000000000000000000000C';
            active.c = { subject_id: c, current: 'newgoose', display_name: 'New Goose' };
            // Consent exists with a stale stored handle, and there is no me-stats snapshot for C.
            await t.ctx.viewVisibility.set({ user: { subject_id: c, username: 'old_goose', display_name: 'Old Goose' }, showReal: true });
            const page = await t.get(`/people/${c}`);
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('@newgoose') && page.text.includes('/u/newgoose'), 'uses the verified-current handle for the canonical page');
            assert.ok(!page.text.includes('old_goose') && !page.text.includes('/u/old_goose'), 'never reuses the stored stale handle');
            assert.match(page.text, /<link rel="canonical" href="https:\/\/openvibe\.report\/u\/newgoose">/, 'canonical URL is the verified-current handle');
            // A gone identity is refused even though the old subject is still named on a stored consent row.
            delete active.c;
            assert.strictEqual((await t.get(`/people/${c}`)).status, 404, 'an unverified or gone subject does not fall back to the stored handle');
            assert.strictEqual((await t.get(`/people/${c}`)).headers.get('cache-control'), 'private, no-store');
            active.c = { subject_id: c, current: 'newgoose', display_name: 'New Goose' };
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
