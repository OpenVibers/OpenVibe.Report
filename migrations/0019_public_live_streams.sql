-- phase: expand
-- Approved public source for OpenVibe.Live daily open data. Ingestion copies only ended streams whose event envelope
-- is public and whose payload is public-eligible (not 18+, private, unlisted, test or banned), and only the fields
-- network.creator-analytics-result@1 publishes to everyone: the stream count, stream_seconds (duration) and
-- peak_viewers. The creator-analytics full-only fields (avg_viewers, unique_chatters, messages, watch_minutes) never
-- enter this table. Missing duration stays NULL (unknown), never 0. creator_key is an opaque hash used only to count
-- distinct eligible creators for sparse-day suppression. The dataset requires producer-verified eligibility.
CREATE TABLE IF NOT EXISTS report_public_live_streams (
    stream_id        bigint PRIMARY KEY,
    day              date NOT NULL,
    started_at       timestamptz NOT NULL,
    ended_at         timestamptz NOT NULL,
    creator_key      text COLLATE "C" NOT NULL,
    duration_seconds bigint,
    peak_viewers     bigint,
    received_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS report_public_live_streams_day ON report_public_live_streams (day, started_at);
CREATE INDEX IF NOT EXISTS report_public_live_streams_creator ON report_public_live_streams (day, creator_key);
