'use strict';
/**
 * DESK-04: a session report and its recording.
 *
 *   node test/session-report-recording.test.js
 *
 * What this proves:
 *   - the stream Live attaches, its recording and its times are the owner's on the page, in the JSON and in Search
 *     alike; a stream is only ever added to its owner's report;
 *   - the stream and the tool's report meet in either order and on every retry without losing a time, a step or the
 *     recording, and the owner is told when the recording is still being made or is gone;
 *   - a step is placed in the recording only on its verified playback timeline: a joined recording plays the part
 *     after a gap from where the first part stopped, and a gap, a trimmed piece, the end, a missing timeline or a time
 *     that is not a time gets no link.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const views = require('../server/views');
const { describeSession } = require('../server/search-index');
const { recordingSecond, cleanParts, STREAM_ONLY_SUMMARY } = require('../server/session-reports');

const OWNER = 'usr_01JAN2C3D4E5F6G7H8J9K0MNPS';
const OTHER = 'usr_N2FW9P3GXAQ4HYBR5JZCS6K0DT';
const AUTH = { authorization: 'Bearer good' };

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const at = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: at, exp: at + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const asOwner = { cookie: 'ov_token=' + token({ sub: '7', subject_id: OWNER, username: 'goosely', display_name: 'goosely' }) };
const asOther = { cookie: 'ov_token=' + token({ sub: '9', subject_id: OTHER, username: 'stranger', display_name: 'stranger' }) };

// The stream ran 10:05:00-10:20:00. Its recording is two parts joined: stream seconds [0, 150) play at 0, the stream
// was down for 50 seconds, and stream seconds [200, 800) play from 150. The last 100 seconds were trimmed.
const JOINED = [
    { stream_offset_sec: 0, start_sec: 0, duration_sec: 150 },
    { stream_offset_sec: 200, start_sec: 150, duration_sec: 600 },
];

function body(over = {}) {
    return {
        owner: OWNER,
        source: 'actor',
        task: { title: 'Book the train', ref: 'tsk_desk04_a' },
        started_at: '2026-12-21T10:00:00.000Z',
        ended_at: '2026-12-21T10:30:00.000Z',
        worked_seconds: 1800,
        outcome: 'done',
        summary: 'Asked to book the train; the agent did it on its desk.',
        timeline: [
            { at: '2026-12-21T10:01:00.000Z', title: 'Open the site', status: 'passed' }, // before the stream
            { at: '2026-12-21T10:07:05.000Z', title: 'Pick the seat', status: 'passed' }, // +125 s, part 1
            { at: '2026-12-21T10:07:50.000Z', title: 'Wait for the page', status: 'passed' }, // +170 s, the gap
            { at: '2026-12-21T10:08:40.000Z', title: 'Pay', status: 'passed' }, // +220 s, part 2: 170 s in the recording
            { at: '2026-12-21T10:19:00.000Z', title: 'Check the mail', status: 'passed' }, // +840 s, trimmed end
            { at: '2026-12-21T10:40:00.000Z', title: 'Send the receipt', status: 'passed' }, // after the stream
            { at: 'yesterday', title: 'Not a time', status: 'passed' },
            { at: '2026-02-30T10:06:00Z', title: 'No such day', status: 'passed' },
        ],
        outputs: [],
        visibility: 'public',
        ...over,
    };
}

const STREAM = { source: 'actor', task_ref: 'tsk_desk04_a', ags_id: 'ags_desk04', vod_id: '4821', owner: OWNER,
    started_at: '2026-12-21T10:05:00.000Z', ended_at: '2026-12-21T10:20:00.000Z', parts: JOINED };

(async () => {
    const verifyServiceToken = async (tok) => {
        if (tok === 'for-other') return { ok: true, claims: { sub: 'svc:live', on_behalf_of: OTHER, cap: ['report.session.write'], aud: ['openvibe.report'] } };
        return { ok: true, claims: { sub: 'svc:actor', cap: ['report.session.write'], aud: ['openvibe.report'] } };
    };
    const sso = createSsoClient({
        site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
        networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        log: { warn() {}, info() {}, log() {}, error() {} },
    });
    const t = await boot({ db: true, sso, verifyServiceToken, now: () => Date.parse('2026-12-21T12:00:00Z') });
    const reports = t.ctx.sessionReports;
    const sendStream = (json, headers = AUTH) => t.get('/internal/session-reports/stream', { json, headers });
    try {
        const id = (await t.get('/internal/session-reports', { json: body(), headers: AUTH })).json().id;
        const stream = await sendStream(STREAM);
        assert.strictEqual(stream.status, 200, 'the stream is added to the tool report');
        const rep = await reports.get(id);
        const ownHtml = views.sessionReport({ report: rep, signedIn: true, isOwner: true, audience: 'public' });

        // ── 1. Owner-bound on the page, in the JSON and in Search ──

        await check('the attached stream keeps when it ran, its recording and its verified timeline', async () => {
            assert.deepStrictEqual(rep.stream, { ags_id: 'ags_desk04', vod_id: '4821', started_at: '2026-12-21T10:05:00.000Z',
                ended_at: '2026-12-21T10:20:00.000Z', recording: 'ready', parts: JOINED });
        });

        await check('anyone else sees the report without the recording, on the page and in the JSON', async () => {
            const html = views.sessionReport({ report: rep, signedIn: true, isOwner: false, audience: 'public' });
            assert.ok(html.includes('Pick the seat'));
            assert.ok(!html.includes('4821') && !html.includes('rp-step-at'), 'no recording, no moments');
            for (const headers of [{}, asOther]) {
                const page = await t.get('/s/' + id, { headers });
                assert.strictEqual(page.status, 200);
                assert.ok(!page.text.includes('4821') && !page.text.includes('rp-step-at'), 'the served page');
                const one = await t.get('/api/v1/session-reports/' + id, { headers });
                assert.strictEqual(one.status, 200);
                assert.ok(!('stream' in one.json()), 'the JSON has no stream part, not even a null one');
                assert.ok(!one.text.includes('4821') && !one.text.includes('ags_desk04'), 'nor its ids');
                const list = await t.get('/api/v1/session-reports', { headers });
                assert.ok(!list.text.includes('4821') && !list.text.includes('ags_desk04'), 'the list neither');
            }
        });

        await check('the owner gets the stream in their own JSON, never cached in a shared cache', async () => {
            const one = await t.get('/api/v1/session-reports/' + id, { headers: asOwner });
            assert.strictEqual(one.json().stream.vod_id, '4821');
            assert.strictEqual(one.headers.get('cache-control'), 'private, no-store');
            const list = await t.get('/api/v1/session-reports', { headers: asOwner });
            assert.strictEqual(list.json().reports.find((r) => r.id === id).stream.vod_id, '4821');
        });

        await check('Search never carries a recording placeholder an older stream-only report stored', async () => {
            const doc = describeSession({ ...rep, stream: rep.stream, outputs: [{ kind: 'vod', title: 'The recording', url: null }, { kind: 'pr', title: 'Seat booking', url: 'https://x.test/1' }] });
            assert.ok(!/The recording/.test(doc.body), doc.body);
            assert.ok(doc.body.includes('Seat booking'), 'a real output stays');
            const legacy = views.sessionReport({ report: { ...rep, outputs: [{ kind: 'vod', title: 'The recording', url: null }] }, isOwner: false, audience: 'public' });
            assert.ok(!legacy.includes('The recording') && !legacy.includes('href="#"'), 'nor does the page for anyone else');
        });

        await check('a stream is only added to its owner\'s report', async () => {
            const forOther = await sendStream({ ...STREAM, ags_id: 'ags_desk04_x', vod_id: '9999', owner: OTHER }, { authorization: 'Bearer for-other' });
            assert.strictEqual(forOther.status, 400, 'another owner\'s stream for the same task is refused');
            const wrongActor = await sendStream({ ...STREAM, ags_id: 'ags_desk04_y', vod_id: '9998' }, { authorization: 'Bearer for-other' });
            assert.strictEqual(wrongActor.status, 403, 'a token acting for another person cannot write this owner\'s stream');
            const after = await reports.get(id);
            assert.strictEqual(after.stream.ags_id, 'ags_desk04', 'the owner\'s stream is untouched');
            assert.strictEqual(after.stream.vod_id, '4821');
        });

        await check('a session that was never recorded says so to its owner only', async () => {
            const plain = (await t.get('/internal/session-reports', { json: body({ task: { title: 'Sort the inbox', ref: 'tsk_desk04_b' } }), headers: AUTH })).json().id;
            const own = await t.get('/s/' + plain, { headers: asOwner });
            assert.ok(own.text.includes('No recording. This report is the whole record of the session.'));
            for (const headers of [{}, asOther]) {
                const page = await t.get('/s/' + plain, { headers });
                assert.strictEqual(page.status, 200);
                assert.ok(!page.text.includes('No recording'), 'anyone else is told nothing about a recording');
            }
        });

        // ── 2. Late recording, late tool report, retries; the owner's pending and unavailable states ──

        await check('the tool\'s report written after the stream-only one takes its place, keeping the stream', async () => {
            const only = await sendStream({ source: 'actor', task_ref: 'tsk_late', ags_id: 'ags_late', vod_id: '4825', owner: OWNER,
                started_at: '2026-12-21T10:05:00.000Z', ended_at: '2026-12-21T10:20:00.000Z', parts: JOINED, visibility: 'private' });
            assert.strictEqual(only.status, 201, 'no tool report yet: a stream-only one');
            const sid = only.json().id;
            const before = await reports.get(sid);
            assert.strictEqual(before.summary, STREAM_ONLY_SUMMARY);
            assert.deepStrictEqual(before.outputs, [], 'no placeholder output: the recording is the stream part');
            const late = await t.get('/internal/session-reports', { json: body({ task: { title: 'Book the late train', ref: 'tsk_late' }, started_at: null, visibility: 'public' }), headers: AUTH });
            assert.strictEqual(late.status, 200);
            assert.strictEqual(late.json().id, sid, 'the same report');
            const merged = await reports.get(sid);
            assert.strictEqual(merged.task.title, 'Book the late train');
            assert.strictEqual(merged.timeline.length, 8, 'every step of the tool is kept');
            assert.ok(merged.summary.startsWith('Asked to book the train'));
            assert.strictEqual(merged.stream.vod_id, '4825', 'the stream stays');
            assert.deepStrictEqual(merged.stream.parts, JOINED);
            assert.strictEqual(new Date(merged.started_at).toISOString(), '2026-12-21T10:05:00.000Z', 'a time the tool did not send keeps the stream\'s');
            assert.strictEqual(merged.visibility, 'private', 'and a later write never widens the audience');
            const html = views.sessionReport({ report: merged, signedIn: true, isOwner: true, audience: 'private' });
            assert.ok(html.includes('href="https://openvibe.video/v/4825?t=170">Watch from 2:50</a>'));
            const again = await t.get('/internal/session-reports', { json: body({ task: { title: 'Changed', ref: 'tsk_late' }, timeline: [] }), headers: AUTH });
            assert.strictEqual(again.status, 200);
            assert.strictEqual((await reports.get(sid)).timeline.length, 8, 'a retry of the tool changes nothing');
        });

        await check('a stream-only write that lost the race to the tool\'s report adds its stream to it', async () => {
            const tool = (await t.get('/internal/session-reports', { json: body({ task: { title: 'Race', ref: 'tsk_race' } }), headers: AUTH })).json().id;
            const out = await reports.write({ ...body({ task: { title: 'An agent session', ref: 'tsk_race' } }), summary: STREAM_ONLY_SUMMARY, timeline: [],
                stream: { ags_id: 'ags_race', vod_id: '4826', started_at: '2026-12-21T10:05:00Z' }, stream_only: true });
            assert.strictEqual(out.id, tool);
            const r = await reports.get(tool);
            assert.strictEqual(r.stream.vod_id, '4826', 'the stream is not dropped');
            assert.strictEqual(r.timeline.length, 8, 'and the tool\'s steps stay');
        });

        await check('a retry without times keeps the stored bounds and timeline; a later one adds the recording', async () => {
            const sid = (await t.get('/internal/session-reports', { json: body({ task: { title: 'Retry', ref: 'tsk_retry' } }), headers: AUTH })).json().id;
            await sendStream({ ...STREAM, task_ref: 'tsk_retry', ags_id: 'ags_retry', vod_id: null });
            const pending = await reports.get(sid);
            assert.strictEqual(pending.stream.recording, 'pending');
            assert.ok(views.sessionReport({ report: pending, signedIn: true, isOwner: true }).includes('The recording is still being prepared'), 'the owner sees it is pending');
            assert.ok(!views.sessionReport({ report: pending, isOwner: false }).includes('being prepared'), 'nobody else does');
            // An older Live: no times, no timeline, the recording now ready.
            const legacy = await sendStream({ source: 'actor', task_ref: 'tsk_retry', ags_id: 'ags_retry', vod_id: '4827', owner: OWNER });
            assert.strictEqual(legacy.status, 200);
            const ready = await reports.get(sid);
            assert.deepStrictEqual(ready.stream, { ags_id: 'ags_retry', vod_id: '4827', started_at: '2026-12-21T10:05:00.000Z',
                ended_at: '2026-12-21T10:20:00.000Z', recording: 'ready', parts: JOINED });
            assert.ok(views.sessionReport({ report: ready, signedIn: true, isOwner: true }).includes('?t=170">Watch from 2:50'));
        });

        await check('a stream-only report sent again without a task ref is updated, not dropped', async () => {
            const first = await sendStream({ source: 'desk', ags_id: 'ags_noref', vod_id: null, owner: OWNER, started_at: '2026-12-21T11:00:00Z', ended_at: '2026-12-21T11:10:00Z' });
            assert.strictEqual(first.status, 201);
            const second = await sendStream({ source: 'desk', ags_id: 'ags_noref', vod_id: '4828', owner: OWNER });
            assert.strictEqual(second.status, 200);
            assert.strictEqual(second.json().id, first.json().id);
            const r = await reports.get(first.json().id);
            assert.strictEqual(r.stream.vod_id, '4828');
            assert.strictEqual(r.stream.started_at, '2026-12-21T11:00:00.000Z');
            const own = views.sessionReport({ report: r, signedIn: true, isOwner: true, audience: 'public' });
            assert.strictEqual((own.match(/openvibe\.video\/v\/4828"/g) || []).length, 1, 'one recording link for the owner');
            const other = views.sessionReport({ report: r, isOwner: false, audience: 'public' });
            assert.ok(!other.includes('href="#"') && !other.includes('4828'), 'no dead link and no recording for others');
        });

        await check('a recording that is gone says so to its owner, and stays gone on a plain retry', async () => {
            const sid = (await t.get('/internal/session-reports', { json: body({ task: { title: 'Gone', ref: 'tsk_gone' } }), headers: AUTH })).json().id;
            await sendStream({ ...STREAM, task_ref: 'tsk_gone', ags_id: 'ags_gone' });
            await sendStream({ source: 'actor', task_ref: 'tsk_gone', ags_id: 'ags_gone', owner: OWNER, recording: 'unavailable' });
            await sendStream({ ...STREAM, task_ref: 'tsk_gone', ags_id: 'ags_gone' });
            const r = await reports.get(sid);
            assert.strictEqual(r.stream.recording, 'unavailable');
            const own = views.sessionReport({ report: r, signedIn: true, isOwner: true });
            assert.ok(own.includes('The recording is not available.'));
            assert.ok(!own.includes('4821') && !own.includes('rp-step-at'), 'no link into a recording that is gone');
            assert.ok(!views.sessionReport({ report: r, isOwner: false }).includes('not available'), 'nobody else is told');
        });

        // ── 3. Steps on the verified playback timeline ──

        await check('the owner gets each step at its moment in the joined recording, and nothing in a gap or past the end', async () => {
            assert.ok(ownHtml.includes('href="https://openvibe.video/v/4821">The recording</a>'), 'the recording');
            assert.ok(ownHtml.includes('href="https://openvibe.video/v/4821?t=125">Watch from 2:05</a>'), 'part 1: +125 s is 2:05');
            assert.ok(ownHtml.includes('href="https://openvibe.video/v/4821?t=170">Watch from 2:50</a>'), 'part 2: +220 s plays at 170 s, not 220 s');
            assert.ok(!ownHtml.includes('?t=220'), 'never the stream second');
            assert.strictEqual((ownHtml.match(/rp-step-at/g) || []).length, 2, 'the gap, the trimmed end, before, after and the bad times get no link');
            assert.ok(!ownHtml.includes('No recording'));
        });

        await check('the playback mapping: resumed, trimmed, joined, gap, end, missing and invalid times', async () => {
            const s = { started_at: '2026-12-21T10:05:00Z', ended_at: '2026-12-21T10:20:00Z', parts: JOINED };
            const at = (sec) => new Date(Date.parse('2026-12-21T10:05:00Z') + sec * 1000).toISOString();
            assert.strictEqual(recordingSecond(at(0), s), 0, 'the first second');
            assert.strictEqual(recordingSecond(at(149.5), s), 149, 'the last moment of part 1');
            assert.strictEqual(recordingSecond(at(150), s), null, 'the gap starts where part 1 stops (half-open)');
            assert.strictEqual(recordingSecond(at(170), s), null, 'in the gap');
            assert.strictEqual(recordingSecond(at(200), s), 150, 'the join: the moment belongs to the part that starts there');
            assert.strictEqual(recordingSecond(at(220), s), 170, 'resumed after the gap');
            assert.strictEqual(recordingSecond(at(799), s), 749, 'the last second of the recording');
            assert.strictEqual(recordingSecond(at(800), s), null, 'the trimmed end');
            assert.strictEqual(recordingSecond(at(-1), s), null, 'before the stream');
            assert.strictEqual(recordingSecond(at(900), s), null, 'the stream\'s end');
            assert.strictEqual(recordingSecond(at(120), { ...s, ended_at: '2026-12-21T10:06:00Z' }), null, 'past an earlier end');
            const trimmed = { ...s, parts: [{ stream_offset_sec: 30, start_sec: 0, duration_sec: 300 }] };
            assert.strictEqual(recordingSecond(at(10), trimmed), null, 'a trimmed start');
            assert.strictEqual(recordingSecond(at(40), trimmed), 10, 'after the trim');
            assert.strictEqual(recordingSecond('2026-12-21 10:07:05', s), 125, 'Live\'s zone-less UTC');
            assert.strictEqual(recordingSecond('2026-12-21T11:07:05+01:00', s), 125, 'an offset');
            assert.strictEqual(recordingSecond(at(10), { ...s, parts: null }), null, 'no timeline');
            assert.strictEqual(recordingSecond(at(10), { ...s, started_at: null }), null, 'no start');
            assert.strictEqual(recordingSecond(at(10), { ...s, started_at: 'soon' }), null, 'a start that is not a time');
            assert.strictEqual(recordingSecond(at(10), { ...s, ended_at: 'later' }), null, 'an end that is not a time');
            for (const bad of ['yesterday', '2026-02-30T10:06:00Z', '2026-12-21T25:00:00Z', '1', '', null, 1766311500000]) {
                assert.strictEqual(recordingSecond(bad, s), null, 'not a time: ' + bad);
            }
            assert.strictEqual(cleanParts([{ stream_offset_sec: 0, start_sec: 0, duration_sec: 100 }, { stream_offset_sec: 50, start_sec: 100, duration_sec: 100 }]), null, 'parts that overlap in stream time');
            assert.strictEqual(cleanParts([{ stream_offset_sec: 0, start_sec: 0, duration_sec: 100 }, { stream_offset_sec: 200, start_sec: 50, duration_sec: 100 }]), null, 'parts that overlap in the recording');
            assert.strictEqual(cleanParts([{ stream_offset_sec: 0, start_sec: 0, duration_sec: 0 }]), null, 'an empty part');
            assert.strictEqual(cleanParts([{ stream_offset_sec: -1, start_sec: 0, duration_sec: 10 }]), null, 'a negative offset');
            assert.strictEqual(cleanParts([{ stream_offset_sec: '', start_sec: 0, duration_sec: 10 }]), null, 'a missing offset');
        });

        await check('a recording without a verified timeline is linked, its steps are not, and the owner is told why', async () => {
            const sid = (await t.get('/internal/session-reports', { json: body({ task: { title: 'No timeline', ref: 'tsk_notl' } }), headers: AUTH })).json().id;
            await sendStream({ ...STREAM, task_ref: 'tsk_notl', ags_id: 'ags_notl', vod_id: '4829', parts: [{ stream_offset_sec: 0, start_sec: 0 }] });
            const r = await reports.get(sid);
            assert.strictEqual(r.stream.parts, null, 'an incomplete timeline is not stored as verified');
            const own = views.sessionReport({ report: r, signedIn: true, isOwner: true });
            assert.ok(own.includes('href="https://openvibe.video/v/4829">The recording</a>'));
            assert.ok(!own.includes('rp-step-at'), 'no step is placed on a guess');
            assert.ok(own.includes('its timeline is not verified yet'));
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
