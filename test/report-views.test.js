'use strict';
/**
 * Report views (plan card 106): a signed-in person saves a named view of the site stats (sections and window), opens it
 * with its sources, downloads it as CSV or JSON, and shares it through openvibe-sdk/share, starting as Only me.
 *
 *   node test/report-views.test.js
 *
 * What this proves:
 *   - REPORT_REPORT_VIEWS is off by default: /reports does not exist;
 *   - a new view starts as Only me in its share row, and only the owner opens it: anyone else, signed in or out, gets
 *     the same 404 as a missing view, on the page and both downloads;
 *   - each section names its source and read time, and a section the source did not answer is left out, not a zero;
 *   - a cross-site form changes nothing, a shared reader cannot edit, and the owner's edits are saved;
 *   - Specific people and Anyone with the link open the view for exactly who they say.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');

const OWNER = 'usr_7M1EV8N2FW9P3GXAQ4HYBR5JZC';
const FRIEND = 'usr_EV8N2FW9P3GXAQ4HYBR5JZCS6K';
const STRANGER = 'usr_N2FW9P3GXAQ4HYBR5JZCS6K0DT';
const ORIGIN = 'https://openvibe.report';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const at = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: at, exp: at + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const asOwner = { cookie: `ov_token=${token({ sub: '7', subject_id: OWNER, username: 'goosely' })}` };
const asFriend = { cookie: `ov_token=${token({ sub: '8', subject_id: FRIEND, username: 'friend' })}` };
const asStranger = { cookie: `ov_token=${token({ sub: '9', subject_id: STRANGER, username: 'stranger' })}` };

const people = {
    friend: { subject: { type: 'user', id: FRIEND }, username: 'friend', display_name: 'friend', banned: false, deleted: false },
    goosely: { subject: { type: 'user', id: OWNER }, username: 'goosely', display_name: 'goosely', banned: false, deleted: false },
};
const shareNetwork = {
    async json({ path: p, query, json }) {
        if (p === '/internal/identity/resolve') {
            const found = people[String((query && query.username) || '').toLowerCase()];
            if (found) return found;
        }
        if (p === '/internal/identity/resolve-batch') {
            const results = {};
            for (const id of (json && json.subject_ids) || []) results[id] = Object.values(people).find((x) => x.subject.id === id) || null;
            return { results };
        }
        const err = new Error('not found'); err.status = 404; throw err;
    },
};

// The stats source answers page views by day and by site, and nothing for new accounts.
const stats = {
    generated_at: '2026-12-22T10:00:00.000Z',
    window_days: 30,
    totals: { pageviews: 300 },
    pageviews_daily: [{ day: '2026-12-20', n: 120 }, { day: '2026-12-21', n: 180 }],
    sites: [{ name: 'OpenVibe.Live', host: 'openvibe.live', pageviews: 250 }, { name: 'OpenVibe.Report', host: 'openvibe.report', pageviews: 50 }],
};

const formBody = (fields) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) for (const one of [].concat(v)) q.append(k, String(one));
    return q.toString();
};

(async () => {
    const sso = createSsoClient({
        site: 'report', baseUrl: ORIGIN, clientId: 'report', clientSecret: 'x',
        networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        log: { warn() {}, info() {}, log() {}, error() {} },
    });
    const off = await boot({ db: true, sso, data: { stats } });
    const t = await boot({ db: true, sso, shareNetwork, data: { stats }, env: { REPORT_REPORT_VIEWS: '1' } });
    const db = t.ctx.store.db;
    const post = (path, fields, headers = asOwner, origin = ORIGIN) => t.get(path, {
        method: 'POST', body: formBody(fields), headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) },
    });
    const share = (id, input) => t.get(`/api/v1/report-view/${id}/share`, { method: 'PUT', json: input, headers: { ...asOwner, 'x-requested-with': 'ov-share' } });
    let id;

    try {
        await check('off by default: /reports is not there', async () => {
            assert.strictEqual((await off.get('/reports', { headers: asOwner })).status, 404);
            const made = await off.get('/reports', { method: 'POST', body: formBody({ name: 'x', sections: 'visits' }), headers: { ...asOwner, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' } });
            assert.notStrictEqual(made.status, 303, 'nothing is made with the switch off');
        });

        await check('signed out: an invitation to sign in, never cached', async () => {
            const r = await t.get('/reports');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.ok(r.text.includes('/auth/login?next=%2Freports'));
        });

        await check('a cross-site form makes nothing', async () => {
            const r = await post('/reports', { name: 'Sneaky', sections: 'visits', days: '30' }, asOwner, 'https://evil.example');
            assert.strictEqual(r.status, 403);
            assert.strictEqual((await db.many('SELECT id FROM report_views')).length, 0);
        });

        await check('a view without a section is refused in plain words', async () => {
            const r = await post('/reports', { name: 'Empty', days: '30' });
            assert.strictEqual(r.status, 422);
            assert.ok(r.text.includes('Pick at least one section.'));
        });

        await check('the owner saves a view; it starts as Only me', async () => {
            const r = await post('/reports', { name: 'Traffic this month', sections: ['visits', 'accounts', 'sites'], days: '30' });
            assert.strictEqual(r.status, 303, r.text.slice(0, 200));
            id = r.headers.get('location').replace('/reports/', '');
            assert.match(id, /^rpv_[0-9A-HJKMNP-TV-Z]{26}$/);
            const row = await db.maybe('SELECT audience FROM shares WHERE service = $1 AND kind = $2 AND resource_id = $3', ['report', 'report-view', id]);
            assert.strictEqual(row && row.audience, 'private', 'the share row says Only me');
            const list = await t.get('/reports', { headers: asOwner });
            assert.ok(list.text.includes('Traffic this month') && list.text.includes('Only you'), 'the list names it and who can open it');
        });

        await check('the owner\'s page: numbers, sources with read time, a missing section left out, the Share sheet', async () => {
            const r = await t.get('/reports/' + id, { headers: asOwner });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.headers.get('cache-control'), 'private, no-store');
            assert.match(r.text, /<meta name="robots" content="noindex, nofollow">/);
            assert.ok(r.text.includes('OpenVibe.Network site stats') && r.text.includes('read 2026-12-22 10:00 UTC'), 'each section names its source and read time');
            assert.ok(r.text.includes('/api/v1/stats?days=30'));
            assert.ok(r.text.includes('The source did not answer for this section'), 'new accounts are absent, not zero');
            assert.ok(r.text.includes('OpenVibe.Live') && r.text.includes('180'));
            assert.ok(r.text.includes('data-kind="report-view"') && r.text.includes(`data-id="${id}"`), 'the owner gets the access sheet');
            assert.ok(r.text.includes('Only you can open this view'));
            assert.ok(r.text.includes(`action="/reports/${id}"`), 'and the editor');
        });

        await check('the CSV and JSON carry the same numbers and their source', async () => {
            const csv = await t.get(`/reports/${id}.csv`, { headers: asOwner });
            assert.strictEqual(csv.status, 200);
            assert.match(csv.headers.get('content-type'), /^text\/csv/);
            assert.strictEqual(csv.headers.get('cache-control'), 'private, no-store');
            const lines = csv.text.trim().split('\r\n');
            assert.strictEqual(lines[0], 'section,date,site,value,source,read_at');
            assert.ok(lines.includes('visits,2026-12-21,,180,https://openvibe.report/api/v1/stats?days=30,2026-12-22T10:00:00.000Z'));
            assert.ok(lines.includes('sites,,OpenVibe.Live,250,https://openvibe.report/api/v1/stats?days=30,2026-12-22T10:00:00.000Z'));
            assert.ok(!lines.some((l) => l.startsWith('accounts,')), 'an unanswered section has no rows, not zeros');
            const json = await t.get(`/reports/${id}.json`, { headers: asOwner });
            const doc = json.json();
            assert.strictEqual(doc.name, 'Traffic this month');
            assert.deepStrictEqual(doc.sections.map((s) => [s.key, s.answered]), [['visits', true], ['accounts', false], ['sites', true]]);
            assert.strictEqual(doc.sections[0].source.read_at, '2026-12-22T10:00:00.000Z');
        });

        await check('Only me: everyone else gets the 404 a missing view gets', async () => {
            for (const headers of [asFriend, asStranger, {}]) {
                for (const suffix of ['', '.csv', '.json']) assert.strictEqual((await t.get(`/reports/${id}${suffix}`, { headers })).status, 404, `${suffix || 'page'} is hidden`);
            }
            assert.strictEqual((await t.get('/reports/rpv_01JAN2C3D4E5F6G7H8J9K0MNPS', { headers: asOwner })).status, 404);
        });

        await check('Specific people: the friend reads it, cannot change it; a stranger still gets a 404', async () => {
            const s = await share(id, { audience: 'people', members: [{ name: 'friend', role: 'viewer' }] });
            assert.strictEqual(s.status, 200, s.text.slice(0, 300));
            assert.strictEqual(s.json().title, 'Traffic this month', 'the sheet names the view');
            const friend = await t.get('/reports/' + id, { headers: asFriend });
            assert.strictEqual(friend.status, 200);
            assert.ok(!friend.text.includes('data-kind="report-view"') && !friend.text.includes(`action="/reports/${id}"`), 'no access sheet and no editor');
            assert.strictEqual((await t.get(`/reports/${id}.csv`, { headers: asFriend })).status, 200);
            assert.strictEqual((await t.get('/reports/' + id, { headers: asStranger })).status, 404);
            const edit = await post('/reports/' + id, { name: 'Taken over', sections: 'visits', days: '7' }, asFriend);
            assert.strictEqual(edit.status, 404);
            assert.strictEqual((await db.maybe('SELECT name FROM report_views WHERE id = $1', [id])).name, 'Traffic this month');
            assert.ok((await t.get('/reports/' + id, { headers: asOwner })).text.includes('You and 1 other person can open this view'));
        });

        await check('Anyone with the link: a signed-out reader opens it too', async () => {
            assert.strictEqual((await share(id, { audience: 'link' })).status, 200);
            assert.strictEqual((await t.get('/reports/' + id)).status, 200);
            assert.strictEqual((await share(id, { audience: 'private' })).status, 200);
            assert.strictEqual((await t.get('/reports/' + id)).status, 404, 'and back to Only me closes it at once');
        });

        await check('the owner changes the name, sections and window', async () => {
            const r = await post('/reports/' + id, { name: 'Last week by site', sections: 'sites', days: '7' });
            assert.strictEqual(r.status, 303);
            const row = await db.maybe('SELECT name, sections, days FROM report_views WHERE id = $1', [id]);
            assert.deepStrictEqual([row.name, row.sections, Number(row.days)], ['Last week by site', 'sites', 7]);
            const page = await t.get('/reports/' + id, { headers: asOwner });
            assert.ok(page.text.includes('/api/v1/stats?days=7') && !page.text.includes('Page views by day</h2>'));
            const bad = await post('/reports/' + id, { name: '', sections: 'sites', days: '7' });
            assert.strictEqual(bad.status, 422);
            assert.ok(bad.text.includes('Give the view a name.'));
        });
    } finally {
        await t.close();
        await off.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
