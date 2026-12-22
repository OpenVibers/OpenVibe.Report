/* OpenVibe.Report: a picture that fails to load or decode becomes its fallback (server/views/img-fallback.js).
 *
 * The page sends each card cover, face cover and face mark with a <template class="rp-fb"> right after it, holding
 * what the kit draws without that picture: the face cover or the type's icon for a cover, the letters for a face. A
 * picture the CSP allows can still be missing or broken at its host; this swaps in the template on its error event,
 * caught on the document as it happens (loaded in <head>, before any picture), and once more for any picture that
 * had already failed. A picture that loads is left alone. */
(function (root) {
    'use strict';
    var FB = 'rp-fb';
    function isFallback(el) { return !!el && el.localName === 'template' && !!el.classList && el.classList.contains(FB); }
    /** The element a failed picture stands for: the face cover's whole box, else the picture itself. */
    function holder(img) {
        var p = img.parentElement;
        return p && p.classList && p.classList.contains('ovk-card-noimg--who') && isFallback(p.nextElementSibling) ? p : img;
    }
    /** Replaces a failed picture with its fallback; false when it has none (or was already replaced). */
    function swap(img) {
        if (!img || img.localName !== 'img') return false;
        var box = holder(img);
        var tpl = box.nextElementSibling;
        if (!box.parentNode || !isFallback(tpl)) return false;
        box.parentNode.replaceChild(tpl.content.cloneNode(true), box);
        tpl.parentNode.removeChild(tpl);
        return true;
    }
    function onError(e) { swap(e && e.target); }
    /** Pictures that failed before this ran: complete, with a source, and nothing decoded. */
    function sweep(doc) {
        var list = doc.querySelectorAll('template.' + FB);
        for (var i = 0; i < list.length; i++) {
            var prev = list[i].previousElementSibling;
            if (!prev) continue;
            var imgs = prev.localName === 'img' ? [prev] : prev.querySelectorAll('img');
            for (var j = 0; j < imgs.length; j++) {
                var img = imgs[j];
                if (img.getAttribute('src') && img.complete === true && img.naturalWidth === 0) { swap(img); break; }
            }
        }
    }
    function install(doc) {
        doc.addEventListener('error', onError, true);
        if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { sweep(doc); });
        else sweep(doc);
    }
    var api = { install: install, swap: swap, sweep: sweep, FB: FB };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else if (root && root.document) install(root.document);
}(typeof window !== 'undefined' ? window : null));
