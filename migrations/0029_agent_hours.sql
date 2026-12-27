-- phase: expand
-- New aggregate dimensions only. The old daily facts and their cursor are unchanged.
CREATE TABLE IF NOT EXISTS report_agent_hours (
 hour timestamptz NOT NULL, host text NOT NULL, who text NOT NULL, agent text NOT NULL,
 verified text NOT NULL, family text NOT NULL, kind text NOT NULL, template text NOT NULL, method text NOT NULL, version text NOT NULL,
 requests bigint NOT NULL, ok bigint NOT NULL, redirects bigint NOT NULL, missing bigint NOT NULL, refused bigint NOT NULL,
 errors bigint NOT NULL, limited bigint NOT NULL, unsigned bigint NOT NULL, bytes bigint NOT NULL, ms bigint NOT NULL,
 PRIMARY KEY(hour,host,who,agent,verified,family,kind,template,method,version)
);
CREATE TABLE IF NOT EXISTS report_agent_coverage (
 singleton boolean PRIMARY KEY CHECK(singleton), starts_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO report_agent_coverage(singleton) VALUES(true) ON CONFLICT DO NOTHING;
