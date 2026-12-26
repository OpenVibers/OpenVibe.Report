'use strict';

/**
 * Open data on OpenVibe.Report: the daily numbers OpenVibe.Network already publishes (page views across every site
 * and new accounts a day) reshaped into one downloadable dataset under CC BY 4.0. No new tracking or storage: the
 * rows come from the same `/api/v1/stats` answer the Numbers page and API use.
 *
 *   networkDaily(stats, { days, base }) → { id, name, description, license, license_name, source, page, updated,
 *                                           window_days, columns, rows }
 *   toCsv(dataset) → RFC 4180 text
 *   datasetJsonLd(dataset) → schema.org Dataset JSON-LD with dated distributions
 */
const { normaliseDays } = require('./data/source');
const { publishCount } = require('./analytics/small-counts');
const seo = require('openvibe-shared/seo');

const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
const LICENSE_NAME = 'CC BY 4.0';
const ID = 'openvibe-network-daily';
const NAME = 'OpenVibe network daily numbers';
const DESCRIPTION = 'Page views across every OpenVibe site and new accounts per day, as OpenVibe.Network publishes them. Counts only, never about a person.';

const cleanDay = (v) => {
    const m = String(v == null ? '' : v).match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
};
const amount = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function networkDaily(stats, { days = 30, base = 'https://openvibe.report' } = {}) {
    const windowDays = normaliseDays(days);
    const root = String(base || 'https://openvibe.report').replace(/\/+$/, '');
    const byDay = new Map();
    const add = (day, key, value) => {
        const d = cleanDay(day);
        const v = key === 'page_views' ? publishCount(value) : amount(value);
        if (!d || v == null) return;   // observed values only; missing, hidden or a small page-view is not a zero
        const row = byDay.get(d) || { date: d, page_views: null, new_accounts: null };
        row[key] = v;
        byDay.set(d, row);
    };
    const pv = stats && Array.isArray(stats.pageviews_daily) ? stats.pageviews_daily : [];
    const accounts = stats && stats.accounts && Array.isArray(stats.accounts.daily) ? stats.accounts.daily : [];
    for (const p of pv) if (p && typeof p === 'object') add(p.day, 'page_views', p.n);
    for (const a of accounts) if (a && typeof a === 'object') add(a.day, 'new_accounts', a.n);
    const rows = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
    const updated = stats && stats.generated_at ? stats.generated_at : null;
    return {
        id: ID,
        name: NAME,
        description: DESCRIPTION,
        license: LICENSE,
        license_name: LICENSE_NAME,
        source: `${root}/api/v1/stats?days=${windowDays}`,
        page: `${root}/datasets?days=${windowDays}`,
        updated,
        generated_at: updated,
        window_days: windowDays,
        columns: ['date', 'page_views', 'new_accounts'],
        rows,
    };
}

/** One CSV cell: RFC 4180 quoting, and a leading = + - @ made inert for spreadsheets. */
function csvCell(v) {
    if (v == null) return '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(dataset) {
    const columns = Array.isArray(dataset && dataset.columns) ? dataset.columns : ['date', 'page_views', 'new_accounts'];
    const rows = Array.isArray(dataset && dataset.rows) ? dataset.rows : [];
    return [columns.join(','), ...rows.map((row) => columns.map((c) => csvCell(row && row[c])).join(','))].join('\r\n') + '\r\n';
}

const LIVE_ID = 'openvibe-live-daily';
const LIVE_NAME = 'OpenVibe.Live daily public streams and creators';
const LIVE_DESCRIPTION = 'Ended public OpenVibe.Live streams per day from the approved public projection: stream count, distinct public creators, stream hours (from stream duration) and peak viewers. Only public-eligible streams and public-approved fields are included; creator-only analytics are left out. Events require producer-verified dataset eligibility from Live. Days with fewer than 5 distinct public creators are withheld so no one creator\'s exact metrics can be inferred. Missing duration or peak stays unknown, and partial totals are labelled. Counts only, never about a person. CC BY 4.0 covers these dataset outputs only, not the underlying Live data.';
const LIVE_MIN_CREATORS = 5;
const LIVE_PUBLIC_FIELDS = ['streams', 'creators', 'stream_hours', 'peak_viewers'];

/**
 * OpenVibe.Live daily open dataset from the approved public source `report_public_live_streams` (the public, non-full
 * projection of network.creator-analytics-result@1: streams, stream_seconds and peak_viewers). The internal creator
 * table and its full-only fields (avg viewers, chatters, messages, watch minutes) are never read here.
 *
 * Sparse days: a day with fewer than LIVE_MIN_CREATORS distinct public-eligible creators is omitted completely (no
 * row, count or metric), so one creator's streams can never expose their exact metrics. Missing duration or peak is
 * NULL / unknown, not zero; the *_complete flags label partial totals (false when any included stream lacks a value).
 */
