-- phase: expand
-- Traffic: AI and agents, counted daily per site (12-17, M17; plan-seo-agents section 5).
--   referral  people arriving from an AI chat search (referer host or utm_source=chatgpt.com)
--   twin      Markdown twin fetches (.md paths, or Accept: text/markdown when the log carries it)
--   llms      /llms.txt and /llms-full.txt fetches, by file
--   mcp       /.well-known/mcp.json (or /mcp.json) fetches
--   crawler   crawlers verified by their published addresses (suffix+forward, or IP ranges), by name
-- Counts only: no address, no user agent, no path worth keeping reaches this table.
CREATE TABLE IF NOT EXISTS report_traffic_ai_days (
    day       date NOT NULL,
    host      text COLLATE "C" NOT NULL,
    kind      text COLLATE "C" NOT NULL,
    name      text COLLATE "C" NOT NULL,
    requests  bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (day, host, kind, name)
);
CREATE INDEX IF NOT EXISTS report_traffic_ai_days_kind ON report_traffic_ai_days (kind, name, day);
