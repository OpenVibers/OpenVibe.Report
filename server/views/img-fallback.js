'use strict';
/**
 * Cards and face marks whose pictures fall back when they cannot be shown (plan 39 SEARCH-04).
 *
 * server/img-src.js leaves out a picture this page's CSP refuses. A picture it allows can still fail at its host (gone,
 * a 404, bytes that do not decode), and the kit drew it all the same: an empty cover or a blank face where the kit
 * draws the face cover, the type's icon or the letters when there is no picture. Each picture here is followed by a
 * <template class="rp-fb"> holding exactly what the kit draws without it, and public/js/img-fallback.js swaps that in
 * on the picture's error event. The fallbacks nest: a cover falls back to the face cover (when there is a face), the
 * face cover to the type's icon, and a face mark to its letters. A template is inert, so a picture that loads costs
 * nothing more.
 */
const kit = require('openvibe-shared/kit');
const { shownImage } = require('../img-src');

const FB = 'rp-fb';
const MEDIA = '<div class="ovk-card-media">';
const BODY = '<div class="ovk-card-body">';
// A cover the kit draws as one known <img> tag, to find where the media's picture ends in any card.
const PROBE = 'https://openvibe.report/rp-fb-probe.png';

const template = (html) => `<template class="${FB}">${html}</template>`;

/** Where kit.card(o)'s media picture sits: { html, start, end }, or null when the kit's markup is not as expected. */
function picOf(o) {
    const html = kit.card(o);
    const probe = kit.card({ ...o, image: PROBE });
    const tag = `<img src="${kit.esc(PROBE)}" alt="${kit.esc(o.alt || '')}" loading="lazy" decoding="async">`;
    const i = probe.indexOf(MEDIA);
    if (i < 0) return null;
    const start = i + MEDIA.length;
    if (!probe.startsWith(tag, start)) return null;
    const rest = probe.slice(start + tag.length);
    if (html.slice(0, start) !== probe.slice(0, start) || !html.endsWith(rest)) return null;
    return { html, start, end: html.length - rest.length };
}

/** The card's media picture with its fallback after it, and the fallback's own, as far as there are pictures. */
function coverChain(o) {
    const p = picOf(o);
    if (!p) return null;
    const pic = p.html.slice(p.start, p.end);
    if (!/<img\b/.test(pic)) return pic;
    const next = o.image ? { ...o, image: '' } : o.avatar ? { ...o, avatar: '' } : null;
    const fb = next ? coverChain(next) : null;
    return fb ? pic + template(fb) : pic;
}

/** kit.mark with its letters behind a picture: the letters are what it draws when the picture fails. */
function mark(o = {}) {
    const src = shownImage(o.src);
    const html = kit.mark({ ...o, src });
    return /^<img\b/.test(html) ? html + template(kit.mark({ ...o, src: '' })) : html;
}

/**
 * kit.card with pictures this page can show, each with its fallback. image and avatar pass through shownImage (the
 * CSP's list); a card whose markup is not the kit's known shape is drawn as the kit draws it.
 */
function card(opts = {}) {
    const o = { ...opts, image: shownImage(opts.image), avatar: shownImage(opts.avatar) };
    const p = picOf(o);
    const chain = p && coverChain(o);
    if (!p || chain == null) return kit.card(o);
    let html = p.html.slice(0, p.start) + chain + p.html.slice(p.end);
    if (o.avatar) {
        const size = 34; // the kit's card face (kit.card: mark({ ..., size: 34 }))
        const face = kit.mark({ name: o.who || o.title, src: o.avatar, size });
        const at = html.indexOf(BODY + face);
        if (at >= 0 && /^<img\b/.test(face)) {
            const k = at + BODY.length + face.length;
            html = html.slice(0, k) + template(kit.mark({ name: o.who || o.title, src: '', size })) + html.slice(k);
        }
    }
    return html;
}

module.exports = { card, mark, FB };
