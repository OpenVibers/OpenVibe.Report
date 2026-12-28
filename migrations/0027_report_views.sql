-- phase: expand
-- Report views (plan card 106): a signed-in person saves a named view of the site stats, the sections they chose and
-- a window of 7, 30 or 90 days. Who may open one lives in the sharing system's share row (kind 'report-view'), which
-- starts as Only me; this table holds only the view's own choices, never a copy of the numbers.
--
-- A confirmed account erasure stays erased (ADR-033; migrations/0023): the table carries the same report_refuse_erased
-- trigger as every other table of the account-data map, so a view saved by a session still open after the deletion,
-- or moved onto an erased owner, is never written.
--
-- Expand only: one new table and its trigger, nothing that exists is changed. An older release never reads it.
CREATE TABLE IF NOT EXISTS report_views (
    id          text COLLATE "C" PRIMARY KEY,
    owner       text COLLATE "C" NOT NULL,
    name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    sections    text COLLATE "C" NOT NULL,
    days        integer NOT NULL CHECK (days IN (7, 30, 90)),
    -- The new-view form's one-time key: the same form sent twice (a double click, a retry after a timeout) answers the
    -- view it already made instead of a second one. Null when the caller sent none.
    request_key text COLLATE "C",
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner, request_key)
);
-- A person's own list, newest first.
CREATE INDEX IF NOT EXISTS report_views_owner ON report_views (owner, updated_at DESC);

DROP TRIGGER IF EXISTS report_refuse_erased ON report_views;
CREATE TRIGGER report_refuse_erased BEFORE INSERT OR UPDATE OF owner ON report_views
    FOR EACH ROW EXECUTE FUNCTION report_refuse_erased('owner');
