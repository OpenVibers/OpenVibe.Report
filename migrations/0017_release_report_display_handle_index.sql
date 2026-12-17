-- phase: contract
-- after: 0016
-- Drain pre-identity Report readers before this migration: username is historical presentation, not unique identity.
DROP INDEX IF EXISTS report_me_stats_username;
