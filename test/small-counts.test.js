'use strict';
// Small-count suppression on OpenVibe.Report's public numbers (plan 109): one shared rule for the open stats JSON,
// the downloads and the public HTML, so a one-to-four page-view count is never disclosed on any surface.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { MIN_PUBLISHED, publishCount, hideSmallCounts } = require('../server/analytics/small-counts');
const { networkDaily } = require('../server/datasets');

const STATS = {
    generated_at: '2026-10-28T12:00:00.000Z',
    window_days: 7,
    totals: { pageviews: 3, pageviews_prev: 2, change_pct: 50, sites_open: 2, requests_24h: 100 },
    pageviews_daily: [
        { day: '2026-10-26', n: 3 },
        { day: '2026-10-27', n: 40 },
        { day: '2026-10-28', n: 0 },
    ],
    accounts: { total: 20, new: 7, prev: 9, daily: [{ day: '2026-10-27', n: 7 }] },
    coins: { earned: 500, spent: 100, holders: 10, transactions: 20, earned_window: 70, earned_prev: 50 },
    live: {
        live_now: 2, watching: 9, streamers: 5, streams: 6, visitors: 7, messages: 80, chatted_7d: 4,
        vods: 3, clips: 2, hours_watched: 11, hours_archived: 12, ai_moments: 1, pastes: 0, follows: 13,
    },
    sites: [
        {
            id: 'small', name: 'Small Site', short: 'Small', host: 'small.example', url: 'https://small.example/',
            pageviews: 3, pageviews_prev: 2, change_pct: 50,
            daily: [{ day: '2026-10-26', n: 3 }, { day: '2026-10-27', n: 40 }],
            traffic_24h: { requests: 3, p95_ms: 100 },
        },
        {
            id: 'big', name: 'Big Site', short: 'Big', host: 'big.example', url: 'https://big.example/',
            pageviews: 40, pageviews_prev: 30, change_pct: 33,
            daily: [{ day: '2026-10-27', n: 40 }],
            traffic_24h: { requests: 100, p95_ms: 100 },
        },
    ],
    tools: [{
        id: 't1', name: 'Tool one', host: 'tool.example',
        opens_24h: 2, opens_7d: 3, opens_prev_7d: 4,
        daily: [{ day: '2026-10-26', n: 3 }, { day: '2026-10-27', n: 40 }],
    }],
    busiest_pages_24h: [],
};

