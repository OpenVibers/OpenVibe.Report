'use strict';

/**
 * "Show my real numbers" (plan views-analytics-1216, the two counts): the creator's plain opt-in switch for the real
 * side of their view counts. Off by default; when on, anyone reading the creator's public page /u/<username> sees the
 * real numbers (people, watched, watch time, rates, by site/kind) beside the public views.
 *
 * One row per Network subject. The creator is always the signed-in session's subject, never a query value. This
 * module keeps only the switch and the public display details (username, display name, avatar); every number is read
 * fresh from Media by the views client when the public page is rendered.
 */
const USERNAME_RE = /^[A-Za-z0-9_]{1,32}$/;
const SUBJECT_RE = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;

function personOf(user) {
    const username = String((user && user.username) || '').trim();
    if (!USERNAME_RE.test(username)) return null;
    const display = String((user && (user.display_name || user.username)) || username).trim().slice(0, 80);
    const avatar = typeof user?.avatar_url === 'string' && /^https?:\/\//.test(user.avatar_url) ? user.avatar_url.slice(0, 2048) : null;
    return { username, display_name: display || username, avatar_url: avatar };
}

function createViewVisibility({ store = null, now = () => Date.now(), log = console } = {}) {
    const db = store && store.db ? store.db : null;
    const available = Boolean(db);

    async function rowForSubject(subject) {
        if (!db || !subject) return null;
        try { return await db.prepare('SELECT subject, username, display_name, avatar_url, show_real, updated_at FROM report_view_visibility WHERE subject = ?').get(String(subject)); } catch { return null; }
    }

    /** The switch as the signed-in creator sees it, read by the session's subject. Never depends on a handle refresh. */
    async function settingForOwner(user) {
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!db || !subject) return false;
        const row = await rowForSubject(subject);
        return Boolean(row && documentValue(row.show_real));
    }

    /**
     * Turn the creator's real numbers public (true) or private again (false), keyed by the session's subject. The
     * consent write is the first statement and never depends on the cached handle refresh, which is best-effort after.
     */
    async function set({ user, showReal } = {}) {
        const person = personOf(user);
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!db) throw new Error('view visibility: no database');
        if (!SUBJECT_RE.test(subject)) throw new Error('view visibility: a signed-in person is required');
        const value = showReal === true;
        // Turning the numbers on needs a usable handle for the public page; revoking is keyed by the verified subject
        // and must work even when the session carries no usable handle (e.g. a cleared or changed profile name).
        if (!person) {
            if (value) throw new Error('view visibility: a signed-in person is required');
            await db.prepare('UPDATE report_view_visibility SET show_real = false, updated_at = now() WHERE subject = ?').run(subject);
            return false;
        }
        await db.prepare(`INSERT INTO report_view_visibility (subject, username, display_name, avatar_url, show_real, updated_at)
            VALUES (?, ?, ?, ?, ?, now())
            ON CONFLICT (subject) DO UPDATE SET show_real = excluded.show_real, updated_at = now()`)
            .run(subject, person.username, person.display_name, person.avatar_url, value);
        // Keep the display snapshot fresh for durable /people links; a stale or failed refresh never changes consent.
        try {
            await db.prepare('UPDATE report_view_visibility SET username = ?, display_name = ?, avatar_url = ? WHERE subject = ?')
                .run(person.username, person.display_name, person.avatar_url, subject);
        } catch (err) {
            if (log && typeof log.warn === 'function') log.warn('[OpenVibe.Report] view visibility details were not refreshed:', (err && err.message) || 'database error');
        }
        return value;
    }

    /** The row for a public reader by durable subject, when the creator chose to show their real numbers. */
    async function publicForSubject(subject) {
        if (!db) return null;
        const id = String(subject || '').trim();
        if (!/^usr_[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return null;
        const row = await rowForSubject(id);
        if (!row || !documentValue(row.show_real)) return null;
        return { subject: String(row.subject), username: String(row.username), display_name: String(row.display_name || row.username), avatar_url: row.avatar_url || null };
    }

    return { available, settingForOwner, set, publicForSubject };
}

function documentValue(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') return v === 'true' || v === 't' || v === '1';
    return Number(v) === 1;
}

module.exports = { createViewVisibility, personOf };
