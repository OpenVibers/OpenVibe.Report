'use strict';
/**
 * The monthly transparency report's inputs, checked for one finished month (plan new 112). Staff only, behind
 * REPORT_TRANSPARENCY_INPUTS; nothing here is published. Each input says where it would come from and what that
 * source answered for the month:
 *
 *   counted        the source gave a number for the month
 *   known_zero     the source said 0 for the month (a measured zero)
 *   hidden         the source hides a small count (Network's "a few")
 *   partial        the source covers only part of the month
 *   no_row         the source answered, but has nothing for the month: unmeasured, not zero
 *   no_answer      the source failed or timed out: unknown, never zero
 *   not_connected  Report has no source for it yet; the owner supplies and checks it by hand
 *
 * Owner approval to publish is never given here: `ready` is false until a later step records that approval.
 */

const { usdExact } = require('./analytics/ai-usage');

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** 'YYYY-MM' of the month before the one `at` is in (UTC). */
function lastFinishedMonth(at) {
    const d = new Date(at);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

/** The asked month if it is a well-formed, finished UTC month; null otherwise. No month asked is last month. */
function finishedMonth(value, at) {
    const raw = Array.isArray(value) ? value[0] : value;
    if (raw == null || raw === '') return lastFinishedMonth(at);
    const s = String(raw);
    if (!MONTH_RE.test(s)) return null;
    return s < new Date(at).toISOString().slice(0, 7) ? s : null;
}

/** The first and last day (YYYY-MM-DD) and the day count of a month. */
function monthDays(month) {
    const [y, m] = month.split('-').map(Number);
    // setUTCFullYear, not Date.UTC: Date.UTC reads a year 0-99 as 1900-1999.
    const end = new Date(0);
    end.setUTCFullYear(y, m, 0);
    const days = end.getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(days).padStart(2, '0')}`, days };
}

const NOT_CONNECTED = [
    { key: 'revenue', label: 'Revenue', source: 'OpenVibe.Billing ledger', detail: 'Billing answers Report only for a rolling window of days, not a closed month. Check the month against Billing\'s ledger by hand.' },
    { key: 'payouts', label: 'Creator payouts', source: 'OpenVibe.Billing ledger', detail: 'No monthly payout total reaches Report. Check it against Billing\'s ledger by hand.' },
    { key: 'hosting', label: 'Hosting bills', source: 'The owner', detail: 'No bill reaches Report. A bill that is missing is unknown, not zero.' },
    { key: 'legal', label: 'Legal and email requests', source: 'The owner', detail: 'The mailbox count is kept outside Report.' },
    { key: 'government', label: 'Government requests', source: 'The owner', detail: 'Only a count the owner confirms may be used.' },
    { key: 'uptime', label: 'Uptime, control and chat', source: 'Not yet chosen', detail: 'No dated uptime figure reaches Report. Link the public status page instead of copying counts.' },
    { key: 'edge', label: 'Edge and site safety checks', source: 'Not yet chosen', detail: 'Sites describe their checks differently. No automatic check measured is unmeasured, not zero.' },
];

/** Network's user-card report counts for the month (server/data/network.js transparency()). */
async function moderationInput(network, month) {
    const base = { key: 'moderation', label: 'User reports', source: 'OpenVibe.Network, reports filed on the user card' };
    let data = null;
    try { data = network && typeof network.transparency === 'function' ? await network.transparency() : null; } catch { data = null; }
    if (!data || !Array.isArray(data.months)) return { ...base, state: 'no_answer', detail: 'Network did not answer, or has its report counts turned off.' };
    const row = data.months.find((m) => m && m.month === month);
    if (!row || !('received' in row)) return { ...base, state: 'no_row', detail: 'Network has no count for this month.' };
    if (row.received === null) return { ...base, state: 'hidden', detail: `A few: fewer than ${Number(data.min_count) || 5}, hidden by Network.` };
    // Only a JSON number is a count: Number(''), Number(false) and Number([]) are 0, which would turn an answer that
    // is not a count into a known zero.
    const n = row.received;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return { ...base, state: 'no_answer', detail: 'Network answered a count that is not a whole number.' };
    return { ...base, state: n === 0 ? 'known_zero' : 'counted', value: n, detail: n === 0 ? 'Network counted none.' : `${n} reports received.` };
}

/** Report's own AI meter: which days of the month have meter rows. A day without one is unmeasured. */
async function inferenceInput(aiUsage, month) {
    const base = { key: 'inference', label: 'AI model cost', source: 'OpenVibe.Report AI meter' };
    if (!aiUsage || typeof aiUsage.usage !== 'function') return { ...base, state: 'no_answer', detail: 'Report has no database in this process.' };
    const { from, to, days } = monthDays(month);
    let rows;
    try { rows = await aiUsage.usage({ from, to, group: 'day' }); } catch { return { ...base, state: 'no_answer', detail: 'The meter could not be read.' }; }
    if (!Array.isArray(rows)) return { ...base, state: 'no_answer', detail: 'The meter could not be read.' };
    const covered = new Set(rows.map((r) => String(r.key).slice(0, 10)).filter((d) => d >= from && d <= to)).size;
    if (!covered) return { ...base, state: 'no_row', detail: `No meter rows on any of the ${days} days.` };
    const totals = typeof aiUsage.totalsOf === 'function' ? aiUsage.totalsOf(rows) : null;
    // The calls the meter could not tell were already counted (ai-usage unresolvedUsage): the cost may be short by them.
    // A failed read is no answer, never a cost read as complete.
    let unresolved = null;
    if (typeof aiUsage.unresolved === 'function') {
        try { unresolved = await aiUsage.unresolved({ from, to }); } catch { return { ...base, state: 'no_answer', detail: 'The meter could not be read.' }; }
    }
    const short = unresolved && unresolved.calls > 0
        ? ` It may be short by up to ${unresolved.calls} ${unresolved.calls === 1 ? 'call' : 'calls'} the meter could not tell were already counted (list cost ${usdExact(unresolved.list_cost_usd)}${unresolved.unpriced_calls ? `, ${unresolved.unpriced_calls} with no price` : ''}).`
        : '';
    const cost = totals ? ` List cost $${totals.list_cost_usd.toFixed(2)} over ${totals.calls} calls.${short}` : '';
    return { ...base, state: covered === days ? 'counted' : 'partial', detail: `Meter rows on ${covered} of ${days} days.${cost}` };
}

async function checkInputs({ month, network = null, aiUsage = null, now = () => Date.now() } = {}) {
    const [moderation, inference] = await Promise.all([moderationInput(network, month), inferenceInput(aiUsage, month)]);
    const inputs = [moderation, inference, ...NOT_CONNECTED.map((i) => ({ ...i, state: 'not_connected' }))];
    return { month, checked_at: new Date(now()).toISOString(), inputs, approved: false, ready: false };
}

module.exports = { checkInputs, finishedMonth, lastFinishedMonth, monthDays };
