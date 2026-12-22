'use strict';
/**
 * DESK-04: a session report and its recording. The stream Live attaches keeps when it ran, so the owner's page links
 * the recording and each step to its moment in it; nobody else learns the recording exists, and a session that was
 * never recorded says so instead of showing a dead link.
 *
 *   node test/session-report-recording.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const views = require('../server/views');

const OWNER = 'usr_01JAN2C3D4E5F6G7H8J9K0MNPS';
const AUTH = { authorization: 'Bearer good' };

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
            { at: '2026-12-21T10:01:00.000Z', title: 'Open the site', status: 'passed' },
            { at: '2026-12-21T10:07:05.000Z', title: 'Pick the seat', status: 'passed' },
            { at: '2026-12-21T10:40:00.000Z', title: 'Send the receipt', status: 'passed' },
        ],
        outputs: [],
        visibility: 'public',
        ...over,
    };
}

(async () => {
    const verifyServiceToken = async () => ({ ok: true, claims: { sub: 'svc:actor', cap: ['report.session.write'], aud: ['openvibe.report'] } });
    const t = await boot({ db: true, verifyServiceToken, now: () => Date.parse('2026-12-21T12:00:00Z') });
    try {
        const id = (await t.get('/internal/session-reports', { json: body(), headers: AUTH })).json().id;
        const stream = await t.get('/internal/session-reports/stream', {
            json: { source: 'actor', task_ref: 'tsk_desk04_a', ags_id: 'ags_desk04', vod_id: '4821', owner: OWNER,
                started_at: '2026-12-21T10:05:00.000Z', ended_at: '2026-12-21T10:20:00.000Z' },
            headers: AUTH,
        });
        assert.strictEqual(stream.status, 200, 'the stream is added to the tool report');
        const rep = await t.ctx.sessionReports.get(id);

        await check('the attached stream keeps when it ran', async () => {
            assert.deepStrictEqual(rep.stream, { ags_id: 'ags_desk04', vod_id: '4821',
                started_at: '2026-12-21T10:05:00.000Z', ended_at: '2026-12-21T10:20:00.000Z' });
        });

        await check('the owner gets the recording and each step inside it at its moment', async () => {
            const html = views.sessionReport({ report: rep, signedIn: true, isOwner: true, audience: 'public' });
            assert.ok(html.includes('href="https://openvibe.video/v/4821">The recording</a>'), 'the recording');
            assert.ok(html.includes('href="https://openvibe.video/v/4821?t=125">Watch from 2:05</a>'), 'the seat at 2:05');
            assert.strictEqual((html.match(/rp-step-at/g) || []).length, 1, 'steps before or after the stream get no link');
            assert.ok(!html.includes('No recording'));
        });

        await check('anyone else sees the report without the recording', async () => {
            const html = views.sessionReport({ report: rep, signedIn: true, isOwner: false, audience: 'public' });
            assert.ok(html.includes('Pick the seat'));
            assert.ok(!html.includes('4821') && !html.includes('rp-step-at'), 'no recording, no moments');
            assert.ok(!html.includes('No recording'), 'and no claim that there was none');
            const page = await t.get('/s/' + id);
            assert.strictEqual(page.status, 200);
            assert.ok(!page.text.includes('4821'), 'the signed-out page too');
        });

        await check('a session that was never recorded says so', async () => {
            const plain = (await t.get('/internal/session-reports', { json: body({ task: { title: 'Sort the inbox', ref: 'tsk_desk04_b' } }), headers: AUTH })).json().id;
            const page = await t.get('/s/' + plain);
            assert.ok(page.text.includes('No recording. This report is the whole record of the session.'));
        });

        await check('a stream-only report never shows a dead link', async () => {
            const only = await t.get('/internal/session-reports/stream', {
                json: { source: 'desk', ags_id: 'ags_desk04_only', vod_id: '4822', owner: OWNER, visibility: 'public',
                    started_at: '2026-12-21T11:00:00.000Z', ended_at: '2026-12-21T11:10:00.000Z' },
                headers: AUTH,
            });
            const r = await t.ctx.sessionReports.get(only.json().id);
            const other = views.sessionReport({ report: r, isOwner: false, audience: 'public' });
            assert.ok(!other.includes('href="#"') && !other.includes('4822'), 'no dead link and no recording for others');
            const own = views.sessionReport({ report: r, signedIn: true, isOwner: true, audience: 'public' });
            assert.strictEqual((own.match(/openvibe\.video\/v\/4822"/g) || []).length, 1, 'one recording link for the owner');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
