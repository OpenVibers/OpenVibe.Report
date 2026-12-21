'use strict';
// RSS, Atom and JSON Feed for public agent session reports (seo.feedXml), ETag/304, head links and llms Feeds line.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const OWNER = 'usr_01JAN2C3D4E5F6G7H8J9K0MNPS';
function report(over = {}) {
    return {
        owner: OWNER,
        source: 'codes',
        task: { title: 'Ship the checkout page', ref: 'tsk_feed_public' },
        started_at: '2026-12-17T09:00:00.000Z',
        ended_at: '2026-12-17T09:42:00.000Z',
        worked_seconds: 2520,
        outcome: 'done',
        summary: 'Asked for a checkout page & tests; the agent built <it>.',
        timeline: [],
        outputs: [],
        proof: { tests: { passed: 12, failed: 0 }, screenshots: [], review: null },
        visibility: 'public',
        ...over,
    };
}
const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
const atomProblems = (xml) => {
    const out = [];
    for (const [name, re] of [
        ['root', /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/],
        ['id', /<id>[^<]+<\/id>/], ['title', /<title>[^<]+<\/title>/],
        ['updated', /<updated>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z<\/updated>/],
        ['feed author', /<author><name>OpenVibe\.Report<\/name><uri>https:\/\/openvibe\.report\/<\/uri><\/author>/],
    ]) if (!re.test(xml)) out.push(name);
    for (const entry of xml.match(/<entry>[\s\S]*?<\/entry>/g) || []) {
        for (const [name, re] of [['entry id', /<id>[^<]+<\/id>/], ['entry title', /<title>[^<]+<\/title>/], ['entry link', /<link href="https:\/\/openvibe\.report\/s\/[^"]+"\/>/], ['entry updated', /<updated>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z<\/updated>/]]) {
            if (!re.test(entry)) out.push(name);
        }
    }
    return out;
};

(async () => {
    const verifyServiceToken = async () => ({ ok: true, claims: { sub: 'svc:codes', cap: ['report.session.write'], aud: ['openvibe.report'] } });
    const t = await boot({ db: true, verifyServiceToken, now: () => Date.parse('2026-12-17T10:00:00Z') });
    try {
        await check('empty feed is stable with the fixed epoch updated time', async () => {
            const atom = await t.get('/feed.atom');
            const again = await t.get('/feed.atom');
            assert.strictEqual(atom.status, 200, atom.text);
            assert.match(atom.headers.get('content-type') || '', /^application\/atom\+xml/);
            assert.strictEqual(atom.text, again.text, 'empty feed is byte-identical');
            assert.match(atom.text, /<updated>1970-01-01T00:00:00\.000Z<\/updated>/);
            const rss = await t.get('/feed.xml');
            assert.match(rss.headers.get('content-type') || '', /^application\/rss\+xml/);
            assert.ok(rss.text.includes('<rss version="2.0"') && rss.text.includes('<lastBuildDate>Thu, 01 Jan 1970 00:00:00 GMT</lastBuildDate>'));
            const json = await t.get('/feed.json');
            assert.strictEqual(json.status, 200, json.text);
            assert.match(json.headers.get('content-type') || '', /^application\/feed\+json/);
            assert.strictEqual(json.text, (await t.get('/feed.json')).text, 'empty JSON feed is byte-identical');
            const empty = JSON.parse(json.text);
            assert.strictEqual(empty.version, 'https://jsonfeed.org/version/1.1');
            assert.deepStrictEqual(empty.items, []);
        });

        const pub = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Ship the checkout page & tests', ref: 'tsk_feed_public' } }), headers: { authorization: 'Bearer good' } });
        assert.strictEqual(pub.status, 201, pub.text);
        const pubId = pub.json().id;
        const priv = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Secret private title', ref: 'tsk_feed_private' }, summary: 'Private summary that must not leak.', visibility: 'private' }), headers: { authorization: 'Bearer good' } });
        assert.strictEqual(priv.status, 201);
        const link = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Link-only title', ref: 'tsk_feed_link' }, summary: 'Link-only summary that must not leak.', visibility: 'unlisted' }), headers: { authorization: 'Bearer good' } });
        assert.strictEqual(link.status, 201);

        await check('RSS, Atom and JSON Feed list only public reports with valid Atom, escaping and validators', async () => {
            const rss = await t.get('/feed.xml');
            assert.strictEqual(rss.status, 200, rss.text);
            assert.strictEqual(rss.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
            assert.ok(rss.headers.get('etag'));
            assert.ok(rss.text.includes(`https://openvibe.report/s/${pubId}`));
            assert.ok(rss.text.includes(xmlEsc('Ship the checkout page & tests')));
            assert.ok(rss.text.includes(xmlEsc('Asked for a checkout page & tests; the agent built <it>.')));
            assert.ok(!rss.text.includes('Secret private title') && !rss.text.includes('Private summary') && !rss.text.includes('Link-only'), 'nonpublic reports stay out');
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': rss.headers.get('etag') } })).status, 304);
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': '"stale"' } })).status, 200);

            const json = await t.get('/feed.json');
            assert.strictEqual(json.status, 200, json.text);
            assert.match(json.headers.get('content-type') || '', /^application\/feed\+json/);
            assert.strictEqual(json.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
            assert.ok(json.headers.get('etag'));
            const jbody = JSON.parse(json.text);
            assert.strictEqual(jbody.version, 'https://jsonfeed.org/version/1.1');
            assert.strictEqual(jbody.title, 'OpenVibe.Report: public agent reports');
            assert.strictEqual(jbody.feed_url, 'https://openvibe.report/feed.json');
            assert.strictEqual(jbody.home_page_url, 'https://openvibe.report/');
            assert.strictEqual(jbody.items.length, 1, 'only the one public report');
            assert.strictEqual(jbody.items[0].url, `https://openvibe.report/s/${pubId}`);
            assert.strictEqual(jbody.items[0].title, 'Ship the checkout page & tests');
            assert.ok(jbody.items[0].content_text.includes('Asked for a checkout page & tests; the agent built <it>.'));
            assert.ok(!json.text.includes('Secret private title') && !json.text.includes('Private summary') && !json.text.includes('Link-only'), 'nonpublic reports never enter JSON Feed');
            assert.strictEqual((await t.get('/feed.json', { headers: { 'if-none-match': json.headers.get('etag') } })).status, 304);

            const atom = await t.get('/feed.atom');
            const again = await t.get('/feed.atom');
            assert.strictEqual(atom.status, 200, atom.text);
            assert.match(atom.headers.get('content-type') || '', /^application\/atom\+xml/);
            assert.deepStrictEqual(atomProblems(atom.text), []);
            assert.strictEqual(atom.text, again.text, 'feed is byte-identical between calls');
            const entries = atom.text.match(/<entry>[\s\S]*?<\/entry>/g) || [];
            assert.strictEqual(entries.length, 1, 'only the one public report');
            assert.ok(!atom.text.includes('Secret private title') && !atom.text.includes('Private summary') && !atom.text.includes('Link-only'), 'nonpublic reports never enter Atom');
            assert.strictEqual((await t.get('/feed.atom', { headers: { 'if-none-match': atom.headers.get('etag') } })).status, 304);

            // Revoking public access removes the title/summary on the next revalidation, not after a stale cache.
            const beforeEtag = rss.headers.get('etag');
            await t.ctx.store.db.prepare("UPDATE shares SET audience = 'private' WHERE service = 'report' AND kind = 'session-report' AND resource_id = ?").run(pubId);
            const after = await t.get('/feed.xml');
            assert.strictEqual(after.status, 200);
            assert.ok(!after.text.includes('Ship the checkout page & tests') && !after.text.includes('Asked for a checkout page'), 'revoked report leaves the feed');
            assert.notStrictEqual(after.headers.get('etag'), beforeEtag, 'revocation changes the validator');
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': beforeEtag } })).status, 200, 'old cache must revalidate');
            const goneJson = await t.get('/feed.json');
            assert.strictEqual(goneJson.status, 200);
            assert.deepStrictEqual(JSON.parse(goneJson.text).items, [], 'revoked report leaves the JSON feed');
        });

        await check('head links on pages and llms.txt Feeds line', async () => {
            for (const path of ['/', '/datasets', '/state']) {
                const page = await t.get(path);
                assert.strictEqual(page.status, 200, path);
                assert.ok(page.text.includes('type="application/rss+xml"') && page.text.includes('href="/feed.xml"'), `${path}: RSS link`);
                assert.ok(page.text.includes('type="application/atom+xml"') && page.text.includes('href="/feed.atom"'), `${path}: Atom link`);
                assert.ok(page.text.includes('type="application/feed+json"') && page.text.includes('href="/feed.json"'), `${path}: JSON Feed link`);
            }
            const llms = await t.get('/llms.txt');
            assert.ok(llms.text.includes('https://openvibe.report/feed.xml') && llms.text.includes('https://openvibe.report/feed.atom') && llms.text.includes('https://openvibe.report/feed.json'));
            assert.ok(/Feeds/.test(llms.text));
        });
    } finally { await t.close(); }

    // More than 500 reports: effective-public filtering, newest-first sort and the limit happen in SQL, so the newest
    // reports are never hidden behind the first 500 ID-ordered rows.
    const bulk = await boot({ db: true, verifyServiceToken, now: () => Date.parse('2026-12-17T10:00:00Z') });
    try {
        const db = bulk.ctx.store.db;
        const base = Date.parse('2026-12-01T00:00:00Z');
        for (let i = 1; i <= 510; i++) {
            await db.prepare(`INSERT INTO report_sessions (id, owner, source, task_ref, task_title, outcome, summary, proof, visibility, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?)`).run(
                `rps_BULK${String(i).padStart(22, '0')}`, OWNER, 'codes', `tsk_bulk_${String(i).padStart(4, '0')}`,
                `Bulk report ${i}`, 'done', `Bulk summary ${i}`, '{}', 'public',
                new Date(base + i * 60_000).toISOString(), new Date(base + i * 60_000).toISOString(),
            );
        }
        await check('feed sorts and limits newest first in SQL beyond 500 public reports', async () => {
            const atom = await bulk.get('/feed.atom');
            assert.strictEqual(atom.status, 200, atom.text);
            const titles = [...atom.text.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]);
            assert.ok(titles.includes('Bulk report 510') && titles.includes('Bulk report 461'), 'newest 50 included');
            assert.ok(!titles.includes('Bulk report 460') && !titles.includes('Bulk report 1'), 'older reports limited out');
            assert.strictEqual(titles.filter((t) => /^Bulk report /.test(t)).length, 50, '50 newest reports');
        });
    } finally { await bulk.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
