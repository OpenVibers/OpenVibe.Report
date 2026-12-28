'use strict';

/**
 * Report views (plan card 106), mounted only with REPORT_REPORT_VIEWS=1:
 *
 *   GET  /reports                       your saved views and the form to make one (signed in)
 *   POST /reports                       make one; it starts as Only me (same origin only)
 *   GET  /reports/<id>[.csv|.json]      one view, its numbers and sources, as a page or a download
 *   POST /reports/<id>                  change it (its owner only, same origin only)
 *
 * The owner always opens their own view; anyone else only when the view's share row lets them (sharing.canView), and
 * otherwise gets the same 404 a missing view gets. Every answer is private and never cached.
 */
const express = require('express');
const views = require('../views');
const page = require('../views/report-views');
const sharing = require('../sharing');
const { ID_RE, KEY_RE, ViewError } = require('../report-views');

const PRIVATE = 'private, no-store';
const ONE = new RegExp(`^/reports/(${ID_RE.source.slice(1, -1)})(?:\\.(csv|json))?$`);

function createReportViewRoutes({ config, reportViews, log = console }) {
    const r = express.Router();
    const origin = new URL(config.baseUrl).origin;
    const form = express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 20 });
    const html = (res, status, body) => res.status(status).set('Cache-Control', PRIVATE).type('html').send(body);
    const missing = (res) => html(res, 404, views.notFound());
    const subjectOf = (req) => { const v = sharing.viewerOf(req.user); return v ? v.subject.id : null; };
    // A plain HTML form: an exact Origin, never same-site (sibling subdomains) and never a header a page can add.
    const sameOrigin = (req) => req.headers.origin === origin;
    const reason = (err) => String((err && err.message) || err).slice(0, 200);
    // Only a refusal the person can act on is shown; a database or other failure is logged and said plainly.
    const COULD_NOT = 'The view could not be saved just now. Try again in a moment.';
    const refusal = (err, what) => {
        if (err instanceof ViewError) return { status: 422, text: reason(err) };
        log.error(`[Report views] ${what} failed: ${reason(err)}`);
        return { status: 503, text: COULD_NOT };
    };

    async function opened(req, id) {
        const view = await reportViews.get(id);
        if (!view) return null;
        const me = subjectOf(req);
        if (me && me === view.owner) {
            await reportViews.ensureShared(view);
            return { view, isOwner: true };
        }
        return (await sharing.canView(sharing.viewerOf(req.user), view, sharing.VIEW_KIND)) ? { view, isOwner: false } : null;
    }

    async function listPage(res, owner, status = 200, error = '', key = '') {
        const list = await reportViews.list(owner);
        const audiences = {};
        for (const v of list) audiences[v.id] = await sharing.audienceOf(v, sharing.VIEW_KIND, { strict: true });
        return html(res, status, page.list({ views: list, audiences, error, key }));
    }

    async function showPage(res, found, status = 200, error = '') {
        const doc = await reportViews.build(found.view);
        // A lookup that failed is null, said as not known, never as Only me.
        const audience = found.isOwner ? await sharing.audienceOf(found.view, sharing.VIEW_KIND, { strict: true }) : null;
        const members = found.isOwner ? await sharing.memberSubjects(found.view.id, sharing.VIEW_KIND) : [];
        return html(res, status, page.viewPage({ doc, view: found.view, isOwner: found.isOwner, audience, members, error }));
    }

    r.get('/reports', async (req, res) => {
        const owner = subjectOf(req);
        if (!owner) return html(res, 200, page.signedOut());
        return listPage(res, owner);
    });

    r.post('/reports', form, async (req, res) => {
        res.set('Cache-Control', PRIVATE);
        const owner = subjectOf(req);
        if (!owner) return res.redirect(303, '/auth/login?next=%2Freports');
        if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Cross-site request refused');
        try {
            const made = await reportViews.create(owner, req.body || {});
            return res.redirect(303, `/reports/${made.id}`);
        } catch (err) {
            const said = refusal(err, 'saving a view');
            // The form comes back with the key it was sent with: if the failed save did land, sending it again
            // answers that view rather than a second one.
            const sent = req.body && KEY_RE.test(String(req.body.key || '')) ? String(req.body.key) : '';
            return listPage(res, owner, said.status, said.text, sent);
        }
    });

    r.get(ONE, async (req, res) => {
        const found = await opened(req, req.params[0]);
        if (!found) return missing(res);
        if (!req.params[1]) return showPage(res, found);
        const doc = await reportViews.build(found.view);
        res.set({ 'Cache-Control': PRIVATE, 'X-Robots-Tag': 'noindex', 'Content-Disposition': `attachment; filename="${doc.id}.${req.params[1]}"` });
        if (req.params[1] === 'json') return res.type('application/json').send(JSON.stringify(doc, null, 2));
        return res.type('text/csv; charset=utf-8').send(reportViews.csv(doc));
    });

    r.post(ONE, form, async (req, res) => {
        res.set('Cache-Control', PRIVATE);
        if (req.params[1]) return missing(res);
        const owner = subjectOf(req);
        if (!owner) return res.redirect(303, '/auth/login?next=%2Freports');
        if (!sameOrigin(req)) return res.status(403).type('text/plain').send('Cross-site request refused');
        const found = await opened(req, req.params[0]);
        // Someone the view is shared with reads it; only its owner changes it, and nobody learns more from a refusal.
        if (!found || !found.isOwner) return missing(res);
        try {
            await reportViews.update(owner, found.view.id, req.body || {});
            return res.redirect(303, `/reports/${found.view.id}`);
        } catch (err) {
            const said = refusal(err, 'changing a view');
            return showPage(res, found, said.status, said.text);
        }
    });

    return r;
}

module.exports = { createReportViewRoutes };