// Consistent numbers, built the way OpenVibe.Network builds them (server/stats/open.js): a site's pageviews is the sum
// of its days, opens_24h is today's day, opens_7d the last seven; the network's day is the sum of the site days and
// its total the sum of the site totals (Live counts its own visits: a total without days). Tools stand apart.
const DAYS = ['2026-10-26', '2026-10-27', '2026-10-28'];
const series = (values) => values.map((n, i) => ({ day: DAYS[i], n }));
const CONSISTENT = {
    generated_at: '2026-10-28T12:00:00.000Z',
    window_days: 7,
    totals: { pageviews: 363, pageviews_prev: 270, change_pct: 34, sites_open: 3 },
    pageviews_daily: series([13, 90, 60]),
    sites: [
        {
            id: 'big', name: 'Big Site', short: 'Big', host: 'big.example', url: 'https://big.example/',
            pageviews: 120, pageviews_prev: 100, change_pct: 20, opens_24h: 60, opens_7d: 120, opens_prev_7d: 100, growth_7d_pct: 20,
            daily: series([10, 50, 60]),
        },
        {
            id: 'small', name: 'Small Site', short: 'Small', host: 'small.example', url: 'https://small.example/',
            pageviews: 43, pageviews_prev: 20, change_pct: 115, opens_24h: 0, opens_7d: 43, opens_prev_7d: 20, growth_7d_pct: 115,
            daily: series([3, 40, 0]),
        },
        { id: 'live', name: 'Live Site', short: 'Live', host: 'live.example', url: 'https://live.example/', pageviews: 200, pageviews_prev: 150, change_pct: 33, daily: null },
    ],
    tools: [{
        id: 'tiny', name: 'Tiny tool', host: 'tiny.example', url: 'https://tiny.example/',
        opens_24h: 7, opens_7d: 39, opens_prev_7d: 10, growth_7d_pct: 290, daily: series([2, 30, 7]),
    }],
};
// Every sum the answer holds, as paths into it: [total, ...parts].
const SUMS = [
    ['sites.0.pageviews', 'sites.0.daily.0.n', 'sites.0.daily.1.n', 'sites.0.daily.2.n'],
    ['sites.1.pageviews', 'sites.1.daily.0.n', 'sites.1.daily.1.n', 'sites.1.daily.2.n'],
    ['sites.0.opens_7d', 'sites.0.daily.0.n', 'sites.0.daily.1.n', 'sites.0.daily.2.n'],
    ['sites.1.opens_7d', 'sites.1.daily.0.n', 'sites.1.daily.1.n', 'sites.1.daily.2.n'],
    ['sites.0.opens_24h', 'sites.0.daily.2.n'],
    ['sites.1.opens_24h', 'sites.1.daily.2.n'],
    ['tools.0.opens_7d', 'tools.0.daily.0.n', 'tools.0.daily.1.n', 'tools.0.daily.2.n'],
    ['tools.0.opens_24h', 'tools.0.daily.2.n'],
    ...DAYS.map((_, i) => [`pageviews_daily.${i}.n`, `sites.0.daily.${i}.n`, `sites.1.daily.${i}.n`]),
    ['totals.pageviews', 'sites.0.pageviews', 'sites.1.pageviews', 'sites.2.pageviews'],
    ['totals.pageviews', 'pageviews_daily.0.n', 'pageviews_daily.1.n', 'pageviews_daily.2.n', 'sites.2.pageviews'],
    ['totals.pageviews_prev', 'sites.0.pageviews_prev', 'sites.1.pageviews_prev', 'sites.2.pageviews_prev'],
];
// [change, now, before]: now = before * (1 + change / 100), rounded the way the sources round it.
const CHANGES = [
    ['totals.change_pct', 'totals.pageviews', 'totals.pageviews_prev'],
    ...[0, 1, 2].map((i) => [`sites.${i}.change_pct`, `sites.${i}.pageviews`, `sites.${i}.pageviews_prev`]),
    ...[0, 1].map((i) => [`sites.${i}.growth_7d_pct`, `sites.${i}.opens_7d`, `sites.${i}.opens_prev_7d`]),
    ['tools.0.growth_7d_pct', 'tools.0.opens_7d', 'tools.0.opens_prev_7d'],
];
const at = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/** What a reader can work out from a published answer: every sum and change solved until nothing new comes out. */
function rebuild(answer) {
    const known = new Map();
    for (const path of [...SUMS.flat(), ...CHANGES.flat()]) {
        const v = at(answer, path);
        if (v != null) known.set(path, v);
    }
    for (let changed = true; changed;) {
        changed = false;
        for (const [total, ...parts] of SUMS) {
            const unknown = [total, ...parts].filter((p) => !known.has(p));
            if (unknown.length !== 1) continue;
            const partsSum = parts.filter((p) => known.has(p)).reduce((a, p) => a + known.get(p), 0);
            known.set(unknown[0], unknown[0] === total ? partsSum : known.get(total) - partsSum);
            changed = true;
        }
        for (const [pct, now, before] of CHANGES) {
            if (!known.has(pct)) continue;
            if (known.has(now) && !known.has(before) && known.get(pct) !== -100) {
                known.set(before, Math.round(known.get(now) / (1 + known.get(pct) / 100))); changed = true;
            } else if (!known.has(now) && known.has(before)) {
                known.set(now, Math.round(known.get(before) * (1 + known.get(pct) / 100))); changed = true;
            }
        }
    }
    return known;
}

