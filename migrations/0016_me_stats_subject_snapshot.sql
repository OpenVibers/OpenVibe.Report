-- phase: expand
-- Before renames, stop treating a cached display handle as a person. Existing stream/money snapshots need a refresh.
ALTER TABLE report_me_stats ADD COLUMN stable_identity_snapshot boolean NOT NULL DEFAULT false;
CREATE INDEX report_me_stats_public_recent ON report_me_stats (updated_at DESC) WHERE
 published @> '{"sites":true}'::jsonb OR published @> '{"activity":true}'::jsonb
 OR published @> '{"made":true}'::jsonb OR published @> '{"ai":true}'::jsonb OR published @> '{"money":true}'::jsonb;
