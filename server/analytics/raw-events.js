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
 * public rows by key or stream. Network-wide numbers come from Network's own stats and do not move. The channel/day
 * counts keyed by the username stay for now (a released username may belong to someone else by then).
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

const bare = (s) => String(s || '').trim().replace(/^user:/, '');
/** The account and its aliases in both forms a subject may be stored in (usr_… and user:usr_…). */
function subjectForms(subjects) {
    const ids = [...new Set([].concat(subjects || []).map(bare).filter(Boolean))];
    return { ids, forms: [...ids, ...ids.map((id) => `user:${id}`)] };
}
/** The public dataset's opaque creator key for a bare usr_ id (the same hash ingest writes). */
const creatorKeyOf = (id) => crypto.createHash('sha256').update(`subject:${id}`).digest('hex');

/** Inside the deletion's transaction: the creator's streams, their raw copies and their public rows. */
async function eraseCreator(t, subjects) {
    const { ids, forms } = subjectForms(subjects);
    if (!ids.length) return { report_streams: 0, report_events: 0, report_public_live_streams: 0 };
    const streamIds = (await t.many('SELECT stream_id FROM report_streams WHERE creator_subject = ANY($1::text[])', [forms]))
        .map((r) => String(r.stream_id));
    const events = await t.exec(`DELETE FROM report_events WHERE topic = ANY($1::text[])
        AND (payload->'channel'->'subject'->>'id' = ANY($2::text[]) OR payload->>'stream_id' = ANY($3::text[]))`, [STREAM_TOPICS, forms, streamIds]);
    const publicRows = await t.exec('DELETE FROM report_public_live_streams WHERE creator_key = ANY($1::text[]) OR stream_id::text = ANY($2::text[])',
        [ids.map(creatorKeyOf), streamIds]);
    const streams = await t.exec('DELETE FROM report_streams WHERE creator_subject = ANY($1::text[])', [forms]);
    return { report_streams: Number(streams) || 0, report_events: Number(events) || 0, report_public_live_streams: Number(publicRows) || 0 };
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

module.exports = { eraseCreator, pruneEvents, retentionDays, creatorKeyOf, subjectForms, STREAM_TOPICS, MIN_RETENTION_DAYS };