// Cross-window answers: one set of day counts, read the way OpenVibe.Network (server/stats/open.js) and Report's own
// query build ?days=7|30|90 on a given day: `daily` is the window, pageviews_prev the window before, the rolling
// seven days and the seven before them, the network's day the sum of the sites' days.
const TODAY = '2026-10-28';
const DAY_MS = 86_400_000;
const dayBack = (k) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - k * DAY_MS).toISOString().slice(0, 10);
// Days back from TODAY: three small days, one in the week before a 7-day answer (10), one in the window before a
// 30-day one (45), one in the window before a 90-day one (120); every other day is ten or fifty.
const COUNTS = { small: (k) => ({ 10: 3, 45: 2, 120: 4 })[k] ?? 10, big: () => 50 };
const range = (from, len) => Array.from({ length: len }, (_, i) => from + len - 1 - i);   // days back, oldest first
const sumOf = (id, backs) => backs.reduce((a, k) => a + COUNTS[id](k), 0);
const pct = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);
function answerAt(days, genBack = 0) {
    const win = range(genBack, days);
    const prev = range(genBack + days, days);
    const sites = Object.keys(COUNTS).map((id) => {
        const pv = sumOf(id, win);
        const before = sumOf(id, prev);
        const o7 = sumOf(id, range(genBack, 7));
        const p7 = sumOf(id, range(genBack + 7, 7));
        return {
            id, name: id, pageviews: pv, pageviews_prev: before, change_pct: pct(pv, before),
            opens_24h: COUNTS[id](genBack), opens_7d: o7, opens_prev_7d: p7, growth_7d_pct: pct(o7, p7),
            daily: win.map((k) => ({ day: dayBack(k), n: COUNTS[id](k) })),
        };
    });
    const all = (backs) => Object.keys(COUNTS).reduce((a, id) => a + sumOf(id, backs), 0);
    return {
        generated_at: `${dayBack(genBack)}T12:00:00.000Z`,
        window_days: days,
        totals: { pageviews: all(win), pageviews_prev: all(prev), change_pct: pct(all(win), all(prev)) },
        pageviews_daily: win.map((k) => ({ day: dayBack(k), n: all([k]) })),
        sites,
    };
}

/**
 * What a reader works out from several published answers together: each published number is a sum of day counts
 * (`site|day`); a change beside its published side gives the other side; sums are solved one unknown at a time, and
 * a sum whose days hold another's is reduced by it, until nothing new comes out.
 */
function solve(answers) {
    const eqs = [];
    const add = (vars, value) => { if (value != null && vars.length) eqs.push({ vars: new Set(vars), value: Number(value) }); };
    for (const a of answers) {
        const today = Date.parse(a.generated_at);
        const back = Math.round((Date.parse(`${TODAY}T00:00:00Z`) - Date.parse(new Date(today).toISOString().slice(0, 10) + 'T00:00:00Z')) / DAY_MS);
        const days = a.window_days;
        const ids = (a.sites || []).map((s) => s.id);
        const vars = (id, backs) => backs.map((k) => `${id}|${dayBack(k)}`);
        const win = range(back, days); const prev = range(back + days, days);
        const w7 = range(back, 7); const p7 = range(back + 7, 7);
        const withPct = (now, nowVars, pctV, prevVars) => {
            if (now == null || pctV == null || Number(pctV) === -100) return;
            add(prevVars, Math.round(Number(now) / (1 + Number(pctV) / 100)));
        };
        for (const s of a.sites || []) {
            for (const p of s.daily || []) add([`${s.id}|${p.day}`], p.n);
            add(vars(s.id, win), s.pageviews);
            add(vars(s.id, prev), s.pageviews_prev);
            add(vars(s.id, [back]), s.opens_24h);
            add(vars(s.id, w7), s.opens_7d);
            add(vars(s.id, p7), s.opens_prev_7d);
            withPct(s.pageviews, vars(s.id, win), s.change_pct, vars(s.id, prev));
            withPct(s.opens_7d, vars(s.id, w7), s.growth_7d_pct, vars(s.id, p7));
        }
        for (const p of a.pageviews_daily || []) add(ids.map((id) => `${id}|${p.day}`), p.n);
        const allVars = (backs) => ids.flatMap((id) => vars(id, backs));
        if (a.totals) {
            add(allVars(win), a.totals.pageviews);
            add(allVars(prev), a.totals.pageviews_prev);
            withPct(a.totals.pageviews, allVars(win), a.totals.change_pct, allVars(prev));
        }
    }
    const known = new Map();
    const seen = new Set();
    const keyOf = (e) => `${[...e.vars].sort().join(',')}=${e.value}`;
    let list = eqs;
    for (let changed = true; changed;) {
        changed = false;
        // Substitute what is known, solve single unknowns.
        list = list.map((e) => {
            let value = e.value; const vs = new Set();
            for (const v of e.vars) { if (known.has(v)) value -= known.get(v); else vs.add(v); }
            return { vars: vs, value };
        }).filter((e) => e.vars.size > 0);
        for (const e of list) {
            if (e.vars.size === 1) { const [v] = e.vars; if (!known.has(v)) { known.set(v, e.value); changed = true; } }
        }
        // A sum whose days hold another sum's days gives the difference.
        const extra = [];
        for (const a of list) for (const b of list) {
            if (a === b || a.vars.size >= b.vars.size) continue;
            if (![...a.vars].every((v) => b.vars.has(v))) continue;
            const d = { vars: new Set([...b.vars].filter((v) => !a.vars.has(v))), value: b.value - a.value };
            const k = keyOf(d);
            if (!seen.has(k)) { seen.add(k); extra.push(d); changed = true; }
        }
        list = list.concat(extra);
    }
    return known;
}

