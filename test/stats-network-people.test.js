'use strict';
// The Network's current public aggregate counts are separate from the Visitors for the selected period/site.
// The real local /stats route and a stubbed aggregate source; no live Network or private records.
const assert = require('node:assert/strict');
const { boot, stubFetch, jsonResponse, defaults } = require('./helpers/boot');
(async () => {
    let now = Date.parse('2027-01-02T09:20:10Z'), day = '2027-01-02';
    let people = { day, people_here_now: 23, people_today: 1234 }, hold = false;
    const stats = { ...defaults().stats, window_days: 30, generated_at: new Date(now).toISOString(), sites: [{ id: 'live', name: 'OpenVibe.Live', host: 'openvibe.live', pageviews: 327, unique_visitors: 47 }] };
    const other = stubFetch({ stats }), calls = [];
    const fetchImpl = async (url, opts) => {
        if (new URL(url).pathname !== '/api/v1/frame/today') return other(url, opts);
        calls.push(url);
        if (hold) now += 1;
        if (people === null) return jsonResponse({ error: 'unavailable' }, 503);
        return new Response(JSON.stringify(people), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': people.people_here_now == null || people.people_today == null ? 'no-store' : 'public, max-age=50' } });
    };
    const t = await boot({ fetchImpl, now: () => now });
    try {
        const read = p => t.get(p || '/stats?days=30');
        const section = html => html.match(/<section[^>]*id="rp-network-people"[^>]*>[\s\S]*?<\/section>/)?.[0] || '';
        for (const path of ['/stats', '/stats?days=30']) {
            const r = await read(path); assert.equal(r.status, 200);
            const s = section(r.text);
            assert.match(s,/Here now[\s\S]*?>23</,path+' network last 30 minutes');
            assert.match(s,/People today[\s\S]*?>1,234</,path+' network UTC today');
            assert.match(s,/datetime="2027-01-02T09:20:10.000Z"/);
            assert.match(r.text,/Visitors/); assert.match(r.text,/"people":47/);
            assert.equal(r.headers.get('cache-control'),'public, max-age=50');
        }
        assert.equal(calls.length,2,'each page reads the independent source');
        people = { day, people_here_now: 0, people_today: null };
        let r = await read(); let s = section(r.text);
        assert.match(s,/Here now[\s\S]*?>0</); assert.ok(!s.includes('People today')); assert.equal(r.headers.get('cache-control'),'no-store');
        people = { day, people_here_now: -1, people_today: 1234.5 };
        assert.equal(section((await read()).text),'','invalid counts are unknown');
        people = { day, people_here_now: '23', people_today: 47 };
        s = section((await read()).text); assert.ok(!s.includes('Here now')); assert.match(s,/People today[\s\S]*?>47</);
        people = null; r = await read(); assert.equal(r.status,200); assert.equal(section(r.text),''); assert.match(r.text,/"people":47/);
        people = { day, people_here_now: 23, people_today: 1234 };
        now = Date.parse('2027-01-03T00:00:00Z'); assert.equal(section((await read()).text),'','old UTC day is not today');
        day = '2027-01-03'; people = {day,people_here_now: 5,people_today: 5};
        assert.match(section((await read()).text),/Here now[\s\S]*?>5</);
        now = Date.parse('2027-01-03T00:00:59.999Z'); hold = true;
        assert.equal(section((await read()).text),'','held read crosses the source minute: no stale counts');
        hold = false;
        r = await read(); assert.match(section(r.text),/Here now[\s\S]*?>5</);
        console.log('stats-network-people: both routes, per-site visitors, zero/unknown/invalid, source failure and UTC rollover');
    } finally { await t.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
