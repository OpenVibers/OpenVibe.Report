-- phase: expand
-- Raw retention must not discard a call that has not reached its day. Existing roll-ups are the baseline,
-- not a replaceable view of the surviving raw records. 0=pending, 1=legacy coverage to check, 2=accounted.
ALTER TABLE report_ai_usage ADD COLUMN rollup_state smallint NOT NULL DEFAULT 0;

-- Old roll-ups did not mark their inputs. Match the whole bucket and use the receipt time, not the call time:
-- a call that arrived after its bucket was last written still needs to be added, even on a very old day.
WITH buckets AS (
    SELECT d.*, bool_or(effort <> '') OVER (
        PARTITION BY day, subject, attribution, system, surface, provider, model, paid_by
    ) AS has_known_effort
    FROM report_ai_usage_days d
)
UPDATE report_ai_usage r
SET rollup_state = CASE WHEN b.effort = '' AND NOT b.has_known_effort THEN 1 ELSE 2 END
FROM buckets b
WHERE r.day = b.day AND coalesce(r.subject, '') = b.subject AND r.attribution = b.attribution
  AND r.system = b.system AND r.surface = b.surface AND coalesce(r.provider, '') = b.provider
  AND coalesce(r.model, '') = b.model AND r.paid_by = b.paid_by
  AND (b.effort = coalesce(r.effort, '') OR (b.effort = '' AND NOT b.has_known_effort))
  AND r.received_at <= b.updated_at;

CREATE INDEX report_ai_usage_pending_day ON report_ai_usage (day) WHERE rollup_state < 2;
