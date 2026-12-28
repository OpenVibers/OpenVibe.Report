'use strict';

/**
 * Report views (plan card 106): a signed-in person's saved, named view of the site stats — the sections they chose and
 * a window of 7, 30 or 90 days. Behind REPORT_REPORT_VIEWS=1, off by default.
 *
 * A view stores only its choices; the numbers are read when it opens, from the same stats answer the Numbers page uses
 * (Network's open stats, or Report's own tables after the cutover), and each section names that source and its read
 * time. A section the source did not answer is absent, never a zero. Who may open a view is its share row
 * (openvibe-sdk/share, kind 'report-view', server/sharing.js), registered as Only me when the view is made.
 */
const contracts = require('openvibe-contracts');
const sharing = require('./sharing');
const { toCsv } = require('./datasets');

const KIND = 'report-view';
const ID_RE = /^rpv_[0-9A-HJKMNP-TV-Z]{26}$/;
const WINDOWS = [7, 30, 90];
const MAX_PER_PERSON = 50;
/** The new-view form's one-time key (a ULID the page draws), so the same form sent twice makes one view. */
const KEY_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** The stats sections a view can hold, in page order: key → label. */
const SECTIONS = { visits: 'Page views by day', accounts: 'New accounts by day', sites: 'Page views by site' };

const day = (v) => { const m = String(v == null ? '' : v).match(/^(\d{4}-\d{2}-\d{2})/); return m ? m[1] : null; };
const count = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** A refusal the person can act on, said in a plain sentence; anything else is Report's own failure and is not shown. */
class ViewError extends Error {}

/** A view's choices from a form or JSON body; throws a plain sentence when they are not usable. */
function clean(input = {}) {
    // Control characters (a NUL is refused by PostgreSQL) become spaces; 80 characters, never half an emoji.
    const name = Array.from(String(input.name == null ? '' : input.name).replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 80).join('').trim();
    if (!name) throw new ViewError('Give the view a name.');
    const picked = [].concat(input.sections || []).map(String);
    const sections = Object.keys(SECTIONS).filter((k) => picked.includes(k));
    if (!sections.length) throw new ViewError('Pick at least one section.');
    const days = Number(input.days);
    return { name, sections, days: WINDOWS.includes(days) ? days : 30 };
}

function rowOut(row) {
    if (!row) return null;
    const sections = String(row.sections || '').split(',').filter((k) => SECTIONS[k]);
    return { id: row.id, owner: row.owner, name: row.name, sections, days: Number(row.days), created_at: row.created_at, updated_at: row.updated_at };
}

/** The rows of one section from a stats answer, or null when the source did not answer for it. */
function sectionRows(key, stats) {
    if (!stats) return null;
    if (key === 'visits' && Array.isArray(stats.pageviews_daily)) {
        return stats.pageviews_daily.map((p) => ({ date: day(p && p.day), value: count(p && p.n) })).filter((r) => r.date && r.value != null);
    }
    if (key === 'accounts' && stats.accounts && Array.isArray(stats.accounts.daily)) {
        return stats.accounts.daily.map((p) => ({ date: day(p && p.day), value: count(p && p.n) })).filter((r) => r.date && r.value != null);
    }
    if (key === 'sites' && Array.isArray(stats.sites)) {
        return stats.sites.map((s) => ({ site: String((s && (s.name || s.host)) || '').slice(0, 80), value: count(s && s.pageviews) })).filter((r) => r.site && r.value != null);
    }
    return null;
}

