-- phase: expand
-- A confirmed account erasure stays erased (ADR-033; server/identity/erased.js). The deletion records every subject it
-- erased (the account and its aliases) as the SHA-256 of the bare usr_ id, never the id itself. A BEFORE INSERT
-- trigger on every table of the account-data map (server/identity/account-data.js TABLES) skips a row naming an
-- erased subject, bare or in the user: form, whichever path writes it: an AI call delivered late, the AI meter's
-- roll-up, a stats snapshot from a request already in flight, a session report sent after the deletion. An UPDATE that
-- would move a row onto an erased subject is skipped the same way.
--
-- The same trigger fences what is not in the map but names the person: a report's share registration (shares, by
-- owner_subject.id) and a member added to someone else's report (share_members, by subject.id), so the share half of
-- a report write that finishes after the deletion cannot outlive it; an access request or a transfer naming them; and
-- the raw ai.call.recorded copy an older release still keeps in report_events (by payload.subject), so a late call
-- ingested by that release leaves no copy.
-- An argument "column.key" reads the key inside a jsonb column; several arguments are each checked.
--
-- The trigger shares advisory lock 52033221; the deletion holds it exclusively for its whole transaction, so a write
-- racing a deletion either commits first and is erased with the rest, or waits and is refused.
--
-- Expand only: one new table, one function and eleven triggers. No existing row or column is changed; an older release
-- writes through the triggers the same way, so its writes are fenced too. Other people's writes go through untouched.

CREATE TABLE IF NOT EXISTS report_erased_subjects (
    subject_sha256 text COLLATE "C" PRIMARY KEY,
    erased_at      timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION report_refuse_erased() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
    r      jsonb := to_jsonb(NEW);
    arg    text;
    who    text;
    locked boolean := false;
BEGIN
    FOREACH arg IN ARRAY TG_ARGV LOOP
        who := btrim(coalesce(CASE WHEN position('.' IN arg) > 0
                                   THEN r -> split_part(arg, '.', 1) ->> split_part(arg, '.', 2)
                                   ELSE r ->> arg END, ''));
        CONTINUE WHEN who = '';
        IF NOT locked THEN
            PERFORM pg_advisory_xact_lock_shared(52033221);
            locked := true;
        END IF;
        IF EXISTS (SELECT 1 FROM report_erased_subjects
                   WHERE subject_sha256 = encode(sha256(convert_to(regexp_replace(who, '^user:', ''), 'UTF8')), 'hex')) THEN
            RETURN NULL;
        END IF;
    END LOOP;
    RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS report_refuse_erased ON report_ai_usage;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF subject ON report_ai_usage
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_ai_usage_days;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF subject ON report_ai_usage_days
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_me_stats;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF subject ON report_me_stats
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_view_visibility;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF subject ON report_view_visibility
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_sessions;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF owner ON report_sessions
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('owner');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_session_defaults;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF owner_subject ON report_session_defaults
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('owner_subject');

-- Not in the account map, but naming the person: the share registration and members, and the legacy raw AI call copy.
DROP TRIGGER IF EXISTS report_refuse_erased ON shares;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF owner_subject ON shares
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('owner_subject.id');
DROP TRIGGER IF EXISTS report_refuse_erased ON share_members;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF subject ON share_members
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject.id');
-- An access request an erased person sends with a session or request still open (subject.id), and a transfer to or
-- from them (from_subject.id, to_subject.id): the deletion erases both, so neither may be written after it.
DROP TRIGGER IF EXISTS report_refuse_erased ON share_access_requests;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF subject ON share_access_requests
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('subject.id');
DROP TRIGGER IF EXISTS report_refuse_erased ON share_transfers;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF from_subject, to_subject ON share_transfers
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('from_subject.id', 'to_subject.id');
DROP TRIGGER IF EXISTS report_refuse_erased ON report_events;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF payload ON report_events
    FOR EACH ROW WHEN (NEW.topic = 'ai.call.recorded') EXECUTE FUNCTION report_refuse_erased('payload.subject');
