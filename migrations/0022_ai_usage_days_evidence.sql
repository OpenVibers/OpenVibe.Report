-- phase: expand
-- The AI meter's roll-ups keep what the raw records say about their own evidence (plan 107): how many calls came
-- without a price (neither a typed price source nor a recorded list cost) and how many came without any token, image or media
-- count. A price the meter never had is not a verified $0, and a count it never had is not zero tokens. NULL means
-- the row was rolled up before this migration and the evidence is not known; the reader counts those calls as
-- unpriced, never as priced. A roll-up recomputed from raw records fills both in. Expand only: two nullable columns.
ALTER TABLE report_ai_usage_days ADD COLUMN IF NOT EXISTS unpriced_calls bigint;
ALTER TABLE report_ai_usage_days ADD COLUMN IF NOT EXISTS untokened_calls bigint;
