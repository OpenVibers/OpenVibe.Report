'use strict';
// Active watchers on Report's creator views (plan-views-analytics open item 3): Media's optional now=1 read
// returns totals.live_now (distinct people with a live heartbeat in the last 90 s) for real answers; Report
// carries it into meDoc/itemDoc and draws a "Watching now" line for the owner and admins only. Missing,
// malformed or fractional counts are omitted, never 0 guessed or floored; a failed live read never takes the
// historical numbers down.
const assert = require('assert');
const { meDoc, itemDoc, liveNowOf, validTotals } = require('../server/views-docs');
const { activeWatchers, viewsPage, viewsItemPage, publicViewsSection } = require('../server/views/creator-views');

delete process.env.VIEWS_LIVE_NOW;

const CREATOR = 'usr_01JCREATOR0000000000000000';
const OTHER = 'usr_01JOTHER000000000000000000';
const WINDOW = { from: '2026-12-10', to: '2026-12-16' };
const TOTALS = { views: 500, impressions: 1000, watched: 100, people: 80, engaged: 40, completed: 10, watch_seconds: 7260 };

function fakeViews(totals, { live = null, liveThrows = false, liveHangs = false, prevTotals = null, itemTotals = null } = {}) {
    const asked = [];
    return {
        asked,
        async aggregate(q, opts = {}) {
            const merged = { ...q, ...(opts.extra || {}) };
            asked.push({ ...merged, real: !!opts.real, timeoutMs: opts.timeoutMs });
            const isLive = !!(opts.extra && opts.extra.now === 1);
            if (isLive) {
                if (liveHangs) return new Promise(() => {});
                if (liveThrows) throw new Error('live read down');
                if (live === undefined) return null;
                return { ...WINDOW, rows: [{ id: 'live', creator: CREATOR }], totals: { ...TOTALS, ...(live === null ? {} : { live_now: live }) } };
            }
            if (q.offset_days) return { ...WINDOW, rows: [{ id: 'prev', creator: CREATOR }], totals: prevTotals || { ...TOTALS, views: 400 } };
            if (q.scope === 'creator') return { ...WINDOW, rows: [{ id: q.id, creator: q.id }], totals, daily: [], bots: [] };
            if (q.scope === 'site') return { ...WINDOW, rows: [{ id: 'live', site: 'openvibe.live', views: 300 }], totals: {} };
            if (q.scope === 'item' && q.creator) return { ...WINDOW, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', site: 'live', creator: CREATOR, views: 200 }], totals: {} };
            if (q.scope === 'item' && q.id === '12') return { ...WINDOW, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', site: 'live', creator: CREATOR, views: 200 }], totals: itemTotals || totals, daily: [], bots: [] };
            if (q.scope === 'item') return { ...WINDOW, rows: [], totals: {} };
            return null;
        },
        async retention() { return null; },
    };
}

(async () => {
    // The helper: only a verified safe non-negative integer JSON number is a count.
    assert.strictEqual(liveNowOf({ totals: { live_now: 4 } }), 4);
    assert.strictEqual(liveNowOf({ totals: { live_now: 0 } }), 0);
    assert.strictEqual(liveNowOf({ totals: {} }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: null } }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: -1 } }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: 'x' } }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: '4' } }), null, 'a string is not a verified count');
    assert.strictEqual(liveNowOf({ totals: { live_now: 2.5 } }), null, 'a fractional count is rejected, not floored');
    assert.strictEqual(liveNowOf({ totals: { live_now: true } }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: Number.MAX_SAFE_INTEGER + 1 } }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: Infinity } }), null);

    // Copy distinguishes creator, own item and admin item; malformed counts are omitted.
    assert.ok(activeWatchers({ live_now: 12 }, { scope: 'creator' }).includes('12 active viewers are watching one of your items right now'));
    assert.ok(activeWatchers({ live_now: 1 }, { scope: 'creator' }).includes('1 active viewer is watching one of your items right now'));
    assert.ok(activeWatchers({ live_now: 0 }, { scope: 'creator' }).includes('No active viewers are watching any of your items right now'));
    assert.ok(activeWatchers({ live_now: 12 }, { scope: 'item' }).includes('12 active viewers are watching this item right now'));
    assert.ok(activeWatchers({ live_now: 0 }, { scope: 'item' }).includes('No active viewers are watching this item right now'));
    assert.ok(activeWatchers({ live_now: 1 }, { scope: 'item', admin: true }).includes('1 active viewer is watching this item right now (admin view)'));
    assert.ok(activeWatchers({ live_now: 0 }, { scope: 'item', admin: true }).includes('No active viewers are watching this item right now (admin view)'));
    assert.ok(activeWatchers({ live_now: 0 }).includes('active viewers from live heartbeats in the last 90 seconds, including anonymous sessions; counts only, never who'));
    assert.strictEqual(activeWatchers({}), '');
    assert.strictEqual(activeWatchers({ live_now: null }), '');
    assert.strictEqual(activeWatchers({ live_now: 'nope' }), '');
    assert.strictEqual(activeWatchers({ live_now: 2.5 }), '');

    // Live presence stays off (no now=1 read) until Media #758 deploys.
    const offViews = fakeViews({ ...TOTALS }, { live: 4 });
    const offDoc = await meDoc(offViews, CREATOR, 30);
    assert.strictEqual(offDoc.live_now, null, 'live counts are off by default until Media #758 deploys');
    assert.ok(!offViews.asked.some((q) => q.now === 1), 'no optional live read while disabled');

    // With VIEWS_LIVE_NOW=1 meDoc asks for the history without now=1 and the optional bounded live read separately.
    process.env.VIEWS_LIVE_NOW = '1';
    const views = fakeViews({ ...TOTALS }, { live: 4 });
    const doc = await meDoc(views, CREATOR, 30);
    assert.strictEqual(doc.live_now, 4);
    assert.ok(views.asked.some((q) => q.scope === 'creator' && q.id === CREATOR && q.real && q.now === 1 && q.timeoutMs === 500), 'live read asks now=1 with real=1 and its own 500 ms budget');
    assert.ok(views.asked.some((q) => q.scope === 'creator' && q.id === CREATOR && q.real && !q.now && q.by_day === 1), 'historical read does not ask now=1');
    const noAnswer = await meDoc(fakeViews({ ...TOTALS }), CREATOR, 30);
    assert.strictEqual(noAnswer.live_now, null, 'Media without now=1 answers omits, never 0');
    const down = await meDoc(fakeViews({ ...TOTALS }, { liveThrows: true }), CREATOR, 30);
    assert.ok(down && down.totals.views === 500, 'a failed optional live read keeps the historical numbers');
    assert.strictEqual(down.live_now, null);
    const frac = await meDoc(fakeViews({ ...TOTALS }, { live: 3.5 }), CREATOR, 30);
    assert.strictEqual(frac.live_now, null, 'fractional raw counts are rejected in the document/API answer');
    const hangStart = Date.now();
    const hung = await meDoc(fakeViews({ ...TOTALS }, { liveHangs: true }), CREATOR, 30);
    assert.ok(hung && hung.totals.views === 500, 'a hanging optional live read keeps history');
    assert.strictEqual(hung.live_now, null);
    const hungMs = Date.now() - hangStart;
    assert.ok(hungMs >= 450, `the hang test really waits for the 500 ms deadline (${hungMs} ms)`);
    assert.ok(hungMs < 1500, 'a private history read bounds the optional live wait independently');
    for (const bad of [{ views: '10' }, { people: 1.5 }, { watched: -1 }, { engaged: Number.MAX_SAFE_INTEGER + 1 }, { impressions: true }]) {
        assert.strictEqual(await meDoc(fakeViews({ ...TOTALS }, { live: 2, prevTotals: { ...TOTALS, ...bad } }), CREATOR, 30), null, `malformed previous totals rejected: ${JSON.stringify(bad)}`);
        assert.strictEqual(validTotals({ ...TOTALS, ...bad }), false);
    }
    assert.strictEqual(await meDoc(fakeViews({ ...TOTALS, views: 2.5 }, { live: 2 }), CREATOR, 30), null, 'malformed current totals rejected');
    const noLive = fakeViews({ ...TOTALS }, { live: 9 });
    const publicDoc = await meDoc(noLive, CREATOR, 30, { includeLive: false });
    assert.strictEqual(publicDoc.live_now, null);
    assert.ok(!noLive.asked.some((q) => q.now === 1), 'public profile read never asks for live presence');

    // itemDoc does the same optional live read; failure keeps history; malformed answers are null.
    const itemViews = fakeViews({ ...TOTALS }, { live: 2 });
    const res = await itemDoc(itemViews, { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(res.doc.live_now, 2);
    assert.ok(itemViews.asked.some((q) => q.scope === 'item' && q.id === '12' && q.real && q.now === 1));
    const itemDown = await itemDoc(fakeViews({ ...TOTALS }, { liveThrows: true }), { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    assert.strictEqual(itemDown.status, 'ok');
    assert.ok(itemDown.doc.totals.views === 500 && itemDown.doc.live_now === null);
    const itemFrac = await itemDoc(fakeViews({ ...TOTALS }, { live: 1.25 }), { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    assert.strictEqual(itemFrac.doc.live_now, null);
    const itemHangStart = Date.now();
    const itemHung = await itemDoc(fakeViews({ ...TOTALS }, { liveHangs: true }), { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    const itemHungMs = Date.now() - itemHangStart;
    assert.strictEqual(itemHung.status, 'ok');
    assert.ok(itemHung.doc.totals.views === 500 && itemHung.doc.live_now === null, 'item history survives a hanging optional live read');
    assert.ok(itemHungMs >= 450 && itemHungMs < 1500, `the item hang test waits the 500 ms deadline (${itemHungMs} ms)`);
    const itemBad = await itemDoc(fakeViews({ ...TOTALS }, { live: 2, prevTotals: { ...TOTALS, watched: 1.5 } }), { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    assert.strictEqual(itemBad.status, 'down', 'malformed previous item totals reject the raw history');
    const itemBadCurrent = await itemDoc(fakeViews({ ...TOTALS }, { live: 2, itemTotals: { ...TOTALS, views: '9' } }), { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    assert.strictEqual(itemBadCurrent.status, 'down', 'malformed current item totals reject the raw history');

    // Raw history totals never publish live counts: only the gated, validated live_now field may.
    const rawLive = await meDoc(fakeViews({ ...TOTALS, live_now: 99, live_peak: 7 }, { live: 4, prevTotals: { ...TOTALS, live_now: 88 } }), CREATOR, 30);
    assert.strictEqual(rawLive.live_now, 4);
    assert.strictEqual(Object.hasOwn(rawLive.totals, 'live_now'), false, 'current raw totals strip live_now');
    assert.strictEqual(Object.hasOwn(rawLive.totals, 'live_peak'), false, 'current raw totals strip live_peak');
    assert.strictEqual(Object.hasOwn(rawLive.previous.totals, 'live_now'), false, 'previous raw totals strip live_now');
    const rawLiveItem = await itemDoc(fakeViews({ ...TOTALS, live_now: 99 }, { live: 2, itemTotals: { ...TOTALS, live_now: 77 }, prevTotals: { ...TOTALS, live_now: 66 } }), { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    assert.strictEqual(rawLiveItem.doc.live_now, 2);
    assert.strictEqual(Object.hasOwn(rawLiveItem.doc.totals, 'live_now'), false);
    assert.strictEqual(Object.hasOwn(rawLiveItem.doc.previous.totals, 'live_now'), false);

    // The creator page draws the line even when the history is empty; item page distinguishes own and admin copy.
    const user = { username: 'maker', display_name: 'Maker', subject_id: CREATOR, role: 'user' };
    const admin = { username: 'staff', display_name: 'Staff', subject_id: OTHER, role: 'admin' };
    const pageDoc = { ...doc, service: 'live', kind: 'clip', id: '12', creator: CREATOR, change_pct: {}, funnel: {}, by_site: [], by_day: [], top_items: [], bots: [], hours: [], people: null, by_kind: [] };
    assert.ok(viewsPage({ user, doc: pageDoc, days: 30 }).includes('Watching now'));
    assert.ok(viewsPage({ user, doc: pageDoc, days: 30 }).includes('4 active viewers are watching one of your items right now'));
    assert.ok(viewsItemPage({ user, doc: pageDoc, days: 30 }).includes('4 active viewers are watching this item right now'));
    assert.ok(!viewsItemPage({ user, doc: pageDoc, days: 30 }).includes('(admin view)'));
    assert.ok(viewsItemPage({ user: admin, doc: pageDoc, days: 30 }).includes('4 active viewers are watching this item right now (admin view)'));
    const emptyDoc = { ...pageDoc, totals: { views: 0, impressions: 0, watched: 0, people: 0, engaged: 0, completed: 0, watch_seconds: 0 }, live_now: 0 };
    const emptyPage = viewsPage({ user, doc: emptyDoc, days: 30 });
    assert.ok(emptyPage.includes('Watching now') && emptyPage.includes('No active viewers are watching any of your items right now'), 'a verified zero shows with empty history');
    const emptyLive = viewsPage({ user, doc: { ...emptyDoc, live_now: 2 }, days: 30 });
    assert.ok(emptyLive.includes('2 active viewers are watching one of your items right now'), 'a verified live count shows with empty history');
    const offline = viewsPage({ user, doc: { ...pageDoc, live_now: null }, days: 30 });
    assert.ok(!offline.includes('id="rp-vw-live-h"'), 'without the count the section is left out');

    // The public opt-in profile section never publishes live presence (historical opt-in only).
    const publicSection = publicViewsSection(pageDoc, { username: 'maker' });
    assert.ok(!publicSection.includes('Watching now') && !publicSection.includes('rp-vw-live-h'));
    assert.ok(!publicSection.includes('watching one of your items right now'));

    console.log('views-watchers: optional now=1 active watchers flow only to owner/admin views, with strict integer counts and empty-history copy');
})().catch((e) => { console.error(e); process.exit(1); });
