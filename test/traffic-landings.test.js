'use strict';
/**
 * Where people land (plan card 108): behind REPORT_TRAFFIC_LANDINGS, the traffic collector counts each arrival by the
 * page section it opened and the source that sent it, once per log line, in the same transaction as its place; the
 * staff page /traffic/sites/:host/arrivals shows it private and never cached. The public site page and API never
 * carry it, a failed read is a 503 (never "nobody arrived"), and with the switch off nothing is counted or shown.
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const { createTrafficCollector } = require('../server/traffic/collect');
const { createTrafficJobs } = require('../server/jobs/traffic');

const ISSUER = 'https://openvibe.network';
const today = new Date().toISOString().slice(0, 10);
const at = (sec) => `${today}T00:00:${String(sec % 60).padStart(2, '0')}+00:00`;
const PERSON_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const line = (o) => JSON.stringify({ t: at(o.sec || 1), h: o.h || 'openvibe.tv', m: 'GET', u: o.u || '/', s: o.s || 200, b: 100, rt: 0.01, ua: o.ua || PERSON_UA, ref: o.ref || '', cc: 'DE', a: '198.51.100.7' }) + '\n';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function personToken(claims) {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const body = b64({ iss: ISSUER, aud: ['openvibe.network', 'openvibe.report'], iat: now, exp: now + 3600, ...claims });
    return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}
const STAFF = { cookie: `ov_token=${personToken({ sub: '1', subject_id: 'usr_01JTESTPERSON000000000001', username: 'staffer', display_name: 'Staffer', role: 'admin' })}` };
const PLAIN = { cookie: `ov_token=${personToken({ sub: '2', subject_id: 'usr_01JTESTPERSON000000000002', username: 'visitor', display_name: 'Visitor', role: 'user' })}` };
const sso = createSsoClient({
    site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: ISSUER, publicKey,
    log: { warn() {}, info() {}, log() {}, error() {} },
});
const quiet = { warn() {}, info() {}, log() {}, error() {} };

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-landings-'));
    const file = path.join(dir, 'ov-traffic.log');
    const t = await boot({ db: true, sso, env: { REPORT_TRAFFIC_LANDINGS: '1', OV_NETWORK_PUBLIC_KEY: publicKey } });
    const landings = () => t.ctx.store.db.prepare('SELECT host, source, path, requests FROM report_traffic_landings ORDER BY host, path, source').all()
        .then((rows) => rows.map((r) => [r.host, r.source, r.path, Number(r.requests)]));
    try {
        await check('the switch is off unless an operator sets it', async () => {
            assert.strictEqual(require('../server/config').load({}).trafficLandings, false);
            assert.strictEqual(t.config.trafficLandings, true);
        });

        await check('the job counts each arrival by the section it opened and its source; a click inside the site, a bot or an error is not one', async () => {
            fs.writeFileSync(file, line({ u: '/watch/abc123', ref: 'https://www.google.com/search?q=x', sec: 1 })
                + line({ u: '/watch/zz9', ref: 'https://www.google.de/', sec: 2 })
                + line({ u: '/', sec: 3 })
                + line({ u: '/about', ref: 'https://openvibe.tv/watch/abc123', sec: 4 })
                + line({ u: '/watch/abc123', ua: GOOGLEBOT, ref: 'https://www.google.com/', sec: 5 })
                + line({ u: '/gone', ref: 'https://t.co/x', s: 404, sec: 6 })
                + line({ h: 'openvibe.live', u: '/c/alice', ref: 'https://t.co/x', sec: 7 }));
            const jobs = createTrafficJobs({ config: { trafficLandings: t.config.trafficLandings, jobs: { trafficLog: file } }, store: t.ctx.store, log: quiet });
            assert.strictEqual((await jobs.runOnce()).lines, 7);
            assert.deepStrictEqual(await landings(), [
                ['openvibe.live', 'X', '/c/*', 1],
                ['openvibe.tv', 'Direct', '/', 1],
                ['openvibe.tv', 'Google', '/watch/*', 2],
            ]);
            const dump = JSON.stringify(await t.ctx.store.db.prepare('SELECT * FROM report_traffic_landings').all());
            for (const s of ['abc123', '198.51.100.7', 'search?q']) assert.ok(!dump.includes(s), `${s} is not kept`);
        });

        await check('a pass with nothing new counts nothing twice', async () => {
            const jobs = createTrafficJobs({ config: { trafficLandings: true, jobs: { trafficLog: file } }, store: t.ctx.store, log: quiet });
            assert.strictEqual((await jobs.runOnce()).lines, 0);
            assert.strictEqual((await landings()).find((r) => r[2] === '/watch/*')[3], 2);
        });

        await check('with the switch off the collector counts no landing', async () => {
            fs.appendFileSync(file, line({ h: 'openvibe.fun', u: '/play', ref: 'https://www.reddit.com/r/x', sec: 8 }));
            const off = createTrafficCollector({ store: t.ctx.store, file, log: quiet });
            assert.strictEqual((await off.runOnce()).lines, 1);
            assert.ok(!(await landings()).some((r) => r[0] === 'openvibe.fun'), 'nothing for openvibe.fun');
            const sources = await t.ctx.store.db.prepare("SELECT source FROM report_traffic_sources WHERE host = 'openvibe.fun'").all();
            assert.deepStrictEqual(sources.map((r) => r.source), ['Reddit'], 'the public sources still count');
        });

        await check('the page is for staff only: signed out 401, a plain account 403, never cached or indexed', async () => {
            const out = await t.get('/traffic/sites/openvibe.tv/arrivals');
            assert.strictEqual(out.status, 401);
            assert.ok(out.text.includes('next=%2Ftraffic%2Fsites%2Fopenvibe.tv%2Farrivals'), 'sign-in comes back here');
            const plain = await t.get('/traffic/sites/openvibe.tv/arrivals', { headers: PLAIN });
            assert.strictEqual(plain.status, 403);
            assert.ok(plain.text.includes('This page reads the landing pages of OpenVibe&#39;s sites'), plain.text.slice(0, 600));
            for (const r of [out, plain]) {
                assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
                assert.ok(!r.text.includes('/watch/*'), 'no landing page leaks to a non-staff answer');
            }
            const staff = await t.get('/traffic/sites/openvibe.tv/arrivals?days=1', { headers: STAFF });
            assert.strictEqual(staff.status, 200, staff.text.slice(0, 300));
            assert.strictEqual(staff.headers.get('cache-control'), 'private, no-store');
            assert.match(staff.headers.get('x-robots-tag') || '', /noindex/);
            assert.ok(staff.text.includes('noindex, nofollow'));
            assert.ok(staff.text.includes('Where people land'));
            assert.ok(/<code>\/watch\/\*<\/code>[\s\S]*?Google <b>2<\/b>/.test(staff.text), 'the section with its source and count');
            assert.ok(staff.text.includes('Direct <b>1</b>'));
            assert.ok(!staff.text.includes('<code>/c/*</code>') && !staff.text.includes('X <b>'), 'only this site');
        });

        await check('the public site page, its API and its Markdown twin never carry the landings', async () => {
            const api = await t.get('/api/v1/traffic/sites/openvibe.tv?days=1');
            assert.strictEqual(api.status, 200);
            const j = api.json();
            assert.strictEqual(j.landings, undefined);
            assert.ok(!JSON.stringify(j).includes('arrivals'));
            const page = await t.get('/traffic/sites/openvibe.tv?days=1', { headers: STAFF });
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('Where people land') && !page.text.includes('/arrivals'));
            for (const r of [await t.get('/traffic/sites/openvibe.tv/arrivals.md', { headers: STAFF }),
                await t.get('/traffic/sites/openvibe.tv/arrivals', { headers: { ...STAFF, accept: 'text/markdown' } })]) {
                assert.ok(!r.text.includes('Google') && !r.text.includes('/watch/*'), `no twin of the staff page (${r.status})`);
            }
        });

        await check('past 5000 section-and-source rows, the total, the section count and each section still count every arrival', async () => {
            // 60 sections × 100 sources = 6000 rows of one arrival each; the last section has a second arrival from src0.
            await t.ctx.store.db.exec(`INSERT INTO report_traffic_landings (day, host, source, path, requests)
                SELECT CURRENT_DATE, 'openvibe.blog', 'src' || s, '/p' || lpad(p::text, 2, '0') || '/*', CASE WHEN p = 59 AND s = 0 THEN 2 ELSE 1 END
                FROM generate_series(0, 59) p, generate_series(0, 99) s`);
            const d = await require('../server/traffic/query').landings(t.ctx.store, 'openvibe.blog', { days: 7 });
            assert.strictEqual(d.total, 6001);
            assert.strictEqual(d.pageCount, 60);
            assert.strictEqual(d.pages.length, 40);
            assert.deepStrictEqual(d.pages[0], { path: '/p59/*', arrivals: 101, sources: ['src0', 'src1', 'src10', 'src11', 'src12'].map((source, i) => ({ source, requests: i ? 1 : 2 })) });
            assert.ok(d.pages.slice(1).every((p) => p.arrivals === 100 && p.sources.length === 5), 'every section shown has all its arrivals');
            const page = await t.get('/traffic/sites/openvibe.blog/arrivals', { headers: STAFF });
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('<span class="rp-tile-l">Arrivals</span><b class="rp-tile-v">6,001</b>'), 'the Arrivals tile is the whole window');
            assert.ok(page.text.includes('<span class="rp-tile-l">Landing pages</span><b class="rp-tile-v">60</b>'), 'the tile counts every section, not the 40 listed');
        });

        await check('a read that fails is a 503, never an empty list', async () => {
            await t.ctx.store.db.exec('ALTER TABLE report_traffic_landings RENAME TO report_traffic_landings_moved');
            try {
                const r = await t.get('/traffic/sites/openvibe.tv/arrivals', { headers: STAFF });
                assert.strictEqual(r.status, 503);
                assert.ok(!r.text.includes('No arrival was counted'));
            } finally { await t.ctx.store.db.exec('ALTER TABLE report_traffic_landings_moved RENAME TO report_traffic_landings'); }
            const empty = await t.get('/traffic/sites/openvibe.wiki/arrivals', { headers: STAFF });
            assert.strictEqual(empty.status, 200);
            assert.ok(empty.text.includes('No arrival was counted'), 'a site with none says so');
        });
    } finally { await t.close(); }

    const off = await boot({ db: true, sso, env: { OV_NETWORK_PUBLIC_KEY: publicKey } });
    try {
        await check('switch off: the job counts no landing and the page is a 404 even for staff', async () => {
            const f2 = path.join(dir, 'off.log');
            fs.writeFileSync(f2, line({ u: '/watch/abc', ref: 'https://www.google.com/', sec: 1 }));
            const jobs = createTrafficJobs({ config: { trafficLandings: off.config.trafficLandings, jobs: { trafficLog: f2 } }, store: off.ctx.store, log: quiet });
            assert.strictEqual((await jobs.runOnce()).lines, 1);
            assert.strictEqual(await off.ctx.store.db.value('SELECT COUNT(*)::int AS n FROM report_traffic_landings'), 0);
            assert.strictEqual((await off.get('/traffic/sites/openvibe.tv/arrivals', { headers: STAFF })).status, 404);
        });
    } finally { await off.close(); }
    fs.rmSync(dir, { recursive: true, force: true });
    done();
})().catch((e) => { console.error(e); process.exit(1); });
