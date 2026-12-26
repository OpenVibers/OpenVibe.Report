-- phase: migrate
-- A deleted creator's channel day counts (plan 109; server/analytics/channel-days.js). From this release a deletion
-- erases the per-channel day counts (report_metric_days, scope 'channel', stored under the username of the time) on
-- every name and day only the creator streamed on, before it erases their streams (server/identity/account-data.js).
-- Ingest already refuses a stream event naming an erased creator or about one of their erased streams
-- (server/analytics/raw-events.js creatorErased), so a stream that ends later adds nothing back.
--
-- Deletions an earlier release applied (account_data_events, kind 'deletion') erased none of those counts, and
-- migrations/0026 has by now erased their report_streams rows and raw live.stream.* copies, the only rows that said
-- which names and days were theirs. What is left says it the other way round: a channel day count is written only by a
-- recorded stream (ingest recordStream), a report_streams row leaves only with its creator's deletion, and the raw
-- copies of everyone else's streams stay, the first copy of a corrected one included. So a (name, day) count that no
-- report_streams row and no raw live.stream.ended copy accounts for any more was counted by a deleted creator's
-- stream alone: it goes. A day another person, or a stream with no known owner, also streamed on under the name
-- stays, mixed numbers and all. A raw copy accounts for its started_at day and for its event day, so a start time this
-- cannot read never erases another person's numbers. (With REPORT_EVENTS_RETENTION_DAYS turned on, a living stream
-- whose correction moved it to another name or day and whose first copy has expired leaves its first count unaccounted
-- for; the limit is off by default.)
--
-- No tombstone is written here: a deletion without one is still to be erased in full by account-data eraseEarlier.
-- Rows only go; nothing the previous release reads changes shape. Run again, it finds nothing more.

-- A start time that does not read as a time is NULL here, never an error that stops the boot.
CREATE OR REPLACE FUNCTION pg_temp.report_ts_or_null(v text) RETURNS timestamptz LANGUAGE plpgsql AS $fn$
BEGIN
    IF v IS NULL OR btrim(v) = '' THEN RETURN NULL; END IF;
    RETURN v::timestamptz;
EXCEPTION WHEN others THEN
    RETURN NULL;
END
$fn$;

WITH raw AS (
    SELECT lower(payload -> 'channel' ->> 'username') AS name,
           (pg_temp.report_ts_or_null(payload ->> 'started_at') AT TIME ZONE 'UTC')::date AS started_day,
           (occurred_at AT TIME ZONE 'UTC')::date AS occurred_day
    FROM report_events WHERE topic = 'live.stream.ended'
), held AS (
    SELECT lower(channel) AS name, (started_at AT TIME ZONE 'UTC')::date AS day FROM report_streams
    UNION SELECT name, started_day FROM raw
    UNION SELECT name, occurred_day FROM raw
)
DELETE FROM report_metric_days m
    WHERE m.scope = 'channel'
      AND EXISTS (SELECT 1 FROM account_data_events WHERE kind = 'deletion')
      AND NOT EXISTS (SELECT 1 FROM held h WHERE h.name = lower(m.scope_id) AND h.day = m.day);
