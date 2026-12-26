-- phase: expand
-- S10 (plan 2026-11-09): the effort-versus-cost comparison. The raw records have always carried the effort rung
-- (auto | low | medium | high | max); the day roll-ups dropped it, so no grouped effort answer survived the
-- 90 days of raw records. The roll-up's key grows by the rung; rows written before this migration keep the
-- empty effort, and a roll-up recomputed from raw records fills it in.
ALTER TABLE report_ai_usage_days ADD COLUMN effort text COLLATE "C" NOT NULL DEFAULT '';
ALTER TABLE report_ai_usage_days DROP CONSTRAINT IF EXISTS report_ai_usage_days_pkey;
ALTER TABLE report_ai_usage_days ADD PRIMARY KEY (day, subject, attribution, system, surface, provider, model, effort, paid_by);
