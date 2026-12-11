-- phase: expand
-- Traffic v3 (12-11, the owner: "country and browser and other metadata too for a more comprehensive analytics suite
-- across all our websites and services, fully sdk and API enabled"): what people open the sites with.
--   clients   people's page views (a page answered under 400) by browser and its major version, system, device, and the
--             app whose built-in browser it was ('' for none), read by openvibe-shared/analytics/clients; no address,
--             no agent string, no person
CREATE TABLE IF NOT EXISTS report_traffic_clients (
    day       date NOT NULL,
    host      text COLLATE "C" NOT NULL,
    browser   text COLLATE "C" NOT NULL,
    version   text COLLATE "C" NOT NULL DEFAULT '',
    os        text COLLATE "C" NOT NULL,
    device    text COLLATE "C" NOT NULL,
    app       text COLLATE "C" NOT NULL DEFAULT '',
    requests  bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (day, host, browser, version, os, device, app)
);
