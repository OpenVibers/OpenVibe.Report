'use strict';
const assert = require('node:assert/strict');
const { periodOf, networkOf } = require('../server/analytics/overview');
const now = Date.parse('2026-12-27T12:00:00Z');
const base = { generated_at: new Date(now).toISOString(), window_days: 30,
    totals: { pageviews: 600, pageviews_prev: 500 },
    sites: [{ id: 'live', name: 'OpenVibe.Live', pageviews: 600, pageviews_prev: 500, unique_visitors: 300, visitors_prev: 250,
        daily: [{ day: '2026-12-23', n: 10 }, { day: '2026-12-24', n: null }, { day: '2026-12-25', n: 20 }],
        visitors_daily: [{ day: '2026-12-23', n: 8 }, { day: '2026-12-24', n: null }, { day: '2026-12-25', n: 12 }] }],
    accounts: { new: 20, prev: 15, daily: [] } };
assert.equal(periodOf({}, now).days, 30, 'default is the producer’s 30-day window');
const fixed = networkOf(base, periodOf({}, now));
assert.equal(fixed.pageviews, 600, 'fixed period uses source total rather than sparse days');
assert.equal(fixed.sites[0].pageviews, 600);
assert.equal(fixed.visitors, 300, 'source site visitor count survives sparse daily series');
assert.equal(fixed.accounts.new, 20);
const own = networkOf(base, periodOf({ period: 'custom', from: '2026-12-23', to: '2026-12-25' }, now));
assert.deepEqual([own.pageviews, own.sites[0].pageviews, own.visitors, own.sites[0].unique_visitors], [30, 30, 20, 20], 'published days still make a lower bound');
assert.ok(own.pageviews_partial && own.visitors_partial && own.sites[0].pageviews_partial && own.sites[0].visitors_partial);
assert.equal(own.pageviews_prev, null, 'no publishable previous days cannot make a comparison');
assert.equal(own.sites[0].change_pct, null);
const duplicate = networkOf({ ...base, sites: [{ ...base.sites[0], daily: [{ day: '2026-12-23', n: 10 }, { day: '2026-12-23', n: 10 }] }] }, periodOf({ period: 'custom', from: '2026-12-23', to: '2026-12-25' }, now));
assert.equal(duplicate.pageviews, null, 'duplicate day is ambiguous, not an extra count');
console.log('overview-finish-counts: fixed source totals, partial own dates, no duplicate count');
