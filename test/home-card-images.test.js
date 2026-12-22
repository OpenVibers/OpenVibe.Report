'use strict';
// Report Home's episode cards (plan 39 SEARCH-04): every card shows a picture the page can really load, or the kit's
// fallback. A lazy <img> is not proof of a picture: the CSP the same response sends must let its address load, and
// the card's CSS must draw it over the whole media box. Live gives a streamer's avatar as their Google or Twitch
// address, which Report's CSP refuses; such a card draws the letters (or the type's icon), never a broken picture.
//   node test/home-card-images.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');

const user = (username, avatar_url) => ({ username, display_name: username, avatar_url });
const STREAMS = [
    // A recording's thumbnail on Media, a Google avatar: the thumbnail, and letters by the name.
    { stream_id: 11, title: 'One', episode: { title: 'Thumb and Google face' }, thumbnail_url: 'https://openvibe.media/t/vod-11.jpg', user: user('ann', 'https://lh3.googleusercontent.com/a/abc=s96-c') },
    // The live frame on Live, a Media avatar: both pictures.
    { stream_id: 12, title: 'Two', live: true, episode: { title: 'Live frame' }, thumbnail_url: 'https://openvibe.live/api/thumbnails/stream-12.jpg', user: user('bo', 'https://openvibe.media/o/med_01ABC') },
    // A thumbnail on a host the CSP refuses, a Media avatar: the face cover, not the refused picture.
    { stream_id: 13, title: 'Three', episode: { title: 'Foreign thumb' }, thumbnail_url: 'https://cdn.example.com/x.jpg', user: user('cy', 'https://openvibe.media/o/med_01DEF') },
    // No thumbnail, a Twitch avatar: the stream icon and letters.
    { stream_id: 14, title: 'Four', episode: { title: 'Nothing loadable' }, thumbnail_url: null, user: user('di', 'https://static-cdn.jtvnw.net/u/p-150x150.png') },
    // Plain http on an allowed host and a protocol-relative avatar: neither loads on an https page under this CSP.
    { stream_id: 15, title: 'Five', episode: { title: 'Insecure' }, thumbnail_url: 'http://openvibe.live/api/thumbnails/stream-15.jpg', user: user('ed', '//openvibe.media/o/med_01GHI') },
];

/** img-src from the response's own CSP, as the browser would apply it. */
function imgSrc(headers) {
    const csp = String(headers.get('content-security-policy') || '');
    const d = csp.split(';').map((x) => x.trim()).find((x) => x.startsWith('img-src '));
    assert.ok(d, 'the page sends an img-src');
    return d.split(/\s+/).slice(1);
}
/** Whether a picture's address loads under img-src on https://openvibe.report (host sources are exact here). */
function loads(src, sources) {
    const u = new URL(src.replace(/&amp;/g, '&'), 'https://openvibe.report/');
    if (u.origin === 'https://openvibe.report') return sources.includes("'self'");
    if (u.protocol === 'data:') return sources.includes('data:');
    return u.protocol === 'https:' && sources.includes(u.origin);
}
function cardsIn(page) {
    const start = page.indexOf('id="episodes"');
    assert.ok(start > 0, 'the home has the Latest episodes rail');
    const rail = page.slice(start, page.indexOf('</section>', start));
    return rail.split('<article class="ovk-card').slice(1).map((c) => {
        const title = (c.match(/class="ovk-card-link"[^>]*>([^<]*)</) || [])[1];
        const media = c.slice(c.indexOf('<div class="ovk-card-media">'), c.indexOf('<div class="ovk-card-body">'));
        const body = c.slice(c.indexOf('<div class="ovk-card-body">'));
        return { title, media, body, imgs: [...c.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]) };
    });
}
const srcOf = (tag) => (tag.match(/\bsrc="([^"]*)"/) || [])[1] || '';

