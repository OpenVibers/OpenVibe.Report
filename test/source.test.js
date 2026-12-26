'use strict';

/**
 * REPORT_SOURCE switches the answer: `network` (default) keeps today's Network numbers; `report` answers the same
 * route and the same page from Report's tables. A report source with no data is a 404, not a made-up zero.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { stats, expected, NOW, DAYS } = require('./fixtures/analytics');

(async () => {
    const network = await boot({ now: () => NOW });
    try {
        await check('the default source is network: GET /api/v1/stats and /stats stay on Network', async () => {
            assert.strictEqual(network.config.source, 'network');
            const api = await network.get('/api/v1/stats?days=7');
            assert.strictEqual(api.status, 200);
            assert.strictEqual(api.json().totals.pageviews, 77408);
            const page = await network.get('/stats?days=7');
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('77,408'));
        });
    } finally { await network.close(); }

    const report = await boot({ db: true, now: () => NOW, env: { REPORT_SOURCE: 'report' } });
    try {
        await report.ctx.analytics.ingestStats(stats);
        await check('REPORT_SOURCE=report answers the stats API from Report', async () => {
            assert.strictEqual(report.config.source, 'report');
            const r = await report.get('/api/v1/stats?days=7');
            assert.strictEqual(r.status, 200);
            // The window before and its change are withheld on the open answer (plan 109): their days are the
            // daily of a longer or an earlier answer. Report's own read (metrics.test.js) still holds them.
            assert.deepStrictEqual(r.json().totals, { ...expected.totals, pageviews_prev: null, change_pct: null });
            assert.strictEqual(r.json().totals.pageviews, 300);
            assert.notStrictEqual(r.json().totals.pageviews, 77408);
        });
        await check('REPORT_SOURCE=report answers the /stats page from Report', async () => {
            const r = await report.get('/stats?days=7');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('300'), 'the report page views are on the page');
            assert.ok(!r.text.includes('77,408'), 'the Network stub must not be read when the source is report');
        });
    } finally { await report.close(); }

    const gap = await boot({ db: true, now: () => NOW, env: { REPORT_SOURCE: 'report' } });
    try {
        // Report's source has a recorded zero day, an observed day and missing days in between. Exports keep the
        // zero and the observed value and leave the missing days out instead of filling them with zeros.
        const sparse = JSON.parse(JSON.stringify(stats));
        sparse.pageviews_daily = [];
        sparse.accounts = { ...sparse.accounts, daily: [{ day: DAYS[1], n: 0 }, { day: DAYS[4], n: 2 }] };
        sparse.sites[0].daily = [{ day: DAYS[1], n: 0 }, { day: DAYS[3], n: 25 }];
        await gap.ctx.analytics.ingestStats(sparse);
        await check('REPORT_SOURCE=report exports observed days only, keeping a recorded zero', async () => {
            const r = await gap.get('/api/v1/stats?days=7');
            assert.strictEqual(r.status, 200);
            const body = r.json();
            assert.deepStrictEqual(body.pageviews_daily, [
                { day: DAYS[1], n: 0 },
                { day: DAYS[3], n: 25 },
            ], 'missing days are absent, the recorded zero and observed value stay');
            assert.deepStrictEqual(body.accounts.daily, [
                { day: DAYS[1], n: 0 },
                { day: DAYS[4], n: 2 },
            ], 'account days follow the same observed-only rule');
            const j = await gap.get('/datasets/network-daily.json?days=7');
            assert.strictEqual(j.status, 200);
            assert.deepStrictEqual(JSON.parse(j.text).rows, [
                { date: DAYS[1], page_views: 0, new_accounts: 0 },
                { date: DAYS[3], page_views: 25, new_accounts: null },
                { date: DAYS[4], page_views: null, new_accounts: 2 },
            ], 'the JSON download has no filled missing days and keeps the real zero');
            const c = await gap.get('/datasets/network-daily.csv?days=7');
            assert.strictEqual(c.text, [
                'date,page_views,new_accounts',
                `${DAYS[1]},0,0`,
                `${DAYS[3]},25,`,
                `${DAYS[4]},,2`,
                '',
            ].join('\r\n'), 'the CSV matches the JSON rows');
        });
    } finally { await gap.close(); }

    const empty = await boot({ db: true, now: () => NOW, env: { REPORT_SOURCE: 'report' } });
    try {
        await check('a report source with no rows is 404, not zeroes', async () => {
            const r = await empty.get('/api/v1/stats?days=7');
            assert.strictEqual(r.status, 404);
            assert.match(r.headers.get('content-type') || '', /^application\/problem\+json/);
        });
    } finally { await empty.close(); }

    done();
})().catch((e) => { console.error(e); process.exit(1); });
