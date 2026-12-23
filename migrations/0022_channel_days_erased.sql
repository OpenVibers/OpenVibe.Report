-- phase: migrate
-- A deleted creator's channel day counts (plan 109; server/analytics/channel-days.js). From this release a deletion
-- erases the per-channel day counts (report_metric_days, scope 'channel', stored under the username of the time) on
-- every name and day only the creator streamed on, and records each erased subject in report_erased_subjects (the
-- SHA-256 of the bare usr_ id, never the id) so a stream that ends later adds nothing back.
--
-- Deletions the previous release applied (account_data_events, kind 'deletion') erased none of that: this does it once,
-- by the same rule, for the account each deletion named. A (name, day) goes when a stream of a deleted account was
-- counted or copied there and no other stream (another person's, or one with no owner) was; a day of mixed numbers
-- stays. A raw copy's day is its started_at, else its event time; for another person's copy both days count, so a
-- start time this cannot read never erases their numbers. The table is the same one the other erasure fences use
-- (CREATE TABLE IF NOT EXISTS, same columns), so either may create it first. Rows only go; nothing the previous
-- release reads changes shape.

CREATE TABLE IF NOT EXISTS report_erased_subjects (
    subject_sha256 text COLLATE "C" PRIMARY KEY,
    erased_at      timestamptz NOT NULL DEFAULT now()
);

INSERT INTO report_erased_subjects (subject_sha256)
    SELECT DISTINCT encode(sha256(convert_to(regexp_replace(btrim(subject), '^user:', ''), 'UTF8')), 'hex')
    FROM account_data_events WHERE kind = 'deletion' AND btrim(coalesce(subject, '')) <> ''
    ON CONFLICT (subject_sha256) DO NOTHING;

-- A start time that does not read as a time is NULL here, never an error that stops the boot.
CREATE OR REPLACE FUNCTION pg_temp.report_ts_or_null(v text) RETURNS timestamptz LANGUAGE plpgsql AS $fn$
BEGIN
    IF v IS NULL OR btrim(v) = '' THEN RETURN NULL; END IF;
    RETURN v::timestamptz;
EXCEPTION WHEN others THEN
    RETURN NULL;
END
$fn$;

WITH del AS (
    SELECT DISTINCT regexp_replace(btrim(subject), '^user:', '') AS id
    FROM account_data_events WHERE kind = 'deletion' AND btrim(coalesce(subject, '')) <> ''
), forms AS (
    SELECT id AS f FROM del UNION SELECT 'user:' || id FROM del
), raw AS (
    SELECT payload ->> 'stream_id' AS sid,
           lower(payload -> 'channel' ->> 'username') AS name,
           payload -> 'channel' -> 'subject' ->> 'id' AS who,
           (pg_temp.report_ts_or_null(payload ->> 'started_at') AT TIME ZONE 'UTC')::date AS started_day,
           (occurred_at AT TIME ZONE 'UTC')::date AS occurred_day
    FROM report_events WHERE topic = 'live.stream.ended'
), own_ids AS (
    SELECT stream_id::text AS sid FROM report_streams WHERE creator_subject IN (SELECT f FROM forms)
    UNION SELECT sid FROM raw WHERE who IN (SELECT f FROM forms) AND sid IS NOT NULL
), own AS (
    SELECT lower(channel) AS name, (started_at AT TIME ZONE 'UTC')::date AS day FROM report_streams WHERE creator_subject IN (SELECT f FROM forms)
    UNION SELECT name, coalesce(started_day, occurred_day) FROM raw WHERE sid IN (SELECT sid FROM own_ids)
), theirs AS (
    SELECT lower(channel) AS name, (started_at AT TIME ZONE 'UTC')::date AS day FROM report_streams
        WHERE creator_subject IS NULL OR creator_subject NOT IN (SELECT f FROM forms)
    UNION SELECT name, started_day FROM raw WHERE sid IS NULL OR sid NOT IN (SELECT sid FROM own_ids)
    UNION SELECT name, occurred_day FROM raw WHERE sid IS NULL OR sid NOT IN (SELECT sid FROM own_ids)
), gone AS (
    SELECT name, day FROM own WHERE name IS NOT NULL AND name <> '' AND day IS NOT NULL
    EXCEPT
    SELECT name, day FROM theirs WHERE name IS NOT NULL AND day IS NOT NULL
)
DELETE FROM report_metric_days m USING gone
    WHERE m.scope = 'channel' AND lower(m.scope_id) = gone.name AND m.day = gone.day;
