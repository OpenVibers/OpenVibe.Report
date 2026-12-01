'use strict';
/**
 * One people number (plan AD.40 step 4): beside the server log's "People" (anything that asks like a browser), each
 * site on /traffic shows "Opened in a browser", the pages Network's page beacon saw a browser run there
 * (report_metric_days pageviews by site, matched to the host through report_dimensions). A site the beacon never saw
 * shows a dash, not a zero.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot({ db: true });
    try {
        await check('the site row carries both counts; the API answers the same; a site without the beacon shows a dash', async () => {
            const db = t.ctx.store.db;
            const today = new Date().toISOString().slice(0, 10);
            const row = (host, who, requests) => db.prepare(`INSERT INTO report_traffic_days (day, host, who, agent, verified, kind, path, requests, ok, redirects, missing, refused, errors, bytes, ms)
                VALUES (?::date, ?, ?, ?, '', 'page', '/', ?, ?, 0, 0, 0, 0, 0, 0)`).run(today, host, who, who === 'person' ? '' : 'GPTBot', requests, requests);
            await row('openvibe.help', 'person', 40);
            await row('openvibe.help', 'ai_crawler', 25);
            await row('openvibe.zone', 'person', 3);
            await db.prepare(`INSERT INTO report_dimensions (kind, id, doc, updated_at) VALUES ('site', 'help', ?::jsonb, now())`)
                .run(JSON.stringify({ id: 'help', host: 'openvibe.help', name: 'OpenVibe.Help' }));
            await db.prepare(`INSERT INTO report_metric_days (metric, scope, scope_id, day, value, unit, source, updated_at) VALUES ('pageviews', 'site', 'help', ?::date, 31, 'count', 'beacon', now())`).run(today);
            const api = (await t.get('/api/v1/traffic?days=7')).json();
            const help = api.sites.find((s) => s.host === 'openvibe.help');
            const zone = api.sites.find((s) => s.host === 'openvibe.zone');
            assert.deepStrictEqual([help.people, help.browser_pages], [40, 31], 'the log says 40 people, the browser ran 31 pages');
            assert.strictEqual(zone.browser_pages, null, 'no beacon there: null, not 0');
            const page = await t.get('/traffic');
            assert.match(page.text, /<span role="columnheader">Opened in a browser<\/span>/);
            assert.match(page.text, /openvibe\.help<\/a>[\s\S]*?data-l="People">40<\/span><span role="cell" data-l="Opened in a browser">31<\/span>/);
            assert.match(page.text, /openvibe\.zone<\/a>[\s\S]*?data-l="Opened in a browser"><span class="tf-muted">—<\/span>/);
            assert.match(page.text, /class="rp-table is-6" role="table" aria-label="Sites"/, 'six columns get their own grid');
        });
    } finally {
        await t.close();
    }
    done();
})();
