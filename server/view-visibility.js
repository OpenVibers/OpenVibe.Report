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

    /**
     * The switch as the signed-in creator sees it. Keeps the username and display details fresh when they changed on
     * Network, so their public page stays reachable at their current name. Returns false for a missing row or store.
     */
    async function settingForOwner(user) {
        const person = personOf(user);
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!db || !person || !subject) return false;
        const row = await rowForSubject(subject);
        if (!row) return false;
        if (row.username !== person.username || row.display_name !== person.display_name || (row.avatar_url || null) !== person.avatar_url) {
            try {
                await db.prepare('UPDATE report_view_visibility SET username = ?, display_name = ?, avatar_url = ?, updated_at = now() WHERE subject = ?')
                    .run(person.username, person.display_name, person.avatar_url, subject);
            } catch (err) {
                if (log && typeof log.warn === 'function') log.warn('[OpenVibe.Report] view visibility details were not refreshed:', (err && err.message) || 'database error');
            }
        }
        return documentValue(row.show_real);
    }

    /** Turn the creator's real numbers public (true) or private again (false). The signed-in session is the subject. */
    async function set({ user, showReal } = {}) {
        const person = personOf(user);
        const subject = user && typeof user.subject_id === 'string' ? user.subject_id.trim() : '';
        if (!db) throw new Error('view visibility: no database');
        if (!person || !subject) throw new Error('view visibility: a signed-in person is required');
        const value = showReal === true;
        await db.prepare(`INSERT INTO report_view_visibility (subject, username, display_name, avatar_url, show_real, updated_at)
            VALUES (?, ?, ?, ?, ?, now())
            ON CONFLICT (subject) DO UPDATE SET username = excluded.username, display_name = excluded.display_name,
                avatar_url = excluded.avatar_url, show_real = excluded.show_real, updated_at = now()`)
            .run(String(subject), person.username, person.display_name, person.avatar_url, value);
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

    /** The row for a public reader when the creator chose to show their real numbers, else null. */
    async function publicFor(username) {
        if (!db) return null;
        const name = String(username || '').trim();
        if (!USERNAME_RE.test(name)) return null;
        try {
            const row = await db.prepare('SELECT subject, username, display_name, avatar_url, show_real FROM report_view_visibility WHERE lower(username) = lower(?)')
                .get(name);
            if (!row || !documentValue(row.show_real)) return null;
            return { subject: String(row.subject), username: String(row.username), display_name: String(row.display_name || row.username), avatar_url: row.avatar_url || null };
        } catch { return null; }
    }

    return { available, settingForOwner, set, publicFor, publicForSubject };
}

function documentValue(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') return v === 'true' || v === 't' || v === '1';
    return Number(v) === 1;
}

module.exports = { createViewVisibility, personOf };
