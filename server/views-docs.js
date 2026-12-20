'use strict';

/**
 * A creator's views documents (12-16): the one place Report builds them, for the API (/api/v1/views/me, /views/item)
 * and for the pages that draw them (/views, /views/i). Every number is Media's own (server/views-numbers.js derives only
 * shares and changes); real numbers are read as a first-party service and only ever for the item's creator or an admin.
 */
const viewsNumbers = require('./views-numbers');

const REF_SERVICE = /^[a-z][a-z0-9-]{1,39}$/;
// Media #641 filters the pinned SDK 0.216.0 does not forward yet: views by hour, by kind and new vs returning people.
const EXTRA_FILTERS = { by_hour: 1, people: 1, by_kind: 1 };
const LIVE_EXTRA = { now: 1 };
const REF_KIND = /^[a-z][a-z0-9_]{1,39}$/;

/** Active watchers (Media now=1, plan views-analytics): live heartbeats in the last 90 s, real answers only; null when absent, never 0 guessed.
 * Only a safe non-negative integer JSON number is a verified count: strings, booleans, fractions, negatives and unsafe integers are rejected. */
function liveNowOf(answer) {
    const v = answer && answer.totals && answer.totals.live_now;
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/** The optional live read: a failure (or malformed answer) is null and never takes the historical numbers down. */
async function liveCount(viewsData, query) {
    try { return liveNowOf(await viewsData.aggregate({ ...query, limit: 1 }, { real: true, extra: LIVE_EXTRA })); }
    catch { return null; }
}

/** Network role admin or owner reads every creator's numbers. */
const isViewsAdmin = (user) => Boolean(user && ['admin', 'owner'].includes(String(user.role || '').trim().toLowerCase()));

/** 7, 30 or 90 (30 when absent); null for anything else. */
function viewDays(raw) {
    if (raw == null || raw === '') return 30;
    const d = Number(raw);
    return [7, 30, 90].includes(d) ? d : null;
}

/** The signed-in creator's own views over `days`, or null when Media did not answer any part. */
async function meDoc(viewsData, subject, days, { includeLive = true } = {}) {
    const [current, sites, items, previous, live] = await Promise.all([
        viewsData.aggregate({ scope: 'creator', id: subject, days, by_day: 1, by_agent: 1 }, { real: true, extra: EXTRA_FILTERS }),
        viewsData.aggregate({ scope: 'site', creator: subject, days, limit: 50 }, { real: true }),
        viewsData.aggregate({ scope: 'item', creator: subject, days, limit: 20 }, { real: true }),
        viewsData.aggregate({ scope: 'creator', id: subject, days, offset_days: days }, { real: true }),
        includeLive ? liveCount(viewsData, { scope: 'creator', id: subject, days }) : Promise.resolve(null),
    ]);
    if (!current || !sites || !items || !previous) return null;
    return {
        subject, days, from: current.from, to: current.to,
        totals: current.totals,
        live_now: live,
        previous: { from: previous.from, to: previous.to, totals: previous.totals },
        change_pct: viewsNumbers.changePct(current.totals, previous.totals),
        funnel: viewsNumbers.funnelOf(current.totals, previous.totals),
        by_site: viewsNumbers.withViewShare(sites.rows, current.totals && current.totals.views),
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
async function itemDoc(viewsData, { user, subject, ref, days }) {
    const { service, kind, id } = ref;
    const current = await viewsData.aggregate({ scope: 'item', service, kind, id, days, by_day: 1, by_agent: 1 }, { real: true, extra: EXTRA_FILTERS });
    if (!current) return { status: 'down' };
    if (!current.rows.length) return { status: 'not_found' };
    const creator = current.rows[0].creator || null;
    if (!isViewsAdmin(user) && creator !== subject) return { status: 'denied' };
    const [sites, previous, live] = await Promise.all([
        viewsData.aggregate({ scope: 'site', service, kind, item_id: id, days, limit: 50 }, { real: true }),
        viewsData.aggregate({ scope: 'item', service, kind, id, days, offset_days: days }, { real: true }),
        liveCount(viewsData, { scope: 'item', service, kind, id, days }),
    ]);
    if (!sites || !previous) return { status: 'down' };
    return {
        status: 'ok',
        doc: {
            service, kind, id, days, from: current.from, to: current.to, creator,
            totals: current.totals,
            live_now: live,
            previous: { from: previous.from, to: previous.to, totals: previous.totals },
            change_pct: viewsNumbers.changePct(current.totals, previous.totals),
            funnel: viewsNumbers.funnelOf(current.totals, previous.totals),
            by_site: viewsNumbers.withViewShare(sites.rows, current.totals && current.totals.views),
            by_day: current.daily || [],
            bots: Array.isArray(current.bots) ? current.bots : [],
            hours: Array.isArray(current.hours) ? current.hours : [],
            people: current.people && typeof current.people === 'object' ? current.people : null,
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

module.exports = { isViewsAdmin, viewDays, meDoc, refOf, itemDoc, curveOf, liveNowOf, MIN_PEOPLE };