/** No day count of one to four can be worked out from the answers read together. */
function assertNoSmallRebuilt(answers) {
    const known = solve(answers);
    for (const [v, n] of known) {
        const [id, day] = v.split('|');
        const k = Math.round((Date.parse(`${TODAY}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
        const truth = COUNTS[id](k);
        assert.ok(!(truth >= 1 && truth < MIN_PUBLISHED), `${v} is rebuilt as ${n}: a withheld ${truth}`);
    }
}

(async () => {
    await check('publishCount: zero and five-and-up stay, one to four hide', () => {
        assert.strictEqual(MIN_PUBLISHED, 5);
        assert.strictEqual(publishCount(0), 0);
        assert.strictEqual(publishCount(1), null);
        assert.strictEqual(publishCount(4), null);
        assert.strictEqual(publishCount(5), 5);
        assert.strictEqual(publishCount(40), 40);
        assert.strictEqual(publishCount(null), null);
        const hidden = hideSmallCounts(STATS);
        assert.strictEqual(hidden.totals.pageviews, null);
        assert.strictEqual(hidden.totals.pageviews_prev, null);
        assert.strictEqual(hidden.totals.change_pct, null);
        assert.strictEqual(hidden.sites[0].pageviews, null);
        assert.strictEqual(hidden.sites[0].daily[0].n, null);
        assert.strictEqual(hidden.sites[1].pageviews, 40);
        assert.strictEqual(hidden.tools[0].opens_7d, null);
        assert.strictEqual(hidden.tools[0].daily[1].n, 40);
    });

    await check('a total that holds a withheld count is withheld too: the hidden count cannot be rebuilt', () => {
        // The attack works: with only the small cells blanked, 43 - 40 gives the 3 back, and the tool's 39 - 30 - 7 the 2.
        const cellsOnly = JSON.parse(JSON.stringify(CONSISTENT));
        cellsOnly.sites[1].daily[0].n = null;
        cellsOnly.tools[0].daily[0].n = null;
        assert.strictEqual(rebuild(cellsOnly).get('sites.1.daily.0.n'), 3);
        assert.strictEqual(rebuild(cellsOnly).get('tools.0.daily.0.n'), 2);

        const hidden = hideSmallCounts(CONSISTENT);
        const known = rebuild(hidden);
        for (const path of ['sites.1.daily.0.n', 'tools.0.daily.0.n']) {
            assert.strictEqual(at(hidden, path), null, `${path} is withheld`);
            assert.ok(!known.has(path), `${path} cannot be rebuilt from the published numbers (got ${known.get(path)})`);
        }
        // Everything a reader can work out is a published count or a sum of them: no one-to-four number appears.
        for (const [path, v] of known) {
            if (!/pct$/.test(path)) assert.ok(v === 0 || v >= 5, `${path} rebuilds to ${v}`);
        }
        // What holds the small cells is withheld: the site's window, its seven days, the network's day and total.
        assert.strictEqual(hidden.sites[1].pageviews, null);
        assert.strictEqual(hidden.sites[1].opens_7d, null);
        assert.strictEqual(hidden.sites[1].change_pct, null);
        assert.strictEqual(hidden.sites[1].growth_7d_pct, null);
        assert.deepStrictEqual(hidden.pageviews_daily.map((p) => p.n), [null, 90, 60]);
        assert.strictEqual(hidden.totals.pageviews, null);
        assert.strictEqual(hidden.totals.change_pct, null);
        assert.strictEqual(hidden.tools[0].opens_7d, null);
        assert.strictEqual(hidden.tools[0].growth_7d_pct, null);
        // What does not hold one stays: today's zero, the other sites' windows and days, the network's other days.
        assert.strictEqual(hidden.sites[1].opens_24h, 0);
        for (const k of ['pageviews', 'opens_24h', 'opens_7d', 'daily']) assert.deepStrictEqual(hidden.sites[0][k], CONSISTENT.sites[0][k], k);
        assert.strictEqual(hidden.sites[2].pageviews, 200);
        assert.strictEqual(hidden.tools[0].opens_24h, 7);
        // The windows before this one are withheld (present and null) with their changes: their days are another
        // answer's cells (the thirty-day daily, or the seven-day answer of a week ago), not checked here.
        for (const item of [...hidden.sites, ...hidden.tools]) {
            for (const k of ['pageviews_prev', 'change_pct', 'opens_prev_7d', 'growth_7d_pct']) {
                if (k in CONSISTENT[item.id === 'tiny' ? 'tools' : 'sites'].find((x) => x.id === item.id)) {
                    assert.ok(k in item && item[k] === null, `${item.id}.${k} is withheld, not dropped`);
                }
            }
        }
        assert.ok('pageviews_prev' in hidden.totals && hidden.totals.pageviews_prev === null);
        // Running the rule again changes nothing.
        assert.deepStrictEqual(hideSmallCounts(hidden), hidden);
    });

    await check('a change beside one missing side is withheld: it would give the other side back', () => {
        const hidden = hideSmallCounts({ totals: { pageviews: 40, change_pct: 900 }, sites: [{ id: 's', pageviews: 40, change_pct: 900 }] });
        assert.strictEqual(hidden.totals.change_pct, null, '40 / (1 + 9) would be the 4 views before');
        assert.strictEqual(hidden.sites[0].change_pct, null);
    });

    await check('a change against the window before is withheld even when that side is left out: it rebuilds it', () => {
        // 40 / (1 - 0.07) is the 43 of the window before, the same total a sent pageviews_prev would be.
        const hidden = hideSmallCounts({
            generated_at: '2026-10-28T12:00:00.000Z',
            window_days: 7,
            totals: { pageviews: 77408, change_pct: -25 },
            sites: [
                { id: 'big', pageviews: 32000, change_pct: 4 },
                { id: 'probe', pageviews: 40, change_pct: -7 },
                { id: 'gone', pageviews: 0, change_pct: -100 },
            ],
            tools: [{ id: 't', opens_7d: 40, growth_7d_pct: -7 }],
        });
        assert.strictEqual(hidden.totals.change_pct, null);
        assert.deepStrictEqual(hidden.sites.map((s) => s.change_pct), [null, null, null]);
        assert.strictEqual(hidden.tools[0].growth_7d_pct, null, 'the week before a seven-day answer is outside it');
        assert.deepStrictEqual(hideSmallCounts(hidden), hidden);
    });

    await check('a seven-day change inside a longer window stays unless it gives a small count back', () => {
        const at30 = (tool) => hideSmallCounts({ generated_at: '2026-10-28T12:00:00.000Z', window_days: 30, tools: [tool] }).tools[0];
        assert.strictEqual(at30({ id: 'big', opens_7d: 32000, growth_7d_pct: 4 }).growth_7d_pct, 4);
        assert.strictEqual(at30({ id: 'three', opens_7d: 7, growth_7d_pct: 133 }).growth_7d_pct, null, '7 / 2.33 is the 3 before');
        assert.strictEqual(at30({ id: 'five', opens_7d: 10, growth_7d_pct: 100 }).growth_7d_pct, 100);
        assert.strictEqual(at30({ id: 'withheld', opens_7d: 40, opens_prev_7d: null, growth_7d_pct: 33 }).growth_7d_pct, null);
        assert.strictEqual(hideSmallCounts({ window_days: 30, tools: [{ id: 'undated', opens_7d: 40, opens_prev_7d: 40, growth_7d_pct: 0 }] }).tools[0].opens_prev_7d, null,
            'without a today the week before cannot be placed inside the window');
    });

    await check('cross-window: the 7-day week before is not given back by the 30-day daily', () => {
        const week = hideSmallCounts(answerAt(7));
        const month = hideSmallCounts(answerAt(30));
        // The attack the old rule allowed: the seven-day answer's week before (63) minus the thirty-day answer's
        // published days of that week (60) is the withheld 3.
        const leaky = JSON.parse(JSON.stringify(week));
        leaky.sites[0].pageviews_prev = 63;
        assert.strictEqual(solve([leaky, month]).get(`small|${dayBack(10)}`), 3);
        assert.strictEqual(at(month, 'sites.0.daily.19.n'), null, 'the 3 is withheld in the thirty-day daily');
        for (const k of ['pageviews_prev', 'change_pct', 'opens_prev_7d', 'growth_7d_pct']) {
            assert.strictEqual(week.sites[0][k], null, `7d ${k}`);
        }
        assert.strictEqual(week.totals.pageviews_prev, null);
        assert.strictEqual(week.totals.change_pct, null);
        assertNoSmallRebuilt([week, month]);
        // Inside the thirty days the week before is checked: withheld for the small site, published for the other.
        assert.strictEqual(month.sites[0].opens_prev_7d, null);
        assert.strictEqual(month.sites[1].opens_prev_7d, 350);
        assert.strictEqual(month.sites[1].growth_7d_pct, 0);
    });

    await check('cross-window: the 30-day window before is not given back by the 90-day daily', () => {
        const month = hideSmallCounts(answerAt(30));
        const quarter = hideSmallCounts(answerAt(90));
        const leaky = JSON.parse(JSON.stringify(month));
        leaky.sites[0].pageviews_prev = answerAt(30).sites[0].pageviews_prev;
        assert.strictEqual(solve([leaky, quarter]).get(`small|${dayBack(45)}`), 2);
        assert.strictEqual(month.sites[0].pageviews_prev, null);
        assert.strictEqual(month.totals.pageviews_prev, null);
        assert.strictEqual(month.totals.change_pct, null);
        assertNoSmallRebuilt([month, quarter]);
    });

    await check('cross-time: the 90-day window before is the 90-day daily of ninety days ago', () => {
        const today = hideSmallCounts(answerAt(90));
        const earlier = hideSmallCounts(answerAt(90, 90));
        const leaky = JSON.parse(JSON.stringify(today));
        leaky.sites[0].pageviews_prev = answerAt(90).sites[0].pageviews_prev;
        assert.strictEqual(solve([leaky, earlier]).get(`small|${dayBack(120)}`), 4);
        assert.strictEqual(today.sites[0].pageviews_prev, null);
        assert.strictEqual(today.totals.pageviews_prev, null);
        assertNoSmallRebuilt([today, earlier]);
    });

    await check('every window, today and one window ago, read together gives no withheld count back', () => {
        const answers = [];
        for (const days of [7, 30, 90]) for (const back of [0, days]) answers.push(hideSmallCounts(answerAt(days, back)));
        assertNoSmallRebuilt(answers);
        for (const a of answers) assert.deepStrictEqual(hideSmallCounts(a), a, 'running the rule again changes nothing');
    });

    const c = await boot({ data: { stats: CONSISTENT } });
    try {
        await check('the stats JSON, the downloads and the page with consistent totals give no hidden count back', async () => {
            const r = await c.get('/api/v1/stats?days=7');
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            const known = rebuild(body);
            assert.ok(!known.has('sites.1.daily.0.n'), 'the small site day cannot be rebuilt from the JSON');
            assert.ok(!known.has('tools.0.daily.0.n'), 'the small tool day cannot be rebuilt from the JSON');
            assert.strictEqual(body.totals.pageviews, null);
            assert.strictEqual(body.sites.find((s) => s.id === 'small').pageviews, null);
            assert.ok(!r.text.includes('363') && !r.text.includes('"pageviews":43'), 'neither total that holds the 3 is published');

            const j = await c.get('/datasets/network-daily.json?days=7');
            assert.strictEqual(j.status, 200, j.text);
            assert.deepStrictEqual(JSON.parse(j.text).rows.map((x) => [x.date, x.page_views]), [['2026-10-27', 90], ['2026-10-28', 60]]);
            const csv = await c.get('/datasets/network-daily.csv?days=7');
            assert.ok(!csv.text.includes('2026-10-26') && !csv.text.includes(',13,'), 'the network day holding the 3 is not exported');

            const page = await c.get('/stats?days=7');
            assert.strictEqual(page.status, 200, page.text);
            assert.ok(!page.text.includes('363'), 'the network total is not on the page');
            assert.ok(!page.text.includes('data-l="Page views">43'), 'the small site total is not on the page');
            assert.ok(page.text.includes('data-l="Page views">120'), 'a site without a hidden day keeps its total');
        });
    } finally {
        await c.close();
    }

    const t = await boot({ data: { stats: STATS } });
    try {
        await check('the open stats JSON hides small page-view and tool counts', async () => {
            const r = await t.get('/api/v1/stats?days=7');
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            assert.strictEqual(body.totals.pageviews, null);
            assert.strictEqual(body.totals.pageviews_prev, null);
            assert.strictEqual(body.totals.change_pct, null);
            assert.deepStrictEqual(body.pageviews_daily.map((p) => p.n), [null, 40, 0]);
            const small = body.sites.find((s) => s.id === 'small');
            const big = body.sites.find((s) => s.id === 'big');
            assert.strictEqual(small.pageviews, null);
            assert.deepStrictEqual(small.daily.map((p) => p.n), [null, 40]);
            assert.strictEqual(big.pageviews, 40);
            assert.strictEqual(body.tools[0].opens_24h, null);
            assert.strictEqual(body.tools[0].opens_7d, null);
            assert.strictEqual(body.tools[0].opens_prev_7d, null);
            assert.deepStrictEqual(body.tools[0].daily.map((p) => p.n), [null, 40]);
            assert.ok(!r.text.includes('"pageviews":3'), 'no raw small count in the JSON');
            assert.ok(!r.text.includes('"n":3'), 'no raw small day count in the JSON');
            assert.ok(!r.text.includes('"opens_7d":3'), 'no raw small tool count in the JSON');
        });

        await check('the JSON and CSV downloads hide small page views too', async () => {
            const j = await t.get('/datasets/network-daily.json?days=7');
            assert.strictEqual(j.status, 200, j.text);
            const ds = JSON.parse(j.text);
            assert.deepStrictEqual(ds.rows, [
                { date: '2026-10-27', page_views: 40, new_accounts: 7 },
                { date: '2026-10-28', page_views: 0, new_accounts: null },
            ]);
            assert.ok(!j.text.includes('2026-10-26'), 'the small day is not in the JSON export');
            const c = await t.get('/datasets/network-daily.csv?days=7');
            assert.strictEqual(c.status, 200, c.text);
            assert.strictEqual(c.text, 'date,page_views,new_accounts\r\n2026-10-27,40,7\r\n2026-10-28,0,\r\n');
            const direct = networkDaily(STATS, { days: 7 });
            assert.deepStrictEqual(direct.rows.map((r) => [r.date, r.page_views]), [['2026-10-27', 40], ['2026-10-28', 0]]);
        });

        await check('the public HTML does not show a hidden small site count', async () => {
            const r = await t.get('/stats?days=7');
            assert.strictEqual(r.status, 200, r.text);
            assert.ok(!r.text.includes('data-l="Page views">3'), 'small site page views stay hidden');
            assert.ok(r.text.includes('data-l="Page views">40'), 'the big site count is shown');
            assert.ok(!r.text.includes('4 page views') && !r.text.includes('3 page views'), 'no small total wording');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