async function liveDaily(store, { days = 30, base = 'https://openvibe.report', now = () => Date.now() } = {}) {
    if (!store || !store.db) return null;
    const windowDays = normaliseDays(days);
    const root = String(base || 'https://openvibe.report').replace(/\/+$/, '');
    const nowMs = Number(now()) || Date.now();
    const today = new Date(nowMs);
    const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
    const start = end - windowDays * 86_400_000;
    const rows = await store.db.many(`SELECT creator_key, started_at, ended_at, duration_seconds, peak_viewers
        FROM report_public_live_streams WHERE started_at >= $1 AND started_at < $2 ORDER BY started_at`, [new Date(start).toISOString(), new Date(end).toISOString()]);
    const byDay = new Map();
    for (const r of rows || []) {
        const started = new Date(r && r.started_at);
        if (!Number.isFinite(started.getTime())) continue;
        const date = started.toISOString().slice(0, 10);
        const row = byDay.get(date) || { date, streams: 0, creators: new Set(), seconds: 0, knownDuration: 0, unknownDuration: 0, missingPeak: 0, peak: null, hasPeak: false, latestEnded: null };
        row.streams += 1;
        if (r.creator_key) row.creators.add(String(r.creator_key));
        const dur = amount(r.duration_seconds);
        if (dur == null || dur < 0) row.unknownDuration += 1;
        else { row.seconds += dur; row.knownDuration += 1; }
        const peak = amount(r.peak_viewers);
        if (peak != null && peak >= 0) { row.hasPeak = true; row.peak = row.peak == null ? peak : Math.max(row.peak, peak); }
        else row.missingPeak += 1;
        const ended = new Date(r && r.ended_at);
        if (Number.isFinite(ended.getTime()) && (!row.latestEnded || ended.getTime() > row.latestEnded.getTime())) row.latestEnded = ended;
        byDay.set(date, row);
    }
    const out = [];
    let latest = null;
    for (const r of [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date))) {
        if (r.creators.size < LIVE_MIN_CREATORS) continue;   // sparse-day suppression: disclose nothing about this day
        out.push({
            date: r.date,
            streams: r.streams,
            creators: r.creators.size,
            stream_hours: r.knownDuration > 0 ? Math.round((r.seconds / 3600) * 10) / 10 : null,
            stream_hours_complete: r.unknownDuration === 0,
            peak_viewers: r.hasPeak ? r.peak : null,
            peak_viewers_complete: r.missingPeak === 0,
        });
        if (r.latestEnded && (!latest || r.latestEnded.getTime() > latest.getTime())) latest = r.latestEnded;
    }
    const updated = latest ? latest.toISOString() : null;
    return {
        id: LIVE_ID,
        name: LIVE_NAME,
        description: LIVE_DESCRIPTION,
        license: LICENSE,
        license_name: LICENSE_NAME,
        license_scope: 'Dataset outputs only (CC BY 4.0); the underlying OpenVibe.Live data is not relicensed.',
        source: 'live.stream.ended public projection (network.creator-analytics-result@1 public fields)',
        source_fields: LIVE_PUBLIC_FIELDS,
        eligibility: 'Producer-verified: payload.dataset_eligible === true and is_nsfw === false from Live; public envelope; no private, unlisted, test or banned flags; creator key is the hash of the verified stable channel.subject (usr_…), never a mutable username.',
        min_creators_per_day: LIVE_MIN_CREATORS,
        sparse_days: `Days with fewer than ${LIVE_MIN_CREATORS} distinct public-eligible creators are omitted completely: no row, count or metric is disclosed.`,
        partial_totals: 'stream_hours sums known durations only and peak_viewers is the highest known peak; the *_complete flags are false when any included public stream has an unknown duration or peak. Missing is never treated as zero.',
        page: `${root}/datasets?days=${windowDays}`,
        updated,
        generated_at: updated,
        window_days: windowDays,
        columns: ['date', 'streams', 'creators', 'stream_hours', 'stream_hours_complete', 'peak_viewers', 'peak_viewers_complete'],
        rows: out,
    };
}

function datasetJsonLd(dataset) {
    const base = String(dataset.page || '').replace(/\/datasets(?:\?.*)?$/, '');
    const q = `?days=${dataset.window_days || 30}`;
    const live = dataset.id === LIVE_ID;
    const node = seo.jsonLd.dataset({
        name: dataset.name,
        url: dataset.page,
        description: dataset.description,
        license: dataset.license,
        creator: { '@type': 'Organization', name: 'OpenVibe', url: 'https://openvibe.network' },
        keywords: live
            ? ['OpenVibe', 'OpenVibe.Live', 'streams', 'creators', 'stream hours', 'peak viewers', 'open data', 'CC BY 4.0']
            : ['OpenVibe', 'page views', 'new accounts', 'open data', 'CC BY 4.0'],
        distribution: [
            { '@type': 'DataDownload', name: `${dataset.name} (JSON)`, encodingFormat: 'application/json', contentUrl: `${base}/datasets/${live ? 'live-daily' : 'network-daily'}.json${q}` },
            { '@type': 'DataDownload', name: `${dataset.name} (CSV)`, encodingFormat: 'text/csv', contentUrl: `${base}/datasets/${live ? 'live-daily' : 'network-daily'}.csv${q}` },
        ],
    });
    return {
        ...node,
        isAccessibleForFree: true,
        ...(dataset.updated ? { dateModified: dataset.updated } : {}),
        ...(dataset.license ? { license: dataset.license } : {}),
    };
}

module.exports = { LICENSE, LICENSE_NAME, ID, NAME, DESCRIPTION, LIVE_ID, LIVE_NAME, LIVE_DESCRIPTION, LIVE_MIN_CREATORS, LIVE_PUBLIC_FIELDS, networkDaily, liveDaily, csvCell, toCsv, datasetJsonLd };
