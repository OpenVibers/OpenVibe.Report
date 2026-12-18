-- phase: expand
-- "Show my real numbers" (plan views-analytics-1216, the two counts): a creator can choose to show the real side of
-- their view counts — people who really watched beside the public views — on their public page /u/<username>.
-- Off by default: one row per Network subject, only when the person turns the switch on. The username and display
-- details are kept here so the public page still names the creator without a Network lookup; they are refreshed
-- whenever the creator visits /views. Expand only: one table, no existing table or row is changed.
CREATE TABLE IF NOT EXISTS report_view_visibility (
    subject      text COLLATE "C" PRIMARY KEY,
    username     text NOT NULL,
    display_name text NOT NULL DEFAULT '',
    avatar_url   text,
    show_real    boolean NOT NULL DEFAULT false,
    updated_at   timestamptz NOT NULL DEFAULT now()
);
-- A plain lookup index, never unique: a handle can be renamed or reused by another person, and consent is keyed by
-- the verified Network subject, never matched by a cached handle.
CREATE INDEX IF NOT EXISTS report_view_visibility_username_lookup ON report_view_visibility (lower(username));
