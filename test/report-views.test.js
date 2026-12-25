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
 *   - Specific people and Anyone with the link open the view for exactly who they say;
 *   - a share lookup that failed is said as not known, never as Only me;
 *   - the same new-view form sent twice makes one view;
 *   - a person whose account was erased (a session still open after the deletion) saves no view and no share row.
 */
const assert = require('assert');
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done } = require('./helpers/boot');

const OWNER = 'usr_7M1EV8N2FW9P3GXAQ4HYBR5JZC';
const FRIEND = 'usr_EV8N2FW9P3GXAQ4HYBR5JZCS6K';
const STRANGER = 'usr_N2FW9P3GXAQ4HYBR5JZCS6K0DT';
const ERASED = 'usr_P3GXAQ4HYBR5JZCS6K0DTM1EV8';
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
const asErased = { cookie: `ov_token=${token({ sub: '10', subject_id: ERASED, username: 'gone' })}` };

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

        await check('a share lookup that failed says who can open it is not known, never Only me', async () => {
            assert.strictEqual((await share(id, { audience: 'link' })).status, 200);
            // The sharing system's row read fails (a timeout, a database hiccup); the row itself still says link.
            const maybe = db.maybe;
            db.maybe = function (sql, ...rest) {
                if (/SELECT audience, revision FROM shares/.test(String(sql))) return Promise.reject(new Error('statement timeout'));
                return maybe.call(this, sql, ...rest);
            };
            try {
                const page = await t.get('/reports/' + id, { headers: asOwner });
                assert.strictEqual(page.status, 200);
                assert.ok(!page.text.includes('Only you can open this view'), 'a failed lookup is not said as Only me');
                assert.ok(page.text.includes('Who can open it is not known just now'));
                const list = await t.get('/reports', { headers: asOwner });
                assert.ok(list.text.includes('Who can open it is not known just now') && !list.text.includes('Only you'), 'nor on the list');
            } finally {
                db.maybe = maybe;
            }
            assert.ok((await t.get('/reports/' + id, { headers: asOwner })).text.includes('Anyone with the link can open this view'), 'and the row read again says link');
            assert.strictEqual((await share(id, { audience: 'private' })).status, 200);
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

        await check('a name with a NUL or a long emoji tail is saved clean, never a database error on the page', async () => {
            const nul = await post('/reports', { name: 'Week\u0000ly', sections: 'visits', days: '7' });
            assert.strictEqual(nul.status, 303, nul.text.slice(0, 300));
            const made = nul.headers.get('location').replace('/reports/', '');
            assert.strictEqual((await db.maybe('SELECT name FROM report_views WHERE id = $1', [made])).name, 'Week ly');
            const long = 'x'.repeat(79) + '\u{1F600}' + 'y';
            const cut = await post('/reports', { name: long, sections: 'visits', days: '7' });
            assert.strictEqual(cut.status, 303);
            const kept = (await db.maybe('SELECT name FROM report_views WHERE id = $1', [cut.headers.get('location').replace('/reports/', '')])).name;
            assert.strictEqual(kept, 'x'.repeat(79) + '\u{1F600}', 'eighty characters, the emoji whole');
            const edit = await post('/reports/' + made, { name: 'Again\u0000', sections: 'visits', days: '7' });
            assert.strictEqual(edit.status, 303);
        });

        await check('a database failure while saving says so plainly and shows none of its text', async () => {
            await db.exec(`CREATE FUNCTION rv_probe_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'internal detail xyzzy'; END $$;
                CREATE TRIGGER rv_probe_fail BEFORE INSERT OR UPDATE ON report_views FOR EACH ROW EXECUTE FUNCTION rv_probe_fail()`);
            try {
                const made = await post('/reports', { name: 'Fails', sections: 'visits', days: '7' });
                assert.strictEqual(made.status, 503);
                assert.ok(made.text.includes('could not be saved just now') && !made.text.includes('xyzzy'), 'a plain sentence, not the database text');
                const changed = await post('/reports/' + id, { name: 'Fails too', sections: 'visits', days: '7' });
                assert.strictEqual(changed.status, 503);
                assert.ok(!changed.text.includes('xyzzy'));
            } finally {
                await db.exec('DROP TRIGGER rv_probe_fail ON report_views; DROP FUNCTION rv_probe_fail()');
            }
        });

        await check('a share row that failed to register at create is made when the owner opens the view', async () => {
            await db.exec(`CREATE FUNCTION rv_probe_noshare() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'shares down'; END $$;
                CREATE TRIGGER rv_probe_noshare BEFORE INSERT ON shares FOR EACH ROW WHEN (NEW.kind = 'report-view') EXECUTE FUNCTION rv_probe_noshare()`);
            let made;
            try {
                const r = await post('/reports', { name: 'Unshared at first', sections: 'visits', days: '7' });
                assert.strictEqual(r.status, 303, 'the view itself is saved');
                made = r.headers.get('location').replace('/reports/', '');
            } finally {
                await db.exec('DROP TRIGGER rv_probe_noshare ON shares; DROP FUNCTION rv_probe_noshare()');
            }
            const rowOf = () => db.maybe('SELECT audience FROM shares WHERE service = $1 AND kind = $2 AND resource_id = $3', ['report', 'report-view', made]);
            assert.strictEqual(await rowOf(), null, 'registration failed');
            assert.strictEqual((await t.get('/reports/' + made)).status, 404, 'still Only me to everyone else');
            assert.strictEqual((await t.get('/reports/' + made, { headers: asOwner })).status, 200);
            assert.strictEqual((await rowOf()).audience, 'private', 'the owner opening it made the row, as Only me');
            assert.strictEqual((await share(made, { audience: 'link' })).status, 200, 'and its Share sheet works');
            assert.strictEqual((await t.get('/reports/' + made)).status, 200);
        });

        await check('the same form sent twice (a double click, a retry after a timeout) makes one view', async () => {
            const form = await t.get('/reports', { headers: asOwner });
            const key = (form.text.match(/name="key" value="([0-9A-Z]{26})"/) || [])[1];
            assert.ok(key, 'the new-view form carries a one-time key');
            const fields = { key, name: 'Sent twice', sections: ['visits', 'sites'], days: '90' };
            const first = await post('/reports', fields);
            const [second, third] = await Promise.all([post('/reports', fields), post('/reports', fields)]);
            assert.deepStrictEqual([first.status, second.status, third.status], [303, 303, 303]);
            assert.strictEqual(second.headers.get('location'), first.headers.get('location'), 'the repeat answers the view the first send made');
            assert.strictEqual(third.headers.get('location'), first.headers.get('location'));
            assert.strictEqual((await db.many("SELECT id FROM report_views WHERE name = 'Sent twice'")).length, 1, 'one view, not three');
            // The same key with other choices is an old form filled in anew (the back button): its own new view.
            const other = await post('/reports', { ...fields, name: 'Filled in anew' });
            assert.strictEqual(other.status, 303);
            assert.notStrictEqual(other.headers.get('location'), first.headers.get('location'));
            assert.strictEqual((await db.many("SELECT id FROM report_views WHERE name = 'Filled in anew'")).length, 1);
            // A refused form comes back with the key it was sent with.
            const refused = await post('/reports', { key, name: 'No sections', days: '7' });
            assert.strictEqual(refused.status, 422);
            assert.ok(refused.text.includes(`name="key" value="${key}"`));
        });

        await check('an erased account saves nothing: no view, no share row, a plain sentence (migrations/0023, 0025)', async () => {
            // The account deletion ran (server/identity/account-data.js) while this person's session was still open.
            await require('../server/identity/erased').markErased(db, [ERASED]);
            const r = await post('/reports', { name: 'After the deletion', sections: 'visits', days: '7' }, asErased);
            assert.strictEqual(r.status, 503, r.text.slice(0, 200));
            assert.ok(r.text.includes('could not be saved just now'));
            assert.strictEqual(await db.value('SELECT COUNT(*)::int FROM report_views WHERE owner = ANY($1::text[])', [[ERASED, `user:${ERASED}`]]), 0, 'no view row');
            assert.strictEqual(await db.value("SELECT COUNT(*)::int FROM shares WHERE kind = 'report-view' AND owner_subject->>'id' = $1", [ERASED]), 0, 'no share row');
            // A view moved onto the erased owner is refused the same way; the owner's own views still save.
            await db.exec('UPDATE report_views SET owner = $1 WHERE id = $2', [ERASED, id]);
            assert.strictEqual((await db.maybe('SELECT owner FROM report_views WHERE id = $1', [id])).owner, OWNER);
            assert.strictEqual((await post('/reports', { name: 'Still mine', sections: 'visits', days: '7' })).status, 303);
        });
    } finally {
        await t.close();
        await off.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
