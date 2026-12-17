'use strict';
// Task AR: OpenVibe.Live daily streams and viewers dataset (CC BY 4.0 JSON/CSV, Dataset JSON-LD).
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const NOW = Date.parse('2026-12-17T12:00:00Z');
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1])).flatMap((b) => b['@graph'] || [b]);

async function insertStream(db, id, started, ended, duration, peak, avg, messages, watch) {
    await db.prepare(`INSERT INTO report_streams (stream_id, creator_subject, channel, title, category, started_at, ended_at, duration_seconds, peak_viewers, avg_viewers, unique_chatters, messages, watch_minutes, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)`).run(
        id, null, 'tester', `Stream ${id}`, 'tech', started, ended, duration, peak, avg, null, messages, watch, '{}',
    );
}

(async () => {
    const t = await boot({ db: true, now: () => NOW });
    try {
        const db = t.ctx.store.db;
        await insertStream(db, 1, '2026-12-17T09:00:00.000Z', '2026-12-17T10:00:00.000Z', 3600, 20, 10, 100, 3600);
        await insertStream(db, 2, '2026-12-17T10:00:00.000Z', '2026-12-17T10:30:00.000Z', 1800, 30, 5, 50, 600);
        await insertStream(db, 3, '2026-12-16T09:00:00.000Z', '2026-12-16T11:00:00.000Z', 7200, 12, 7, 40, 1000);
        await insertStream(db, 4, '2026-12-01T09:00:00.000Z', '2026-12-01T10:00:00.000Z', 3600, 99, 99, 999, 9999);

        await check('live daily JSON aggregates observed days, weighted viewers and the window', async () => {
            const r = await t.get('/datasets/live-daily.json?days=7');
            assert.strictEqual(r.status, 200, r.text);
            assert.match(r.headers.get('content-type') || '', /^application\/json/);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
            assert.match(r.headers.get('content-disposition') || '', /attachment; filename="openvibe-live-daily-7d\.json"/);
            const ds = JSON.parse(r.text);
            assert.strictEqual(ds.id, 'openvibe-live-daily');
            assert.strictEqual(ds.license, 'https://creativecommons.org/licenses/by/4.0/');
            assert.strictEqual(ds.window_days, 7);
            assert.deepStrictEqual(ds.columns, ['date', 'streams', 'stream_hours', 'peak_viewers', 'avg_viewers', 'chat_messages', 'watch_minutes']);
            assert.deepStrictEqual(ds.rows, [
                { date: '2026-12-16', streams: 1, stream_hours: 2, peak_viewers: 12, avg_viewers: 7, chat_messages: 40, watch_minutes: 1000 },
                { date: '2026-12-17', streams: 2, stream_hours: 1.5, peak_viewers: 30, avg_viewers: 8.3, chat_messages: 150, watch_minutes: 4200 },
            ], 'older stream excluded; weighted average and aggregates correct');
            assert.ok(ds.updated, 'dated from the newest ended stream');
        });

        await check('live daily CSV matches the JSON rows; page lists both datasets and JSON-LD', async () => {
            const c = await t.get('/datasets/live-daily.csv?days=7');
            assert.strictEqual(c.status, 200);
            assert.match(c.headers.get('content-type') || '', /^text\/csv/);
            assert.strictEqual(c.text, 'date,streams,stream_hours,peak_viewers,avg_viewers,chat_messages,watch_minutes\r\n2026-12-16,1,2,12,7,40,1000\r\n2026-12-17,2,1.5,30,8.3,150,4200\r\n');
            const page = await t.get('/datasets?days=7');
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('OpenVibe.Live streams and viewers (7 days)'));
            assert.ok(page.text.includes('/datasets/live-daily.json?days=7') && page.text.includes('/datasets/live-daily.csv?days=7'));
            assert.ok(page.text.includes('2026-12-17') && page.text.includes('8.3'));
            const ds = jsonLd(page.text).filter((x) => x['@type'] === 'Dataset');
            assert.strictEqual(ds.length, 2, 'two Dataset JSON-LD blocks');
            const live = ds.find((x) => x.name === 'OpenVibe.Live daily streams and viewers');
            assert.ok(live, 'live Dataset JSON-LD');
            assert.strictEqual(live.license, 'https://creativecommons.org/licenses/by/4.0/');
            assert.ok(live.distribution.some((d) => d.encodingFormat === 'application/json' && d.contentUrl === 'https://openvibe.report/datasets/live-daily.json?days=7'));
            assert.ok(live.distribution.some((d) => d.encodingFormat === 'text/csv' && d.contentUrl === 'https://openvibe.report/datasets/live-daily.csv?days=7'));
            assert.ok(live.keywords.includes('OpenVibe.Live'));
        });
    } finally { await t.close(); }

    const bare = await boot();
    try {
        await check('without a database the live dataset is not offered and the network dataset stays', async () => {
            assert.strictEqual((await bare.get('/datasets/live-daily.json')).status, 404);
            assert.strictEqual((await bare.get('/datasets/live-daily.csv')).status, 404);
            const page = await bare.get('/datasets');
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('OpenVibe.Live streams and viewers'));
            assert.strictEqual(jsonLd(page.text).filter((x) => x['@type'] === 'Dataset').length, 1);
        });
    } finally { await bare.close(); }

    const empty = await boot({ db: true, now: () => NOW });
    try {
        await check('an empty database gives valid empty live downloads and an empty-state table', async () => {
            const j = await empty.get('/datasets/live-daily.json?days=30');
            assert.strictEqual(j.status, 200);
            assert.deepStrictEqual(JSON.parse(j.text).rows, []);
            const c = await empty.get('/datasets/live-daily.csv?days=30');
            assert.strictEqual(c.status, 200);
            assert.strictEqual(c.text, 'date,streams,stream_hours,peak_viewers,avg_viewers,chat_messages,watch_minutes\r\n');
            const page = await empty.get('/datasets?days=30');
            assert.ok(page.text.includes('No stream analytics have been recorded for this window yet.'));
        });
    } finally { await empty.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