function createReportViews({ store = null, numbers, config = {}, log = console } = {}) {
    const db = store && store.db ? store.db : null;
    const base = String(config.baseUrl || 'https://openvibe.report').replace(/\/+$/, '');
    const sourceName = config.source === 'report' ? 'OpenVibe.Report' : 'OpenVibe.Network';

    async function get(id) {
        if (!db || !ID_RE.test(String(id || ''))) return null;
        return rowOut(await db.prepare('SELECT * FROM report_views WHERE id = ?').get(String(id)));
    }

    async function list(owner) {
        if (!db || !owner) return [];
        return (await db.prepare('SELECT * FROM report_views WHERE owner = ? ORDER BY updated_at DESC LIMIT ?').all(String(owner), MAX_PER_PERSON)).map(rowOut);
    }

    /** The view this owner already made with this form key, or null. */
    async function byKey(owner, key) {
        if (!key) return null;
        return rowOut(await db.prepare('SELECT * FROM report_views WHERE owner = ? AND request_key = ?').get(String(owner), key));
    }

    /**
     * Make a view for its owner and register its share row as Only me. Answers the new view. The same form sent again
     * (its key) answers the view it made the first time: a double click or a retry never makes a second one.
     */
    async function create(owner, input) {
        if (!db) throw new Error('Report has no database in this process.');
        const v = clean(input);
        let key = KEY_RE.test(String(input.key || '')) ? String(input.key) : null;
        const again = await byKey(owner, key);
        if (again && again.name === v.name && again.days === v.days && again.sections.join(',') === v.sections.join(',')) return again;
        // The key with other choices is an old form filled in anew (the back button): a new view, its own.
        if (again) key = null;
        const have = await db.prepare('SELECT count(*)::int AS n FROM report_views WHERE owner = ?').get(String(owner));
        if (have && Number(have.n) >= MAX_PER_PERSON) throw new ViewError(`You can keep up to ${MAX_PER_PERSON} views.`);
        const id = 'rpv_' + contracts.ids.ulid();
        await db.prepare(`INSERT INTO report_views (id, owner, name, sections, days, request_key, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, now(), now()) ON CONFLICT (owner, request_key) DO NOTHING`)
            .run(id, String(owner), v.name, v.sections.join(','), v.days, key);
        const made = await get(id);
        if (!made) {
            // Two sends at once: the other one's insert won, and its view is the answer.
            const other = await byKey(owner, key);
            if (other) return other;
            // Nothing was written: the owner's account was erased (migrations/0023, a session still open after the
            // deletion). The view is not kept and gets no share row.
            throw new Error('the view was not stored: its owner was erased');
        }
        await sharing.register(id, owner, 'private', KIND);
        return made;
    }

    /**
     * The view's share row, made again when it is missing: registration failing at create (a timeout, a database
     * hiccup) must not leave a view its owner can never share. Called when the owner opens it; a row already there is
     * left alone. Without the sharing system there is no row to make and Only me stands.
     */
    async function ensureShared(view) {
        if (!view || !sharing.available()) return;
        if (await sharing.shareRow(view.id, KIND)) return;
        await sharing.register(view.id, view.owner, 'private', KIND);
    }

    /** Change a view's name, sections or window. Only its owner; anyone else changes nothing and gets null. */
    async function update(owner, id, input) {
        const found = await get(id);
        if (!found || found.owner !== String(owner)) return null;
        const v = clean(input);
        await db.prepare('UPDATE report_views SET name = ?, sections = ?, days = ?, updated_at = now() WHERE id = ? AND owner = ?')
            .run(v.name, v.sections.join(','), v.days, found.id, found.owner);
        return get(id);
    }

    /** The view with its numbers: each chosen section with its rows, its source and when that source was read. */
    async function build(view) {
        let stats = null;
        try { stats = numbers ? await numbers(view.days) : null; } catch (err) {
            log.warn(`[Report views] the stats did not answer: ${String((err && err.message) || err).slice(0, 200)}`);
        }
        const readAt = stats && stats.generated_at ? String(stats.generated_at) : null;
        const sections = view.sections.map((key) => {
            const rows = sectionRows(key, stats);
            return { key, label: SECTIONS[key], answered: rows !== null, rows: rows || [],
                source: { name: `${sourceName} site stats`, url: `${base}/api/v1/stats?days=${view.days}`, read_at: readAt } };
        });
        return { id: view.id, name: view.name, window_days: view.days, link: `${base}/reports/${view.id}`, sections };
    }

    /** One CSV for the whole view: a row per number, with its section and its source. */
    function csv(doc) {
        const rows = [];
        for (const s of doc.sections) for (const r of s.rows) rows.push({ section: s.key, date: r.date || '', site: r.site || '', value: r.value, source: s.source.url, read_at: s.source.read_at || '' });
        return toCsv({ columns: ['section', 'date', 'site', 'value', 'source', 'read_at'], rows });
    }

    return { available: Boolean(db), get, list, create, update, ensureShared, build, csv };
}

module.exports = { createReportViews, clean, ViewError, sectionRows, SECTIONS, WINDOWS, KIND, ID_RE, KEY_RE, MAX_PER_PERSON };
