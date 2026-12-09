-- phase: expand
-- Account export and deletion (ADR-033; plan 7.10, 2026-12-09): the account events Report has applied, so a redelivery
-- from OpenVibe.Events changes nothing (openvibe-sdk/account-data keeps one row per event).
CREATE TABLE IF NOT EXISTS account_data_events (
    id         text PRIMARY KEY,
    kind       text NOT NULL,
    subject    text NOT NULL,
    outcome    jsonb,
    applied_at timestamptz NOT NULL DEFAULT now(),
    sent_at    timestamptz
);
