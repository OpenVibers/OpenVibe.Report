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
            // Pages beside pages: the log's pages opened by people, and the pages a browser ran (12-01: the People column
            // counts every request, 206,634 on openvibe.network beside 108 pages run, so the pair sits under the site).
            assert.match(page.text, /openvibe\.help<\/a><small>40 pages opened by people · 31 ran in a browser<\/small>/);
            assert.match(page.text, /openvibe\.zone<\/a><small>3 pages opened by people<\/small>/, 'no beacon there: nothing said');
        });
    } finally {
        await t.close();
    }
    done();
})();
