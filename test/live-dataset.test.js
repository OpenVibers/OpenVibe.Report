'use strict';
// Task AR / Report #442: OpenVibe.Live daily open dataset from the approved public projection.
// Public-eligible streams and public fields only; sparse days disclose nothing; missing duration stays unknown;
// real zeroes stay zero; CC BY 4.0 is scoped to the dataset outputs.
const assert = require('assert');
const { recordEvent } = require('../server/analytics/ingest');
const { boot, check, done } = require('./helpers/boot');
const { LIVE_MIN_STREAMS } = require('../server/datasets');

const NOW = Date.parse('2026-12-17T12:00:00Z');
const SUBJECT = 'usr_01J0000000000000000000000A';
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1])).flatMap((b) => b['@graph'] || [b]);

function streamEvent(id, date, duration, peak, { envelope = {}, payload = {}, stats = {} } = {}) {
    const startMs = Date.parse(`${date}T09:00:00.000Z`) + (id % 100) * 1000;
    const endedAt = new Date(startMs + 3600_000).toISOString();
    const startedAt = new Date(startMs).toISOString();
    return {
        event_id: `evt_TESTLIVE${id}`, event_type: 'live.stream.ended', source: 'live', visibility: 'public',
        occurred_at: endedAt,
        ...envelope,
        payload: {
            stream_id: id,
            channel: { username: 'tester', display_name: 'tester', url: 'https://openvibe.live/@tester', subject: { type: 'user', id: SUBJECT } },
            title: `Stream ${id}`, category: 'tech', protocol: 'webrtc', is_nsfw: false,
            started_at: startedAt, ended_at: endedAt, duration_seconds: duration,
            stats: { peak_viewers: peak, avg_viewers: 88, unique_chatters: 77, messages: 888, watch_minutes: 999 },
            ...payload,
        },
    };
}

