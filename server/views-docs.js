'use strict';

/**
 * A creator's views documents (12-16): the one place Report builds them, for the API (/api/v1/views/me, /views/item)
 * and for the pages that draw them (/views, /views/i). Every number is Media's own (server/views-numbers.js derives only
 * shares and changes); real numbers are read as a first-party service and only ever for the item's creator or an admin.
 */
const viewsNumbers = require('./views-numbers');
const datasets = require('./datasets');

const REF_SERVICE = /^[a-z][a-z0-9-]{1,39}$/;
// Media #641 filters the pinned SDK 0.216.0 does not forward yet: views by hour, by kind and new vs returning people.
const EXTRA_FILTERS = { by_hour: 1, people: 1, by_kind: 1 };
const LIVE_EXTRA = { now: 1 };
const LIVE_BUDGET_MS = 500;
const HISTORY_COUNTS = ['views', 'impressions', 'previews', 'opens', 'plays', 'bot_views', 'watched', 'people', 'engaged', 'completed', 'watch_seconds', 'chats', 'peak_concurrent'];

/** Live presence stays off by default until Media #758 (live-heartbeat freshness) is deployed and one full
 * 90-second window has passed after that deploy; only then set VIEWS_LIVE_NOW=1. Ordinary traffic could revive an expired count on Media main. */
const liveNowEnabled = () => process.env.VIEWS_LIVE_NOW === '1';
const REF_KIND = /^[a-z][a-z0-9_]{1,39}$/;

/** Active watchers (Media now=1, plan views-analytics): live heartbeats in the last 90 s, real answers only; null when absent, never 0 guessed.
 * Only a safe non-negative integer JSON number is a verified count: strings, booleans, fractions, negatives and unsafe integers are rejected. */
function liveNowOf(answer) {
    const v = answer && answer.totals && answer.totals.live_now;
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/** The optional live read: bounded on its own deadline and null on failure, so it never holds or takes
 * the historical numbers down (the shared client's normal timeout is four seconds). */
async function liveCount(viewsData, query) {
    let timer;
    try {
        const ask = viewsData.aggregate({ ...query, limit: 1 }, { real: true, extra: LIVE_EXTRA, timeoutMs: LIVE_BUDGET_MS });
        const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(null), LIVE_BUDGET_MS); });
        return liveNowOf(await Promise.race([ask, deadline]));
    } catch { return null; }
    finally { clearTimeout(timer); }
}

/** Raw historical totals never publish a live count: live_now/live_* can only come from the gated, validated live read. */
function stripLive(totals) {
    const out = {};
    for (const [key, value] of Object.entries(totals || {})) if (!/^live_/i.test(key)) out[key] = value;
    return out;
}

