-- phase: expand
-- Session report refresh (plan 106): an owner may opt in to let the tool that wrote a report send a newer version of
-- it. The report is updated in place and keeps its audience; each update leaves one dated revision that says what
-- changed (field names and counts, never the old text). Off by default twice over: REPORT_SESSION_REVISIONS and the
-- owner's own switch below. Expand only: one new column with a default, one new table and its erase trigger.
ALTER TABLE report_session_defaults ADD COLUMN IF NOT EXISTS refresh_on_source boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS report_session_revisions (
    report_id  text COLLATE "C" NOT NULL REFERENCES report_sessions (id) ON DELETE CASCADE,
    revision   integer NOT NULL,
    owner      text COLLATE "C" NOT NULL,
    revised_at timestamptz NOT NULL DEFAULT now(),
    changes    jsonb NOT NULL DEFAULT '[]'::jsonb,
    PRIMARY KEY (report_id, revision)
);
CREATE INDEX IF NOT EXISTS report_session_revisions_owner ON report_session_revisions (owner);

-- A confirmed account erasure stays erased (migrations/0023): a revision naming an erased owner, bare or in the user:
-- form, is never written, the same as every other table of the account-data map.
DROP TRIGGER IF EXISTS report_refuse_erased ON report_session_revisions;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF owner ON report_session_revisions
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('owner');
