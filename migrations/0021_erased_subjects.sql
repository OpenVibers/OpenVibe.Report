-- phase: expand
-- A confirmed account erasure stays erased (ADR-033; server/identity/erased.js). The deletion records every subject it
-- erased (the account and its aliases) as the SHA-256 of the bare usr_ id, never the id itself. A BEFORE INSERT
-- trigger on every table of the account-data map (server/identity/account-data.js TABLES) skips a row naming an
-- erased subject, bare or in the user: form, whichever path writes it: an AI call delivered late, the AI meter's
-- roll-up, a stats snapshot from a request already in flight, a session report sent after the deletion.
--
-- The trigger shares advisory lock 52033221; the deletion holds it exclusively for its whole transaction, so a write
-- racing a deletion either commits first and is erased with the rest, or waits and is refused.
--
-- Expand only: one new table, one function and six triggers. No existing row or column is changed; an older release
-- writes through the triggers the same way.

CREATE TABLE IF NOT EXISTS report_erased_subjects (
    subject_sha256 text COLLATE "C" PRIMARY KEY,
    erased_at      timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION report_refuse_erased() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
    who text := btrim(coalesce(to_jsonb(NEW) ->> TG_ARGV[0], ''));
BEGIN
    IF who = '' THEN
        RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock_shared(52033221);
    IF EXISTS (SELECT 1 FROM report_erased_subjects
               WHERE subject_sha256 = encode(sha256(convert_to(regexp_replace(who, '^user:', ''), 'UTF8')), 'hex')) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS report_refuse_erased ON report_ai_usage;
CREATE TRIGGER report_refuse_erased BEFORE INSERT ON report_ai_usage
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_ai_usage_days;
CREATE TRIGGER report_refuse_erased BEFORE INSERT ON report_ai_usage_days
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_me_stats;
CREATE TRIGGER report_refuse_erased BEFORE INSERT ON report_me_stats
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_view_visibility;
CREATE TRIGGER report_refuse_erased BEFORE INSERT ON report_view_visibility
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_sessions;
CREATE TRIGGER report_refuse_erased BEFORE INSERT ON report_sessions
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('owner');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_session_defaults;
CREATE TRIGGER report_refuse_erased BEFORE INSERT ON report_session_defaults
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('owner_subject');
