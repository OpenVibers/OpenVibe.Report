'use strict';

/**
 * A creator's stream facts and the raw event log: what an account deletion takes, and how long a raw event stays
 * (plan 109, ADR-033).
 *
 * The deletion. live.stream.ended writes three things that carry the creator's id: one report_streams row per stream
 * (creator_subject, the channel, the title), the raw event copy in report_events (payload.channel.subject.id) and,
 * for a public stream, a report_public_live_streams row whose creator_key is the SHA-256 of that id (anyone who knows
 * the id can rebuild it). They are the creator's rows, so all three go with the account: every stream the account (or
 * an account merged into it) made, found through any of the three (creatorStreamIds: a live.stream.started copy is
 * the only trace of a stream whose ended copy has not arrived, and an anonymous correction leaves the stream row
 * with no creator), every live.stream.* copy that names it or is about one of those streams, the public rows by key
 * or stream, and the report_streams rows by creator or stream. The report_streams rows themselves are exported and
 * erased by server/identity/creator-streams.js as the deletion's last step; eraseCreator runs just before it, so it
 * still finds the streams it fences and whose copies it erases. A stream copy that names neither a creator nor a
 * stream is not kept at all: no deletion could find it. Network-wide numbers come from Network's own stats and do not move.
 * The channel/day counts keyed by the username go too, on the names and days only the creator streamed on
 * (./channel-days, which runs before this in the same deletion).
 *
 * The erasure stays. The deletion records each subject it erased (the account and its aliases) in
 * report_erased_subjects as the SHA-256 of the bare usr_ id, never the id itself (server/identity/erased.js markErased,
 * the same table, key and lock as the AI meter's fence, migrations/0023). A live.stream.* event that names an erased creator and arrives later (a corrected copy, a delivery
 * whose first try failed) is acknowledged and writes nothing: no raw copy, no stream row, no public row. The streams
 * erased with it are fenced by id in report_erased_streams (a stream id, not a person), so a later copy about one of
 * them that does not name the creator (Live leaves channel.subject out when it cannot tell) writes nothing either. The
 * deletion's transaction holds advisory lock ERASE_LOCK exclusively from its first statement (account-data lockingDb)
 * and ingest shares it, so an event racing the deletion either commits first and is erased with the rest, or waits and
 * is refused. Deletions an earlier release applied: one without a tombstone is erased by account-data eraseEarlier
 * (the AI meter's job), which runs eraseCreator like a deletion now; migrations/0026_erased_creators.sql erases the
 * raw copies and public rows of every earlier deletion once and fences its streams, including those whose stream rows
 * a release with tombstones but without this erasure already removed.
 *
 * The time limit. report_events is an audit copy nothing reads back; idempotency lives in report_inbox. With
 * REPORT_EVENTS_RETENTION_DAYS set, every topic's raw copy goes once the earlier of its occurred_at and received_at is
 * older than that many days (never fewer than MIN_RETENTION_DAYS). Unset or 0 keeps today's behaviour: nothing is
 * pruned until an operator turns it on.
 */
const crypto = require('crypto');
const { ERASE_LOCK, bareSubject: bare, erasedKey } = require('../identity/erased');

const STREAM_TOPICS = ['live.stream.ended', 'live.stream.started'];
const MIN_RETENTION_DAYS = 7;
const BATCH = 5000;
const MAX_BATCHES = 40;
const DAY_MS = 86_400_000;

/** The account and its aliases in both forms a subject may be stored in (usr_… and user:usr_…). */
function subjectForms(subjects) {
    const ids = [...new Set([].concat(subjects || []).map(bare).filter(Boolean))];
    return { ids, forms: [...ids, ...ids.map((id) => `user:${id}`)] };
}
/** The public dataset's opaque creator key for a bare usr_ id (the same hash ingest writes). */
const creatorKeyOf = (id) => crypto.createHash('sha256').update(`subject:${id}`).digest('hex');

const MAX_BIGINT = 9223372036854775807n;
/**
 * A stream id as the text report_erased_streams and a raw copy's payload->>'stream_id' compare (leading zeros and
 * spaces dropped), or null when it is not a positive bigint. Not only JS-safe integers: a larger id Live might issue
 * is fenced and erased the same way, though ingest records no stream row for it.
 */
function streamKey(value) {
    let s = '';
    if (typeof value === 'number') s = Number.isInteger(value) && value > 0 ? BigInt(value).toString() : '';
    else if (typeof value === 'string') s = value.trim().replace(/^0+/, '');
    if (!/^[1-9][0-9]{0,18}$/.test(s) || BigInt(s) > MAX_BIGINT) return null;
    return s;
}
// The same key in SQL, for a raw copy's payload (streamKey applies the range check to what it returns).
const PAYLOAD_STREAM_KEY = "ltrim(btrim(payload->>'stream_id'), '0')";

