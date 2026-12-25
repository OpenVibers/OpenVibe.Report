'use strict';
/**
 * Session report refresh (plan 106): an owner opts in, the tool that wrote a report sends a newer version, and the
 * report is updated in place with a dated revision that says what changed, while its audience stays what it was.
 *
 *   node test/session-report-revisions.test.js
 *
 * What this proves:
 *   - off by default twice: REPORT_SESSION_REVISIONS is off in config, and with it on an owner who did not opt in
 *     gets the old behaviour (a repeat write changes nothing);
 *   - the switch on /you, a plain same-origin form post, and a cross-site post refused;
 *   - opted in: the content changes, one dated revision lists the changes without the old text, the audience (share
 *     row and old column) is kept, a stranger still gets the 404, and an identical repeat adds nothing;
 *   - a write naming another owner never revises someone's report;
 *   - stale-equal-new-and-partial: only a later ended_at revises (an older retry or a different body with the same
 *     ended_at changes nothing), a field left out keeps what is stored (a summary-only update keeps the proof, the
 *     steps and the review notes), a field sent as null or [] clears it, and a notes-only change is a revision;
 *   - the owner's switch and the audience are read inside the update's transaction, under a lock: a switch turned off
 *     before the update takes its locks wins;
 *   - merged with main: every migration has its own NNNN slot and this one runs after DESK-04's unread column, and on
 *     that combined schema an updated report still opens by its session id (/s/<source>/<task id>) with its revisions.
 *   - a stream that ends while the tool writes: Live's stream-only stand-in meets the tool's report and never revises it.
 *   - merged with main's erasure rule (migrations/0023): the revisions table carries report_refuse_erased, its migration
 *     runs after that function's, and a tombstoned owner's tool gets no update and leaves no revision in either form.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');
const configLib = require('../server/config');
const fs = require('fs');
const path = require('path');

const OWNER = 'usr_7M1EV8N2FW9P3GXAQ4HYBR5JZC';
const STRANGER = 'usr_N2FW9P3GXAQ4HYBR5JZCS6K0DT';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const at = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: at, exp: at + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const asOwner = token({ sub: '7', subject_id: OWNER, username: 'goosely', display_name: 'goosely' });
const asStranger = token({ sub: '9', subject_id: STRANGER, username: 'stranger', display_name: 'stranger' });
const cookie = (t) => ({ cookie: `ov_token=${t}` });
const LATER = '2026-11-06T19:00:00.000Z';
const sameOrigin = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' };

function body(over = {}) {
    return {
        owner: OWNER,
        source: 'codes',
        task: { title: 'Ship the checkout page', ref: 'tsk_revisions' },
        started_at: '2026-11-06T18:00:00.000Z',
        ended_at: '2026-11-06T18:42:00.000Z',
        worked_seconds: 2520,
        outcome: 'done',
        summary: 'The first words about the checkout page.',
        timeline: [{ at: '2026-11-06T18:20:00.000Z', title: 'Run the tests', status: 'passed', tests: { passed: 12, failed: 0 } }],
        outputs: [{ kind: 'pr', url: 'https://forgejo.example/openvibe/site/pulls/7', title: 'Checkout page', state: 'open' }],
        proof: { tests: { passed: 12, failed: 0 }, screenshots: [], review: null },
        cost_usd: 0.31,
        models: ['claude-sonnet-4'],
        highlights: [],
        visibility: 'private',
        ...over,
    };
}

(async () => {
    await check('the switch is off unless REPORT_SESSION_REVISIONS turns it on', async () => {
        assert.strictEqual(configLib.load({}).sessionRevisions, false);
        assert.strictEqual(configLib.load({ REPORT_SESSION_REVISIONS: '1' }).sessionRevisions, true);
    });

    await check('every migration has its own slot, and the revisions one runs after the unread mark and the erase trigger', async () => {
        const files = fs.readdirSync(path.join(__dirname, '..', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
        const slots = files.map((f) => f.slice(0, 4));
        const twice = slots.filter((n, i) => slots.indexOf(n) !== i);
        assert.deepStrictEqual(twice, [], `migration slots used twice: ${files.filter((f) => twice.includes(f.slice(0, 4))).join(', ')}`);
        const mine = files.find((f) => /_session_report_revisions\.sql$/.test(f));
        const unread = files.find((f) => /_session_report_unread\.sql$/.test(f));
        assert.ok(mine && unread, `both migrations are here: ${files.slice(-3).join(', ')}`);
        assert.ok(mine > unread, `${mine} runs after ${unread}`);
        const erased = files.find((f) => /_erased_subjects\.sql$/.test(f));
        assert.ok(erased && mine > erased, `${mine} runs after ${erased}, whose report_refuse_erased its trigger uses`);
    });

    await check('a change in the review notes alone is a change, named without its text', async () => {
        const { changesBetween, rowToReport, cleanBody } = require('../server/session-reports');
        const review = (notes) => ({ tests: { passed: 1, failed: 0 }, screenshots: [], review: { verdict: 'approved', notes } });
        const stored = cleanBody(body({ proof: review('The first notes.') }));
        const before = rowToReport({ ...stored, id: 'rps_x', task_title: stored.task_title, task_ref: stored.task_ref, task_url: stored.task_url });
        const changes = changesBetween(before, cleanBody(body({ proof: review('The second notes.') })));
        assert.deepStrictEqual(changes, [{ field: 'review_notes' }]);
    });

    const verifyServiceToken = async () => ({ ok: true, claims: { sub: 'svc:codes', cap: ['report.session.write'], aud: ['openvibe.report'] } });
    const sso = createSsoClient({
        site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x',
        networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        log: { warn() {}, info() {}, log() {}, error() {} },
    });

    const off = await boot({ db: true, sso, verifyServiceToken });
    try {
        await check('switched off: no route, no control on /you, and a repeat write changes nothing', async () => {
            const r = await off.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: { ...cookie(asOwner), ...sameOrigin } });
            assert.strictEqual(r.status, 404);
            assert.ok(!(await off.get('/you', { headers: cookie(asOwner) })).text.includes('Updates from the tool'));
            const first = await off.get('/internal/session-reports', { json: body(), headers: { authorization: 'Bearer good' } });
            const again = await off.get('/internal/session-reports', { json: body({ outcome: 'failed' }), headers: { authorization: 'Bearer good' } });
            assert.strictEqual(again.status, 200);
            assert.strictEqual(again.json().revision, undefined);
            const row = await off.ctx.store.db.maybe('SELECT outcome FROM report_sessions WHERE id = $1', [first.json().id]);
            assert.strictEqual(row.outcome, 'done');
        });
    } finally {
        await off.close();
    }

    const t = await boot({ db: true, sso, verifyServiceToken, env: { REPORT_SESSION_REVISIONS: '1' }, now: () => Date.parse('2026-11-06T20:00:00Z') });
    const db = t.ctx.store.db;
    const write = async (over) => t.get('/internal/session-reports', { json: body(over), headers: { authorization: 'Bearer good' } });
    const audienceOf = (id) => db.maybe('SELECT audience FROM shares WHERE service = $1 AND kind = $2 AND resource_id = $3', ['report', 'session-report', id]).then((r) => r && r.audience);
    const revisionsOf = (id) => db.many('SELECT revision, changes FROM report_session_revisions WHERE report_id = $1 ORDER BY revision', [id]);

    try {
        const first = await write({});
        assert.strictEqual(first.status, 201, first.text.slice(0, 200));
        const id = first.json().id;

        await check('an owner who did not opt in keeps the old behaviour', async () => {
            const r = await write({ outcome: 'failed' });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.json().revision, undefined);
            assert.strictEqual((await revisionsOf(id)).length, 0);
            assert.strictEqual((await db.maybe('SELECT outcome FROM report_sessions WHERE id = $1', [id])).outcome, 'done');
        });

        await check('/you shows the switch Off, a cross-site post is refused, a same-origin form turns it on', async () => {
            const you = await t.get('/you', { headers: cookie(asOwner) });
            assert.ok(you.text.includes('Updates from the tool: <b>Off</b>'), 'the switch shows Off');
            const cross = await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: { ...cookie(asOwner), 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' } });
            assert.strictEqual(cross.status, 403);
            const signedOut = await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: sameOrigin });
            assert.strictEqual(signedOut.status, 401);
            const r = await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: { ...cookie(asOwner), ...sameOrigin } });
            assert.strictEqual(r.status, 303);
            assert.ok((await t.get('/you', { headers: cookie(asOwner) })).text.includes('Updates from the tool: <b>On</b>'));
            const def = await db.maybe('SELECT audience FROM report_session_defaults WHERE owner_subject = $1', [OWNER]);
            assert.strictEqual(def.audience, 'private', 'turning it on leaves the default audience at Only me');
        });

        await check('merged with main: /you shows the switch and main\'s largest AI jobs side by side', async () => {
            const ledger = require('../server/analytics/ai-usage');
            await t.ctx.store.tx((tx) => ledger.recordUsage(tx, {
                system: 'ai', run_id: 'run_revisions_largest', subject: OWNER, attribution: 'site:codes', surface: 'ai.generate',
                provider: 'openai', model: 'gpt-5-largest', paid_by: 'own_key', input: 4000, output: 1200, list_cost_usd: 0.42,
                price_source: 'models', at: '2026-11-06T18:30:00.000Z',
            }));
            const you = (await t.get('/you', { headers: cookie(asOwner) })).text;
            assert.ok(you.includes('Updates from the tool: <b>On</b>'), 'the refresh switch is still there');
            const at = you.indexOf('id="rp-you-big"');
            assert.ok(at > 0, 'the largest AI jobs part is there');
            assert.ok(you.slice(at, you.indexOf('</section>', at)).includes('>gpt-5-largest<'), 'with the owner\'s own call');
        });

        await check('opted in: a newer version updates the report and leaves one dated revision', async () => {
            const r = await write({
                ended_at: LATER, outcome: 'failed', summary: 'The newer words.', proof: { tests: { passed: 12, failed: 2 }, screenshots: [], review: null },
                outputs: [...body().outputs, { kind: 'page', url: 'https://openvibe.example/checkout', title: 'The page' }],
            });
            assert.strictEqual(r.status, 200, r.text.slice(0, 200));
            assert.strictEqual(r.json().revision, 1);
            const row = await db.maybe('SELECT outcome, summary, visibility FROM report_sessions WHERE id = $1', [id]);
            assert.strictEqual(row.outcome, 'failed');
            assert.strictEqual(row.summary, 'The newer words.');
            const [rev] = await revisionsOf(id);
            const fields = rev.changes.map((c) => c.field);
            assert.deepStrictEqual(fields, ['summary', 'outcome', 'times', 'outputs', 'tests']);
            assert.ok(!JSON.stringify(rev.changes).includes('first words'), 'the old text is never kept');
            assert.strictEqual(row.visibility, 'private', 'the old column still says Only me');
            assert.strictEqual(await audienceOf(id), 'private', 'the share row still says Only me');
        });

        await check('the page lists the update for the owner; a stranger still gets the 404', async () => {
            const page = await t.get('/s/' + id, { headers: cookie(asOwner) });
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('Update 1'), 'the revision is on the page');
            assert.ok(page.text.includes('Outcome: Done → Failed'));
            assert.ok(page.text.includes('Tests: 12 passed, 0 failed → 12 passed, 2 failed'));
            assert.ok(page.text.includes('Outputs: 1 → 2'));
            assert.ok(page.text.includes('<time datetime='), 'the revision is dated');
            assert.strictEqual((await t.get('/s/' + id, { headers: cookie(asStranger) })).status, 404);
            assert.strictEqual((await t.get('/api/v1/session-reports/' + id, { headers: cookie(asStranger) })).status, 404);
            const api = await t.get('/api/v1/session-reports/' + id, { headers: cookie(asOwner) });
            assert.strictEqual(api.json().revisions.length, 1);
            assert.strictEqual(api.json().audience, 'private');
        });

        await check('combined with DESK-04: an updated report opens by its session id, with its revisions', async () => {
            const link = await t.get('/s/codes/tsk_revisions', { headers: cookie(asOwner) });
            assert.strictEqual(link.status, 302, link.text.slice(0, 200));
            assert.ok(String(link.headers.get('location')).endsWith('/s/' + id));
            assert.strictEqual((await t.get('/s/codes/tsk_revisions', { headers: cookie(asStranger) })).status, 404);
            const unread = await db.maybe('SELECT owner_unread FROM report_sessions WHERE id = $1', [id]);
            assert.strictEqual(unread.owner_unread, false, 'the owner opened it above, so the one unread mark is clear');
        });

        await check('an identical repeat adds no revision', async () => {
            const r = await write({
                ended_at: LATER, outcome: 'failed', summary: 'The newer words.', proof: { tests: { passed: 12, failed: 2 }, screenshots: [], review: null },
                outputs: [...body().outputs, { kind: 'page', url: 'https://openvibe.example/checkout', title: 'The page' }],
            });
            assert.strictEqual(r.json().revision, undefined);
            assert.strictEqual((await revisionsOf(id)).length, 1);
        });

        await check('a link report stays a link report after an update and is never listed', async () => {
            const linked = await write({ task: { title: 'A link one', ref: 'tsk_link' }, visibility: 'unlisted' });
            const lid = linked.json().id;
            const r = await write({ task: { title: 'A link one', ref: 'tsk_link' }, visibility: 'public', outcome: 'stopped', ended_at: LATER });
            assert.strictEqual(r.json().revision, 1);
            assert.strictEqual(await audienceOf(lid), 'link', 'a write naming Everyone does not widen it');
            assert.strictEqual((await db.maybe('SELECT visibility FROM report_sessions WHERE id = $1', [lid])).visibility, 'unlisted');
            const list = (await t.get('/api/v1/session-reports')).json().reports.map((x) => x.id);
            assert.ok(!list.includes(lid));
        });

        await check('a write naming another owner never revises the report', async () => {
            const r = await write({ owner: STRANGER, outcome: 'done', summary: 'Someone else.', ended_at: '2026-11-06T23:00:00.000Z' });
            assert.strictEqual(r.json().revision, undefined);
            assert.strictEqual((await db.maybe('SELECT summary FROM report_sessions WHERE id = $1', [id])).summary, 'The newer words.');
        });

        await check('stale-equal-new-and-partial: only a newer version revises, and what it leaves out is kept', async () => {
            const ref = { title: 'Ship the receipts page', ref: 'tsk_stale_partial' };
            const at = (h) => `2026-11-07T${h}:00:00.000Z`;
            const proof = { tests: { passed: 30, failed: 0 }, screenshots: ['receipts.png'], review: { verdict: 'approved', notes: 'The receipts add up.' } };
            const made = await write({ task: ref, ended_at: at('10'), summary: 'Version one.', proof });
            const rid = made.json().id;
            const row = () => db.maybe('SELECT summary, outcome, proof, timeline, outputs, cost_usd, ended_at FROM report_sessions WHERE id = $1', [rid]);
            const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

            // new: a later ended_at revises
            const newer = await write({ task: ref, ended_at: at('12'), summary: 'Version three.', proof });
            assert.strictEqual(newer.json().revision, 1);
            // stale: an older retry that arrives late changes nothing
            const stale = await write({ task: ref, ended_at: at('11'), summary: 'Version two, late.', outcome: 'failed', proof });
            assert.strictEqual(stale.json().revision, undefined);
            assert.strictEqual((await row()).summary, 'Version three.', 'an older retry never replaces a newer report');
            assert.strictEqual((await row()).outcome, 'done');
            // equal: the same ended_at with other words cannot be ordered, so it changes nothing
            const equal = await write({ task: ref, ended_at: at('12'), summary: 'Same time, other words.', proof });
            assert.strictEqual(equal.json().revision, undefined);
            assert.strictEqual((await row()).summary, 'Version three.');
            assert.strictEqual((await revisionsOf(rid)).length, 1);

            // partial: a summary-only version keeps the proof (tests, screenshots, review and its notes), steps and outputs
            const partial = await t.get('/internal/session-reports', { json: { owner: OWNER, source: 'codes', task: ref, ended_at: at('13'), summary: 'Version four.' }, headers: { authorization: 'Bearer good' } });
            assert.strictEqual(partial.json().revision, 2, partial.text.slice(0, 200));
            let now = await row();
            assert.strictEqual(now.summary, 'Version four.');
            assert.deepStrictEqual(json(now.proof), proof, 'a summary-only update keeps the proof and the review notes');
            assert.strictEqual(json(now.timeline).length, 1, 'and the steps');
            assert.strictEqual(json(now.outputs).length, 1, 'and the outputs');
            assert.strictEqual(Number(now.cost_usd), 0.31, 'and the cost');
            assert.deepStrictEqual((await revisionsOf(rid))[1].changes.map((c) => c.field), ['summary', 'times']);

            // notes-only: a review whose notes alone changed is a revision, and the old notes are not copied into it
            const notes = await write({ task: ref, ended_at: at('14'), summary: 'Version four.', proof: { review: { verdict: 'approved', notes: 'Checked again on the phone.' } } });
            assert.strictEqual(notes.json().revision, 3, notes.text.slice(0, 200));
            now = await row();
            assert.deepStrictEqual(json(now.proof), { ...proof, review: { verdict: 'approved', notes: 'Checked again on the phone.' } }, 'tests and screenshots left out are kept');
            const third = (await revisionsOf(rid))[2].changes;
            assert.ok(third.some((c) => c.field === 'review_notes'), 'the notes change is listed');
            assert.ok(!JSON.stringify(third).includes('add up'), 'the old notes are never kept in a revision');
            const page = await t.get('/s/' + rid, { headers: cookie(asOwner) });
            assert.ok(page.text.includes('The review notes changed'));

            // clear: a field sent as null or [] is cleared, which is not the same as leaving it out
            const cleared = await write({ task: ref, ended_at: at('15'), summary: 'Version four.', outputs: [], cost_usd: null, proof: { review: null } });
            assert.strictEqual(cleared.json().revision, 4, cleared.text.slice(0, 200));
            now = await row();
            assert.deepStrictEqual(json(now.outputs), []);
            assert.strictEqual(now.cost_usd, null);
            assert.deepStrictEqual(json(now.proof), { tests: proof.tests, screenshots: proof.screenshots, review: null });
        });

        await check('the switch and the audience are read inside the update transaction, under a lock', async () => {
            const ref = { title: 'Ship the bound page', ref: 'tsk_bound' };
            const made = await write({ task: ref, visibility: 'public' });
            const bid = made.json().id;
            assert.strictEqual(await audienceOf(bid), 'public');
            const origTx = db.tx;
            const origPrepare = db.prepare;
            const seen = [];
            let armed = true;
            // The owner turns the switch off and that commits after the write has started, just before the update
            // takes its transaction: the update must see Off.
            db.tx = async (fn, opts) => {
                if (armed) { armed = false; await db.query('UPDATE report_session_defaults SET refresh_on_source = false WHERE owner_subject = $1', [OWNER]); }
                return origTx(fn, opts);
            };
            db.prepare = (text) => { seen.push({ text: String(text).replace(/\s+/g, ' '), inTx: db.inTransaction() }); return origPrepare(text); };
            try {
                const r = await write({ task: ref, ended_at: LATER, summary: 'Words the owner did not consent to.' });
                assert.strictEqual(r.json().revision, undefined, 'a switch turned off before the update locks wins');
                assert.strictEqual((await revisionsOf(bid)).length, 0);
                assert.notStrictEqual((await db.maybe('SELECT summary FROM report_sessions WHERE id = $1', [bid])).summary, 'Words the owner did not consent to.');

                await db.query('UPDATE report_session_defaults SET refresh_on_source = true WHERE owner_subject = $1', [OWNER]);
                seen.length = 0;
                const ok = await write({ task: ref, ended_at: LATER, summary: 'Words the owner allowed.' });
                assert.strictEqual(ok.json().revision, 1);
                const consent = seen.filter((q) => q.text.includes('refresh_on_source FROM report_session_defaults'));
                assert.ok(consent.length && consent.every((q) => q.inTx && /FOR SHARE/.test(q.text)), 'the switch is read only inside the transaction, locked');
                const share = seen.filter((q) => /FROM shares/.test(q.text));
                assert.ok(share.length && share.every((q) => q.inTx && /FOR SHARE/.test(q.text)), 'the audience is read inside the transaction, locked');
                assert.strictEqual(await audienceOf(bid), 'public', 'the audience is untouched');
            } finally {
                db.tx = origTx;
                db.prepare = origPrepare;
            }
        });

        await check('a stream that ends while the tool writes never replaces the tool report with the stream stand-in', async () => {
            const ref = { title: 'Ship the race page', ref: 'tsk_stream_race' };
            const made = await write({
                task: ref, visibility: 'public', outcome: 'failed', summary: 'What the tool really did.',
                proof: { tests: { passed: 3, failed: 1 }, screenshots: ['race.png'], review: { verdict: 'changes', notes: 'Fix the total.' } },
            });
            const rid = made.json().id;
            const before = await db.maybe('SELECT summary, outcome, timeline, outputs, proof, cost_usd, models FROM report_sessions WHERE id = $1', [rid]);
            const origPrepare = db.prepare;
            let armed = true;
            // Live's attachStream ran before the tool's insert was visible (two connections): its UPDATE found no row,
            // so writeStream goes on to write the stand-in, which then meets the tool's report.
            db.prepare = (text) => {
                const st = origPrepare(text);
                if (armed && /UPDATE report_sessions SET stream/.test(String(text))) {
                    armed = false;
                    return { run: async () => ({ rows: [], rowCount: 0 }), get: async () => undefined, all: async () => [] };
                }
                return st;
            };
            try {
                const r = await t.get('/internal/session-reports/stream', {
                    json: { source: 'codes', task_ref: ref.ref, ags_id: 'ags_race', owner: OWNER, task: ref, started_at: '2026-11-06T18:00:00.000Z', ended_at: '2026-11-06T19:30:00.000Z', worked_seconds: 5400, visibility: 'public' },
                    headers: { authorization: 'Bearer good' },
                });
                assert.ok(r.status < 300, r.text.slice(0, 200));
                assert.strictEqual(r.json().id, rid);
                assert.strictEqual(r.json().revision, undefined, 'the stand-in is not a newer version');
            } finally {
                db.prepare = origPrepare;
            }
            assert.ok(!armed, 'the race was taken');
            const after = await db.maybe('SELECT summary, outcome, timeline, outputs, proof, cost_usd, models FROM report_sessions WHERE id = $1', [rid]);
            assert.deepStrictEqual(after, before, 'the tool report is untouched');
            assert.strictEqual((await revisionsOf(rid)).length, 0);
            assert.strictEqual(await audienceOf(rid), 'public');
        });

        // A read that fails is not "none": the switch's read failing must not show an owner whose switch is On "Off",
        // and the revisions read failing must not show an updated report as one that was never updated.
        const failing = async (pattern, fn) => {
            const origPrepare = db.prepare;
            let hit = 0;
            db.prepare = (text) => {
                if (pattern.test(String(text).replace(/\s+/g, ' '))) { hit += 1; throw new Error('statement timeout'); }
                return origPrepare(text);
            };
            try { await fn(); } finally { db.prepare = origPrepare; }
            assert.ok(hit > 0, `the read ${pattern} was made and failed`);
        };

        await check('the switch read failing on /you never shows Off while it is On, and both choices still work', async () => {
            assert.strictEqual((await db.maybe('SELECT refresh_on_source FROM report_session_defaults WHERE owner_subject = $1', [OWNER])).refresh_on_source, true);
            await failing(/^SELECT refresh_on_source FROM report_session_defaults WHERE owner_subject = \?$/, async () => {
                const you = await t.get('/you', { headers: cookie(asOwner) });
                assert.strictEqual(you.status, 200);
                assert.ok(!you.text.includes('Updates from the tool: <b>Off</b>'), 'a failed read is not Off');
                assert.ok(you.text.includes('Updates from the tool: <b>could not be read right now</b>'), 'the page says it could not read it');
                assert.ok(you.text.includes('name="on" value="0"') && you.text.includes('name="on" value="1"'), 'Turn on and Turn off are both offered');
            });
            const off = await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=0', headers: { ...cookie(asOwner), ...sameOrigin } });
            assert.strictEqual(off.status, 303);
            assert.ok((await t.get('/you', { headers: cookie(asOwner) })).text.includes('Updates from the tool: <b>Off</b>'));
            await t.get('/api/v1/me/session-reports/refresh', { method: 'POST', body: 'on=1', headers: { ...cookie(asOwner), ...sameOrigin } });
        });

        await check('the revisions read failing on /s/:id says so, is not stored by a cache, and never passes for no updates', async () => {
            const ref = { title: 'Ship the outage page', ref: 'tsk_rev_outage' };
            const made = await write({ task: ref, visibility: 'public' });
            const oid = made.json().id;
            assert.strictEqual((await write({ task: ref, visibility: 'public', ended_at: LATER, summary: 'Updated words.' })).json().revision, 1);
            const ok = await t.get('/s/' + oid);
            assert.ok(ok.text.includes('Update 1'));
            assert.match(String(ok.headers.get('cache-control')), /public/);
            await failing(/FROM report_session_revisions WHERE report_id = \? ORDER BY/, async () => {
                const page = await t.get('/s/' + oid);
                assert.strictEqual(page.status, 200, 'the report still opens');
                assert.ok(page.text.includes('Updated words.'));
                assert.ok(page.text.includes('The list of updates to this report could not be read right now'), 'the page says the list could not be read');
                assert.strictEqual(String(page.headers.get('cache-control')), 'private, no-store', 'that page is never stored by a shared cache');
            });
        });

        await check('merged with main\'s erasure rule: an erased owner gets no update and no revision, in either form', async () => {
            const { markErased } = require('../server/identity/erased');
            const guarded = await db.many("SELECT c.relname AS name FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE g.tgname = 'report_refuse_erased' AND NOT g.tgisinternal");
            assert.ok(guarded.some((r) => r.name === 'report_session_revisions'), 'report_session_revisions has the report_refuse_erased trigger');
            const GONE = 'usr_QX4HYBR5JZCS6K0DTM1EV8N2FW';
            const ref = { title: 'Ship the erased page', ref: 'tsk_rev_erased' };
            const made = await write({ owner: GONE, task: ref });
            assert.strictEqual(made.status, 201, made.text.slice(0, 200));
            const rid = made.json().id;
            await t.ctx.sessionReports.setRefreshOnSource(GONE, true);
            // The erase lock comes before any row lock in the update, so an update and a deletion cannot deadlock.
            const seen = [];
            const origPrepare = db.prepare;
            db.prepare = function (sql, ...rest) { seen.push(String(sql)); return origPrepare.call(this, sql, ...rest); };
            try {
                const lockedFirst = await write({ owner: GONE, task: ref, ended_at: LATER, summary: 'Words before the erasure.' });
                assert.strictEqual(lockedFirst.json().revision, 1, lockedFirst.text.slice(0, 200));
            } finally { db.prepare = origPrepare; }
            const lockAt = seen.findIndex((q) => /pg_advisory_xact_lock_shared/.test(q));
            const rowAt = seen.findIndex((q) => /FROM report_sessions WHERE id = \? FOR UPDATE/.test(q));
            assert.ok(lockAt >= 0 && rowAt > lockAt, `the shared erase lock (${lockAt}) is taken before the report row lock (${rowAt})`);
            // The race: the tool's insert met its report (unique conflict), then the deletion's tombstone commits
            // before the update runs and the report row is still there. The update must not land or leave a revision.
            db.prepare = function (sql, ...rest) {
                if (/^SELECT id FROM report_sessions WHERE source = \? AND task_ref = \?$/.test(String(sql))) {
                    db.prepare = origPrepare;
                    const stmt = origPrepare.call(this, sql, ...rest);
                    return { ...stmt, get: async (...args) => { await t.ctx.store.tx((tx) => markErased(tx, [GONE])); return stmt.get(...args); } };
                }
                return origPrepare.call(this, sql, ...rest);
            };
            let again;
            try {
                again = await write({ owner: GONE, task: ref, ended_at: '2026-11-06T19:30:00.000Z', summary: 'Words after the erasure.' });
            } finally { db.prepare = origPrepare; }
            assert.strictEqual(again.json().revision, undefined, JSON.stringify(again.json()));
            assert.strictEqual((await db.maybe('SELECT summary FROM report_sessions WHERE id = $1', [rid])).summary, 'Words before the erasure.');
            assert.strictEqual((await revisionsOf(rid)).length, 1, 'no revision was added after the tombstone');
            for (const who of [GONE, `user:${GONE}`]) {
                await db.exec("INSERT INTO report_session_revisions (report_id, revision, owner, changes) VALUES ($1, 9, $2, '[]'::jsonb) ON CONFLICT DO NOTHING", [rid, who]);
            }
            assert.strictEqual((await revisionsOf(rid)).length, 1, 'a revision row naming the erased owner, bare or user:, is refused by the trigger');
        });
    } finally {
        await t.close();
    }
    done();
})();
