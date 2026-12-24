'use strict';

/**
 * A creator's stream facts and the raw event log: what an account deletion takes, and how long a raw event stays
 * (plan 109, ADR-033).
 *
 * The deletion. live.stream.ended writes three things that carry the creator's id: one report_streams row per stream
 * (creator_subject, the channel, the title), the raw event copy in report_events (payload.channel.subject.id) and,
 * for a public stream, a report_public_live_streams row whose creator_key is the SHA-256 of that id (anyone who knows
 * the id can rebuild it). They are the creator's rows, so all three go with the account: every stream the account (or
 * an account merged into it) made, every live.stream.* copy that names it or is about one of those streams, and the
 * public rows by key or stream. The report_streams rows themselves are exported and erased by
 * server/identity/creator-streams.js as the deletion's last step; eraseCreator runs just before it, so it still finds
 * the streams it fences and whose copies it erases. Network-wide numbers come from Network's own stats and do not move.
 * The channel/day counts keyed by the username stay for now (a released username may belong to someone else by then).
 *
 * The erasure stays. The deletion records each subject it erased (the account and its aliases) in
 * report_erased_subjects as the SHA-256 of the bare usr_ id, never the id itself (the same table and key as the AI
 * meter's fence). A live.stream.* event that names an erased creator and arrives later (a corrected copy, a delivery
 * whose first try failed) is acknowledged and writes nothing: no raw copy, no stream row, no public row. The streams
 * erased with it are fenced by id in report_erased_streams (a stream id, not a person), so a later copy about one of
 * them that does not name the creator (Live leaves channel.subject out when it cannot tell) writes nothing either. The deletion
 * holds advisory lock ERASE_LOCK exclusively and ingest shares it, so an event racing the deletion either commits
 * first and is erased with the rest, or waits and is refused. Deletions applied before this release are backfilled by
 * migrations/0022_erased_creators.sql.
 *
 * The time limit. report_events is an audit copy nothing reads back; idempotency lives in report_inbox. With
 * REPORT_EVENTS_RETENTION_DAYS set, every topic's raw copy goes once the earlier of its occurred_at and received_at is
 * older than that many days (never fewer than MIN_RETENTION_DAYS). Unset or 0 keeps today's behaviour: nothing is
 * pruned until an operator turns it on.
 */
const crypto = require('crypto');

const STREAM_TOPICS = ['live.stream.ended', 'live.stream.started'];
const MIN_RETENTION_DAYS = 7;
const BATCH = 5000;
const MAX_BATCHES = 40;
const DAY_MS = 86_400_000;
/** The advisory lock the deletion holds and every creator-naming ingest shares. */
const ERASE_LOCK = 52033221;

const bare = (s) => String(s || '').trim().replace(/^user:/, '');
/** The account and its aliases in both forms a subject may be stored in (usr_… and user:usr_…). */
function subjectForms(subjects) {
    const ids = [...new Set([].concat(subjects || []).map(bare).filter(Boolean))];
    return { ids, forms: [...ids, ...ids.map((id) => `user:${id}`)] };
}
/** The public dataset's opaque creator key for a bare usr_ id (the same hash ingest writes). */
const creatorKeyOf = (id) => crypto.createHash('sha256').update(`subject:${id}`).digest('hex');

/** The tombstone key: the SHA-256 (hex) of the bare usr_ id. */
const erasedKey = (id) => crypto.createHash('sha256').update(bare(id), 'utf8').digest('hex');

/**
 * Inside the deletion's transaction, before the creator's report_streams rows are erased (creator-streams.eraseStreams):
 * the fences, the raw copies and the public rows of those streams.
 */
async function eraseCreator(t, subjects) {
    const { ids, forms } = subjectForms(subjects);
    if (!ids.length) return { report_events: 0, report_public_live_streams: 0 };
    // Exclusive for the rest of the transaction: a stream event naming one of these ids waits, then sees the tombstone.
    await t.exec('SELECT pg_advisory_xact_lock($1::bigint)', [ERASE_LOCK]);
    for (const id of ids) {
        await t.exec('INSERT INTO report_erased_subjects (subject_sha256) VALUES ($1) ON CONFLICT (subject_sha256) DO NOTHING', [erasedKey(id)]);
    }
    const streamIds = (await t.many('SELECT stream_id FROM report_streams WHERE creator_subject = ANY($1::text[])', [forms]))
        .map((r) => String(r.stream_id));
    // The streams are fenced too: a later copy about one of them that does not name the creator writes nothing either.
    for (const streamId of streamIds) {
        await t.exec('INSERT INTO report_erased_streams (stream_id) VALUES ($1::bigint) ON CONFLICT (stream_id) DO NOTHING', [streamId]);
    }
    const events = await t.exec(`DELETE FROM report_events WHERE topic = ANY($1::text[])
        AND (payload->'channel'->'subject'->>'id' = ANY($2::text[]) OR payload->>'stream_id' = ANY($3::text[]))`, [STREAM_TOPICS, forms, streamIds]);
    const publicRows = await t.exec('DELETE FROM report_public_live_streams WHERE creator_key = ANY($1::text[]) OR stream_id::text = ANY($2::text[])',
        [ids.map(creatorKeyOf), streamIds]);
    return { report_events: Number(events) || 0, report_public_live_streams: Number(publicRows) || 0 };
}

/**
 * Inside an ingest transaction (prepare/? handle): true when a live.stream.* payload names a creator whose account was
 * erased, or is about a stream erased with one (a copy that does not name its creator). Takes the deletion's lock
 * shared first, so a deletion in flight finishes before the answer.
 */
async function creatorErased(t, payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const channel = p.channel && typeof p.channel === 'object' ? p.channel : null;
    const subject = channel && channel.subject && typeof channel.subject === 'object' ? channel.subject : null;
    const id = subject ? bare(subject.id) : '';
    const streamId = Number(p.stream_id);
    const hasStream = Number.isSafeInteger(streamId) && streamId > 0;
    if (!id && !hasStream) return false;
    await t.prepare('SELECT pg_advisory_xact_lock_shared(?::bigint)').get(ERASE_LOCK);
    if (id && await t.prepare('SELECT 1 AS erased FROM report_erased_subjects WHERE subject_sha256 = ?').get(erasedKey(id))) return true;
    return Boolean(hasStream && await t.prepare('SELECT 1 AS erased FROM report_erased_streams WHERE stream_id = ?::bigint').get(streamId));
}

/** The retention in days, or 0 when it is off. A value below the floor is raised to it. */
function retentionDays(days) {
    const n = Math.floor(Number(days));
    return Number.isFinite(n) && n > 0 ? Math.max(MIN_RETENTION_DAYS, n) : 0;
}

/** Drop every raw event copy, of any topic, older than the retention. Off (0) prunes nothing. */
async function pruneEvents(store, { days = 0, now = Date.now() } = {}) {
    const keep = retentionDays(days);
    if (!keep || !store || !store.db) return { off: true, pruned: 0 };
    const floor = new Date(Number(now) - keep * DAY_MS).toISOString();
    let pruned = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
        const n = Number(await store.db.exec(`DELETE FROM report_events WHERE event_id IN (
            SELECT event_id FROM report_events WHERE LEAST(occurred_at, received_at) < $1::timestamptz LIMIT ${BATCH})`, [floor])) || 0;
        pruned += n;
        if (n < BATCH) break;
    }
    return { off: false, pruned, days: keep, floor };
}

module.exports = { eraseCreator, creatorErased, erasedKey, pruneEvents, retentionDays, creatorKeyOf, subjectForms, STREAM_TOPICS, MIN_RETENTION_DAYS, ERASE_LOCK };
