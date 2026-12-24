'use strict';

/**
 * A confirmed erasure stays erased (ADR-033). Deleting a person's rows once is not enough: an AI call Events delivers
 * late, the hourly roll-up, a snapshot written by a request already in flight, a session report another service
 * sends after the deletion, or the same person under an alias or the `user:` form would bring them back.
 *
 * The deletion records every subject it erased (the account and its aliases) in report_erased_subjects, as the
 * SHA-256 of the bare usr_ id only, so the tombstone does not keep the id itself. Migration 0022 puts a BEFORE INSERT
 * trigger (report_refuse_erased) on every table of the account-data map, and 0023 on a creator's ended streams
 * (report_streams): a row naming an erased subject, in either form, is never written, whichever code path writes it. The trigger takes a shared advisory lock and the deletion
 * the same lock exclusively for its whole transaction, so a write racing the deletion either lands first and is
 * erased with the rest, or waits and is refused.
 */
const crypto = require('crypto');

/** The advisory lock the deletion holds and every guarded insert shares (migrations/0022_erased_subjects.sql). */
const ERASE_LOCK = 52033221;

/** The bare usr_ id of a subject written either way. */
const bareSubject = (s) => String(s == null ? '' : s).trim().replace(/^user:/, '');

/** Every form a table may store the person in: the bare id and the `user:` form. */
const subjectForms = (s) => {
    const bare = bareSubject(s);
    return bare ? [bare, `user:${bare}`] : [];
};

/** The tombstone key: the SHA-256 (hex) of the bare id, the same as the trigger computes. */
const erasedKey = (s) => crypto.createHash('sha256').update(bareSubject(s), 'utf8').digest('hex');

/** Inside the deletion's transaction: record each subject as erased. */
async function markErased(t, subjects) {
    let n = 0;
    for (const s of subjects || []) {
        if (!bareSubject(s)) continue;
        n += Number(await t.exec('INSERT INTO report_erased_subjects (subject_sha256) VALUES ($1) ON CONFLICT (subject_sha256) DO NOTHING', [erasedKey(s)])) || 0;
    }
    return n;
}

/** True when the subject was erased (q is a db handle or a transaction with prepare). */
async function isErased(q, subject) {
    if (!bareSubject(subject)) return false;
    const row = await q.prepare('SELECT 1 AS erased FROM report_erased_subjects WHERE subject_sha256 = ?').get(erasedKey(subject));
    return Boolean(row);
}

module.exports = { ERASE_LOCK, bareSubject, subjectForms, erasedKey, markErased, isErased };
