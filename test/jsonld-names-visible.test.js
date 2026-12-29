'use strict';
// The browser check (12-29, Host's jsonld rule): every JSON-LD headline or name must be in the page's text without
// JavaScript. /stats (the period overview) had dropped the sentence naming "Every number on OpenVibe", /state said
// "Weekly state · week ending …" and "State of OpenVibe" apart but never its Article headline whole, and /datasets
// named its two Datasets only in JSON-LD and an aria-label. Judged with the harness's own pure helpers.
const assert = require('node:assert/strict');
const h = require('openvibe-shared/browser-harness');
const { periodOf, networkOf } = require('../server/analytics/overview');
const datasets = require('../server/datasets');
const views = require('../server/views');

// What a crawler reads: the body's text, closed <details> included (the harness counts a fold's contents).
function noJsText(html) {
    const body = (html.match(/<body[\s\S]*<\/body>/) || [html])[0]
        .replace(/<(script|style|template)\b[\s\S]*?<\/\1>/g, ' ')
        .replace(/<[^>]+>/g, ' ');
    return body.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}
function check(label, html) {
    const blocks = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const { parseErrors, entities } = h.jsonLdEntities(blocks);
    assert.deepEqual(parseErrors, [], `${label}: JSON-LD parses`);
    const nojs = { text: noJsText(html), title: (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '' };
    const missing = entities.filter((e) => h.visibleIn(e, nojs, '') !== 'html').map((e) => `${e.type}: ${e.value}`);
    assert.deepEqual(missing, [], `${label}: every JSON-LD name is in the page's text`);
    return entities;
}

const now = Date.parse('2026-12-29T09:00:00Z');
const day = (i) => new Date(now - i * 86400000).toISOString().slice(0, 10);
const series = (base) => Array.from({ length: 30 }, (_, i) => ({ day: day(29 - i), n: base + ((i * 17) % 31) }));
const raw = { generated_at: new Date(now).toISOString(), window_days: 30, note: 'Counted by each site.', totals: { pageviews: 6240, pageviews_prev: 5830 },
    accounts: { new: 145, prev: 122, daily: series(4) }, pageviews_daily: series(100),
    sites: [{ id: 'live', name: 'OpenVibe.Live', host: 'openvibe.live', pageviews: 3200, unique_visitors: 1400, daily: series(100), visitors_daily: series(50) }] };

// /stats as the route draws it today: the period overview.
const range = periodOf({}, now);
const statsHtml = views.stats({ stats: raw, days: range.days, chartNow: now, overview: { range, network: networkOf(raw, range), traffic: null, trafficPrevious: null, trends: raw.sites } });
assert.ok(check('/stats', statsHtml).some((e) => e.type === 'Dataset' && e.value === 'Every number on OpenVibe'));

// /state: its Article headline carries the week.
const stateHtml = views.state({ stats: { ...raw, window_days: 7 }, rundown: null });
assert.ok(check('/state', stateHtml).some((e) => e.value === 'State of OpenVibe, week ending Dec 29, 2026'));

// /datasets with both datasets.
const network = { name: datasets.NAME, description: datasets.DESCRIPTION, license: datasets.LICENSE, license_name: datasets.LICENSE_NAME, page: 'https://openvibe.report/datasets?days=30', window_days: 30, rows: [{ date: day(1), page_views: 120, new_accounts: 4 }] };
const live = { id: datasets.LIVE_ID, name: datasets.LIVE_NAME, description: datasets.LIVE_DESCRIPTION, license: datasets.LICENSE, license_name: datasets.LICENSE_NAME, page: 'https://openvibe.report/datasets?days=30', window_days: 30, min_creators_per_day: 5, rows: [] };
const names = check('/datasets', views.datasets({ dataset: network, live, days: 30 })).map((e) => e.value);
assert.ok(names.includes(datasets.NAME) && names.includes(datasets.LIVE_NAME));

console.log('jsonld-names-visible: /stats, /state and /datasets say the names their JSON-LD gives');
