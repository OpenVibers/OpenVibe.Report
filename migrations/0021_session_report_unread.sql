-- phase: expand
-- DESK-04 (plan card 24): one unread mark per session report, for its owner.
--
-- A report written from this release on starts unread for its owner; opening the report clears it, from the report
-- itself or from the Dock's link to it (which opens the same page). Report holds the one mark, so the Dock and the
-- report never keep two copies of what the person has read.
--
-- Expand only: one column with a constant default. Every report that already exists, and any report an older release
-- writes, reads as already seen, so nobody gets a pile of old reports marked new.
ALTER TABLE report_sessions ADD COLUMN IF NOT EXISTS owner_unread boolean NOT NULL DEFAULT false;
-- The owner's newest unread report is one index read.
CREATE INDEX IF NOT EXISTS report_sessions_owner_unread ON report_sessions (owner, created_at DESC) WHERE owner_unread;