(async () => {
    const t = await boot({ data: { rundown: { streams: STREAMS, counts: { takes: 9 } } } });
    try {
        // Read inside a check: the helper's done() exits 0, so an assertion outside one would pass unseen.
        let r; let sources = []; let cards = []; let by = {};
        await check('the home answers with its CSP and the episodes rail', async () => {
            r = await t.get('/');
            assert.strictEqual(r.status, 200, r.text);
            sources = imgSrc(r.headers);
            cards = cardsIn(r.text);
            by = Object.fromEntries(cards.map((c) => [c.title, c]));
        });
        if (!r || r.status !== 200 || !cards.length) return;

        await check('every card shows a loadable picture or the fallback, never a refused or empty one', async () => {
            assert.strictEqual(cards.length, STREAMS.length, 'one card per stream');
            for (const c of cards) {
                for (const tag of c.imgs) {
                    const src = srcOf(tag);
                    assert.ok(src, `${c.title}: an <img> with no address draws nothing (${tag})`);
                    assert.ok(loads(src, sources), `${c.title}: ${src} is refused by this page's img-src (${sources.join(' ')})`);
                }
                const cover = /^<div class="ovk-card-media"><img\b/.test(c.media);
                const fallback = /<span class="ovk-card-noimg[^"]*"[^>]*>(?:<svg\b|<img\b)/.test(c.media);
                assert.ok(cover !== fallback, `${c.title}: the media is exactly one of a picture or the fallback`);
                assert.ok(/<img class="ovk-mark"[^>]*src="[^"]+"/.test(c.body) || /<span class="ovk-mark"[^>]*>[A-Z?]{1,2}<\/span>/.test(c.body),
                    `${c.title}: the name has a face that loads or its letters`);
            }
        });

        await check('a picture the page can load is the cover', async () => {
            assert.match(by['Thumb and Google face'].media, /^<div class="ovk-card-media"><img src="https:\/\/openvibe\.media\/t\/vod-11\.jpg"/);
            assert.match(by['Live frame'].media, /^<div class="ovk-card-media"><img src="https:\/\/openvibe\.live\/api\/thumbnails\/stream-12\.jpg"/);
            assert.match(by['Live frame'].body, /<img class="ovk-mark" src="https:\/\/openvibe\.media\/o\/med_01ABC\?w=96"/);
        });

        await check('a refused picture falls back: the face, the type icon, the letters', async () => {
            assert.match(by['Thumb and Google face'].body, /<span class="ovk-mark"[^>]*>AN<\/span>/, 'letters, not the Google face');
            assert.match(by['Foreign thumb'].media, /<span class="ovk-card-noimg ovk-card-noimg--who"[^>]*><img class="ovk-card-noimg-bg" src="https:\/\/openvibe\.media\/o\/med_01DEF\?w=160"/);
            for (const title of ['Nothing loadable', 'Insecure']) {
                assert.match(by[title].media, /^<div class="ovk-card-media"><span class="ovk-card-noimg"><svg\b/, `${title}: the stream icon`);
                assert.strictEqual(by[title].imgs.length, 0, `${title}: no picture at all`);
            }
            assert.ok(!/googleusercontent|jtvnw|example\.com|http:\/\/openvibe/.test(cards.map((c) => c.imgs.join('')).join('')), 'no refused address reaches a card');
        });

        await check('the cover and the fallback fill the card, so neither is a lazy flag on an invisible box', async () => {
            assert.match(r.text, /<link rel="stylesheet" href="[^"]*room\.css[^"]*">/, 'the page loads the card CSS');
            const css = fs.readFileSync(path.join(path.dirname(require.resolve('openvibe-shared/kit')), 'room.css'), 'utf8');
            assert.match(css, /\.ovk-card-media \{[^}]*aspect-ratio: var\(--ovk-ar, 16\/9\)/, 'the media box has a size');
            assert.match(css, /\.ovk-card-media > img, \.ovk-card-video \{ position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; \}/, 'the picture covers it');
            assert.match(css, /\.ovk-card-noimg \{ position: absolute; inset: 0; display: grid;/, 'the fallback covers it');
        });

        await check('the CSP and the cards read one list', async () => {
            const { IMG_SRC, shownImage } = require('../server/img-src');
            assert.deepStrictEqual(sources, [...IMG_SRC]);
            assert.strictEqual(shownImage('/img/a.png'), '/img/a.png');
            for (const bad of ['//openvibe.media/x', '/\\evil.example/x', 'https://user@openvibe.media/x', 'https://openvibe.media.evil.example/x', 'javascript:alert(1)', 'data:image/png;base64,AA', ' ', null]) {
                assert.strictEqual(shownImage(bad), '', String(bad));
            }
        });
    } finally {
        await done(t);
    }
})().catch((e) => { console.error(e); process.exit(1); });
