'use strict';
/**
 * The two shares the views plan names (plan-views-analytics-1216.md, piece 4: "top items, bot share and which bots;
 * public vs real (the inflation ratio)"): the public number beside the real one, and the crawlers' share of the public
 * number. The ratio is Report's own figure, derived from Media's totals; the crawler share is Media's own number (its
 * real rows carry bot_share), read from the totals and never derived a second time. Nothing is invented: a count Media
 * did not send is no count.
 */
const assert = require('assert');
const { meDoc, itemDoc, inflationOf } = require('../server/views-docs');
const { viewsPage, viewsItemPage, publicViewsSection } = require('../server/views/creator-views');

const SUBJECT = 'usr_01JTESTCREATOR00000000000000';
// Media's totals carry its own crawler share (bot_share: bot_views over views) next to the counts.
const TOTALS = { views: 500, impressions: 1000, previews: 80, opens: 20, plays: 300, bot_views: 25, bot_share: 0.05, watched: 100, people: 80, engaged: 40, completed: 10, watch_seconds: 7260 };
const PREV = { views: 400, impressions: 900, bot_views: 20, watched: 50, people: 40, engaged: 20, completed: 5, watch_seconds: 3600 };
const BOTS = [{ agent: 'Googlebot', views: 14 }, { agent: 'GPTBot', views: 4 }];

/** The answer without a breakdown at all: the field is not there. */
const ABSENT = Symbol('absent');

/** Media's answers for the queries the document makes: the window, the sites, the items, the window before. */
function fakeViews({ totals = TOTALS, previous = PREV, bots = BOTS } = {}) {
    return {
        async aggregate(query) {
            const window = { from: '2026-12-10', to: '2026-12-16', real: true };
            if (query.offset_days) return { ...window, rows: [{ id: 'x' }], totals: previous };
            if (query.scope === 'site') return { ...window, rows: [{ id: 'live', site: 'openvibe.live', views: 300 }], totals };
            const rows = query.scope === 'item'
                ? [{ id: 'live:clip:1', service: 'live', kind: 'clip', item_id: '1', creator: SUBJECT }]
                : [{ id: SUBJECT }];
            const answer = { ...window, rows, totals, daily: [] };
            if (bots !== ABSENT) answer.bots = bots;
            return answer;
        },
    };
}

// The ratio: public views per qualifying watch, from Media's totals.
assert.deepStrictEqual(inflationOf({ views: 500, watched: 100 }), { public: 500, real: 100, ratio: 5 });
assert.deepStrictEqual(inflationOf({ views: 1000, watched: 7 }), { public: 1000, real: 7, ratio: 143 }, 'a whole number above a hundred');
assert.deepStrictEqual(inflationOf({ views: 10, watched: 100 }), { public: 10, real: 100, ratio: 0.1 }, 'more watches than views is a real state');
assert.deepStrictEqual(inflationOf({ views: 500, watched: 0 }), { public: 500, real: 0, ratio: null }, 'no watch, no ratio');

// A count Media did not send, or sent wrongly, is no count: no figure, never a zero.
assert.strictEqual(inflationOf({ views: 500 }), null, 'no qualifying watch, no ratio');
assert.strictEqual(inflationOf({ watched: 100 }), null, 'no public views, no ratio');
assert.strictEqual(inflationOf({ views: 500, watched: '100' }), null, 'a string is not a count');
assert.strictEqual(inflationOf({ views: 500, watched: -1 }), null, 'a negative count is not a count');
assert.strictEqual(inflationOf({ views: 500, watched: 1.5 }), null, 'a fraction is not a count');

