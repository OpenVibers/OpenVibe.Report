'use strict';

/**
 * Report views (plan card 106): /reports, a signed-in person's saved views and the form to make one, and
 * /reports/<id>, one view with its numbers, its sources, its downloads and, for its owner, the editor and the Share
 * button. Private pages: never indexed, never cached. Server-drawn; the forms work without JavaScript.
 */
const contracts = require('openvibe-contracts');
const kit = require('openvibe-shared/kit');
const { layout, exact, sharingChip } = require('./index');
const { SECTIONS, WINDOWS } = require('../report-views');

const esc = kit.esc;
const WINDOW_WORDS = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days' };
/** Said when the share row could not be read: never a guess of Only me. */
const UNKNOWN_WHO = 'Who can open it is not known just now';
const KICKER = '<p class="rp-kicker"><a href="/reports">Report views</a></p>';
const page = (title, body) => layout({ title, description: 'Your saved views of the OpenVibe site stats.', body, active: '/stats', robots: 'noindex, nofollow' });

/** The editor: name, sections and window. `view` fills it in for a change; without one it makes a new view. */
function editor(view = null, error = '', key = '') {
    const v = view || { name: '', sections: Object.keys(SECTIONS), days: 30 };
    const boxes = Object.entries(SECTIONS).map(([key, label]) => `<label class="ovk-check"><input type="checkbox" name="sections" value="${esc(key)}"${v.sections.includes(key) ? ' checked' : ''}> <span>${esc(label)}</span></label>`).join('');
    const windows = WINDOWS.map((d) => `<option value="${d}"${d === v.days ? ' selected' : ''}>${esc(WINDOW_WORDS[d])}</option>`).join('');
    return `<form class="ovk-form rp-rv-form" method="post" action="${view ? `/reports/${esc(view.id)}` : '/reports'}">
${error ? kit.notice({ kind: 'error', text: error }) : ''}
${view ? '' : `<input type="hidden" name="key" value="${esc(key || contracts.ids.ulid())}">`}
<label>Name<input type="text" name="name" maxlength="80" required value="${esc(v.name)}" autocomplete="off"></label>
<fieldset><legend>Sections</legend>${boxes}</fieldset>
<label>Window<select name="days">${windows}</select></label>
${kit.button({ label: view ? 'Save changes' : 'Save view', icon: 'check' })}
</form>`;
}

function signedOut() {
    const body = `<header class="rp-page-h">${KICKER}<h1>Save your own view of the stats</h1>
<p class="rp-lede">Pick the sections and the window you want, give it a name, and open it again any time. It starts as Only me.</p>
<p>${kit.button({ href: '/auth/login?next=%2Freports', label: 'Sign in to save one', icon: 'forward' })}</p></header>`;
    return page('Report views', body);
}

function list({ views = [], audiences = {}, error = '', key = '' } = {}) {
    const rows = views.map((v) => ({
        name: { text: v.name, href: `/reports/${v.id}` },
        window: WINDOW_WORDS[v.days] || `${v.days} days`,
        sections: v.sections.map((k) => SECTIONS[k]).join(', '),
        who: audiences[v.id] === null ? UNKNOWN_WHO : sharingChip(audiences[v.id] || 'private', []),
    }));
    const table = kit.table({
        label: 'Your Report views',
        columns: [{ key: 'name', label: 'Name', primary: true }, { key: 'window', label: 'Window' }, { key: 'sections', label: 'Sections' }, { key: 'who', label: 'Who can open it' }],
        rows, empty: 'No views yet. Make your first one below.',
    });
    const body = `<header class="rp-page-h">${KICKER}<h1>Your Report views</h1>
<p class="rp-lede">Saved views of the site stats. Each one starts as Only me; its Share button changes who can open it.</p></header>
<section aria-labelledby="rp-rv-list"><h2 id="rp-rv-list">Saved</h2>${table}</section>
<section aria-labelledby="rp-rv-new"><h2 id="rp-rv-new">New view</h2>${editor(null, error, key)}</section>`;
    return page('Your Report views', body);
}

function sectionBlock(s, i) {
    const read = s.source.read_at ? ` · read ${esc(String(s.source.read_at).slice(0, 16).replace('T', ' '))} UTC` : '';
    const source = `<p class="rp-fine">Source: <a href="${esc(s.source.url)}">${esc(s.source.name)}</a>${read}</p>`;
    if (!s.answered) return `<section aria-labelledby="rp-rv-s${i}"><h2 id="rp-rv-s${i}">${esc(s.label)}</h2><p class="rp-meta">The source did not answer for this section, so it is left out.</p>${source}</section>`;
    const first = s.key === 'sites' ? { key: 'site', label: 'Site', primary: true } : { key: 'date', label: 'Date', primary: true };
    const table = kit.table({
        // Two columns fit a phone: a plain table, not a card per day.
        label: s.label, stack: false, columns: [first, { key: 'value', label: s.key === 'accounts' ? 'New accounts' : 'Page views', num: true, html: true }],
        rows: s.rows.map((r) => ({ ...r, value: exact(r.value) })), empty: 'No numbers in this window yet.',
    });
    return `<section aria-labelledby="rp-rv-s${i}"><h2 id="rp-rv-s${i}">${esc(s.label)}</h2>${table}${source}</section>`;
}

/** One view. The owner gets the editor, the audience line and the Share sheet's access part; others read it. */
function viewPage({ doc, view, isOwner = false, audience = 'private', members = [], error = '' }) {
    const share = `<button type="button" class="rp-btn is-quiet" data-ov-share-sheet data-title="${esc(doc.name)}"`
        + (isOwner ? ` data-kind="report-view" data-id="${esc(doc.id)}"` : ` data-url="${esc(doc.link)}"`) + '>Share</button>';
    const body = `<header class="rp-page-h">${KICKER}<h1>${esc(doc.name)}</h1>
<p class="rp-lede">${esc(WINDOW_WORDS[doc.window_days] || '')} · ${esc(doc.sections.map((s) => s.label).join(', '))}</p>
<p class="rp-act rp-rv-act">${share} <a class="rp-btn is-quiet" href="/reports/${esc(doc.id)}.csv">CSV</a> <a class="rp-btn is-quiet" href="/reports/${esc(doc.id)}.json">JSON</a></p>
${isOwner ? `<p class="rp-meta">${audience === null ? `${UNKNOWN_WHO}: the sharing system did not answer.` : `${esc(sharingChip(audience, members))} can open this view.`}</p>` : ''}</header>
${doc.sections.map(sectionBlock).join('\n')}
${isOwner ? `<section aria-labelledby="rp-rv-edit"><h2 id="rp-rv-edit">Change this view</h2>${editor(view, error)}</section>` : ''}`;
    return page(doc.name, body);
}

module.exports = { list, viewPage, signedOut, editor };
