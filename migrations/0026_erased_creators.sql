-- phase: migrate
-- A deleted account's stream facts (plan 109, ADR-033; server/analytics/raw-events.js). From this release a deletion
-- also erases the raw live.stream.* copies that name the creator or are about their streams and their public dataset
-- rows, and records each erased stream in report_erased_streams (a stream id, not a person), so a later copy about one
-- of them that does not name its creator writes nothing. The creator is fenced by the tombstone in
-- report_erased_subjects (migrations/0023, server/identity/erased.js).
--
-- Deletions applied before this release (account_data_events, kind 'deletion') erased none of that. This erases it
-- once for the account each deletion named, and leaves the tombstones to account-data eraseEarlier (the AI meter's
-- job): a deletion without one is still erased there in full (the AI meter, the stats snapshot, the streams and this
-- erasure), so no tombstone is written here. A deletion that already has one (the release before this) had its
-- report_streams rows erased but kept the raw copies and public rows; its stream ids are found through those.

CREATE TABLE IF NOT EXISTS report_erased_streams (
    stream_id bigint PRIMARY KEY,
    erased_at timestamptz NOT NULL DEFAULT now()
);

-- Their streams: the rows still there, the raw copies that name them (a started copy may be a stream's only trace,
-- and an anonymous correction may have left its row with no creator), and the public rows keyed by their id's hash.
INSERT INTO report_erased_streams (stream_id)
    SELECT stream_id FROM report_streams
        WHERE regexp_replace(creator_subject, '^user:', '') IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion')
    UNION
    SELECT ltrim(btrim(payload ->> 'stream_id'), '0')::bigint FROM report_events
        WHERE topic IN ('live.stream.ended', 'live.stream.started')
          AND CASE WHEN ltrim(btrim(payload ->> 'stream_id'), '0') ~ '^[1-9][0-9]{0,18}$'
                   THEN ltrim(btrim(payload ->> 'stream_id'), '0')::numeric <= 9223372036854775807 ELSE false END
          AND regexp_replace(payload -> 'channel' -> 'subject' ->> 'id', '^user:', '') IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion')
    UNION
    SELECT stream_id FROM report_public_live_streams
        WHERE creator_key IN (SELECT encode(sha256(convert_to('subject:' || regexp_replace(btrim(subject), '^user:', ''), 'UTF8')), 'hex') FROM account_data_events WHERE kind = 'deletion')
    ON CONFLICT (stream_id) DO NOTHING;

-- The raw copies and the public rows first: both are found through the streams, which go last.
DELETE FROM report_events
    WHERE topic IN ('live.stream.ended', 'live.stream.started')
      AND (regexp_replace(payload -> 'channel' -> 'subject' ->> 'id', '^user:', '') IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion')
           OR ltrim(btrim(payload ->> 'stream_id'), '0') IN (SELECT stream_id::text FROM report_erased_streams));

DELETE FROM report_public_live_streams
    WHERE creator_key IN (SELECT encode(sha256(convert_to('subject:' || regexp_replace(btrim(subject), '^user:', ''), 'UTF8')), 'hex') FROM account_data_events WHERE kind = 'deletion')
       OR stream_id IN (SELECT stream_id FROM report_erased_streams);

-- By creator or by stream: a row an anonymous correction left with no creator is found through its stream's fence.
DELETE FROM report_streams
    WHERE regexp_replace(creator_subject, '^user:', '') IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion')
       OR stream_id IN (SELECT stream_id FROM report_erased_streams);
