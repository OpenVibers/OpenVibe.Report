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
        const v = amount(value);
        if (!d || v == null) return;   // observed values only: a missing number is not a zero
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
const LIVE_NAME = 'OpenVibe.Live daily streams and viewers';
const LIVE_DESCRIPTION = 'Streams, stream hours, peak and average viewers, chat messages and watch minutes per day from ended streams on OpenVibe.Live. Counts only, never about a person; recordings and clips are not broken down by day by the stream source.';

/**
 * OpenVibe.Live's ended-stream analytics as daily rows (Report's report_streams table, from live.stream.ended events).
 * Observed days only: a missing source number stays null; clip/recording daily totals are not in that source.
 */
async function liveDaily(store, { days = 30, base = 'https://openvibe.report', now = () => Date.now() } = {}) {
    if (!store || !store.db) return null;
    const windowDays = normaliseDays(days);
    const root = String(base || 'https://openvibe.report').replace(/\/+$/, '');
    const nowMs = Number(now()) || Date.now();
    const today = new Date(nowMs);
    const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
    const start = end - windowDays * 86_400_000;
    const rows = await store.db.many(`SELECT started_at, ended_at, duration_seconds, peak_viewers, avg_viewers, messages, watch_minutes
        FROM report_streams WHERE started_at >= $1 AND started_at < $2 ORDER BY started_at`, [new Date(start).toISOString(), new Date(end).toISOString()]);
    const byDay = new Map();
    let latest = null;
    for (const r of rows || []) {
        const started = new Date(r && r.started_at);
        if (!Number.isFinite(started.getTime())) continue;
        const date = started.toISOString().slice(0, 10);
        const row = byDay.get(date) || { date, streams: 0, seconds: 0, peak: null, hasPeak: false, avgW: 0, avgS: 0, chat: null, hasChat: false, watch: null, hasWatch: false };
        row.streams += 1;
        const dur = amount(r.duration_seconds);
        row.seconds += dur == null ? 0 : dur;
        const peak = amount(r.peak_viewers);
        if (peak != null) { row.hasPeak = true; row.peak = row.peak == null ? peak : Math.max(row.peak, peak); }
        const avg = amount(r.avg_viewers);
        if (avg != null && dur != null && dur > 0) { row.avgW += avg * dur; row.avgS += dur; }
        const msgs = amount(r.messages);
        if (msgs != null) { row.hasChat = true; row.chat = (row.chat || 0) + msgs; }
        const watch = amount(r.watch_minutes);
        if (watch != null) { row.hasWatch = true; row.watch = (row.watch || 0) + watch; }
        const ended = new Date(r && r.ended_at);
        if (Number.isFinite(ended.getTime()) && (!latest || ended.getTime() > latest.getTime())) latest = ended;
        byDay.set(date, row);
    }
    const out = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({
        date: r.date,
        streams: r.streams,
        stream_hours: Math.round((r.seconds / 3600) * 10) / 10,
        peak_viewers: r.hasPeak ? r.peak : null,
        avg_viewers: r.avgS > 0 ? Math.round((r.avgW / r.avgS) * 10) / 10 : null,
        chat_messages: r.hasChat ? r.chat : null,
        watch_minutes: r.hasWatch ? r.watch : null,
    }));
    const updated = latest ? latest.toISOString() : null;
    return {
        id: LIVE_ID,
        name: LIVE_NAME,
        description: LIVE_DESCRIPTION,
        license: LICENSE,
        license_name: LICENSE_NAME,
        source: `${root}/api/v1/stats?days=${windowDays}`,
        page: `${root}/datasets?days=${windowDays}`,
        updated,
        generated_at: updated,
        window_days: windowDays,
        columns: ['date', 'streams', 'stream_hours', 'peak_viewers', 'avg_viewers', 'chat_messages', 'watch_minutes'],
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
            ? ['OpenVibe', 'OpenVibe.Live', 'streams', 'viewers', 'chat', 'open data', 'CC BY 4.0']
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

module.exports = { LICENSE, LICENSE_NAME, ID, NAME, DESCRIPTION, LIVE_ID, LIVE_NAME, LIVE_DESCRIPTION, networkDaily, liveDaily, csvCell, toCsv, datasetJsonLd };
