'use strict';

/**
 * A deleted creator's per-channel day counts (plan 109). live.stream.ended adds each stream to report_metric_days
 * under scope 'channel' and the channel's username of the time, never under the creator's id, so the account's
 * table map cannot find them. This runs inside the account erase transaction, before anything else there removes the
 * creator's stream rows, and works from what Report recorded about the creator's streams:
 *
 * - the creator's (name, day) pairs come from report_streams and from every raw live.stream.ended copy of their
 *   streams (a corrected copy can carry another name or day than the first one, which is the one that was counted);
 * - a name someone else holds now is not touched: another person's newest stream under it is at least as new as the
 *   creator's, or another person's own stats or Show my real numbers row carries that username;
 * - on a name no one else holds, only the days the creator streamed are erased, and a day on which another person
 *   (or a stream with no known owner) also streamed under the name is kept, because its numbers are mixed.
 *
 * What is kept is reported as retained, so the confirmation says so. A failed read throws and the whole erase rolls
 * back to be redelivered; nothing is read as "no one".
 */
const TOPIC = 'live.stream.ended';

const formsOf = (subjects) => [...new Set(subjects.flatMap((s) => {
    const id = String(s).replace(/^user:/, '');
    return id ? [id, `user:${id}`] : [];
}))];
const isoOf = (v) => (v instanceof Date ? v.toISOString() : v == null ? '' : String(v));
const msOf = (v) => { const ms = Date.parse(isoOf(v)); return Number.isFinite(ms) ? ms : null; };
const dayOf = (ms) => (ms == null ? null : new Date(ms).toISOString().slice(0, 10));

/** One stream sighting: its id, lower-cased name, UTC start day (the day it was counted on) and start time. */
function sighting(streamId, name, startedAt, fallbackAt) {
    const ms = msOf(startedAt) ?? msOf(fallbackAt);
    if (typeof name !== 'string' || !name || ms == null) return null;
    return { id: String(streamId), name: name.toLowerCase(), day: dayOf(ms), ms };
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
    const heldByProfile = new Set();
    for (const table of ['report_me_stats', 'report_view_visibility']) {
        for (const r of await t.many(`SELECT lower(username) AS name FROM ${table} WHERE lower(username) = ANY($1::text[]) AND NOT (subject = ANY($2::text[]))`, [names, forms])) {
            heldByProfile.add(r.name);
        }
    }

    for (const name of names) {
        const ownHere = own.filter((s) => s.name === name);
        const theirsHere = theirs.filter((s) => s.name === name);
        const days = [...new Set(ownHere.map((s) => s.day))];
        const newestOwn = Math.max(...ownHere.map((s) => s.ms));
        const heldByOther = heldByProfile.has(name) || theirsHere.some((s) => s.ms >= newestOwn);
        const shared = new Set(theirsHere.map((s) => s.day));
        const erase = heldByOther ? [] : days.filter((d) => !shared.has(d));
        const keep = days.filter((d) => !erase.includes(d));
        if (erase.length) {
            out.erased += Number(await t.exec(`DELETE FROM report_metric_days WHERE scope = 'channel' AND lower(scope_id) = $1 AND day = ANY($2::date[])`, [name, erase])) || 0;
        }
        if (keep.length) {
            out.retained += Number(await t.value(`SELECT COUNT(*)::int AS n FROM report_metric_days WHERE scope = 'channel' AND lower(scope_id) = $1 AND day = ANY($2::date[])`, [name, keep])) || 0;
        }
    }
    return out;
}

module.exports = { eraseChannelDays, formsOf };
