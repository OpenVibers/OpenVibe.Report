'use strict';

/**
 * A creator's ended streams (report_streams, one row per live.stream.ended) in their account export and deletion
 * (plan 109). The export and the erase take their rows through the one condition below, so the copy carries exactly
 * the rows a deletion removes. The rows are read here and erased inside extraErase rather than through the SDK's
 * table map, because the table map deletes before extraErase runs, and other parts of the erase need to read these
 * rows first. The creator's streams are the rows naming them and every stream their raw copies or public rows name
 * (../analytics/raw-events creatorStreamIds): a row an anonymous correction left with no creator is still theirs. A
 * stream nothing ties to a creator is nobody's, so it is in neither.
 */
const { creatorStreamIds } = require('../analytics/raw-events');

const FILE = 'streams.json';
const KIND = 'report_streams';
// Every column but creator_subject, the account's own id that the request already names.
const COLUMNS = ['stream_id', 'channel', 'title', 'category', 'started_at', 'ended_at', 'duration_seconds', 'peak_viewers',
    'avg_viewers', 'unique_chatters', 'messages', 'watch_minutes', 'payload', 'received_at'];
const MATCH = 'creator_subject = ANY($1::text[]) OR stream_id::text = ANY($2::text[])';

/** usr_… → both forms the ingest may have stored: Live's bare id, or the `user:` subject form. */
function formsOf(subjects) {
    const out = new Set();
    for (const s of [].concat(subjects || [])) {
        const id = String(s || '').replace(/^user:/, '');
        if (id) { out.add(id); out.add(`user:${id}`); }
    }
    return [...out];
}

/** The creator's streams.json, newest first, cut at rowLimit and marked so. A failed read throws (the event is retried). */
async function exportStreams(db, subject, { rowLimit = 5000 } = {}) {
    const limit = Math.max(1, Number(rowLimit) || 5000);
    const rows = await db.many(`SELECT ${COLUMNS.join(', ')} FROM report_streams WHERE ${MATCH}
        ORDER BY started_at DESC NULLS LAST, stream_id DESC LIMIT ${limit + 1}`, [formsOf(subject), await creatorStreamIds(db, [subject])]);
    if (!rows.length) return [];
    return [{ name: FILE, content: rows.slice(0, limit), truncated: rows.length > limit }];
}

/**
 * The same rows erased, inside the account erase transaction, and counted in the confirmation. streamIds are the
 * creator's streams eraseCreator found before it erased the raw copies and public rows that name them.
 */
async function eraseStreams(t, subjects, { erased, add }, streamIds = []) {
    add(erased, KIND, Number(await t.exec(`DELETE FROM report_streams WHERE ${MATCH}`, [formsOf(subjects), [].concat(streamIds || []).map(String)])) || 0);
}

module.exports = { exportStreams, eraseStreams, formsOf, FILE, KIND, COLUMNS };