/**
 * Every stream that is the creator's, as stream keys: the report_streams rows naming them, every live.stream.* raw
 * copy naming them (a started copy whose ended copy has not arrived yet, an ended copy whose row a later anonymous
 * correction left with no creator) and the public rows keyed by their id's hash. The export and the deletion take
 * the same streams (server/identity/creator-streams.js).
 */
async function creatorStreamIds(q, subjects) {
    const { ids, forms } = subjectForms(subjects);
    if (!ids.length) return [];
    const rows = await q.many(`SELECT stream_id::text AS id FROM report_streams WHERE creator_subject = ANY($1::text[])
        UNION SELECT ${PAYLOAD_STREAM_KEY} AS id FROM report_events
            WHERE topic = ANY($2::text[]) AND payload->'channel'->'subject'->>'id' = ANY($1::text[])
        UNION SELECT stream_id::text AS id FROM report_public_live_streams WHERE creator_key = ANY($3::text[])`,
    [forms, STREAM_TOPICS, ids.map(creatorKeyOf)]);
    return [...new Set(rows.map((r) => streamKey(r.id)).filter(Boolean))];
}

/**
 * Inside the deletion's transaction (it holds ERASE_LOCK and has written the tombstones, account-data eraseExtra),
 * before the creator's report_streams rows are erased (creator-streams.eraseStreams, given the stream ids returned
 * here): the stream fences, the raw copies and the public rows of those streams.
 */
async function eraseCreator(t, subjects) {
    const { ids, forms } = subjectForms(subjects);
    if (!ids.length) return { counts: { report_events: 0, report_public_live_streams: 0 }, streamIds: [] };
    const streamIds = await creatorStreamIds(t, subjects);
    // The streams are fenced too: a later copy about one of them that does not name the creator writes nothing either.
    for (const streamId of streamIds) {
        await t.exec('INSERT INTO report_erased_streams (stream_id) VALUES ($1::bigint) ON CONFLICT (stream_id) DO NOTHING', [streamId]);
    }
    const events = await t.exec(`DELETE FROM report_events WHERE topic = ANY($1::text[])
        AND (payload->'channel'->'subject'->>'id' = ANY($2::text[]) OR ${PAYLOAD_STREAM_KEY} = ANY($3::text[]))`, [STREAM_TOPICS, forms, streamIds]);
    const publicRows = await t.exec('DELETE FROM report_public_live_streams WHERE creator_key = ANY($1::text[]) OR stream_id::text = ANY($2::text[])',
        [ids.map(creatorKeyOf), streamIds]);
    return { counts: { report_events: Number(events) || 0, report_public_live_streams: Number(publicRows) || 0 }, streamIds };
}

/** The creator a live.stream.* payload names (bare usr_ id, or '') and its stream key (or null). */
function streamFacts(payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const channel = p.channel && typeof p.channel === 'object' ? p.channel : null;
    const subject = channel && channel.subject && typeof channel.subject === 'object' ? channel.subject : null;
    return { id: subject ? bare(subject.id) : '', key: streamKey(p.stream_id) };
}

/**
 * False when a live.stream.* payload names neither a creator nor a stream: no deletion could ever find its raw copy
 * (it may still carry the channel's username), so ingest keeps nothing of it.
 */
function streamTraceable(payload) {
    const { id, key } = streamFacts(payload);
    return Boolean(id || key);
}

/**
 * Inside an ingest transaction (prepare/? handle): true when a live.stream.* payload names a creator whose account was
 * erased, or is about a stream erased with one (a copy that does not name its creator). Takes the deletion's lock
 * shared first, so a deletion in flight finishes before the answer.
 */
async function creatorErased(t, payload) {
    const { id, key } = streamFacts(payload);
    if (!id && !key) return false;
    await t.prepare('SELECT pg_advisory_xact_lock_shared(?::bigint)').get(ERASE_LOCK);
    if (id && await t.prepare('SELECT 1 AS erased FROM report_erased_subjects WHERE subject_sha256 = ?').get(erasedKey(id))) return true;
    return Boolean(key && await t.prepare('SELECT 1 AS erased FROM report_erased_streams WHERE stream_id = ?::bigint').get(key));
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

module.exports = { eraseCreator, creatorStreamIds, creatorErased, streamTraceable, streamKey, erasedKey, pruneEvents, retentionDays, creatorKeyOf, subjectForms, STREAM_TOPICS, MIN_RETENTION_DAYS, ERASE_LOCK };