(async () => {
    // The creator's document carries the ratio.
    const doc = await meDoc(fakeViews(), SUBJECT, 30);
    assert.deepStrictEqual(doc.inflation, { public: 500, real: 100, ratio: 5 });

    // One item's document carries it too.
    const item = await itemDoc(fakeViews(), { user: { subject_id: SUBJECT }, subject: SUBJECT, ref: { service: 'live', kind: 'clip', id: '1' }, days: 30 });
    assert.strictEqual(item.status, 'ok');
    assert.deepStrictEqual(item.doc.inflation, { public: 500, real: 100, ratio: 5 });

    // The page reads the ratio the document carries, and Media's own crawler share.
    const html = viewsPage({ user: { display_name: 'Maker', username: 'maker' }, doc });
    assert.match(html, /5 public views per watch/, 'the ratio the document carries');
    assert.match(html, /Crawler views were 25 of the 500 public views \(5%\)/, "Media's crawler share");

    // A document without Media's share says nothing about a share.
    const noShare = await meDoc(fakeViews({ totals: { ...TOTALS, bot_share: undefined, bot_views: undefined } }), SUBJECT, 30);
    assert.ok(!viewsPage({ user: { display_name: 'Maker', username: 'maker' }, doc: noShare }).includes('Crawler views were'), "no share without Media's number");

    // A share that is not a number, or is outside 0..1, is no share: never a guessed one.
    for (const bad of [1.5, -0.1, '0.5', null]) {
        const withBad = await meDoc(fakeViews({ totals: { ...TOTALS, bot_share: bad } }), SUBJECT, 30);
        assert.ok(!viewsPage({ user: { display_name: 'Maker', username: 'maker' }, doc: withBad }).includes('Crawler views were'), `no share for ${bad}`);
    }

    // The share stands on its own: a creator whose crawlers are not named still gets the share.
    for (const [what, bots] of [['no breakdown', ABSENT], ['an empty breakdown', []], ['a breakdown with no looks', [{ agent: 'Googlebot', views: 0 }]]]) {
        const nameless = await meDoc(fakeViews({ bots }), SUBJECT, 30);
        const page = viewsPage({ user: { display_name: 'Maker', username: 'maker' }, doc: nameless });
        assert.match(page, /Crawler views were 25 of the 500 public views \(5%\)/, `the share with ${what}`);
        assert.ok(!page.includes('Googlebot'), `no crawler is named with ${what}`);
    }

    // A real zero is a share, not the absence of one: no crawler looked, and the page says so.
    const zero = await meDoc(fakeViews({ totals: { ...TOTALS, bot_views: 0, bot_share: 0 }, bots: [] }), SUBJECT, 30);
    assert.match(
        viewsPage({ user: { display_name: 'Maker', username: 'maker' }, doc: zero }),
        /Crawler views were 0 of the 500 public views \(0%\)/,
        'a zero share is a share',
    );

    // A partial breakdown: the crawler that is named is listed, and the share is still there.
    const partial = await meDoc(fakeViews({ bots: [BOTS[0]] }), SUBJECT, 30);
    const partialPage = viewsPage({ user: { display_name: 'Maker', username: 'maker' }, doc: partial });
    assert.match(partialPage, /Googlebot/, 'the crawler that is named is listed');
    assert.match(partialPage, /Crawler views were 25 of the 500 public views \(5%\)/, 'and the share is still there');

    // No names and no share: the page says nothing about the crawlers at all.
    for (const bad of [undefined, 1.5, '0.5']) {
        const nothing = await meDoc(fakeViews({ totals: { ...TOTALS, bot_share: bad, bot_views: undefined }, bots: [] }), SUBJECT, 30);
        const page = viewsPage({ user: { display_name: 'Maker', username: 'maker' }, doc: nothing });
        assert.ok(!page.includes('Crawler views were'), `no share for ${bad}`);
        assert.ok(!page.includes('Crawlers that looked'), `and no crawler section without a share for ${bad}`);
    }

    // The item's own page and the creator's public page draw the same share.
    const namelessItem = await itemDoc(fakeViews({ bots: [] }), { user: { subject_id: SUBJECT }, subject: SUBJECT, ref: { service: 'live', kind: 'clip', id: '1' }, days: 30 });
    assert.match(
        viewsItemPage({ user: { subject_id: SUBJECT }, doc: namelessItem.doc }),
        /Crawler views were 25 of the 500 public views \(5%\)/,
        "the item's page draws the share without a breakdown",
    );
    const namelessPublic = await meDoc(fakeViews({ bots: [] }), SUBJECT, 30);
    assert.match(
        publicViewsSection(namelessPublic, { username: 'maker' }),
        /Crawler views were 25 of the 500 public views \(5%\)/,
        'the opted-in public page draws the share without a breakdown',
    );

    console.log('views shares: ok');
})().catch((err) => { console.error(err); process.exit(1); });
