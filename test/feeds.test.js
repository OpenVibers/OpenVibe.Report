'use strict';
// RSS and Atom feeds for public agent session reports (seo.feedXml), ETag/304, head links and llms Feeds line.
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
        });

        const pub = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Ship the checkout page & tests', ref: 'tsk_feed_public' } }), headers: { authorization: 'Bearer good' } });
        assert.strictEqual(pub.status, 201, pub.text);
        const pubId = pub.json().id;
        const priv = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Secret private title', ref: 'tsk_feed_private' }, summary: 'Private summary that must not leak.', visibility: 'private' }), headers: { authorization: 'Bearer good' } });
        assert.strictEqual(priv.status, 201);
        const link = await t.get('/internal/session-reports', { method: 'POST', json: report({ task: { title: 'Link-only title', ref: 'tsk_feed_link' }, summary: 'Link-only summary that must not leak.', visibility: 'unlisted' }), headers: { authorization: 'Bearer good' } });
        assert.strictEqual(link.status, 201);

        await check('RSS and Atom list only public reports with valid Atom, escaping and validators', async () => {
            const rss = await t.get('/feed.xml');
            assert.strictEqual(rss.status, 200, rss.text);
            assert.strictEqual(rss.headers.get('cache-control'), 'public, max-age=300');
            assert.ok(rss.headers.get('etag'));
            assert.ok(rss.text.includes(`https://openvibe.report/s/${pubId}`));
            assert.ok(rss.text.includes(xmlEsc('Ship the checkout page & tests')));
            assert.ok(rss.text.includes(xmlEsc('Asked for a checkout page & tests; the agent built <it>.')));
            assert.ok(!rss.text.includes('Secret private title') && !rss.text.includes('Private summary') && !rss.text.includes('Link-only'), 'nonpublic reports stay out');
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': rss.headers.get('etag') } })).status, 304);
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': '"stale"' } })).status, 200);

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
        });

        await check('head links on pages and llms.txt Feeds line', async () => {
            for (const path of ['/', '/datasets', '/state']) {
                const page = await t.get(path);
                assert.strictEqual(page.status, 200, path);
                assert.ok(page.text.includes('type="application/rss+xml"') && page.text.includes('href="/feed.xml"'), `${path}: RSS link`);
                assert.ok(page.text.includes('type="application/atom+xml"') && page.text.includes('href="/feed.atom"'), `${path}: Atom link`);
            }
            const llms = await t.get('/llms.txt');
            assert.ok(llms.text.includes('https://openvibe.report/feed.xml') && llms.text.includes('https://openvibe.report/feed.atom'));
            assert.ok(/Feeds/.test(llms.text));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
