'use strict';
/**
 * Where Report's pages may load a picture from: the CSP's img-src (server/app.js) and the cards read this one list.
 *
 * A card drew whatever picture a source sent. Live's Rundown gives a streamer's avatar as their sign-in provider's
 * address (Google, Twitch), which this CSP refuses, so on the home the face over a card's name was a broken image
 * instead of the letters the kit draws when there is no picture (4 of 8 cards on 2026-12-22). A picture this page
 * cannot load is now left out, and the kit draws its fallback: the letters, the person's face, or the type's icon.
 * Report never loads a third-party picture for a visitor (their address would go to that host).
 */
const IMG_ORIGINS = Object.freeze(['https://openvibe.network', 'https://openvibe.media', 'https://openvibe.live', 'https://openvibe.community']);
const IMG_SRC = Object.freeze(["'self'", 'data:', ...IMG_ORIGINS]);
const allowed = new Set(IMG_ORIGINS);

/** The picture's address when this page's CSP lets it load, else '' (the caller's fallback). */
function shownImage(u) {
    const s = typeof u === 'string' ? u.trim() : '';
    if (!s) return '';
    if (/^\/(?![/\\])/.test(s)) return s; // this site's own path ('self')
    let p;
    try { p = new URL(s); } catch { return ''; }
    if (p.protocol !== 'https:' || p.username || p.password) return '';
    return allowed.has(p.origin) ? s : '';
}

module.exports = { IMG_ORIGINS, IMG_SRC, shownImage };
