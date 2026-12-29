'use strict';
// Report's episode and after-show cards (plan 39 SEARCH-04): every card shows a picture the page can really load, or
// the kit's fallback, and a picture that is allowed but fails at its host (gone, a 404, bytes that do not decode)
// becomes that fallback too. A lazy <img> is not proof of a picture: the CSP the same response sends must let its
// address load, the card's CSS must draw it over the whole media box, and when it fails the page itself must put the
// face cover, the type's icon or the letters in its place. The pages are mounted in a DOM (linkedom) with the page's
// own fallback script, and each picture is made to load or to fail.
//   node test/home-card-images.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
// Shared's own dependency (openvibe-shared/package.json "linkedom"), so it is installed wherever Report's tests run.
const { parseHTML } = require('linkedom');
const { boot, check, done, defaults } = require('./helpers/boot');
const client = require('../public/js/img-fallback.js');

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
const D = defaults();
const DATA = {
    rundown: { ...D.rundown, on_air: [], streams: STREAMS, counts: { takes: 9 } },
    // After-show cards on a channel: one thumbnail on Live, one on a refused host.
    channel: { recaps: [
        { stream_id: 21, title: 'Seattle Today', headline: 'Allowed thumb', grade: 'A', duration_seconds: 2017, ended_at: '2026-10-27 10:33:00', thumbnail_url: 'https://openvibe.live/api/thumbnails/stream-21.jpg' },
        { stream_id: 22, title: 'Tacoma', headline: 'Refused thumb', duration_seconds: 900, ended_at: '2026-10-26 10:33:00', thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg' },
    ] },
    recap: { ...D.recap, recap: { ...D.recap.recap, streamer: user('goosely', 'https://openvibe.media/o/med_01JKL') } },
    speaker: { ...D.speaker, user: user('goosely', 'https://openvibe.media/o/med_01JKL') },
};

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

/** The page in a DOM with its fallback script installed, as the browser runs it from <head>. */
function mount(html) {
    const { document, window } = parseHTML(html);
    const listening = [];
    const add = document.addEventListener.bind(document);
    document.addEventListener = (type, fn, opts) => { listening.push({ type, capture: opts === true || !!(opts && opts.capture) }); return add(type, fn, opts); };
    client.install(document);
    return { document, window, listening };
}
// An <img>'s load and error events do not bubble; the browser still delivers them to the document's capture listener.
// linkedom has no capture phase for a non-bubbling event, so the test lets it bubble to reach the same listener.
const fire = (m, img, type) => img.dispatchEvent(new m.window.Event(type, { bubbles: true }));

/** What a card shows now: its cover ('cover' | 'face' | 'icon') and its face mark ('face' | 'letters' | ''). */
function state(card) {
    const media = card.querySelector('.ovk-card-media');
    const first = media && media.firstElementChild;
    const cover = !first ? '' : first.localName === 'img' ? 'cover'
        : first.classList.contains('ovk-card-noimg--who') ? 'face'
            : first.classList.contains('ovk-card-noimg') && first.querySelector('svg') ? 'icon' : `other:${first.outerHTML.slice(0, 60)}`;
    const mk = card.querySelector('.ovk-card-body > .ovk-mark');
    const face = !mk ? '' : mk.localName === 'img' ? 'face' : /^[A-Z?]{1,2}$/.test(mk.textContent) ? 'letters' : 'other';
    return { cover, face, letters: mk && mk.localName === 'span' ? mk.textContent : '' };
}
const titleOf = (card) => (card.querySelector('.ovk-card-link') || {}).textContent;

/** The home's Latest episodes cards: exactly one per stream the Rundown sent, or a failure (never an early pass). */
function episodeCards(document, want) {
    const rail = document.getElementById('episodes');
    assert.ok(rail, 'the home has the Latest episodes rail');
    const cards = [...rail.querySelectorAll('article.ovk-card')];
    assert.strictEqual(cards.length, want, `the rail has one card per stream (${want}), not ${cards.length}`);
    return Object.fromEntries(cards.map((c) => [titleOf(c), c]));
}

/** Fails every picture still shown in a card or a face mark, until none is left; returns how many failed. */
function failAll(m) {
    let n = 0;
    for (let round = 0; round < 10; round++) {
        const imgs = [...m.document.querySelectorAll('article.ovk-card img, img.ovk-mark')];
        if (!imgs.length) return n;
        for (const img of imgs) { fire(m, img, 'error'); n++; }
    }
    throw new Error('pictures kept coming back after failing');
}

(async () => {
    const t = await boot({ data: DATA });
    try {
        let r; let sources = []; let page = null;
        await check('required-episode-count: the home answers with its CSP and all five episode cards', async () => {
            r = await t.get('/');
            assert.strictEqual(r.status, 200, r.text);
            sources = imgSrc(r.headers);
            page = mount(r.text);
            episodeCards(page.document, STREAMS.length);
        });

        await check('required-episode-count: a rail with no cards fails, it does not pass by returning early', async () => {
            const empty = parseHTML('<html><body><section id="episodes"><h2>Latest episodes</h2></section></body></html>');
            assert.throws(() => episodeCards(empty.document, STREAMS.length), /one card per stream \(5\), not 0/);
            const fewer = parseHTML(`<html><body><section id="episodes">${'<article class="ovk-card"></article>'.repeat(4)}</section></body></html>`);
            assert.throws(() => episodeCards(fewer.document, STREAMS.length), /not 4/);
        });

        await check('every picture on the page, fallbacks included, is one this page\'s img-src lets load', async () => {
            const tags = [...r.text.matchAll(/<img\b[^>]*>/g)].map((x) => x[0]);
            assert.ok(tags.length, 'the page has pictures');
            for (const tag of tags) {
                const src = (tag.match(/\bsrc="([^"]*)"/) || [])[1] || '';
                assert.ok(src, `an <img> with no address draws nothing (${tag})`);
                assert.ok(loads(src, sources), `${src} is refused by this page's img-src (${sources.join(' ')})`);
            }
            assert.ok(!/googleusercontent|jtvnw|example\.com|ytimg|http:\/\/openvibe|"\/\/openvibe/.test(r.text.match(/<img\b[^>]*>/g).join('')), 'no refused address reaches a picture');
        });

        await check('as rendered: a picture the page can load is the cover, a refused one is the fallback', async () => {
            const by = episodeCards(page.document, STREAMS.length);
            assert.deepStrictEqual(state(by['Thumb and Google face']), { cover: 'cover', face: 'letters', letters: 'AN' });
            assert.deepStrictEqual(state(by['Live frame']), { cover: 'cover', face: 'face', letters: '' });
            assert.deepStrictEqual(state(by['Foreign thumb']), { cover: 'face', face: 'face', letters: '' });
            assert.deepStrictEqual(state(by['Nothing loadable']), { cover: 'icon', face: 'letters', letters: 'DI' });
            assert.deepStrictEqual(state(by['Insecure']), { cover: 'icon', face: 'letters', letters: 'ED' });
            assert.strictEqual(by['Live frame'].querySelector('.ovk-card-media > img').getAttribute('src'), 'https://openvibe.live/api/thumbnails/stream-12.jpg');
            assert.strictEqual(by['Live frame'].querySelector('.ovk-card-body > img.ovk-mark').getAttribute('src'), 'https://openvibe.media/o/med_01ABC?w=96');
            assert.strictEqual(by['Foreign thumb'].querySelector('.ovk-card-noimg-bg').getAttribute('src'), 'https://openvibe.media/o/med_01DEF?w=160');
        });

        await check('mounted-success-error-fallback: the script listens for a picture\'s error from <head>, before any picture', async () => {
            assert.ok(page.listening.some((l) => l.type === 'error' && l.capture), 'an error listener in the capture phase (an <img> error does not bubble)');
            const head = r.text.slice(0, r.text.indexOf('</head>'));
            const tag = (head.match(/<script src="(\/js\/img-fallback\.js\?v=[0-9a-f]{10})"><\/script>/) || [])[1];
            assert.ok(tag, 'the head loads /js/img-fallback.js, not deferred (it must listen before the pictures load)');
            assert.ok(r.text.indexOf(tag) < r.text.indexOf('<img'), 'the script comes before the first picture');
            const js = await t.get(tag);
            assert.strictEqual(js.status, 200);
            assert.strictEqual(js.text, fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'img-fallback.js'), 'utf8'));
            const csp = String(r.headers.get('content-security-policy'));
            assert.match(csp, /script-src 'self'/, 'this page\'s CSP lets its own script run');
        });

        await check('mounted-success-error-fallback: pictures that load change nothing', async () => {
            const m = mount(r.text);
            const before = m.document.getElementById('episodes').outerHTML;
            for (const img of m.document.querySelectorAll('img')) fire(m, img, 'load');
            assert.strictEqual(m.document.getElementById('episodes').outerHTML, before);
            const by = episodeCards(m.document, STREAMS.length);
            assert.deepStrictEqual(state(by['Live frame']), { cover: 'cover', face: 'face', letters: '' });
        });

        await check('mounted-success-error-fallback: a cover that fails becomes the face cover, then the icon; a face becomes letters', async () => {
            const m = mount(r.text);
            const by = episodeCards(m.document, STREAMS.length);
            const live = by['Live frame'];
            fire(m, live.querySelector('.ovk-card-media > img'), 'error');
            assert.deepStrictEqual(state(live), { cover: 'face', face: 'face', letters: '' }, 'the cover failed: the person\'s face');
            assert.strictEqual(live.querySelector('.ovk-card-noimg-face').getAttribute('src'), 'https://openvibe.media/o/med_01ABC?w=160');
            fire(m, live.querySelector('.ovk-card-noimg-face'), 'error');
            assert.deepStrictEqual(state(live), { cover: 'icon', face: 'face', letters: '' }, 'the face cover failed: the stream icon');
            fire(m, live.querySelector('.ovk-card-body > img.ovk-mark'), 'error');
            assert.deepStrictEqual(state(live), { cover: 'icon', face: 'letters', letters: 'BO' }, 'the face failed: the letters');
            assert.ok(!live.querySelector('img') && !live.querySelector('template'), 'nothing of the failed pictures is left');

            // No face this page can show behind the cover: a failed cover is the stream icon at once.
            const thumb = by['Thumb and Google face'];
            fire(m, thumb.querySelector('.ovk-card-media > img'), 'error');
            assert.deepStrictEqual(state(thumb), { cover: 'icon', face: 'letters', letters: 'AN' });

            // The face cover's blurred copy fails first (the same picture): the icon, once.
            const foreign = by['Foreign thumb'];
            fire(m, foreign.querySelector('.ovk-card-noimg-bg'), 'error');
            assert.deepStrictEqual(state(foreign), { cover: 'icon', face: 'face', letters: '' });
            assert.strictEqual(foreign.querySelectorAll('.ovk-card-noimg').length, 1);
            assert.deepStrictEqual(state(by['Nothing loadable']), { cover: 'icon', face: 'letters', letters: 'DI' }, 'a card nobody failed is as it was');
        });

        await check('mounted-success-error-fallback: a picture that failed before the script ran is replaced when it runs', async () => {
            const { document } = parseHTML(r.text);
            const by = episodeCards(document, STREAMS.length);
            const broken = by['Live frame'].querySelector('.ovk-card-media > img');
            Object.defineProperties(broken, { complete: { value: true }, naturalWidth: { value: 0 } });
            const fine = by['Thumb and Google face'].querySelector('.ovk-card-media > img');
            Object.defineProperties(fine, { complete: { value: true }, naturalWidth: { value: 640 } });
            const pending = by['Live frame'].querySelector('.ovk-card-body > img.ovk-mark');
            Object.defineProperties(pending, { complete: { value: false }, naturalWidth: { value: 0 } });
            client.install(document);
            assert.strictEqual(state(by['Live frame']).cover, 'face', 'the broken cover is the face cover');
            assert.strictEqual(state(by['Live frame']).face, 'face', 'a picture still loading is left alone');
            assert.strictEqual(state(by['Thumb and Google face']).cover, 'cover', 'a decoded picture is left alone');
        });

        await check('mounted-success-error-fallback: Home, the Rundown, a voice, a channel\'s after-shows and an after-show: every failed picture ends as a fallback', async () => {
            const pages = {
                '/': { cards: STREAMS.length, marks: 0 },
                '/rundown': { cards: STREAMS.length, marks: 0 },
                '/rundown/s/goosely': { cards: 0, marks: 1 },
                '/c/goosely': { cards: 2, marks: 0 },
                '/after-show/7': { cards: 0, marks: 1 },
            };
            for (const [url, want] of Object.entries(pages)) {
                const res = await t.get(url);
                assert.strictEqual(res.status, 200, `${url}: ${res.status}`);
                const m = mount(res.text);
                const cards = [...m.document.querySelectorAll('main article.ovk-card')];
                assert.ok(cards.length >= want.cards, `${url}: ${want.cards} cards or more, not ${cards.length}`);
                const marks = m.document.querySelectorAll('main img.ovk-mark').length;
                assert.ok(marks >= want.marks, `${url}: a face to fail`);
                const failed = failAll(m);
                assert.ok(failed > 0, `${url}: some picture was made to fail`);
                for (const c of m.document.querySelectorAll('main article.ovk-card')) {
                    const s = state(c);
                    assert.strictEqual(s.cover, 'icon', `${url} ${titleOf(c)}: every cover ends as the type's icon (${s.cover})`);
                    assert.ok(s.face === '' || s.face === 'letters', `${url} ${titleOf(c)}: the face ends as letters (${s.face})`);
                }
                for (const mk of m.document.querySelectorAll('main .ovk-mark')) {
                    assert.strictEqual(mk.localName, 'span', `${url}: a failed face is its letters`);
                    assert.match(mk.textContent, /^[A-Z?]{1,2}$/);
                }
            }
            const ch = mount((await t.get('/c/goosely')).text);
            const allowed = [...ch.document.querySelectorAll('main article.ovk-card')].find((c) => titleOf(c) === 'Allowed thumb');
            const refused = [...ch.document.querySelectorAll('main article.ovk-card')].find((c) => titleOf(c) === 'Refused thumb');
            assert.strictEqual(state(allowed).cover, 'cover');
            assert.strictEqual(state(refused).cover, 'icon', 'an after-show thumbnail the CSP refuses is never drawn');
            fire(ch, allowed.querySelector('.ovk-card-media > img'), 'error');
            assert.strictEqual(state(allowed).cover, 'icon', 'an after-show cover that fails is the stream icon');
            const as = mount((await t.get('/after-show/7')).text);
            const face = as.document.querySelector('main img.ovk-mark');
            assert.strictEqual(face.getAttribute('src'), 'https://openvibe.media/o/med_01JKL?w=96');
            fire(as, face, 'error');
            assert.strictEqual(as.document.querySelector('main .rp-meta .ovk-mark').textContent, 'GO', 'the streamer\'s letters');
        });

        await check('the cover and the fallback fill the card, so neither is a lazy flag on an invisible box', async () => {
            assert.match(r.text, /<link rel="stylesheet" href="[^"]*room\.css[^"]*">/, 'the page loads the card CSS');
            const css = fs.readFileSync(path.join(path.dirname(require.resolve('openvibe-shared/kit')), 'room.css'), 'utf8');
            assert.match(css, /\.ovk-card-media \{[^}]*aspect-ratio: var\(--ovk-ar, 16\/9\)/, 'the media box has a size');
            // Any rule that names the picture and lays it over the whole box: which other parts share that rule is Shared's business.
            const cover = (css.match(/[^{}]*\.ovk-card-media > img[^{}]*\{[^}]*\}/g) || []).find((r) => /object-fit: cover/.test(r)) || '';
            assert.match(cover, /position: absolute;[^}]*inset: 0;[^}]*width: 100%;[^}]*height: 100%/, 'the picture covers it');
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
