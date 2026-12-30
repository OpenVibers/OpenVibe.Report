'use strict';
// Writes server/traffic/known-routes.json: our own services' API route templates by site, from their request metrics
// (http_requests_total by job and route), so the API pages name an endpoint the contracts do not describe yet.
//   node scripts/known-routes.js <routes.json> <stats.json>
// routes.json: Prometheus' answer to  count by (job, route) (max_over_time(http_requests_total{route=~"/(api|mcp|internal).*"}[14d]))
// stats.json:  OpenVibe.Network's /api/v1/stats (its sites say each service's host).
// A template with a private word (admin, me, tokens …) stays out: agent-routes.js counts those for staff only.
const fs = require('node:fs');
const path = require('node:path');
const { openapi } = require('openvibe-contracts');

const PRIVATE = /^(?:admin|staff|me|users?|auth|tokens?|settings|keys|internal|private|unlisted|accounts?|sessions?|messages?|members?|oauth|oidc|sso|fedcm|webhooks?|credentials?|key-usage)$/i;
// A word with a digit in it may be somebody's id that a metric kept (a world's, say): only versions and i18n are words.
const ID_LIKE = (word) => /\d/.test(word) && !/^(?:v\d{1,2}|i18n)$/.test(word);
const SEGMENT = /^(?::[A-Za-z_][A-Za-z0-9_]*|[A-Za-z][A-Za-z0-9._~-]{0,39})$/;

function build(series, sites) {
    const hosts = new Map(openapi.index().map((x) => [x.service, new URL(x.origin).hostname]));
    sites.filter((s) => !hosts.has(s.id)).forEach((s) => hosts.set(s.id, s.host));
    const out = {};
    series.forEach(({ metric }) => {
        const host = hosts.get(metric.job);
        const parts = String(metric.route || '').replace(/^\/|\/$/g, '').split('/');
        if (!host || !parts.every((p) => SEGMENT.test(p)) || parts.some((p) => PRIVATE.test(p) || (!p.startsWith(':') && ID_LIKE(p)) || /\.md$/.test(p))) return;
        (out[host] = out[host] || new Set()).add('/' + parts.map((p) => (p.startsWith(':') ? ':id' : p)).join('/'));
    });
    return Object.fromEntries(Object.keys(out).sort().map((h) => [h, [...out[h]].sort()]));
}

if (require.main === module) {
    const [routes, stats] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    const known = build(routes.data.result, stats.sites);
    fs.writeFileSync(path.join(__dirname, '..', 'server', 'traffic', 'known-routes.json'), JSON.stringify(known, null, 2) + '\n');
    console.log(Object.keys(known).length + ' sites, ' + Object.values(known).flat().length + ' routes');
}
module.exports = { build };