(async () => {
    const t = await boot({ db: true, now: () => NOW });
    try {
        const db = t.ctx.store.db;
        const record = (ev) => recordEvent(t.ctx.store, ev);

        // 2026-12-17: five public streams with a recorded zero duration and zero peak mixed in.
        for (const [i, [dur, peak]] of [[3600, 20], [1800, 30], [600, 12], [600, 15], [0, 0]].entries()) {
            await record(streamEvent(1 + i, '2026-12-17', dur, peak));
        }
        // 2026-12-16: five public streams, one with a missing (unknown) duration -> partial hours.
        for (const [i, [dur, peak]] of [[3600, 12], [3600, 11], [3600, 10], [3600, 9], [null, 8]].entries()) {
            await record(streamEvent(6 + i, '2026-12-16', dur, peak));
        }
        // 2026-12-15: five public streams, all real zeroes.
        for (let i = 0; i < 5; i++) await record(streamEvent(11 + i, '2026-12-15', 0, 0));
        // 2026-12-14: sparse (4 public streams) with distinctive exact values; must be withheld completely.
        for (let i = 0; i < 4; i++) await record(streamEvent(16 + i, '2026-12-14', 7200, 999));
        // 2026-12-01: outside the 7-day window.
        for (let i = 0; i < 5; i++) await record(streamEvent(20 + i, '2026-12-01', 3600, 99));
        // 2026-12-13: five public streams plus nonpublic inputs with large distinctive values that must be excluded.
        for (let i = 0; i < 5; i++) await record(streamEvent(25 + i, '2026-12-13', 1800, 5));
        await record(streamEvent(30, '2026-12-13', 28800, 5000, { envelope: { visibility: 'private' } }));
        await record(streamEvent(31, '2026-12-13', 28800, 5000, { payload: { is_nsfw: true } }));
        await record(streamEvent(32, '2026-12-13', 28800, 5000, { payload: { visibility: 'unlisted' } }));
        await record(streamEvent(33, '2026-12-13', 28800, 5000, { payload: { is_test: true } }));
        await record(streamEvent(34, '2026-12-13', 28800, 5000, { payload: { is_banned: true } }));
        // A row in the internal creator table alone (never in the public projection) must never reach the download.
        await db.prepare(`INSERT INTO report_streams (stream_id, creator_subject, channel, title, category, started_at, ended_at, duration_seconds, peak_viewers, avg_viewers, unique_chatters, messages, watch_minutes, payload)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)`).run(
            35, SUBJECT, 'tester', 'Internal creator row', 'tech', '2026-12-13T12:00:00.000Z', '2026-12-13T22:00:00.000Z', 36000, 9999, 999, 999, 999, 999, '{}',
        );

        await check('public dataset aggregates only public fields, marks partial hours and preserves real zeroes', async () => {
            const r = await t.get('/datasets/live-daily.json?days=7');
            assert.strictEqual(r.status, 200, r.text);
            assert.match(r.headers.get('content-type') || '', /^application\/json/);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=120');
            assert.match(r.headers.get('content-disposition') || '', /attachment; filename="openvibe-live-daily-7d\.json"/);
            const ds = JSON.parse(r.text);
            assert.strictEqual(ds.id, 'openvibe-live-daily');
            assert.strictEqual(ds.license, 'https://creativecommons.org/licenses/by/4.0/');
            assert.match(ds.license_scope, /Dataset outputs only/i);
            assert.strictEqual(ds.window_days, 7);
            assert.strictEqual(ds.min_streams_per_day, LIVE_MIN_STREAMS);
            assert.deepStrictEqual(ds.columns, ['date', 'streams', 'stream_hours', 'stream_hours_complete', 'peak_viewers']);
            assert.deepStrictEqual(ds.rows, [
                { date: '2026-12-13', streams: 5, stream_hours: 2.5, stream_hours_complete: true, peak_viewers: 5 },
                { date: '2026-12-15', streams: 5, stream_hours: 0, stream_hours_complete: true, peak_viewers: 0 },
                { date: '2026-12-16', streams: 5, stream_hours: 4, stream_hours_complete: false, peak_viewers: 12 },
                { date: '2026-12-17', streams: 5, stream_hours: 1.8, stream_hours_complete: true, peak_viewers: 30 },
            ], 'public rows only; partial duration marked; real zeroes kept; sparse/outside/nonpublic excluded');
            assert.strictEqual(ds.rows.some((row) => row.date === '2026-12-14'), false, 'four-stream day is withheld');
            assert.strictEqual(ds.rows.some((row) => row.date === '2026-12-01'), false, 'older day is outside the window');
            for (const row of ds.rows) {
                assert.deepStrictEqual(Object.keys(row), ['date', 'streams', 'stream_hours', 'stream_hours_complete', 'peak_viewers']);
            }
            for (const leaked of ['avg_viewers', 'chat_messages', 'watch_minutes', '5000', '9999', '28800']) {
                assert.ok(!r.text.includes(leaked), `nonpublic field/value ${leaked} is not in the download`);
            }
            assert.ok(ds.updated && Number.isFinite(Date.parse(ds.updated)), 'dated from the included public rows');
        });

        await check('CSV matches JSON; page shows public columns, partial marker and licence scope; JSON-LD has both datasets', async () => {
            const c = await t.get('/datasets/live-daily.csv?days=7');
            assert.strictEqual(c.status, 200);
            assert.match(c.headers.get('content-type') || '', /^text\/csv/);
            assert.strictEqual(c.text, 'date,streams,stream_hours,stream_hours_complete,peak_viewers\r\n2026-12-13,5,2.5,true,5\r\n2026-12-15,5,0,true,0\r\n2026-12-16,5,4,false,12\r\n2026-12-17,5,1.8,true,30\r\n');
            assert.ok(!c.text.includes('2026-12-14'), 'sparse day is absent from CSV');
            const page = await t.get('/datasets?days=7');
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('OpenVibe.Live public streams and viewers (7 days)'));
            assert.ok(page.text.includes('/datasets/live-daily.json?days=7') && page.text.includes('/datasets/live-daily.csv?days=7'));
            assert.ok(page.text.includes('2026-12-17') && page.text.includes('4*'), 'partial hours carry a marker');
            assert.ok(page.text.includes('withheld') && page.text.includes('underlying Live data'), 'sparse disclosure and licence scope explained');
            for (const absent of ['Average viewers', 'Chat messages', 'Watch minutes', '2026-12-14']) {
                assert.ok(!page.text.includes(absent), `page omits ${absent}`);
            }
            const ds = jsonLd(page.text).filter((x) => x['@type'] === 'Dataset');
            assert.strictEqual(ds.length, 2, 'two Dataset JSON-LD blocks');
            const live = ds.find((x) => x.name === 'OpenVibe.Live daily public streams and viewers');
            assert.ok(live, 'live Dataset JSON-LD');
            assert.strictEqual(live.license, 'https://creativecommons.org/licenses/by/4.0/');
            assert.ok(/dataset outputs only/i.test(live.description), 'licence scoped in JSON-LD description');
            assert.ok(live.distribution.some((d) => d.encodingFormat === 'application/json' && d.contentUrl === 'https://openvibe.report/datasets/live-daily.json?days=7'));
            assert.ok(live.distribution.some((d) => d.encodingFormat === 'text/csv' && d.contentUrl === 'https://openvibe.report/datasets/live-daily.csv?days=7'));
            assert.ok(live.keywords.includes('OpenVibe.Live') && !live.keywords.includes('chat'));
        });

        await check('nonpublic inputs are excluded and a stream corrected to private leaves the public source', async () => {
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_public_live_streams WHERE stream_id BETWEEN 30 AND 35'), 0, 'private, unlisted, 18+, test, banned and internal-only rows never enter the public source');
            const corrected = { ...streamEvent(25, '2026-12-13', 1800, 5, { payload: { visibility: 'private' } }), event_id: 'evt_TESTLIVE25CORRECTED' };
            const out = await record(corrected);
            assert.strictEqual(out.outcome, 'stream:updated');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_public_live_streams WHERE stream_id = 25'), 0, 'correction removes it from the public source');
            assert.strictEqual(await db.value('SELECT COUNT(*)::int AS n FROM report_streams WHERE stream_id = 25'), 1, 'internal creator analytics keeps its own row');
            const j = await t.get('/datasets/live-daily.json?days=7');
            const ds = JSON.parse(j.text);
            assert.strictEqual(ds.rows.some((row) => row.date === '2026-12-13'), false, 'day drops below the floor and is withheld');
            const csv = await t.get('/datasets/live-daily.csv?days=7');
            assert.ok(!csv.text.includes('2026-12-13'));
        });
    } finally { await t.close(); }

    const bare = await boot();
    try {
        await check('without a database the live dataset is not offered and the network dataset stays', async () => {
            assert.strictEqual((await bare.get('/datasets/live-daily.json')).status, 404);
            assert.strictEqual((await bare.get('/datasets/live-daily.csv')).status, 404);
            const page = await bare.get('/datasets');
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('OpenVibe.Live public streams and viewers'));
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
            assert.strictEqual(c.text, 'date,streams,stream_hours,stream_hours_complete,peak_viewers\r\n');
            const page = await empty.get('/datasets?days=30');
            assert.ok(page.text.includes('No public days with at least 5 streams in this window yet.'));
        });
    } finally { await empty.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
