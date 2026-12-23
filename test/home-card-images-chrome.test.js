'use strict';
// Report Home's episode cards in real Chrome at 390 and 1280 px (plan 39 SEARCH-04): each card paints a picture that
// really decoded, or the kit's fallback, over its whole media box, and the name has a decoded face or its letters.
// A lazy <img> is not proof: each card is scrolled into view so its pictures are fetched, the browser's own
// complete/naturalWidth and the painted boxes are read, and a broken picture left on screen fails the test.
// Pictures on Media and Live are answered by the test (a real PNG, a 404, bytes that are not an image); nothing goes
// to the network. test/home-card-images.test.js checks the same cards' markup and fallback script in a DOM.
//   node test/home-card-images-chrome.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const h = require('openvibe-shared/browser-harness');
const { boot, check, done, defaults } = require('./helpers/boot');

if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
    console.log('home-card-images-chrome: skipped (no Chrome)');
    process.exit(0);
}

/** A real, decodable w×h PNG of one colour. */
function png(w, h, [r, g, b]) {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => {
        const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(td));
        return Buffer.concat([len, td, sum]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
    const raw = Buffer.concat(Array.from({ length: h }, () => row));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const THUMB = png(160, 90, [40, 120, 200]);
const FACE = png(96, 96, [200, 120, 40]);
// What each picture address (without its query) answers in the browser: a PNG, a 404, or bytes that do not decode.
const PICTURES = {
    'https://openvibe.media/t/vod-31.jpg': { status: 200, type: 'image/png', body: THUMB },
    'https://openvibe.live/api/thumbnails/stream-32.jpg': { status: 200, type: 'image/png', body: THUMB },
    'https://openvibe.media/o/med_32': { status: 200, type: 'image/png', body: FACE },
    'https://openvibe.media/t/gone-33.jpg': { status: 404, type: 'text/plain', body: Buffer.from('gone') },
    'https://openvibe.media/o/med_33': { status: 200, type: 'image/png', body: FACE },
    'https://openvibe.live/api/thumbnails/stream-34.jpg': { status: 200, type: 'image/jpeg', body: Buffer.from('not a picture') },
    'https://openvibe.media/o/med_34': { status: 404, type: 'text/plain', body: Buffer.from('gone') },
};

const user = (username, avatar_url) => ({ username, display_name: username, avatar_url });
const STREAMS = [
    { stream_id: 31, title: 'One', episode: { title: 'Thumb, Google face' }, thumbnail_url: 'https://openvibe.media/t/vod-31.jpg', user: user('ann', 'https://lh3.googleusercontent.com/a/abc=s96-c') },
    { stream_id: 32, title: 'Two', live: true, episode: { title: 'Frame and face' }, thumbnail_url: 'https://openvibe.live/api/thumbnails/stream-32.jpg', user: user('bo', 'https://openvibe.media/o/med_32') },
    { stream_id: 33, title: 'Three', episode: { title: 'Thumb gone' }, thumbnail_url: 'https://openvibe.media/t/gone-33.jpg', user: user('cy', 'https://openvibe.media/o/med_33') },
    { stream_id: 34, title: 'Four', episode: { title: 'Nothing decodes' }, thumbnail_url: 'https://openvibe.live/api/thumbnails/stream-34.jpg', user: user('di', 'https://openvibe.media/o/med_34') },
    { stream_id: 35, title: 'Five', episode: { title: 'No pictures' }, thumbnail_url: null, user: user('ed', 'https://static-cdn.jtvnw.net/u/p-150x150.png') },
];
// cover: what fills the media box ('picture' | 'face' | 'icon'); mark: what stands by the name ('face' | letters).
const WANT = {
    'Thumb, Google face': { cover: 'picture', mark: 'AN' },
    'Frame and face': { cover: 'picture', mark: 'face' },
    'Thumb gone': { cover: 'face', mark: 'face' },
    'Nothing decodes': { cover: 'icon', mark: 'DI' },
    'No pictures': { cover: 'icon', mark: 'ED' },
};
const D = defaults();
const DATA = { rundown: { ...D.rundown, on_air: [], streams: STREAMS, counts: { takes: 9 } } };

// Runs in the page: scrolls each episode card into view, waits until its pictures have settled (loaded, failed and
// replaced), then reads what is painted. Nothing here trusts loading="lazy" or a class name alone.
const MEASURE = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
    const shown = (el) => {
        for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
            const s = getComputedStyle(e);
            if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
        }
        const b = box(el); return b.w >= 1 && b.h >= 1;
    };
    const decoded = (img) => img.complete && img.naturalWidth > 0;
    const covers = (inner, outer) => Math.abs(inner.x - outer.x) <= 1 && Math.abs(inner.y - outer.y) <= 1
        && Math.abs(inner.w - outer.w) <= 1 && Math.abs(inner.h - outer.h) <= 1;
    const rail = document.getElementById('episodes');
    if (!rail) return { error: 'no #episodes rail' };
    const out = [];
    for (const card of rail.querySelectorAll('article.ovk-card')) {
        card.scrollIntoView({ block: 'center' });
        // Settled: every picture in the card has finished, and none that failed is still on screen.
        for (let i = 0; i < 60; i++) {
            const imgs = [...card.querySelectorAll('img')];
            if (imgs.every((im) => im.complete) && !imgs.some((im) => im.naturalWidth === 0)) break;
            await sleep(50);
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const title = (card.querySelector('.ovk-card-link') || {}).textContent || '';
        const media = card.querySelector('.ovk-card-media');
        const first = media && media.firstElementChild;
        const m = media ? box(media) : null;
        let cover = 'none', painted = false, why = '';
        if (first && first.localName === 'img') {
            cover = 'picture';
            painted = decoded(first) && shown(first) && covers(box(first), m);
            why = 'complete=' + first.complete + ' natural=' + first.naturalWidth + ' box=' + JSON.stringify(box(first));
        } else if (first && first.classList.contains('ovk-card-noimg--who')) {
            cover = 'face';
            const face = first.querySelector('img');
            painted = shown(first) && covers(box(first), m) && !!face && decoded(face) && shown(face);
            why = 'face=' + (face ? face.complete + '/' + face.naturalWidth : 'none');
        } else if (first && first.classList.contains('ovk-card-noimg')) {
            const svg = first.querySelector('svg');
            cover = svg ? 'icon' : 'empty';
            painted = shown(first) && covers(box(first), m) && !!svg && shown(svg);
        }
        const mk = card.querySelector('.ovk-card-body > .ovk-mark');
        let mark = 'none', markPainted = false;
        if (mk && mk.localName === 'img') { mark = 'face'; markPainted = decoded(mk) && shown(mk); }
        else if (mk) { mark = mk.textContent.trim(); markPainted = shown(mk) && /^[A-Z?]{1,2}$/.test(mark); }
        const broken = [...card.querySelectorAll('img')].filter((im) => im.complete && im.naturalWidth === 0).map((im) => im.getAttribute('src'));
        out.push({ title, media: m, cover, painted, why, mark, markPainted, broken });
    }
    return { cards: out, overflow: document.documentElement.scrollWidth - innerWidth };
})()`;

/** One tab at `width`: https requests answered from PICTURES, any other one failed as if its host were down. */
async function measureAt(browser, base, width) {
    const context = await browser.newContext();
    const p = await h.openPage(browser, context, { width, height: width < 700 ? 844 : 900 });
    const asked = new Set();
    const unknown = [];
    try {
        p.on('Fetch.requestPaused', (e) => {
            // The kit asks Media for a size (?w=96, ?w=160); the picture is the same address without it.
            const u = new URL(e.request.url);
            const url = u.origin + u.pathname;
            const pic = PICTURES[url];
            if (!pic) {
                // The frame's own calls to Network fail here as if it were down; a picture nobody expected is recorded.
                if (e.resourceType === 'Image') unknown.push(e.request.url);
                p.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
                return;
            }
            asked.add(url);
            p.send('Fetch.fulfillRequest', {
                requestId: e.requestId, responseCode: pic.status,
                responseHeaders: [{ name: 'Content-Type', value: pic.type }, { name: 'Access-Control-Allow-Origin', value: '*' }],
                body: pic.body.toString('base64'),
            }).catch(() => {});
        });
        await p.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*', requestStage: 'Request' }] });
        await p.goto(`${base}/`, { maxMs: 15000 });
        const r = await p.evaluate(MEASURE, 20000);
        // A CSP refusal is logged as a 'security' error; a script exception is a bug either way.
        const errors = p.state.errors.filter((x) => x.source === 'security' || x.source === 'exception').map((x) => `${x.source}: ${x.text}`);
        return { ...r, asked, unknown, errors };
    } finally {
        await p.close();
        await context.dispose();
    }
}

(async () => {
    const t = await boot({ data: DATA });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-report-card-images-'));
    const browser = await h.launch({ tmpDir: tmp });
    try {
        for (const width of [390, 1280]) {
            let r;
            await check(`${width} px: the home draws one episode card per stream`, async () => {
                r = await measureAt(browser, t.base, width);
                assert.ok(!r.error, r.error);
                assert.deepStrictEqual(r.cards.map((c) => c.title).sort(), Object.keys(WANT).sort());
            });
            if (!r || r.error) continue;
            const by = Object.fromEntries(r.cards.map((c) => [c.title, c]));

            await check(`${width} px: each card's media box is a real box, filled by a decoded picture or the fallback`, async () => {
                for (const [title, want] of Object.entries(WANT)) {
                    const c = by[title];
                    assert.ok(c.media && c.media.w >= 100 && c.media.h >= 50, `${title}: media box is ${JSON.stringify(c.media)}`);
                    assert.strictEqual(c.cover, want.cover, `${title}: the media box shows ${c.cover}, not ${want.cover}`);
                    assert.ok(c.painted, `${title}: the ${c.cover} is not painted over the whole media box (${c.why})`);
                }
            });

            await check(`${width} px: the name has a decoded face or its letters`, async () => {
                for (const [title, want] of Object.entries(WANT)) {
                    const c = by[title];
                    assert.strictEqual(c.mark, want.mark, `${title}: by the name is ${c.mark}, not ${want.mark}`);
                    assert.ok(c.markPainted, `${title}: the ${c.mark} by the name is not painted`);
                }
            });

            await check(`${width} px: no broken picture is left on any card`, async () => {
                for (const c of r.cards) assert.deepStrictEqual(c.broken, [], `${c.title}: broken picture on screen`);
            });

            await check(`${width} px: the browser fetched every Media and Live picture once its card was in view`, async () => {
                assert.deepStrictEqual([...r.asked].sort(), Object.keys(PICTURES).sort());
            });

            await check(`${width} px: the page asks for no picture its CSP refuses, and throws nothing`, async () => {
                assert.deepStrictEqual(r.errors, []);
                assert.deepStrictEqual(r.unknown, [], 'no picture outside the fixture is asked for');
            });

            await check(`${width} px: the cards cause no sideways scroll`, async () => {
                assert.ok(r.overflow <= 1, `the home is ${r.overflow} px wider than the screen`);
            });
        }
    } finally {
        await browser.close();
        await t.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
