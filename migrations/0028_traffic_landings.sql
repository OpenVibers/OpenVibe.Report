-- phase: expand
-- Landing pages (plan card 108, behind REPORT_TRAFFIC_LANDINGS): a person's arrival on a site (a page opened from
-- another site, or with no referrer) by the page section it opened and the source report_traffic_sources already
-- names. Counts only: the section ("/c/*"), never a full path, a query, an address or a person; nothing links two
-- requests. Read only by the staff page /traffic/sites/:host/arrivals, never by the public pages or API.
CREATE TABLE IF NOT EXISTS report_traffic_landings (
    day       date NOT NULL,
    host      text COLLATE "C" NOT NULL,
    source    text COLLATE "C" NOT NULL,
    path      text COLLATE "C" NOT NULL,
    requests  bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (day, host, source, path)
);
CREATE INDEX IF NOT EXISTS report_traffic_landings_host ON report_traffic_landings (host, day);
