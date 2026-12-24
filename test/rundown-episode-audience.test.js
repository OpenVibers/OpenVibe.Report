'use strict';

/**
 * A Rundown episode at Report follows the audience Live gives it (openvibe-sdk/share's four): only an Everyone episode
 * leaves as a public, cacheable, indexed page. An episode shared with Anyone with the link is shown to the reader who
 * has the link, `private, no-store` and noindex, so no shared cache or crawler keeps a public copy after the streamer
 * narrows it; the next read after that is a 404. An answer naming no audience is treated the same way (fail closed).
 * A 404 on the episode and after-show routes points a named recipient to OpenVibe.Live, whatever the id.
 */
const assert = require('assert');
const { boot, check, done, stubFetch, jsonResponse, defaults } = require('./helpers/boot');

(async () => {
    const base = defaults().episode;
    // What Live answers for /api/rundown/e/7 right now: an episode with this audience, or null for its 404.
    let audience = 'public';
    const stub = stubFetch();
    const fetchImpl = async (url, init) => {
        if (/\/api\/rundown\/e\/7$/.test(new URL(String(url)).pathname)) {
            if (audience === null) return jsonResponse({ error: 'No such episode' }, 404);
            const episode = { ...base.episode, audience };
            if (audience === undefined) delete episode.audience;
            return new Response(JSON.stringify({ ...base, episode }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
        }
        return stub(url, init);
    };
    const t = await boot({ fetchImpl });
    try {
        await check('an Everyone episode is the public page it always was: cached two minutes and indexed', async () => {
            audience = 'public';
            const r = await t.get('/rundown/e/7');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
            assert.strictEqual(r.headers.get('x-robots-tag'), null);
            assert.match(r.text, /<meta name="robots" content="index, follow">/);
            assert.ok(!r.text.includes('Shared by link'));
        });

        await check('a link-only episode is shown to the link holder, never as a public or indexed copy', async () => {
            audience = 'link';
            const r = await t.get('/rundown/e/7');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('A written-up stream'), 'the link holder reads it');
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.strictEqual(r.headers.get('x-robots-tag'), 'noindex, nofollow');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            assert.ok(r.text.includes('Shared by link: only people with the link can open it.'));
        });

        await check('narrowed after a link read: the next read is a 404 with no copy of the episode', async () => {
            audience = 'link';
            assert.strictEqual((await t.get('/rundown/e/7')).status, 200);
            audience = null;
            const r = await t.get('/rundown/e/7');
            assert.strictEqual(r.status, 404);
            assert.ok(!r.text.includes('A written-up stream'));
        });

        await check('an answer naming no audience (an older Live) is not made public', async () => {
            audience = undefined;
            const r = await t.get('/rundown/e/7');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.strictEqual(r.headers.get('x-robots-tag'), 'noindex, nofollow');
        });

        await check('a 404 on the episode and after-show routes points named recipients to OpenVibe.Live', async () => {
            audience = null;
            const ep = await t.get('/rundown/e/7');
            assert.strictEqual(ep.status, 404);
            assert.ok(ep.text.includes('href="https://openvibe.live/rundown/e/7"'), 'episode link to Live');
            assert.ok(ep.text.includes('Shared with you? Open it on OpenVibe.Live'));
            // A stream with no report at all says the same: the page never tells which.
            const tt = await boot({ data: { recap: null } });
            try {
                const rc = await tt.get('/after-show/42');
                assert.strictEqual(rc.status, 404);
                assert.ok(rc.text.includes('href="https://openvibe.live/recap/42"'), 'after-show link to Live');
            } finally { await tt.close(); }
        });

        await check('other 404s carry no Live link', async () => {
            const r = await t.get('/nope-not-a-page');
            assert.strictEqual(r.status, 404);
            assert.ok(!r.text.includes('Shared with you?'));
        });
    } finally {
        await t.close();
        done();
    }
})();
