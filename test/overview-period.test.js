'use strict';

const assert = require('node:assert/strict');
const { periodOf, networkOf, trafficOf } = require('../server/analytics/overview');
const views = require('../server/views');
const { boot } = require('./helpers/boot');

const now = Date.parse('2026-12-27T12:00:00Z');
assert.deepEqual(['today', 'week', 'month', 'quarter', 'year'].map((period) => periodOf({ period }, now).days),
    [1, 7, 30, 90, 365]);
const week = periodOf({ period: 'week' }, now);
assert.deepEqual([week.from, week.to, week.previous.from, week.previous.to],
    ['2026-12-21', '2026-12-27', '2026-12-14', '2026-12-20']);
assert.equal(periodOf({ period: 'week', compare: '0' }, now).compare, false);
const own = periodOf({ period: 'custom', from: '2026-12-23', to: '2026-12-25' }, now);
assert.equal(own.days, 3);
assert.deepEqual(own.previous, { from: '2026-12-20', to: '2026-12-22' });
assert.throws(() => periodOf({ period: 'custom', from: '2026-12-25', to: '2026-12-23' }, now), RangeError);

const source = {
    generated_at: '2026-12-27T12:00:00Z', window_days: 7,
    totals: { pageviews: 120, pageviews_prev: 170 },
    sites: [{ id: 'video', name: 'OpenVibe.Video', host: 'openvibe.video',
        pageviews: 120, pageviews_prev: 170, change_pct: -29, unique_visitors: 40, visitors_prev: 30,
        visitors_daily: [{ day: '2026-12-21', n: 5 }, { day: '2026-12-26', n: 6 }, { day: '2026-12-27', n: 7 }],
        daily: [{ day: '2026-12-21', n: 8 }, { day: '2026-12-26', n: 2 }, { day: '2026-12-27', n: 9 }] }],
    pageviews_daily: [{ day: '2026-12-21', n: 8 }, { day: '2026-12-26', n: 2 }, { day: '2026-12-27', n: 9 }],
    accounts: { new: 4, prev: 2, daily: [{ day: '2026-12-27', n: 4 }] },
};
const net = networkOf(source, week);
assert.equal(net.visitors, 40, 'the source supplies daily distinct site visitor totals');
assert.equal(net.visitors_prev, 30);
assert.equal(net.pageviews_prev, null, 'a comparison spanning the counter gap is unavailable');
assert.equal(net.sites[0].change_pct, null, 'the site table also suppresses the comparison');
assert.equal(net.pageviews_daily.find(p=>p.day==='2026-12-26').n, null, 'the incomplete counter day is a gap in the chart');
assert.equal(net.visitors_daily[1].n, null, 'an unobserved visitor day stays a gap');
assert.equal(source.pageviews_daily[1].n, 2, 'the measured source row is not changed');
const html = views.stats({ stats: source, days: 7, chartNow: now,
    overview: { range: week, network: net, traffic: null, trafficPrevious: null } });
assert.match(html, /period=week&amp;compare=1/);
assert.match(html, /Site visitor-days/);
assert.match(html, /Counting gap on Dec 26; comparison unavailable/);
assert.doesNotMatch(html, /-29%/);
assert.match(html, /href="#visitor-chart"/);
assert.doesNotMatch(html, /We do not count this yet/);

