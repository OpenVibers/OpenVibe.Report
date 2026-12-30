'use strict';

/**
 * OpenVibe.Report configuration. Every value comes from the environment (production: /etc/openvibe/report.env,
 * see .env.example). load(env) is pure so tests can build a config without touching process.env.
 *
 * Report reads Network's open stats and Live's Rundown and after-show reports over loopback. It also has its own
 * PostgreSQL database (migrations/) for the analytics it ingests, and reads revenue from Billing. REPORT_SOURCE
 * chooses which side the pages and GET /api/v1/stats answer from: `network` (today's behaviour) or `report`.
 * The AI boards under /ai read OpenVibe.Bench's public boards the same way.
 */
require('dotenv').config();

const trim = (s) => String(s || '').replace(/\/+$/, '');
const int = (v, def) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : def);
const bool = (v, def = false) => (v == null || v === '' ? def : !/^(0|false|no|off)$/i.test(String(v)));
const sourceOf = (v) => (String(v || '').toLowerCase() === 'report' ? 'report' : 'network');
// A PEM in one line carries two-character escapes for its line breaks; this turns them back into newlines.
const unescapePem = (v) => String(v || '').split(String.fromCharCode(92) + 'n').join('\n');

function load(env = process.env) {
    const nodeEnv = env.NODE_ENV || 'development';
    const isProduction = nodeEnv === 'production';
    const port = int(env.PORT, 5080);
    const baseUrl = trim(env.BASE_URL || (isProduction ? 'https://openvibe.report' : `http://localhost:${port}`));
    const networkPublicUrl = trim(env.OV_NETWORK_URL || 'https://openvibe.network');

    return {
        service: 'report',
        name: 'OpenVibe.Report',
        port,
        host: env.HOST || '127.0.0.1',
        nodeEnv,
        isProduction,
        baseUrl,
        trustProxy: env.TRUST_PROXY != null ? Number(env.TRUST_PROXY) : 2,

        // Which source answers the pages and the stats API. `network` is the shadowing default: the pages keep
        // reading where they read today until an operator sets REPORT_SOURCE=report.
        source: sourceOf(env.REPORT_SOURCE),

        // The two read-only sources. Both serve these APIs on loopback; manifests/services/{network,live}.json in
        // openvibe-contracts name the same defaults.
        // networkUrl is the loopback origin the read clients call (the manifest's internalOrigin).
        networkUrl: trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000'),
        // OpenVibe.Search: the trending searches and their counts (/searches; data/search-trends.js).
        searchUrl: trim(env.OV_SEARCH_INTERNAL_URL || 'http://127.0.0.1:4710'),
        identityHandles: env.REPORT_NETWORK_USERNAMES === '1',
        networkPublicUrl,
        networkInternalUrl: trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000'),
        liveUrl: trim(env.OV_LIVE_INTERNAL_URL || 'http://127.0.0.1:3000'),
        // OpenVibe.Media's one view store (GET /api/v1/views/aggregate): every kind's views and engaged viewers.
        mediaUrl: trim(env.OV_MEDIA_INTERNAL_URL || 'http://127.0.0.1:4100'),

        // OpenVibe.Bench's public reads (kinds, boards, models, datasets) — the AI boards under /ai. Public HTML
        // boards render here; Bench stays the benchmark authority that owns the numbers.
        benchUrl: trim(env.OV_BENCH_INTERNAL_URL || 'https://openvibe.compare'),
        aiUrl: trim(env.OV_AI_INTERNAL_URL || (nodeEnv === 'test' ? 'http://127.0.0.1:9' : 'https://api.openvibe.exchange')),   // tests never reach production (11-28)

        // Report's own database (ADR-035). DATABASE_URL serves (PgBouncer), DATABASE_DIRECT_URL migrates (owner
        // role); development without DATABASE_URL uses an embedded PGlite database under REPORT_PGLITE_DIR.
        db: { url: env.DATABASE_URL || '', directUrl: env.DATABASE_DIRECT_URL || '', pgliteDir: env.REPORT_PGLITE_DIR || '' },

        // OpenVibe.Billing's read API. Report holds no money and derives none: it quotes the amounts Billing
        // returns. The service token needs billing.stats.read (GET /api/v1/stats) and billing.balance.read
        // (GET /api/v1/transactions?subject=… for one channel's settled revenue and refunds).
        billing: {
            url: trim(env.OV_BILLING_INTERNAL_URL || 'http://127.0.0.1:4600'),
            token: env.REPORT_BILLING_TOKEN || '',
            timeoutMs: Math.max(300, int(env.REPORT_BILLING_TIMEOUT_MS, 5000)),
        },
        oauth: {
            tokenUrl: trim(env.OV_NETWORK_OAUTH_TOKEN_URL || `${networkPublicUrl}/oauth/token`),
            clientId: env.OV_OAUTH_CLIENT_ID || 'report',
            clientSecret: env.OV_OAUTH_CLIENT_SECRET || '',
        },

        // OpenVibe.Network's signing keys, for the operator routes that need a service token: a pinned PEM
        // (OV_NETWORK_PUBLIC_KEY) or the JWKS the SDK's client fetches.
        networkPublicKey: env.OV_NETWORK_PUBLIC_KEY ? unescapePem(env.OV_NETWORK_PUBLIC_KEY) : null,
        networkJwksUrl: `${trim(env.OV_NETWORK_JWKS_URL || env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000')}/api/.well-known/jwks`,
        issuer: trim(env.OV_NETWORK_ISSUER || networkPublicUrl),

        // The creator's own views as a CSV download (/views.csv, plan card 56): off until an operator sets
        // REPORT_VIEWS_CSV=1. Their own day-by-day counts only, private and never cached; no item or viewer ids.
        viewsCsv: env.REPORT_VIEWS_CSV === '1',
        // A share card on /views and on one item's /views/i (plan card 56): the creator's own totals rounded down, no
        // viewer names. Off until an operator sets REPORT_VIEWS_SHARE_CARD=1.
        viewsShareCard: env.REPORT_VIEWS_SHARE_CARD === '1',
        // Report views (/reports, plan card 106): a signed-in person's saved, named views of the site stats, shared
        // through openvibe-sdk/share and starting as Only me. Off until an operator sets REPORT_REPORT_VIEWS=1.
        reportViews: env.REPORT_REPORT_VIEWS === '1',

        // Landing pages (plan card 108): which page section each arrival opened, by the site that sent it, counted by
        // the traffic collector and shown only to staff at /traffic/sites/:host/arrivals. Off until an operator sets
        // REPORT_TRAFFIC_LANDINGS=1: off, nothing is counted and the page is a 404.
        trafficLandings: bool(env.REPORT_TRAFFIC_LANDINGS, false),

        // The monthly transparency report's inputs, checked for staff (/staff/transparency, plan new 112): off until
        // an operator sets REPORT_TRANSPARENCY_INPUTS=1. Private and never cached; it publishes nothing.
        transparencyInputs: env.REPORT_TRANSPARENCY_INPUTS === '1',

        // Drill mode: the jobs that would change numbers stay off while a drill runs.
        drill: env.REPORT_DRILL === '1' || env.REPORT_DRILL === 'true',

        // AI Exchange analytics (plan G-P9, behind REPORT_AI_EXCHANGE, off). When on, Report consumes Billing's
        // billing.credit.settled events into aggregates by day, model and provider access; off, a settlement
        // delivery is ignored before anything is written.
        aiExchange: {
            enabled: bool(env.REPORT_AI_EXCHANGE, false),
        },

        // Session report refresh (plan 106, off). When on, an owner may opt in on /you to let the tool that wrote a
        // report send a newer version of it: the report is updated in place, its audience is kept, and a dated
        // revision says what changed. Off: a repeat write answers the report that is there and changes nothing.
        sessionRevisions: bool(env.REPORT_SESSION_REVISIONS, false),

        // OpenVibe.Events → Report: live.stream.ended and the frame beacon. The secret signs a delivery (comma
        // separated for rotation, 32+ characters each); unset makes POST /internal/events answer 503.
        events: {
            secrets: String(env.REPORT_EVENTS_SECRET || '').split(',').map((x) => x.trim()).filter((x) => x.length >= 32),
            // Report → OpenVibe.Events: the Rundown topic pages' Search documents (server/search-index.js). Unset: they
            // wait in event_outbox.
            url: trim(env.REPORT_EVENTS_URL || env.EVENTS_URL || ''),
        },

        // The ingest and shadow jobs. REPORT_JOBS=0 turns both off (tests do this by never starting them).
        jobs: {
            enabled: bool(env.REPORT_JOBS, true),
            onBoot: bool(env.REPORT_JOBS_ON_BOOT, true),
            ingestIntervalMs: Math.max(30_000, int(env.REPORT_INGEST_INTERVAL_MS, 5 * 60_000)),
            ingestWindows: [7, 30, 90],
            shadowIntervalMs: Math.max(30_000, int(env.REPORT_SHADOW_INTERVAL_MS, 15 * 60_000)),
            shadowWindowDays: [7, 30, 90].includes(Number(env.REPORT_SHADOW_WINDOW_DAYS)) ? Number(env.REPORT_SHADOW_WINDOW_DAYS) : 7,
            // The AI meter (plan L40/L41): the daily roll-up of the usage records, and the pruning of the raw records,
            // a minute after a start and then every ten minutes (server/jobs/ai-usage.js).
            aiUsageIntervalMs: Math.max(60_000, int(env.REPORT_AI_USAGE_INTERVAL_MS, 10 * 60_000)),
            aiUsageRollupDays: Math.max(1, int(env.REPORT_AI_USAGE_ROLLUP_DAYS, 14)),
            aiUsageRetentionDays: Math.max(1, int(env.REPORT_AI_USAGE_RETENTION_DAYS, 90)),
            // The raw event log (report_events, every topic): copies older than this many days are pruned (at least 7).
            // Unset or 0 is off: nothing is pruned until an operator sets it (server/analytics/raw-events.js).
            eventsRetentionDays: Math.max(0, int(env.REPORT_EVENTS_RETENTION_DAYS, 0)),
            eventsPruneIntervalMs: Math.max(60_000, int(env.REPORT_EVENTS_PRUNE_INTERVAL_MS, 6 * 60 * 60_000)),
            // Traffic (plan AD.40): the host's nginx log of every request (snippets/ov-traffic.conf), read every minute.
            // No file (a laptop, a test) is no traffic, never an error.
            trafficLog: env.REPORT_TRAFFIC_LOG === '' ? null : (env.REPORT_TRAFFIC_LOG || '/var/log/nginx/ov-traffic.log'),
            trafficIntervalMs: Math.max(15_000, int(env.REPORT_TRAFFIC_INTERVAL_MS, 60_000)),
            trafficRetentionDays: Math.max(30, int(env.REPORT_TRAFFIC_RETENTION_DAYS, 400)),
        },

        // IndexNow (openvibe-shared/indexnow): when INDEXNOW_KEY is set (8–128 alphanumeric), Report serves its key
        // file and pings search engines when a public report is published. Unset leaves it completely off.
        indexnow: { key: String(env.INDEXNOW_KEY || '').trim() },

        // One caller may make this many API requests a minute (express-rate-limit, keyed by address).
        apiRateLimitPerMinute: Math.max(1, int(env.REPORT_API_RATE_LIMIT_PER_MIN, 120)),
        // A person's own narrow routes (GET /api/v1/me/ai/usage) have their own, tighter per-address limit.
        meRateLimitPerMinute: Math.max(1, int(env.REPORT_ME_RATE_LIMIT_PER_MIN, 60)),

        // How long a readiness probe may take before the source is reported as not answering.
        readyTimeoutMs: Math.max(200, int(env.REPORT_READY_TIMEOUT_MS, 2500)),
    };
}

module.exports = { load };
