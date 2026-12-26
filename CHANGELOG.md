# Changelog

What changed in OpenVibe.Report, newest first. Each site also publishes its patch notes at /updates on
openvibe.network.

## Unreleased

- **A creator's streams are in their account copy and go with the account (plan 109).** The account export now carries `streams.json`: every `report_streams` row of the creator (title, channel, times, viewers, chat counts), newest first, marked as cut at the row limit. The deletion erases the same rows through the same condition and counts them as `report_streams` in the confirmation. A stream whose event named no creator is in neither. The home page's "Your data" line and the export note say so.
- **Your largest AI jobs as JSON (plan 107).** `GET /api/v1/me/ai/largest?from=&to=&limit=` answers the same costliest single calls the /you table shows, for the signed-in person only (never a subject from the address), `private, no-store`, under the personal rate limit. `limit` is 1 to 10, 5 by default; a bad limit or day, or a window that ends before the 90 days of single calls Report keeps, is a 422 and a failed read a 500, never an empty list. The table gets an "As JSON" link with its own window.
- **Your AI accounts on /you (plan 107).** A table of each key or plan that paid for your AI calls (for example `Your plan · claude-max`): calls, what they were worth at the prices each call was priced with, what the meter recorded as charged, and where the prices came from with their days (typed model prices, AI's price list, flat rates). It reads Report's raw AI records for the page's window, for the person the session names only. A call with no price is counted as not priced, never as $0. A failed read says so instead of showing an empty table. Nothing is stored and there is no new switch.
- **Your largest AI jobs on /you (plan 107).** Under "Your AI", the five costliest single calls of the chosen 7, 30 or 90 days, read from the raw AI records of the signed-in person: list cost (what the call was worth at list prices), what the meter recorded as charged, model, site, day and tokens, costliest first. A call that named no model or site says "Not named"; a call with no recorded cost is not listed; a failed read says so instead of an empty table, and a failed summary read says so too instead of "No AI calls", keeping the largest jobs that did load. Nothing new is stored or switched on.
- **A deleted account takes its streams with it, and the raw event log can expire (plan 109).** An account deletion now also erases, with the creator's `report_streams` rows, the raw `live.stream.*` copies in `report_events` that name the creator or their streams, and their public dataset rows (a stream is the creator's when any of those names them: a started copy whose ended copy has not arrived, or a row an anonymous correction left unnamed, goes too and is exported); a stream copy that names neither a creator nor a stream is not kept; a stream event naming the erased account, or about one of its erased streams without naming it, that arrives later writes nothing, and migration `0026` erases the same for deletions applied before this release (the AI meter job's `eraseEarlier` still erases the rest of them and writes their tombstones); the confirmation counts them. `REPORT_EVENTS_RETENTION_DAYS` (off by default, at least 7) prunes every topic's raw copy older than that.
- **A deleted creator's channel day counts go with the account (plan 109).** The per-channel day counts in `report_metric_days` are stored under the username of the time, so the account's table map never found them. The account erase now removes them, before the creator's streams and raw copies go, on the names and days Report saw the creator stream under (their streams as the deletion finds them, a row an anonymous correction left unnamed included, and every raw copy, a corrected copy included), whoever holds the name now; a day another person also streamed on under the name stays, and the confirmation counts both (`channel_days`, `channel_days_shared`). Main's stream fence already refuses a later stream event about the erased account, so nothing is added back. Migration `0027` erases, once, the day counts that deletions applied before this release left behind: after `0026` erased their streams, a channel day no stream row or raw copy accounts for any more was counted by a deleted creator alone. It writes no tombstone, so `eraseEarlier` still erases an earlier release's deletion in full. No switch.
- **A session's report by its session id, and one unread mark (DESK-04).** `/s/<source>/<task id>` (for example `/s/codes/tsk_…`) opens the report the tool wrote for that task, so the Dock's row for a finished session can link to it by the id it already has; anyone the report's audience does not let in gets the plain 404. A new report starts unread for its owner, `GET /api/v1/me/session-reports/unread` gives the count and the newest one, and the owner opening the report clears it. Migration `0021` adds one column; older reports read as already seen.
- **The AI section (2026-11-08): OpenVibe.Bench's pages moved here.** `/ai` is the overview: every published benchmark with its leader, runs and last run, every task kind with quality, price and speed, and a fold for the jobs still waiting. `/ai/<benchmark>` has verified rankings, score against cost in SVG and the latest runs; `/ai/<kind>` keeps the Elo/Pareto/cost boards and adds the verified runs on the kind's benchmarks. `/ai/models/<model>` has runs over time, best and worst tasks, cost and recent runs; `/ai/compare` puts two or three models side by side; `/ai/method` says how a score is made and how runs are judged. `/ai/feed.xml` and `GET /api/v1/ai/results` publish new runs. Every number is Bench's, read through its public API with its 60-second cache and last-good copy; Bench's old HTML pages 301 here.
## 0.1.0 — 2026-10-28

The service skeleton: a stateless front for the network's open numbers, The Rundown and every stream's after-show
report.

- **Two read clients** (`server/data/network.js`, `server/data/live.js`): OpenVibe.Network's open stats and
  OpenVibe.Live's Rundown and recap APIs, with injectable fetch, 8 s timeouts, an in-memory cache (1000 entries,
  oldest out; 2 to 10 minutes per answer) and one short log line on failure. A failure is null, never a throw.
  Slugs, stream ids and usernames are validated before a source request; a bad parameter is a 404 without one.
- **Pages** (`server/http/pages.js`, `server/views/index.js`): `/`, `/stats`, `/rundown`, `/rundown/t/:slug`,
  `/rundown/e/:streamId`, `/rundown/s/:username`, `/after-show/:streamId` and `/c/:username`. The views are plain
  placeholders with every dynamic value escaped; the main session designs the real pages. A missing source answer
  is the 404 view.
- **JSON API** (`server/http/api.js`): `/api/v1/stats`, `/api/v1/rundown`, `/api/v1/rundown/topics`,
  `/api/v1/rundown/t/:slug`, `/api/v1/after-show/:streamId` and `/api/v1/c/:username` answer the source's document
  as it came, CORS-open and public for two minutes; 120 requests a minute per address; problem+json 404s.
- **Plumbing**: helmet with the same CSP as OpenVibe.Help, `/api/health`, `/api/ready` (Network and Live are
  optional, so a dead source is degraded and still 200), `/release.json`, `/release-metrics`, `/metrics` on
  loopback, `/shared/*`, `/css` and `/js` (immutable only with the matching `?v=`), `robots.txt`, `sitemap.xml`
  (the home, `/stats`, `/rundown` and every topic), `llms.txt`, and the SDK's graceful stop.
- **Deploy**: `deploy/systemd/openvibe-report.service` on 127.0.0.1:5080 and
  `deploy/nginx/openvibe.report.conf` (www → apex, Let's Encrypt certs, GET-only `/api/`), plus `STATUS.json`,
  `.env.example` and the shared CI workflow.
- **Tests** (`test/`): the clients' cache, expiry, failure and parameter rules; every page and its 404s; the API
  shapes, CORS, cache and rate limit; robots/sitemap/llms; health, readiness and the static cache.