/** A count Media sent: a safe non-negative integer, or null (never a guessed zero). */
function countOf(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * The public number beside the real one (the plan's "public vs real", the inflation ratio): how many public views there
 * were per qualifying watch. Never a rate: the two totals are independent and can overlap across days, so more watches
 * than views is a real state and is not clamped. No qualifying watch means no ratio, and never a guessed zero. Media
 * sends its own `real_share` (the other way round, clamped to 1); this is the figure the creator's page reads in words,
 * so the page and this document say the same thing.
 */
function inflationOf(totals) {
    const views = countOf(totals && totals.views);
    const watched = countOf(totals && totals.watched);
    if (views == null || watched == null) return null;
    if (watched === 0) return { public: views, real: 0, ratio: null };
    // The same rounding the page reads in words: a whole number above a hundred, two decimals below it.
    const ratio = views >= 100 * watched ? Math.round(views / watched) : Math.round((views / watched) * 100) / 100;
    return { public: views, real: watched, ratio };
}

/** A raw historical totals object is only trusted when every present count is a safe non-negative integer. */
function validTotals(totals) {
    if (!totals || typeof totals !== 'object' || Array.isArray(totals)) return false;
    for (const key of HISTORY_COUNTS) {
        const v = totals[key];
        if (v === undefined || v === null) continue;
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return false;
    }
    return true;
}

/** Totals Media left out are no counts (each reads Not reported), never a reason to drop the rows it did send. */
const sentTotals = (totals) => (totals === undefined || totals === null ? {} : totals);

// Media's computed_at (Media #823): a plain UTC ISO time with milliseconds or none, nothing looser that Date.parse
// would still read (a bare "1" is 2001).
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * When Media computed one answer, from its own `computed_at`, or null when it did not say (a Media from before #823)
 * or said something that is not a time. Never later than `readMs`, the moment the answer reached Report: a Media
 * clock running ahead cannot make the numbers look fresher than they arrived.
 */
function computedAtOf(answer, readMs) {
    const raw = answer && answer.computed_at;
    if (typeof raw !== 'string' || !ISO_UTC.test(raw)) return null;
    const t = Date.parse(raw);
    if (!Number.isFinite(t) || t <= 0) return null;
    return Number.isFinite(readMs) && readMs > 0 ? Math.min(t, readMs) : t;
}

/**
 * With a clock, note how old each count read is: the time Media computed it (its `computed_at`), else the moment it
 * came back. The document's read_at is the earliest of them, so "Updated" never claims the numbers are fresher than
 * the oldest one on the page, and a slower read beside them cannot move it.
 */
function readClock(clock) {
    const stamps = [];
    const seen = (promise) => (clock ? Promise.resolve(promise).then((answer) => {
        if (answer) {
            const arrived = Number(clock());
            const computed = computedAtOf(answer, arrived);
            stamps.push(computed != null ? computed : arrived);
        }
        return answer;
    }) : promise);
    const readAt = () => {
        const ok = stamps.filter((t) => Number.isFinite(t) && t > 0);
        return ok.length ? Math.min(...ok) : null;
    };
    return { seen, readAt };
}

/** Network role admin or owner reads every creator's numbers. */
const isViewsAdmin = (user) => Boolean(user && ['admin', 'owner'].includes(String(user.role || '').trim().toLowerCase()));

/** 7, 30 or 90 (30 when absent); null for anything else. */
function viewDays(raw) {
    if (raw == null || raw === '') return 30;
    const d = Number(raw);
    return [7, 30, 90].includes(d) ? d : null;
}

/**
 * The signed-in creator's own views over `days`, or null when Media did not answer any part. With `clock` (the
 * pages), the document carries `read_at`: when the counts came back, not when the slowest read beside them did.
 */
async function meDoc(viewsData, subject, days, { includeLive = true, clock = null } = {}) {
    const wantLive = includeLive && liveNowEnabled();
    const { seen, readAt } = readClock(clock);
    const [current, sites, items, previous, live] = await Promise.all([
        seen(viewsData.aggregate({ scope: 'creator', id: subject, days, by_day: 1, by_agent: 1 }, { real: true, extra: EXTRA_FILTERS })),
        seen(viewsData.aggregate({ scope: 'site', creator: subject, days, limit: 50 }, { real: true })),
        seen(viewsData.aggregate({ scope: 'item', creator: subject, days, limit: 20 }, { real: true })),
        seen(viewsData.aggregate({ scope: 'creator', id: subject, days, offset_days: days }, { real: true })),
        wantLive ? liveCount(viewsData, { scope: 'creator', id: subject, days }) : Promise.resolve(null),
    ]);
    if (!current || !sites || !items || !previous) return null;
    const currentSent = sentTotals(current.totals), previousSent = sentTotals(previous.totals);
    if (!validTotals(currentSent) || !validTotals(previousSent)) return null;
    const currentTotals = stripLive(currentSent), previousTotals = stripLive(previousSent);
    return {
        subject, days, from: current.from, to: current.to,
        ...(clock ? { read_at: readAt() } : {}),
        totals: currentTotals,
        live_now: live,
        previous: { from: previous.from, to: previous.to, totals: previousTotals },
        change_pct: viewsNumbers.changePct(currentTotals, previousTotals),
        funnel: viewsNumbers.funnelOf(currentTotals, previousTotals),
        by_site: viewsNumbers.withViewShare(sites.rows, currentTotals.views),
        by_day: current.daily || [],
        top_items: items.rows,
        // Which crawlers looked (Media 0036, by_agent): [{ agent, views }], an empty list from a Media without it.
        bots: Array.isArray(current.bots) ? current.bots : [],
        // Views by hour (Media 0037, by_hour): the last 48 UTC hours, oldest first, zero hours included.
        hours: Array.isArray(current.hours) ? current.hours : [],
        // New vs returning people (Media, people): { total, new, returning } or { total, hidden: true } below 5.
        people: current.people && typeof current.people === 'object' ? current.people : null,
        // Views and real watchers split by service and kind (Media by_kind): [{ service, kind, views, ...real }].
        by_kind: Array.isArray(current.by_kind) ? current.by_kind : [],
        // The figure the plan names and the totals alone do not say (views-analytics-1216, piece 4: "public vs real",
        // the inflation ratio): the public number beside the real one. The crawlers' share is Media's own (its rows
        // carry bot_share) and is drawn from the totals, not derived here a second time.
        inflation: inflationOf(currentTotals),
    };
}

/** A view ref from a query (service, kind, id), or null when it is not one. */
function refOf(q) {
    const service = String((q && q.service) || '');
    const kind = String((q && q.kind) || '');
    const id = String((q && q.id) || '');
    if (!REF_SERVICE.test(service) || !REF_KIND.test(kind) || !id || id.length > 200) return null;
    return { service, kind, id };
}

/**
 * One item's views for its creator or an admin: { status: 'ok', doc } or { status: 'down' | 'not_found' | 'denied' }.
 * Whether the item exists is said only after the caller is known to be signed in (the routes check that first).
 */
async function itemDoc(viewsData, { user, subject, ref, days, clock = null }) {
    const { service, kind, id } = ref;
    const { seen, readAt } = readClock(clock);
    const current = await seen(viewsData.aggregate({ scope: 'item', service, kind, id, days, by_day: 1, by_agent: 1 }, { real: true, extra: EXTRA_FILTERS }));
    if (!current) return { status: 'down' };
    if (!current.rows.length) return { status: 'not_found' };
    const creator = current.rows[0].creator || null;
    if (!isViewsAdmin(user) && creator !== subject) return { status: 'denied' };
    const [sites, previous, live] = await Promise.all([
        seen(viewsData.aggregate({ scope: 'site', service, kind, item_id: id, days, limit: 50 }, { real: true })),
        seen(viewsData.aggregate({ scope: 'item', service, kind, id, days, offset_days: days }, { real: true })),
        liveNowEnabled() ? liveCount(viewsData, { scope: 'item', service, kind, id, days }) : Promise.resolve(null),
    ]);
    if (!sites || !previous) return { status: 'down' };
    const currentSent = sentTotals(current.totals), previousSent = sentTotals(previous.totals);
    if (!validTotals(currentSent) || !validTotals(previousSent)) return { status: 'down' };
    const currentTotals = stripLive(currentSent), previousTotals = stripLive(previousSent);
    return {
        status: 'ok',
        doc: {
            service, kind, id, days, from: current.from, to: current.to, creator,
            ...(clock ? { read_at: readAt() } : {}),
            totals: currentTotals,
            live_now: live,
            previous: { from: previous.from, to: previous.to, totals: previousTotals },
            change_pct: viewsNumbers.changePct(currentTotals, previousTotals),
            funnel: viewsNumbers.funnelOf(currentTotals, previousTotals),
            by_site: viewsNumbers.withViewShare(sites.rows, currentTotals.views),
            by_day: current.daily || [],
            bots: Array.isArray(current.bots) ? current.bots : [],
            hours: Array.isArray(current.hours) ? current.hours : [],
            people: current.people && typeof current.people === 'object' ? current.people : null,
            // The same figure as the creator's page: the public number beside the real one.
            inflation: inflationOf(currentTotals),
        },
    };
}

/**
 * The watch-through curve from Media's 20 furthest-point buckets: at each 5 % step, the share of people who got at
 * least that far (the first step is 100 %). Null under MIN_PEOPLE people, where a curve says nothing (the research's
 * "omit curves when there are too few sessions").
 */
const MIN_PEOPLE = 5;
function curveOf(buckets) {
    if (!Array.isArray(buckets) || buckets.length !== 20) return null;
    const total = buckets.reduce((a, b) => a + (Number(b) || 0), 0);
    if (total < MIN_PEOPLE) return null;
    let left = total;
    const points = buckets.map((b, i) => {
        const share = left / total;
        left -= Number(b) || 0;
        return { at_pct: i * 5, share_pct: Math.round(share * 1000) / 10 };
    });
    const half = points.find((p) => p.at_pct > 0 && p.share_pct <= 50);
    return { people: total, points, half_at_pct: half ? half.at_pct : null, finished_pct: Math.round(((Number(buckets[19]) || 0) / total) * 1000) / 10 };
}

/** The CSV's columns, each with the Media count it reads: the public side first, then the real side. */
const CSV_COLUMNS = [
    ['day', null], ['public_views', 'views'], ['crawler_views', 'bot_views'], ['seen_in_feeds', 'impressions'],
    ['previews', 'previews'], ['opens', 'opens'], ['plays', 'plays'], ['watched', 'watched'],
    ['new_viewers_by_item', 'people'], ['engaged', 'engaged'], ['finished', 'completed'],
    ['watch_seconds', 'watch_seconds'], ['peak_concurrent', 'peak_concurrent'],
];
const CSV_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A creator's own views document as a download (plan card 56: "authorized private CSV"): one row a day, Media's own
 * counts only. A count Media did not send is an empty cell, never a guessed zero; a row without a plain date is left
 * out. No item, site, crawler or viewer id is written: only the day and the counts.
 */
function dailyCsv(byDay) {
    const rows = (Array.isArray(byDay) ? byDay : [])
        .filter((r) => r && CSV_DAY.test(String(r.day || '')))
        .map((r) => Object.fromEntries(CSV_COLUMNS.map(([name, key]) => [name, key ? countOf(r[key]) : String(r.day)])));
    return datasets.toCsv({ columns: CSV_COLUMNS.map(([name]) => name), rows });
}

function meCsv(doc) {
    return dailyCsv(doc && doc.by_day);
}

/** One item's views document as a download: the same day/count columns, no item, site, crawler or viewer id. */
function itemCsv(doc) {
    return dailyCsv(doc && doc.by_day);
}

module.exports = { computedAtOf, isViewsAdmin, viewDays, meDoc, meCsv, itemCsv, refOf, itemDoc, curveOf, liveNowOf, validTotals, inflationOf, MIN_PEOPLE };