(async () => {
    const queries = [];
    const store = { db: { prepare(sql) { queries.push(sql); return { async all() {
        if (sql.includes('GROUP BY day, who, kind')) return [
            { day: '2026-12-27', who: 'person', kind: 'page', requests: 8, errors: 0, ms: 80 },
            { day: '2026-12-27', who: 'person', kind: 'api', requests: 9, errors: 1, ms: 90 },
            { day: '2026-12-27', who: 'search', kind: 'page', requests: 4, errors: 1, ms: 40 },
        ];
        if (sql.includes('report_traffic_sources')) return [{ source: 'Search', requests: 5 }];
        if (sql.includes('GROUP BY host, path')) return [{ host: 'openvibe.video', path: '/watch', requests: 7 }];
        return [{ host: 'openvibe.video', requests: 21, errors: 2, ms: 210 }];
    } }; } } };
    const traffic = await trafficOf(store, periodOf({ period: 'today' }, now));
    assert.equal(traffic.people_requests, 8, 'people page requests exclude API requests');
    assert.equal(traffic.bot_requests, 4, 'bots stay separate');
    assert.deepEqual(traffic.people_daily, [{ day: '2026-12-27', n: 8 }]);
    assert.equal(traffic.errors_daily[0].n, 2, 'health includes every request kind');
    assert.equal(queries.length, 4);
    const app = await boot({ now: () => now, data: { stats: { ...source, window_days: 30 } } });
    try {
        const current = await app.get('/stats?period=month&compare=0');
        assert.equal(current.status, 200);
        assert.match(current.text, /What happened on OpenVibe/);
        assert.match(current.text, /30 days/);
        assert.ok(app.fetchImpl.calls.some((url) => url.endsWith('/api/v1/stats?days=30')), 'a 30-day period without its period before asks the 30 days the source serves');
        assert.ok(!app.fetchImpl.calls.some((url) => /\/api\/v1\/stats\?days=(1|28|365)$/.test(url)), 'never a window the source does not serve');
        const old = await app.get('/stats?days=30');
        assert.equal(old.status, 200);
        assert.match(old.text, /Every OpenVibe site's numbers/);
        assert.ok(app.fetchImpl.calls.filter((url) => url.includes('/api/v1/stats')).every((url) => url.endsWith('/api/v1/stats?days=30')),
            'an existing 30-day link keeps the same source window');
        const bad = await app.get('/stats?period=custom&from=2026-12-29&to=2026-12-30');
        assert.equal(bad.status, 400);
    } finally { await app.close(); }
    await sourceWindows();
    console.log('overview-period: ranges, gap, request kinds, chart links, and periods read from the windows the source serves');
})().catch((err) => { console.error(err); process.exitCode = 1; });

// Source windows: default 30 uses source totals, even when the daily series is sparse.
async function sourceWindows() {
    const at=Date.parse('2027-03-01T12:00:00Z'), DAY=86400000, asked=[];
    const iso=t=>new Date(t).toISOString().slice(0,10);
    const answer=w=>{
        assert.ok([7,30,90].includes(w));
        const daily=Array.from({length:w},(_,i)=>({day:iso(at-(w-1-i)*DAY),n:8}));
        return {window_days:w,generated_at:new Date(at).toISOString(),totals:{pageviews:w*9,pageviews_prev:w*5},
            sites:[{id:'video',name:'OpenVibe.Video',host:'openvibe.video',icon:'video',pageviews:w*9,pageviews_prev:w*5,change_pct:80,
                unique_visitors:w,visitors_prev:w,daily,visitors_daily:daily.map(p=>({day:p.day,n:1}))}],pageviews_daily:daily};
    };
    const app=await boot({now:()=>at,analytics:{stats:async days=>{asked.push(days);return answer(days);}}});
    try {
        const bare=await app.get('/stats');
        assert.equal(bare.status,200);
        assert.deepEqual(asked,[30],'default asks source for 30');
        assert.match(bare.text,/Page views<\/span><b class="rp-tile-v">270<\/b><span class="rp-tile-s">\+80% vs the period before/);
        assert.match(bare.text,/Site visitor-days<\/span><b class="rp-tile-v">30<\/b>/);
        const rows=JSON.parse(/<script id="rp-site-data" type="application\/json">([^<]+)<\/script>/.exec(bare.text)[1]);
        assert.deepEqual([rows[0].views,rows[0].people,rows[0].change],[270,30,80]);
        const site=await app.get('/stats/sites/video?period=month');
        assert.equal(site.status,200);
        assert.match(site.text,/Page views<\/span><b class="rp-tile-v">270<\/b><span class="rp-tile-s">\+80% vs the period before/);
        asked.length=0;
        const today=await app.get('/stats?period=today');
        assert.match(today.text,/Page views<\/span><b class="rp-tile-v">8<\/b><span class="rp-tile-s">\+0% vs the period before/);
        const week=await app.get('/stats?period=week');
        assert.match(week.text,/Page views<\/span><b class="rp-tile-v">63<\/b>/);
        const own=await app.get('/stats/sites/video?period=custom&from=2027-02-20&to=2027-02-21');
        assert.match(own.text,/Page views<\/span><b class="rp-tile-v">16<\/b><span class="rp-tile-s">\+0% vs the period before/);
        assert.deepEqual(asked,[7,30,7,30,30],'today/week also ask 30-day curves; custom uses source window');
    }finally{await app.close();}
}
