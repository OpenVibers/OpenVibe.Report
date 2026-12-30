'use strict';
/**
 * The monthly transparency report's inputs for staff (plan new 112, /staff/transparency): off by default, staff only,
 * private; a measured zero, a hidden count, a missing month and a source that failed are four different states, and
 * none of the last three reads as zero.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const { finishedMonth, checkInputs, monthDays } = require('../server/transparency-inputs');
const views = require('../server/views');

const ISSUER = 'https://openvibe.network';
const NOW = Date.parse('2026-12-23T09:00:00.000Z');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function personToken(claims) {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const body = b64({ iss: ISSUER, aud: ['openvibe.network', 'openvibe.report'], iat: now, exp: now + 3600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const STAFF = `ov_token=${personToken({ sub: '1', subject_id: 'usr_01JTESTPERSON000000000000', username: 'staffer', role: 'admin' })}`;
const PLAIN = `ov_token=${personToken({ sub: '2', subject_id: 'usr_01JTESTPERSON000000000002', username: 'visitor', role: 'user' })}`;
const sso = createSsoClient({
    site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
    networkUrl: ISSUER, publicKey, log: { warn() {}, info() {}, log() {}, error() {} },
});
const TRANSPARENCY = {
    min_count: 5,
    months: [
        { month: '2026-11', received: 0, by_reason: { harassment: 0, spam: 0, other: 0 } },
        { month: '2026-10', received: 12, by_reason: { harassment: 7, spam: null, other: null } },
        { month: '2026-09', received: null, by_reason: { harassment: null, spam: null, other: null } },
    ],
};
const ON = { REPORT_TRANSPARENCY_INPUTS: '1' };
const stateOf = (html, key) => {
    const m = new RegExp(`data-input="${key}" data-state="([a-z_]+)"`).exec(html);
    return m ? m[1] : null;
};

(async () => {
    await check('a month must be well formed and finished; none asked is last month', async () => {
        assert.strictEqual(finishedMonth(undefined, NOW), '2026-11');
        assert.strictEqual(finishedMonth('2026-10', NOW), '2026-10');
        assert.strictEqual(finishedMonth('2026-12', NOW), null, 'the month in progress');
        assert.strictEqual(finishedMonth('2027-01', NOW), null, 'a month to come');
        assert.strictEqual(finishedMonth('2026-13', NOW), null);
        assert.strictEqual(finishedMonth('2026-1', NOW), null);
        assert.strictEqual(finishedMonth(['2026-10', '2026-12'], NOW), '2026-10');
    });

    await check('a Network or meter that throws is no answer, never zero, and nothing is ever ready to publish', async () => {
        const network = { transparency: async () => { throw new Error('down'); } };
        const aiUsage = { usage: async () => { throw new Error('db down'); } };
        const r = await checkInputs({ month: '2026-11', network, aiUsage, now: () => NOW });
        const by = Object.fromEntries(r.inputs.map((i) => [i.key, i]));
        assert.strictEqual(by.moderation.state, 'no_answer');
        assert.strictEqual(by.inference.state, 'no_answer');
        for (const i of r.inputs) assert.ok(!('value' in i) || i.value !== 0, `${i.key} is not a zero`);
        for (const k of ['revenue', 'payouts', 'hosting', 'legal', 'government', 'uptime', 'edge']) assert.strictEqual(by[k].state, 'not_connected', k);
        assert.strictEqual(r.ready, false);
        assert.strictEqual(r.approved, false);
    });

    // The meter's totals leave out the calls it could not tell were already counted (ai-usage unresolvedUsage): the cost
    // says so, and a failed read of them is no answer, never a cost read as complete.
    await check('the AI cost says what the meter may leave out, and a failed read of that is no answer', async () => {
        const { totalsOf } = require('../server/analytics/ai-usage');
        const { from, days } = monthDays('2026-11');
        const rows = Array.from({ length: days }, (_, i) => ({ key: new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10),
            calls: 1, input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, images: 0, audio_seconds: 0, video_seconds: 0,
            list_cost_usd: 0.01, charged_usd: 0.01, fee_usd: 0, cache_saved_usd: 0 }));
        const asked = [];
        const meter = (unresolved) => ({ usage: async () => rows, totalsOf, unresolved: async (w) => { asked.push(w); return unresolved(); } });
        const short = (await checkInputs({ month: '2026-11', aiUsage: meter(() => ({ calls: 2, unpriced_calls: 1, list_cost_usd: 0.016, charged_usd: 0.008, fee_usd: 0 })), now: () => NOW })).inputs[1];
        assert.strictEqual(short.state, 'counted');
        assert.ok(short.detail.endsWith('List cost $0.30 over 30 calls. It may be short by up to 2 calls the meter could not tell were already counted (list cost $0.016, 1 with no price).'), short.detail);
        assert.deepStrictEqual(asked[0], { from: '2026-11-01', to: '2026-11-30' }, 'the same month as the rows');
        const none = (await checkInputs({ month: '2026-11', aiUsage: meter(() => ({ calls: 0, unpriced_calls: 0, list_cost_usd: 0, charged_usd: 0, fee_usd: 0 })), now: () => NOW })).inputs[1];
        assert.ok(none.detail.endsWith('List cost $0.30 over 30 calls.'), none.detail);
        const failed = (await checkInputs({ month: '2026-11', aiUsage: meter(() => { throw new Error('db down'); }), now: () => NOW })).inputs[1];
        assert.strictEqual(failed.state, 'no_answer', 'a cost that may be short is not read as complete when that cannot be told');
    });

    await check('a Network count that is not a JSON number is no answer: an empty string, false or [] is never a known zero', async () => {
        for (const received of ['', ' ', false, [], true, {}]) {
            const network = { transparency: async () => ({ min_count: 5, months: [{ month: '2026-11', received }] }) };
            const [moderation] = (await checkInputs({ month: '2026-11', network, now: () => NOW })).inputs;
            assert.strictEqual(moderation.state, 'no_answer', JSON.stringify(received));
            assert.ok(!('value' in moderation), JSON.stringify(received));
        }
        const zero = { transparency: async () => ({ months: [{ month: '2026-11', received: 0 }] }) };
        assert.strictEqual((await checkInputs({ month: '2026-11', network: zero, now: () => NOW })).inputs[0].state, 'known_zero');
    });

    await check('a year below 100 keeps its own month name, days and month before (Date.UTC reads 0050 as 1950)', async () => {
        assert.strictEqual(monthDays('0000-02').days, 29, 'year 0000 is a leap year; 1900 is not');
        const html = views.transparencyInputs({ month: '0050-06', inputs: [] });
        assert.match(html, /Transparency inputs, June 0050</);
        assert.ok(html.includes('href="/staff/transparency?month=0050-05"'), 'the month before is 0050-05, not 1950-05');
        assert.ok(views.transparencyInputs({ month: '2026-01', inputs: [] }).includes('href="/staff/transparency?month=2025-12"'));
        assert.ok(!views.transparencyInputs({ month: '0000-01', inputs: [] }).includes('The month before'), 'no month before 0000-01');
        assert.match(views.transparency({ data: { months: [{ month: '0050-06', received: 7 }] } }), /<h2>June 0050<\/h2>/, 'the public page names the month the same way');
    });

    const off = await boot({ sso, now: () => NOW, data: { transparency: TRANSPARENCY } });
    try {
        await check('off by default: the page does not exist, even for staff', async () => {
            assert.strictEqual((await off.get('/staff/transparency', { headers: { cookie: STAFF } })).status, 404);
        });
    } finally { await off.close(); }

    const t = await boot({ sso, db: true, now: () => NOW, env: ON, data: { transparency: TRANSPARENCY } });
    try {
        // The meter has rows on 10 of November's 30 days.
        for (let d = 1; d <= 10; d++) {
            await t.ctx.store.db.prepare('INSERT INTO report_ai_usage_days (day, system, paid_by, calls, list_cost_usd) VALUES (?::date, ?, ?, ?, ?)')
                .run(`2026-11-${String(d).padStart(2, '0')}`, 'ai', 'platform', 3, 0.5);
        }

        await check('signed out is 401 and a person without staff.site.view is 403, both private', async () => {
            const anon = await t.get('/staff/transparency');
            assert.strictEqual(anon.status, 401);
            assert.strictEqual(anon.headers.get('cache-control'), 'private, no-store');
            assert.ok(anon.text.includes('/auth/login?next=%2Fstaff%2Ftransparency'));
            const plain = await t.get('/staff/transparency', { headers: { cookie: PLAIN } });
            assert.strictEqual(plain.status, 403);
            assert.ok(plain.text.includes('the inputs of the monthly transparency report'));
            assert.ok(!plain.text.includes('data-input='), 'no input is shown to a non-staff person');
        });

        await check('staff see last month: Network\'s 0 is a known zero, the meter covers part of the month', async () => {
            const r = await t.get('/staff/transparency', { headers: { cookie: STAFF } });
            assert.strictEqual(r.status, 200, r.text.slice(0, 300));
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /noindex, nofollow/);
            assert.match(r.text, /Transparency inputs, November 2026/);
            assert.strictEqual(stateOf(r.text, 'moderation'), 'known_zero');
            assert.strictEqual(stateOf(r.text, 'inference'), 'partial');
            assert.match(r.text, /Meter rows on 10 of 30 days\. List cost \$5\.00 over 30 calls\./);
            for (const k of ['revenue', 'payouts', 'hosting', 'legal', 'government', 'uptime', 'edge']) assert.strictEqual(stateOf(r.text, k), 'not_connected', k);
            assert.match(r.text, /1 of 9 have a number or a known zero/, 'part of a month is not a number');
            assert.match(r.text, /Owner approval:<\/strong> not given/);
            assert.ok(r.text.includes('href="/staff/transparency?month=2026-10"'));
        });

        await check('a counted month, a hidden month and a month Network has no row for are told apart', async () => {
            const oct = await t.get('/staff/transparency?month=2026-10', { headers: { cookie: STAFF } });
            assert.strictEqual(stateOf(oct.text, 'moderation'), 'counted');
            assert.match(oct.text, /12 reports received/);
            assert.strictEqual(stateOf(oct.text, 'inference'), 'no_row', 'no meter rows is not measured, not zero');
            const sep = await t.get('/staff/transparency?month=2026-09', { headers: { cookie: STAFF } });
            assert.strictEqual(stateOf(sep.text, 'moderation'), 'hidden');
            const aug = await t.get('/staff/transparency?month=2026-08', { headers: { cookie: STAFF } });
            assert.strictEqual(stateOf(aug.text, 'moderation'), 'no_row');
        });

        await check('the page names an early month as asked and links the month before it', async () => {
            const r = await t.get('/staff/transparency?month=0050-06', { headers: { cookie: STAFF } });
            assert.strictEqual(r.status, 200, r.text.slice(0, 300));
            assert.match(r.text, /Transparency inputs, June 0050</);
            assert.ok(r.text.includes('href="/staff/transparency?month=0050-05"'));
            assert.strictEqual(stateOf(r.text, 'moderation'), 'no_row');
        });

        await check('the month in progress or a malformed month is refused', async () => {
            const now = await t.get('/staff/transparency?month=2026-12', { headers: { cookie: STAFF } });
            assert.strictEqual(now.status, 422);
            const bad = await t.get('/staff/transparency?month=nov', { headers: { cookie: STAFF } });
            assert.strictEqual(bad.status, 422);
        });

        await check('the staff page has no public Markdown twin and is not in the sitemap or llms.txt', async () => {
            const twin = await t.get('/staff/transparency.md');
            assert.notStrictEqual(twin.status, 200);
            assert.ok(!(await t.get('/sitemap.xml')).text.includes('/staff/'));
            assert.ok(!(await t.get('/llms.txt')).text.includes('/staff/'));
        });
    } finally { await t.close(); }

    const down = await boot({ sso, db: true, now: () => NOW, env: ON, data: { transparency: null } });
    try {
        await check('a Network that does not answer is no answer on the page, not a zero', async () => {
            const r = await down.get('/staff/transparency', { headers: { cookie: STAFF } });
            assert.strictEqual(r.status, 200, r.text.slice(0, 300));
            assert.strictEqual(stateOf(r.text, 'moderation'), 'no_answer');
            assert.match(r.text, /0 of 9 have a number or a known zero/);
        });
    } finally { await down.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
