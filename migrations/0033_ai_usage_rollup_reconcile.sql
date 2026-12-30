-- phase: expand
-- Raw retention must not discard a call that has not reached its day. Existing roll-ups are the baseline,
-- not a replaceable view of surviving raw records:
-- 0=pending, 1=legacy candidate, 2=accounted, 3=unresolved legacy membership.
ALTER TABLE report_ai_usage ADD COLUMN rollup_state smallint NOT NULL DEFAULT 0;

-- A receipt after a snapshot's write cannot have been read by it. An earlier receipt is only
-- a candidate: the old job selected its inputs before writing, without recording membership.
UPDATE report_ai_usage r
SET rollup_state = 1
WHERE EXISTS (
    SELECT 1 FROM report_ai_usage_days d
    WHERE r.day = d.day AND coalesce(r.subject, '') = d.subject AND r.attribution = d.attribution
      AND r.system = d.system AND r.surface = d.surface AND coalesce(r.provider, '') = d.provider
      AND coalesce(r.model, '') = d.model AND r.paid_by = d.paid_by
      AND (d.effort = coalesce(r.effort, '') OR d.effort = '')
      AND r.received_at <= d.updated_at
);

CREATE INDEX report_ai_usage_pending_day ON report_ai_usage (day) WHERE rollup_state < 2;

-- An unresolved receipt (state 3) may or may not be one of its saved bucket's calls. The 90-day cutoff still removes
-- its raw record, but first adds what it says to the saved bucket it may belong to: never to calls or money, only
-- to these columns, so a total can say how many calls and how much money it may be missing. Kept, exported and
-- erased with the roll-up row they sit on.
ALTER TABLE report_ai_usage_days
    ADD COLUMN unresolved_calls bigint NOT NULL DEFAULT 0,
    ADD COLUMN unresolved_unpriced_calls bigint NOT NULL DEFAULT 0,
    ADD COLUMN unresolved_list_cost_usd double precision NOT NULL DEFAULT 0,
    ADD COLUMN unresolved_charged_usd double precision NOT NULL DEFAULT 0,
    ADD COLUMN unresolved_fee_usd double precision NOT NULL DEFAULT 0;
