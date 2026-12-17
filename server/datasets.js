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

function datasetJsonLd(dataset) {
    const base = String(dataset.page || '').replace(/\/datasets(?:\?.*)?$/, '');
    const q = `?days=${dataset.window_days || 30}`;
    const node = seo.jsonLd.dataset({
        name: dataset.name,
        url: dataset.page,
        description: dataset.description,
        license: dataset.license,
        creator: { '@type': 'Organization', name: 'OpenVibe', url: 'https://openvibe.network' },
        keywords: ['OpenVibe', 'page views', 'new accounts', 'open data', 'CC BY 4.0'],
        distribution: [
            { '@type': 'DataDownload', name: 'OpenVibe network daily numbers (JSON)', encodingFormat: 'application/json', contentUrl: `${base}/datasets/network-daily.json${q}` },
            { '@type': 'DataDownload', name: 'OpenVibe network daily numbers (CSV)', encodingFormat: 'text/csv', contentUrl: `${base}/datasets/network-daily.csv${q}` },
        ],
    });
    return {
        ...node,
        isAccessibleForFree: true,
        ...(dataset.updated ? { dateModified: dataset.updated } : {}),
        ...(dataset.license ? { license: dataset.license } : {}),
    };
}

module.exports = { LICENSE, LICENSE_NAME, ID, NAME, DESCRIPTION, networkDaily, csvCell, toCsv, datasetJsonLd };
