'use strict';
// Active watchers on Report's creator views (plan-views-analytics open item 3): Media's aggregate now=1 returns
// totals.live_now (distinct people with a live heartbeat in the last 90 s) for real answers; Report carries it into
// meDoc/itemDoc and draws a "Watching now" line. Missing/unanswered is omitted, never shown as zero; counts only.
const assert = require('assert');
const { meDoc, itemDoc, liveNowOf } = require('../server/views-docs');
const { activeWatchers, viewsPage, viewsItemPage, publicViewsSection } = require('../server/views/creator-views');

const CREATOR = 'usr_01JCREATOR0000000000000000';
const OTHER = 'usr_01JOTHER000000000000000000';
const WINDOW = { from: '2026-12-10', to: '2026-12-16' };
const TOTALS = { views: 500, impressions: 1000, watched: 100, people: 80, engaged: 40, completed: 10, watch_seconds: 7260 };

function fakeViews(totals) {
    const asked = [];
    return {
        asked,
        async aggregate(q, opts = {}) {
            const merged = { ...q, ...(opts.extra || {}) };
            asked.push({ ...merged, real: !!opts.real });
            if (q.offset_days) return { ...WINDOW, rows: [{ id: 'prev', creator: CREATOR }], totals: { ...TOTALS, views: 400 } };
            if (q.scope === 'creator') return { ...WINDOW, rows: [{ id: q.id, creator: q.id }], totals, daily: [], bots: [] };
            if (q.scope === 'site') return { ...WINDOW, rows: [{ id: 'live', site: 'openvibe.live', views: 300 }], totals: {} };
            if (q.scope === 'item' && q.creator) return { ...WINDOW, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', site: 'live', creator: CREATOR, views: 200 }], totals: {} };
            if (q.scope === 'item' && q.id === '12') return { ...WINDOW, rows: [{ id: 'live:clip:12', service: 'live', kind: 'clip', item_id: '12', site: 'live', creator: CREATOR, views: 200 }], totals, daily: [], bots: [] };
            if (q.scope === 'item') return { ...WINDOW, rows: [], totals: {} };
            return null;
        },
        async retention() { return null; },
    };
}

(async () => {
    // The helper: only a real measured number is drawn; missing/negative/invalid is omitted, never a made-up zero.
    assert.strictEqual(liveNowOf({ totals: { live_now: 4 } }), 4);
    assert.strictEqual(liveNowOf({ totals: { live_now: 0 } }), 0);
    assert.strictEqual(liveNowOf({ totals: {} }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: null } }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: -1 } }), null);
    assert.strictEqual(liveNowOf({ totals: { live_now: 'x' } }), null);

    assert.ok(activeWatchers({ live_now: 12 }).includes('<h2 id="rp-vw-live-h">Watching now</h2>'));
    assert.ok(activeWatchers({ live_now: 12 }).includes('12 people are watching one of your items right now'));
    assert.ok(activeWatchers({ live_now: 1 }).includes('1 person is watching one of your items right now'));
    assert.ok(activeWatchers({ live_now: 0 }).includes('No one is watching any of your items right now'));
    assert.ok(activeWatchers({ live_now: 0 }).includes('live heartbeats in the last 90 seconds; counts only, never who'));
    assert.strictEqual(activeWatchers({}), '', 'no live_now answer: no card');
    assert.strictEqual(activeWatchers({ live_now: null }), '');
    assert.strictEqual(activeWatchers({ live_now: 'nope' }), '');

    // meDoc asks Media with now=1 (the real aggregate) and carries live_now; absent stays null.
    const views = fakeViews({ ...TOTALS, live_now: 4 });
    const doc = await meDoc(views, CREATOR, 30);
    assert.strictEqual(doc.live_now, 4);
    assert.ok(views.asked.some((q) => q.scope === 'creator' && q.id === CREATOR && q.real && q.now === 1), 'creator current read asks now=1 with real=1');
    const noAnswer = await meDoc(fakeViews({ ...TOTALS }), CREATOR, 30);
    assert.strictEqual(noAnswer.live_now, null, 'Media without now=1 answers omits, never 0');

    // itemDoc asks for one item's active watchers the same way.
    const itemViews = fakeViews({ ...TOTALS, live_now: 2 });
    const res = await itemDoc(itemViews, { user: { role: 'user' }, subject: CREATOR, ref: { service: 'live', kind: 'clip', id: '12' }, days: 30 });
    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(res.doc.live_now, 2);
    assert.ok(itemViews.asked.some((q) => q.scope === 'item' && q.id === '12' && q.real && q.now === 1));

    // The creator pages and the public opt-in section draw the line beside the headline.
    const user = { username: 'maker', display_name: 'Maker', subject_id: CREATOR };
    const pageDoc = { ...doc, service: 'live', kind: 'clip', id: '12', creator: CREATOR, change_pct: {}, funnel: {}, by_site: [], by_day: [], top_items: [], bots: [], hours: [], people: null, by_kind: [] };
    assert.ok(viewsPage({ user, doc: pageDoc, days: 30 }).includes('Watching now'));
    assert.ok(viewsPage({ user, doc: pageDoc, days: 30 }).includes('4 people are watching one of your items right now'));
    assert.ok(viewsItemPage({ user, doc: pageDoc, days: 30 }).includes('<h2 id="rp-vw-live-h">Watching now</h2>'));
    assert.ok(publicViewsSection(pageDoc, { username: 'maker' }).includes('4 people are watching one of your items right now'));
    const offline = viewsPage({ user, doc: { ...pageDoc, live_now: null }, days: 30 });
    assert.ok(!offline.includes('id="rp-vw-live-h"'), 'without the count the section is left out');

    console.log('views-watchers: now=1 active watchers flow from Media through meDoc/itemDoc to creator, item and public views');
})().catch((e) => { console.error(e); process.exit(1); });
