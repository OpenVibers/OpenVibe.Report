'use strict';

/**
 * A deleted creator's per-channel day counts (plan 109). live.stream.ended adds each stream to report_metric_days
 * under scope 'channel' and the channel's username of the time, never under the creator's id, so the account's
 * table map cannot find them. This runs inside the account erase transaction, before anything else there removes the
 * creator's stream rows, and works from what Report recorded about the creator's streams:
 *
 * - the creator's (name, day) pairs come from report_streams and from every raw live.stream.ended copy of their
 *   streams (a corrected copy can carry another name or day than the first one, which is the one that was counted);
 * - every (name, day) only the creator streamed on goes, whoever holds the name now: a channel day count is written
 *   only by a stream Report recorded, so a day no one else streamed on under the name holds the creator's numbers
 *   alone, and leaving it would show them as the new holder's;
 * - a day on which another person (or a stream with no known owner) also streamed under the name is kept, because
 *   its numbers are mixed, and is reported as retained.
 *
 * The erasure stays: the deletion's transaction holds the erase lock from its first statement and records each subject
 * in report_erased_subjects before this runs (server/identity/erased.js; account-data lockingDb and markErased), and
 * ingest refuses a live.stream.ended that names one (creatorErased below), so a stream that ends after the deletion
 * (Live ends it because of the deletion, a delivery whose first try failed) adds nothing back: not its stream row, its
 * raw copy or its day counts. The report_streams trigger (migrations/0024) alone would still let the counts through.
 * Ingest shares the lock, so a stream racing the deletion either commits first and is erased with the rest, or waits
 * and is refused. Deletions applied before this release are backfilled by migrations/0025_channel_days_erased.sql and,
 * for those an earlier release applied without a tombstone, by account-data eraseEarlier, which runs this too.
 *
 * A failed read throws and the whole erase rolls back to be redelivered; nothing is read as "no one".
 */
const { ERASE_LOCK, bareSubject: bare, erasedKey } = require('../identity/erased');

const TOPIC = 'live.stream.ended';

const formsOf = (subjects) => [...new Set(subjects.flatMap((s) => {
    const id = bare(s);
    return id ? [id, `user:${id}`] : [];
}))];
const isoOf = (v) => (v instanceof Date ? v.toISOString() : v == null ? '' : String(v));
const msOf = (v) => { const ms = Date.parse(isoOf(v)); return Number.isFinite(ms) ? ms : null; };
const dayOf = (ms) => (ms == null ? null : new Date(ms).toISOString().slice(0, 10));

/** One stream sighting: its id, lower-cased name and UTC start day (the day it was counted on). */
function sighting(streamId, name, startedAt, fallbackAt) {
    const ms = msOf(startedAt) ?? msOf(fallbackAt);
    if (typeof name !== 'string' || !name || ms == null) return null;
    return { id: String(streamId), name: name.toLowerCase(), day: dayOf(ms) };
}

async function eraseChannelDays(t, subjects) {
    const forms = formsOf(subjects);
    const out = { erased: 0, retained: 0 };
    if (!forms.length) return out;

    const mine = [];
    for (const r of await t.many('SELECT stream_id, channel, started_at FROM report_streams WHERE creator_subject = ANY($1::text[])', [forms])) {
        mine.push(sighting(r.stream_id, r.channel, r.started_at));
    }
    const mineIds = [...new Set(mine.filter(Boolean).map((s) => s.id))];
    for (const r of await t.many(`SELECT payload->>'stream_id' AS stream_id, payload->'channel'->>'username' AS channel, payload->>'started_at' AS started_at, occurred_at
        FROM report_events WHERE topic = $1 AND (payload->'channel'->'subject'->>'id' = ANY($2::text[]) OR payload->>'stream_id' = ANY($3::text[]))`, [TOPIC, forms, mineIds])) {
        mine.push(sighting(r.stream_id, r.channel, r.started_at, r.occurred_at));
    }
    const own = mine.filter(Boolean);
    const ownIds = new Set(own.map((s) => s.id));
    const names = [...new Set(own.map((s) => s.name))];
    if (!names.length) return out;

    // Everyone else's streams under the same names; one with no owner counts as someone else's.
    const others = [];
    for (const r of await t.many(`SELECT stream_id, channel, started_at FROM report_streams
        WHERE lower(channel) = ANY($1::text[]) AND (creator_subject IS NULL OR NOT (creator_subject = ANY($2::text[])))`, [names, forms])) {
        others.push(sighting(r.stream_id, r.channel, r.started_at));
    }
    for (const r of await t.many(`SELECT payload->>'stream_id' AS stream_id, payload->'channel'->>'username' AS channel, payload->>'started_at' AS started_at, occurred_at
        FROM report_events WHERE topic = $1 AND lower(payload->'channel'->>'username') = ANY($2::text[])`, [TOPIC, names])) {
        if (!ownIds.has(String(r.stream_id))) others.push(sighting(r.stream_id, r.channel, r.started_at, r.occurred_at));
    }
    const theirs = others.filter(Boolean);

    for (const name of names) {
        const days = [...new Set(own.filter((s) => s.name === name).map((s) => s.day))];
        const shared = new Set(theirs.filter((s) => s.name === name).map((s) => s.day));
        const erase = days.filter((d) => !shared.has(d));
        const keep = days.filter((d) => shared.has(d));
        if (erase.length) {
            out.erased += Number(await t.exec(`DELETE FROM report_metric_days WHERE scope = 'channel' AND lower(scope_id) = $1 AND day = ANY($2::date[])`, [name, erase])) || 0;
        }
        if (keep.length) {
            out.retained += Number(await t.value(`SELECT COUNT(*)::int AS n FROM report_metric_days WHERE scope = 'channel' AND lower(scope_id) = $1 AND day = ANY($2::date[])`, [name, keep])) || 0;
        }
    }
    return out;
}

/**
 * Inside an ingest transaction (prepare/? handle): true when a live.stream.ended names a creator whose account was
 * erased. Takes the deletion's lock shared first, so a deletion in flight finishes before the answer.
 */
async function creatorErased(t, payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const subject = p.channel && typeof p.channel === 'object' && p.channel.subject && typeof p.channel.subject === 'object' ? p.channel.subject : null;
    const id = subject ? bare(subject.id) : '';
    if (!id) return false;
    await t.prepare('SELECT pg_advisory_xact_lock_shared(?::bigint)').get(ERASE_LOCK);
    return Boolean(await t.prepare('SELECT 1 AS erased FROM report_erased_subjects WHERE subject_sha256 = ?').get(erasedKey(id)));
}

module.exports = { eraseChannelDays, creatorErased, erasedKey, formsOf, ERASE_LOCK };
