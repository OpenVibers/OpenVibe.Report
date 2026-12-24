-- phase: expand
-- A confirmed account erasure stays erased for a creator's ended streams too (ADR-033; server/identity/erased.js).
-- The deletion erases the creator's report_streams rows (server/identity/creator-streams.js) and records the account
-- in report_erased_subjects (migrations/0022). Without this trigger a live.stream.ended delivered late, or a
-- corrected copy of an erased stream, would write the creator's row back. The same report_refuse_erased function as
-- 0022 skips a row whose creator_subject names an erased subject, bare or in the user: form; a stream whose event
-- named no creator (creator_subject NULL) goes through untouched.
--
-- Expand only: one trigger. No existing row or column is changed; an older release writes through it the same way.

DROP TRIGGER IF EXISTS report_refuse_erased ON report_streams;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF creator_subject ON report_streams
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('creator_subject');
