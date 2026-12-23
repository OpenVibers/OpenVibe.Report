-- phase: migrate
-- A deleted account's stream facts (plan 109, ADR-033; server/analytics/raw-events.js). From this release a deletion
-- erases the creator's report_streams rows, the raw live.stream.* copies that name them or are about their streams
-- and their public dataset rows, and records each erased subject in report_erased_subjects (the SHA-256 of the bare
-- usr_ id, never the id) and each erased stream in report_erased_streams, so a stream event that arrives later writes
-- nothing.
--
-- Deletions the previous release applied (account_data_events, kind 'deletion') erased none of that: this backfills
-- them once, the tombstones and the same three erasures, for the account each deletion named. The table is the same
-- one the AI meter's fence uses (CREATE TABLE IF NOT EXISTS, same columns), so either may create it first.

CREATE TABLE IF NOT EXISTS report_erased_subjects (
    subject_sha256 text COLLATE "C" PRIMARY KEY,
    erased_at      timestamptz NOT NULL DEFAULT now()
);

INSERT INTO report_erased_subjects (subject_sha256)
    SELECT DISTINCT encode(sha256(convert_to(regexp_replace(btrim(subject), '^user:', ''), 'UTF8')), 'hex')
    FROM account_data_events WHERE kind = 'deletion' AND btrim(subject) <> ''
    ON CONFLICT (subject_sha256) DO NOTHING;

-- The erased creators' streams by id (a stream id, not a person): a later copy about one of them that does not name
-- its creator writes nothing either.
CREATE TABLE IF NOT EXISTS report_erased_streams (
    stream_id bigint PRIMARY KEY,
    erased_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO report_erased_streams (stream_id)
    SELECT stream_id FROM report_streams WHERE creator_subject IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion' UNION SELECT 'user:' || regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion')
    ON CONFLICT (stream_id) DO NOTHING;

-- The raw copies and the public rows first: both are found through the streams, which go last.
DELETE FROM report_events
    WHERE topic IN ('live.stream.ended', 'live.stream.started')
      AND (payload -> 'channel' -> 'subject' ->> 'id' IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion' UNION SELECT 'user:' || regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion')
           OR payload ->> 'stream_id' IN (SELECT stream_id::text FROM report_streams WHERE creator_subject IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion' UNION SELECT 'user:' || regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion')));

DELETE FROM report_public_live_streams
    WHERE creator_key IN (SELECT encode(sha256(convert_to('subject:' || regexp_replace(btrim(subject), '^user:', ''), 'UTF8')), 'hex')
                          FROM account_data_events WHERE kind = 'deletion')
       OR stream_id IN (SELECT stream_id FROM report_streams WHERE creator_subject IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion' UNION SELECT 'user:' || regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion'));

DELETE FROM report_streams WHERE creator_subject IN (SELECT regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion' UNION SELECT 'user:' || regexp_replace(btrim(subject), '^user:', '') FROM account_data_events WHERE kind = 'deletion');
