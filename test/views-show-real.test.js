'use strict';
// "Show my real numbers" (plan views-analytics-1216): the creator's plain switch on /views. Off by default; when on,
// anyone can see the real numbers on the creator's public page /u/<name>, and turning it off hides them again.
// The subject is always the signed-in session's; cross-site posts are refused; a source that does not answer leaves
// the view numbers out, never invented. The store is a real migrated PGlite, so the switch is tested where it lives.
//   node test/views-show-real.test.js
const assert = require('assert');
const publicCount = (views) => `<b>Public views</b><span class="rp-vw-step-n">${views}</span>`;
const activityRow = (html, label) => {
    const start = html.indexOf(`<b>${label}</b><span class="rp-vw-step-n">`);
    return start === -1 ? '' : html.slice(start, html.indexOf('</div>', start));
};
const crypto = require('crypto');
const { createSsoClient } = require('openvibe-sdk/sso');
const { boot, check, done, stubFetch } = require('./helpers/boot');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'test' });
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ iss: 'https://openvibe.network', aud: ['openvibe.network'], iat: now, exp: now + 600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${sig}`;
}
const MAKER = 'usr_01J0000000000000000000000A';
const OTHER = 'usr_01J0000000000000000000000B';
const maker = token({ sub: '7', subject_id: MAKER, username: 'maker', display_name: 'Maker' });
const someone = token({ sub: '8', subject_id: OTHER, username: 'someone', display_name: 'Someone' });
const newMaker = token({ sub: '9', subject_id: OTHER, username: 'maker', display_name: 'New Maker' });
const badHandle = token({ sub: '10', subject_id: MAKER, username: 'not a handle!', display_name: 'Maker' });

const TOTALS = { views: 500, impressions: 1000, previews: 80, opens: 20, plays: 300, bot_views: 25, watched: 100, people: 80, engaged: 40, completed: 10, watch_seconds: 7260, avg_watch_seconds: 72.6 };
const PREV = { views: 400, impressions: 900, previews: 60, opens: 10, plays: 200, bot_views: 20, watched: 50, people: 40, engaged: 20, completed: 5, watch_seconds: 3600, avg_watch_seconds: 72 };
const DAILY = [{ day: '2026-12-14', views: 100, watched: 20, bot_views: 4 }, { day: '2026-12-15', views: 150, watched: 30, bot_views: 6 }, { day: '2026-12-16', views: 250, watched: 50, bot_views: 8 }];

function fakeViews() {
    const state = { down: false, beforeAggregate: null };
    const asked = [];
    return {
        state, asked,
        async aggregate(q, opts) {
            if (state.beforeAggregate) { const hook = state.beforeAggregate; state.beforeAggregate = null; await hook(q); }
            const merged = { ...q, ...((opts && opts.extra) || {}) };
            asked.push({ ...merged, real: !!(opts && opts.real) });
            if (state.down) return null;
            const window = { from: '2026-12-10', to: '2026-12-16', real: true };
            if (q.offset_days) return { ...window, rows: [{ id: 'x', creator: MAKER }], totals: PREV };
            if (q.scope === 'creator') return {
                ...window,
                rows: [{ id: q.id }],
                totals: q.id === MAKER ? TOTALS : { ...TOTALS, views: 1000, watched: 100, people: 10, engaged: 5, completed: 2 },
                daily: DAILY,
                ...(q.by_agent ? { bots: [{ agent: 'GPTBot', views: 4 }] } : {}),
                ...(merged.by_hour ? { hours: [] } : {}),
                ...(merged.people ? { people: { total: 80, new: 50, returning: 30 } } : {}),
                ...(merged.by_kind ? { by_kind: [{ service: 'live', kind: 'clip', views: 300, people: 50, watched: 60 }] } : {}),
            };
            if (q.scope === 'site') return { ...window, rows: [{ id: 'live', site: 'openvibe.live', views: 300, people: 50 }], totals: TOTALS };
            if (q.scope === 'item') return { ...window, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', creator: MAKER, views: 300, people: 50, watched: 60 }], totals: TOTALS };
            return null;
        },
        async retention() { return null; },
        top: async () => null, creator: async () => null, site: async () => null, counts: async () => ({}),
    };
}

(async () => {
    const sso = createSsoClient({ site: 'report', baseUrl: 'https://openvibe.report', clientId: 'report', clientSecret: 'x', networkUrl: 'https://openvibe.network', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    const viewsData = fakeViews();
    let active = {
        maker: { subject_id: MAKER, current: 'maker', display_name: 'Maker' },
        someone: { subject_id: OTHER, current: 'someone', display_name: 'Someone' },
    };
    const fallback = stubFetch();
    let resolveQueue = [];
    const fetchImpl = async (url, options) => {
        const path = new URL(String(url)).pathname;
        const m = /^\/api\/v1\/users\/names\/([^/]+)$/.exec(path);
        if (m) {
            if (resolveQueue.length) return Response.json(resolveQueue.shift());
            const value = active[decodeURIComponent(m[1]).toLowerCase()];
            return value ? Response.json(value) : new Response(null, { status: 404 });
        }
        return fallback(url, options);
    };
    const t = await boot({ db: true, sso, viewsData, fetchImpl, now: () => Date.UTC(2026, 11, 17, 12, 0, 0) });
    const as = (tok) => ({ headers: { cookie: `ov_token=${tok}` } });
    const form = (tok, body) => ({ headers: { ...as(tok).headers, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: 'https://openvibe.report' }, method: 'POST', body });
    try {
        await check('off by default: the switch is a plain form, signed out cannot post, and /u shows no view numbers', async () => {
            const page = await t.get('/views?days=7', as(maker));
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('id="rp-show-real"') && page.text.includes('action="/views/show-real"'), 'the switch form is on the creator views page');
            assert.ok(page.text.includes('Show my real numbers') && page.text.includes('Only you and admins'), 'plain wording and the off state');
            assert.ok(page.text.includes(`href="/u/maker"`), 'it names the public page the switch changes');
            assert.ok(!/name="show_real" value="true" checked/.test(page.text), 'unchecked by default');
            const cross = await t.get('/views/show-real', { method: 'POST', headers: { ...as(maker).headers, 'content-type': 'application/x-www-form-urlencoded' }, body: 'show_real=true' });
            assert.strictEqual(cross.status, 403, 'a cross-site post is refused');
            // Sibling subdomains are same-site, not same-origin: the consent route must refuse them too.
            const sibling = await t.get('/views/show-real', { method: 'POST', headers: { ...as(maker).headers, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-site', origin: 'https://other.openvibe.report' }, body: 'show_real=true' });
            assert.strictEqual(sibling.status, 403, 'a same-site sibling origin is refused');
            const missingOrigin = await t.get('/views/show-real', { method: 'POST', headers: { ...as(maker).headers, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: 'show_real=true' });
            assert.strictEqual(missingOrigin.status, 403, 'an absent Origin is refused');
            assert.strictEqual((await t.get('/u/maker')).status, 404, 'refused posts left consent off');
            const out = await t.get('/views/show-real', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: 'show_real=true' });
            assert.strictEqual(out.status, 303);
            assert.strictEqual(out.headers.get('location'), '/auth/login?next=%2Fviews');
            const before = viewsData.asked.length;
            const pub = await t.get('/u/maker');
            assert.strictEqual(pub.status, 404, 'nothing is public before the switch is turned on');
            assert.strictEqual(viewsData.asked.length, before, 'no view numbers are read for a private page');
            assert.ok(!pub.text.includes('rp-u-views') && !pub.text.includes(publicCount(500)) && !pub.text.includes('80 people:'));
        });

        await check('turning it on publishes the real numbers on /u/<name>, with the public views beside them', async () => {
            const post = await t.get('/views/show-real', form(maker, 'days=7&show_real=false&show_real=true'));
            assert.strictEqual(post.status, 303);
            assert.strictEqual(post.headers.get('location'), '/views?days=7');
            const page = await t.get('/views?days=7', as(maker));
            assert.ok(/name="show_real" value="true" checked/.test(page.text), 'the switch reads back on');
            assert.ok(page.text.includes('Public now at /u/maker'), 'the page says where the numbers are public');
            const pub = await t.get('/u/maker');
            assert.strictEqual(pub.status, 200);
            assert.strictEqual(pub.headers.get('cache-control'), 'private, no-store');
            assert.match(pub.headers.get('content-type') || '', /^text\/html/);
            assert.match(pub.text, /<meta name="robots" content="index, follow">/);
            assert.ok(pub.text.includes('id="rp-u-views"') && pub.text.includes('Views, opened up'), 'the public views section');
            assert.ok(pub.text.includes('chose to show their real view numbers'), 'the page says the creator chose this');
            assert.ok(pub.text.includes(publicCount(500)), 'public view count is shown');
            assert.match(activityRow(pub.text, 'Watched'), />100<\/span>.*▲ 100%/, 'the opted-in count and its trend stay public');
            for (const [label, count] of [['Seen in feeds', '1,000'], ['Engaged', '40'], ['Finished', '10']]) {
                assert.ok(activityRow(pub.text, label).includes(`>${count}</span>`), `keeps the prior public ${label} count`);
            }
            assert.match(activityRow(pub.text, 'Crawler views'), />25<\/span>$/, 'only the already-shared crawler count');
            assert.match(activityRow(page.text, 'Crawler views'), />25<\/span>.*▲ 25%/, 'the owner still sees the crawler trend');
            const api = await t.get('/api/v1/views/me?days=7', as(maker));
            assert.strictEqual(api.status, 200);
            const { totals, change_pct: previousChange } = api.json();
            for (const [key, label, count, trend] of [
                ['previews', 'Previews', 80, 33.3], ['opens', 'Opens', 20, 100], ['plays', 'Plays', 300, 50],
            ]) {
                assert.ok(activityRow(page.text, label).includes(`>${count}</span><span class="rp-pill is-up" title="Against the period before">▲ ${trend}%`), `owner sees the exact ${label} count and trend`);
                assert.strictEqual(activityRow(pub.text, label), '', `the existing opt-in does not publish ${label} or its trend`);
                assert.deepStrictEqual([totals[key], previousChange[key]], [count, trend], `owner API keeps ${label}`);
            }
            assert.doesNotMatch(pub.text, /of the step before|seen without staying|public views was someone who really watched/);
            assert.ok(pub.text.includes('80 people: 50 new, 30 came back within 30 days'), 'the people split is there');
            assert.ok(pub.text.includes('<b>Watched per impression</b> 10%') && pub.text.includes('<b>Completion</b> 12.5%'), 'the rates are there');
            assert.ok(pub.text.includes('Public views vs real watchers') && pub.text.includes('<b>5 public views per watch</b>'), 'the inflation ratio is there');
            assert.ok(pub.text.includes('OpenVibe.Live') && pub.text.includes('Clip'), 'by site and by kind are there');
            assert.ok(pub.text.includes('The creator chose to share this side with everyone.'), 'the honesty note says it is shared');
            assert.ok(!pub.text.includes('Only you and admins see this side.'), 'never the private-only wording on a shared page');
            assert.ok(pub.text.includes('@maker'), 'names the creator');
            assert.ok(viewsData.asked.some((q) => q.scope === 'creator' && q.id === MAKER && q.real === true), 'Media is read as the first-party service for the opted-in creator');
            assert.strictEqual((await t.get('/api/v1/u/maker/stats')).status, 404, 'the public stats API contract is unchanged');
        });

        await check('another person cannot switch it off or read it as their own; off hides it again', async () => {
            const other = await t.get('/views/show-real', form(someone, 'show_real=false'));
            assert.strictEqual(other.status, 303);
            assert.strictEqual(other.headers.get('location'), '/views');
            assert.strictEqual((await t.get('/u/maker')).status, 200, 'someone else\'s post did not change maker\'s switch');
            assert.strictEqual((await t.get('/u/someone')).status, 404, 'someone never turned theirs on');
            const off = await t.get('/views/show-real', form(maker, 'show_real=false'));
            assert.strictEqual(off.status, 303);
            const page = await t.get('/views', as(maker));
            assert.ok(!/name="show_real" value="true" checked/.test(page.text), 'the switch reads back off');
            assert.ok(page.text.includes('Only you and admins'));
            const pub = await t.get('/u/maker');
            assert.strictEqual(pub.status, 404, 'turning it off hides the public view numbers');
            assert.ok(!pub.text.includes('rp-u-views') && !pub.text.includes(publicCount(500)));
        });

        await check('Media down: the opted-in page says the numbers did not answer, never invents a zero', async () => {
            await t.get('/views/show-real', form(maker, 'show_real=true'));
            viewsData.state.down = true;
            const pub = await t.get('/u/maker');
            assert.strictEqual(pub.status, 200);
            assert.ok(pub.text.includes('id="rp-u-views"') && pub.text.includes('The view numbers did not answer just now.'));
            assert.ok(!pub.text.includes(publicCount(500)) && !pub.text.includes('80 people:'), 'no fabricated numbers while Media is down');
            viewsData.state.down = false;
            assert.ok((await t.get('/u/maker')).text.includes(publicCount(500)), 'numbers return once Media answers again');
        });

        await check('rename and handle reuse keep consent with the verified Network subject', async () => {
            // Maker renames to makerdev; the old handle stops resolving to them.
            active = { makerdev: { subject_id: MAKER, current: 'makerdev', display_name: 'Maker Dev' }, someone: active.someone };
            assert.strictEqual((await t.get('/u/maker')).status, 404, 'the old handle no longer shows the creator');
            const renamed = await t.get('/u/makerdev');
            assert.strictEqual(renamed.status, 200);
            assert.ok(renamed.text.includes(publicCount(500)) && renamed.text.includes('@makerdev'), 'the new handle resolves to the same subject and consent');
            // Maker's old handle is reused by another person (someone, now signing in as maker).
            active.maker = { subject_id: OTHER, current: 'maker', display_name: 'New Maker' };
            delete active.someone;
            const reused = await t.get('/u/maker');
            assert.strictEqual(reused.status, 404, 'the reused handle carries no consent from the old subject');
            assert.ok(!reused.text.includes('rp-u-views') && !reused.text.includes(publicCount(500)), 'a reused handle never shows the old subject’s analytics');
            assert.ok((await t.get('/u/makerdev')).text.includes(publicCount(500)), 'makerdev still shows maker\'s consented numbers');
            // The new holder of the old handle opts in; the old subject's cached row must not block their save.
            const optIn = await t.get('/views/show-real', form(newMaker, 'show_real=true'));
            assert.strictEqual(optIn.status, 303);
            assert.strictEqual(optIn.headers.get('location'), '/views');
            const theirPage = await t.get('/u/maker');
            assert.strictEqual(theirPage.status, 200);
            assert.ok(theirPage.text.includes('New Maker') && theirPage.text.includes('id="rp-u-views"'), 'the new subject gets their own consented page');
            assert.ok(await t.ctx.viewVisibility.publicForSubject(OTHER), 'consent is stored by subject for the new holder');
            assert.ok(await t.ctx.viewVisibility.publicForSubject(MAKER), 'and the original subject still has theirs');
        });

        await check('opt-out works after a rename, and a failed save is surfaced instead of pretending it worked', async () => {
            // Maker's session subject turns it off after the rename; the cached handle refresh is irrelevant.
            const off = await t.get('/views/show-real', form(maker, 'show_real=false'));
            assert.strictEqual(off.status, 303);
            assert.strictEqual(off.headers.get('location'), '/views');
            assert.strictEqual((await t.get('/u/makerdev')).status, 404, 'makerdev hides the numbers again after opt-out');
            assert.strictEqual((await t.get('/u/maker')).status, 200, 'the other subject\'s consent is untouched');
            const original = t.ctx.viewVisibility.set;
            t.ctx.viewVisibility.set = async () => { throw new Error('database down'); };
            try {
                const failed = await t.get('/views/show-real', form(newMaker, 'days=7&show_real=false'));
                assert.strictEqual(failed.status, 303);
                assert.match(failed.headers.get('location') || '', /^\/views\?days=7&error=/, 'a failed save says so instead of redirecting as success');
                const page = await t.get(failed.headers.get('location'), as(newMaker));
                assert.ok(page.text.includes('Your setting could not be saved. Try again.'), 'the views page shows the save error');
                assert.ok(/name="show_real" value="true" checked/.test(page.text), 'the switch still shows the real saved state');
                assert.strictEqual((await t.get('/u/maker')).status, 200, 'the failed save changed nothing');
            } finally {
                t.ctx.viewVisibility.set = original;
            }
        });

        await check('a valid subject can revoke without a usable handle', async () => {
            await t.ctx.viewVisibility.set({ user: { subject_id: MAKER, username: 'makerdev', display_name: 'Maker Dev' }, showReal: true });
            assert.strictEqual(await t.ctx.viewVisibility.settingForOwner({ subject_id: MAKER }), true, 'consent is on');
            const off = await t.get('/views/show-real', form(badHandle, 'show_real=false'));
            assert.strictEqual(off.status, 303);
            assert.strictEqual(off.headers.get('location'), '/views', 'revoking with an unusable handle succeeds, without a save error');
            assert.strictEqual(await t.ctx.viewVisibility.settingForOwner({ subject_id: MAKER }), false, 'a valid subject can always turn their real numbers off');
        });

        await check("a mutable handle is resolved once per /u page, so one person's page never carries another's analytics", async () => {
            // Set up a public me-stats snapshot for subject A under the handle 'maker'.
            await t.ctx.meStats.setPublished({
                user: { id: 7, subject_id: MAKER, username: 'maker', display_name: 'Maker' },
                token: maker, days: 7, published: { sites: true },
            });
            await t.ctx.viewVisibility.set({ user: { subject_id: MAKER, username: 'maker', display_name: 'Maker' }, showReal: true });
            await t.ctx.viewVisibility.set({ user: { subject_id: OTHER, username: 'maker', display_name: 'New Maker' }, showReal: true });
            // The handle resolver races: 'maker' resolves to A on the first lookup and to B on any second lookup.
            resolveQueue = [
                { subject_id: MAKER, current: 'maker', display_name: 'Maker' },
                { subject_id: OTHER, current: 'maker', display_name: 'New Maker' },
                { subject_id: OTHER, current: 'maker', display_name: 'New Maker' },
            ];
            const page = await t.get('/u/maker');
            assert.strictEqual(page.status, 200);
            assert.strictEqual(resolveQueue.length, 2, 'the handle was resolved exactly once');
            assert.ok(page.text.includes('id="rp-u-views"') && page.text.includes(publicCount(500)), 'A\'s page carries A\'s analytics');
            assert.ok(!page.text.includes(publicCount('1,000')), 'B\'s analytics never appear on A\'s page');
            resolveQueue = [];
        });

        await check('Media down still shows the switch and saves a revocation during the outage', async () => {
            await t.ctx.viewVisibility.set({ user: { subject_id: MAKER, username: 'makerdev', display_name: 'Maker Dev' }, showReal: true });
            viewsData.state.down = true;
            const page = await t.get('/views?days=7', as(maker));
            assert.strictEqual(page.status, 503, 'the view numbers are still reported unavailable');
            assert.ok(page.text.includes('id="rp-show-real"') && page.text.includes('action="/views/show-real"'), 'the opt-out switch stays available during a Media outage');
            assert.ok(/name="show_real" value="true" checked/.test(page.text), 'the switch reflects the saved consent');
            assert.ok(!page.text.includes('Nothing of yours was counted'), 'never invents an empty count during the outage');
            const off = await t.get('/views/show-real', form(maker, 'days=7&show_real=false'));
            assert.strictEqual(off.status, 303);
            assert.strictEqual(off.headers.get('location'), '/views?days=7', 'revocation saves without a Media error');
            assert.strictEqual(await t.ctx.viewVisibility.settingForOwner({ subject_id: MAKER }), false, 'consent was revoked during the outage');
            const after = await t.get('/views?days=7', as(maker));
            assert.strictEqual(after.status, 503);
            assert.ok(!/name="show_real" value="true" checked/.test(after.text), 'the switch reads back off after the outage save');
            viewsData.state.down = false;
        });

        await check('consent revoked while the views read is in flight is rechecked before sending', async () => {
            // Doc branch (/u): a published stats page keeps its published sections but drops the revoked real numbers.
            await t.ctx.viewVisibility.set({ user: { subject_id: MAKER, username: 'maker', display_name: 'Maker' }, showReal: true });
            active.maker = { subject_id: MAKER, current: 'maker', display_name: 'Maker' };
            viewsData.state.beforeAggregate = async () => {
                await t.ctx.viewVisibility.set({ user: { subject_id: MAKER, username: 'maker', display_name: 'Maker' }, showReal: false });
            };
            const pub = await t.get('/u/maker');
            assert.strictEqual(pub.status, 200);
            assert.ok(pub.text.includes('id="rp-u-sites"'), 'published stats still render');
            assert.ok(!pub.text.includes('id="rp-u-views"') && !pub.text.includes(publicCount(500)), 'revoked view numbers are not sent');
            // No me-stats snapshot/fallback: a page that existed only for consent becomes a 404 when revoked mid-read.
            await t.ctx.viewVisibility.set({ user: { subject_id: OTHER, username: 'maker', display_name: 'New Maker' }, showReal: true });
            active.maker = { subject_id: OTHER, current: 'maker', display_name: 'New Maker' };
            viewsData.state.beforeAggregate = async () => {
                await t.ctx.viewVisibility.set({ user: { subject_id: OTHER, username: 'maker', display_name: 'New Maker' }, showReal: false });
            };
            const gone = await t.get('/u/maker');
            assert.strictEqual(gone.status, 404, 'a consent-only page revoked mid-read is not rendered');
            assert.ok(!gone.text.includes('rp-u-views') && !gone.text.includes(publicCount(500)));
        });
    } finally {
        await t.close();
    }
    done('views show real');
})();
