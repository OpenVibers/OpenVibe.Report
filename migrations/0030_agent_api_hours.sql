-- phase: expand
-- Route-only totals; replay replaces one closed day here without touching traffic or agent totals.
CREATE TABLE IF NOT EXISTS report_agent_api_hours (
    hour timestamptz NOT NULL, host text NOT NULL, who text NOT NULL, agent text NOT NULL,
    template text NOT NULL, method text NOT NULL, version text NOT NULL,
    documented boolean NOT NULL, staff_only boolean NOT NULL, source text NOT NULL CHECK (source IN ('live','history')),
    requests bigint NOT NULL, ok bigint NOT NULL, redirects bigint NOT NULL, missing bigint NOT NULL,
    refused bigint NOT NULL, errors bigint NOT NULL, limited bigint NOT NULL, unsigned bigint NOT NULL,
    bytes bigint NOT NULL, ms bigint NOT NULL,
    PRIMARY KEY (hour,host,who,agent,template,method,version,documented,staff_only,source)
);
CREATE TABLE IF NOT EXISTS report_agent_api_days (day date PRIMARY KEY, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS report_agent_api_coverage (
    singleton boolean PRIMARY KEY CHECK(singleton), starts_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO report_agent_api_coverage(singleton) VALUES(true) ON CONFLICT DO NOTHING;
