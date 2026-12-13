'use strict';
// /traffic (the owner, 12-13): "add live data and better graphs"; on the bots list, "why is our own shit here?". The last
// hour a minute at a time, people and bots apart and OpenVibe's own services left out; the bots table and its totals
// without our own services, which get a tile of their own; "Right now" said plainly.
const assert = require('assert');
const { createNowWindow } = require('../server/traffic/now');
const views = require('../server/views/traffic');

const clock = Date.UTC(2026, 11, 13, 2, 30, 30);
const w = createNowWindow({ now: () => clock });
const at = (minAgo) => clock - minAgo * 60_000;
const many = (n, row) => Array.from({ length: n }, () => w.add({ ...row }));
many(5, { t: at(2), host: 'openvibe.live', who: 'person', agent: '', status: 200 });
many(3, { t: at(2), host: 'openvibe.live', who: 'ai_crawler', agent: 'Meta AI crawler', status: 200 });
w.add({ t: at(2), host: 'openvibe.live', who: 'search', agent: 'Googlebot', status: 200 });
many(50, { t: at(2), host: 'openvibe.live', who: 'own', agent: 'OpenVibe', status: 200 });
w.add({ t: at(90), host: 'openvibe.live', who: 'person', agent: '', status: 200 });   // older than the hour
const p = w.pulse();
assert.strictEqual(p.length, 60, 'an hour, a minute at a time');
const minute = p[p.length - 3];
assert.deepStrictEqual([minute.people, minute.bots, minute.ai], [5, 4, 3], 'people, bots and AI apart; our own calls not counted');
assert.strictEqual(p.reduce((a, m) => a + m.people + m.bots, 0), 9);

const data = {
    totals: { total: 1000, people: 400, bots: 350, own: 250, ai: 100, by_who: { person: 400, ai_crawler: 100, search: 250, own: 250 } },
    daily: [{ day: '2026-12-13', person: 400, ai_crawler: 100, search: 250, own: 250 }],
    bots: [{ agent: 'OpenVibe', who: 'own', requests: 250, sites: 9, files: 0, ok: 250 }, { agent: 'Meta AI crawler', who: 'ai_crawler', requests: 100, sites: 3, files: 4, ok: 100 }],
    files: [], sites: [], kinds: [], arrivals: null,
};
const html = views.overview({ data, days: 7, now: [], pulse: p });
assert.match(html, /Live, the last hour/);
assert.match(html, /data-tf-live/);
assert.match(html, /\/api\/v1\/traffic\/live/);
const botsSection = html.slice(html.indexOf('id="tf-bots-h"'), html.indexOf('id="tf-files-h"'));
assert.ok(botsSection.includes('Meta AI crawler') && !/>OpenVibe<\/a>/.test(botsSection), 'our own services are not a bot');
assert.match(html, /OpenVibe(&#39;|')s own services/);
assert.match(html, /not visitors/);
assert.match(html, /we get an alert and check it is not slowing a site down for people/);
assert.ok(!/tells the people who run the sites/.test(html));
console.log('traffic live: the last hour a minute at a time, our own services apart, plain words');
