'use strict';
/**
 * The AI ledger (plan L40 and L41): Report keeps the meter.
 *
 * OpenVibe.AI writes one ai.call.recorded@1 event per run. Report takes that event on its own HMAC-verified
 * /internal/events, writes the record once (the key is the system and the run id, or the turn id), and rolls the
 * records up by day. The raw records are kept for 90 days; the roll-ups are kept for good.
 *
 * The questions:
 *   usage()      the rows of one group (day, site, model, effort, system, paid_by), for one person or for everyone
 *   personUsage() one person's own rows (day, week, month, provider, model, effort, surface, paid_by), their totals, what
 *               each way of paying cost, and two or three plain lines about them. The person is the one their
 *               session names, never a query parameter.
 *   openTotals() the public totals: the tokens, the cache's share, the own-key share and the spend by week.
 *               No person, no site and no key is in them: the rows are summed before they are answered.
 *
 * A group that fewer than ten people share reads 'fewer than 10' instead of counting them.
 */

const { recordPerformance, recordTask, performance } = require('./ai-performance');
const { ERASE_LOCK, subjectForms, isErased, markErased } = require('../identity/erased');

const GROUPS = { day: 'day', site: 'attribution', model: 'model', effort: 'effort', system: 'system', paid_by: 'paid_by' };
/** The groups a person may ask for their own rows. */
const PERSON_GROUPS = Object.freeze(['day', 'week', 'month', 'provider', 'model', 'effort', 'surface', 'paid_by']);
const RAW_RETENTION_DAYS = 90;
/** The price sources that name a typed price, so a $0 under them is a price (ai.call.recorded@1 price_source). */
const TYPED_PRICE_SOURCES = Object.freeze(['models', 'pricing', 'flat']);
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 400;
const DAY_MS = 86400000;
const PEOPLE_FLOOR = 10;
const EMPTY = '';
// The empty string as SQL writes it (two quotes), and one quote on its own.
const SQL_EMPTY = String.fromCharCode(39, 39);
const q = String.fromCharCode(39);

/**
 * What a raw record says about its own evidence (plan 107), by the same rule as the accounts table: a call is priced
 * only under a typed price source (models, pricing, flat: a $0 there is a typed price) or with a recorded list cost.
 * Any other call came with zeros for money it never knew, whatever source it names (empty, 'unknown', 'unpriced', or
 * 'no cache price', which OpenVibe.AI's pricesOf() also answers when it had no rate card at all): its $0 is not a
 * verified $0. A call with no token, image or media count at all came with no usage count: its 0 is not a verified zero.
 */
const PRICED_SQL = '(price_source IN (' + TYPED_PRICE_SOURCES.map((s) => q + s + q).join(', ') + ') OR list_cost_usd > 0)';
const UNPRICED_SQL = '(NOT ' + PRICED_SQL + ')';
const UNTOKENED_SQL = '(tokens_input + tokens_output + tokens_reasoning + tokens_cache_read + tokens_cache_write + images) = 0'
    + ' AND audio_seconds = 0 AND video_seconds = 0';
const EVIDENCE_RAW = 'SUM(CASE WHEN ' + UNPRICED_SQL + ' THEN 1 ELSE 0 END)::bigint AS unpriced,'
    + ' SUM(CASE WHEN ' + UNTOKENED_SQL + ' THEN 1 ELSE 0 END)::bigint AS untokened';
/**
 * The same from the roll-ups. A row rolled up before the roll-ups kept their evidence (NULL) counts every call as
 * unpriced, never as priced; its calls had no count when every count in the row is zero.
 */
const EVIDENCE_DAYS = 'SUM(COALESCE(unpriced_calls, calls))::bigint AS unpriced,'
    + ' SUM(COALESCE(untokened_calls, CASE WHEN ' + UNTOKENED_SQL + ' THEN calls ELSE 0 END))::bigint AS untokened';
/** The payers whose calls OpenVibe charges: an unpriced call on one of them makes the charge unknown. */
const PAYING = Object.freeze(['openvibe_key', 'network_allowance']);

const num = (v) => (v === null || v === undefined || v === '' ? 0 : (Number.isFinite(Number(v)) ? Number(v) : 0));
const int = (v) => Math.trunc(num(v));
/** Six decimals, the way money is written here. */
const money = (v) => Math.round(num(v) * 1e6) / 1e6;

/** The idempotency key of a record: the system and the run (or the turn). */
const recordKey = (p) => `${String(p.system || 'ai')}|${p.run_id || p.turn_id || ''}`;

/** The day of a timestamp (YYYY-MM-DD). */
const dayOf = (v) => (v instanceof Date ? v : new Date(v)).toISOString().slice(0, 10);

/**
 * The first day the raw records are kept on: the one cutoff of the retention. prune() deletes the days before it,
 * and the account export and a person's own rows read only from it, so an expired record is never answered with
 * even when the prune has not run yet. A raw event copy of a call goes with its record, never on a date of its own.
 */
const rawFloor = (now = Date.now(), days = RAW_RETENTION_DAYS) => dayOf(Number(now) - Math.max(1, Number(days) || RAW_RETENTION_DAYS) * DAY_MS);

/**
 * The record key of a raw ai.call.recorded copy in report_events (alias e), the way recordKey() builds it. A copy
 * whose key matches no record goes at once: the mismatch errs on the side of erasing.
 */
const COPY_KEY_SQL = "COALESCE(NULLIF(e.payload->>'system', ''), 'ai') || '|' || COALESCE(NULLIF(e.payload->>'run_id', ''), NULLIF(e.payload->>'turn_id', ''), '')";

/** The Monday of the week a day falls in. */
const weekOf = (day) => {
    const d = new Date(`${day}T00:00:00Z`);
    const dow = (d.getUTCDay() + 6) % 7;
    return new Date(d.getTime() - dow * 86400000).toISOString().slice(0, 10);
};

/**
 * Write one record inside the delivery's own transaction. The same call twice is one row: the key is the system
 * and the run id (or the turn id), and only the insert that claimed the row adds to the performance and task
 * roll-ups, so a replay changes nothing.
 */
async function recordUsage(t, payload, { occurredAt = null, source = 'events' } = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const at = p.at || occurredAt || new Date().toISOString();
    const key = recordKey(p);
    const day = dayOf(at);
    const text = (v, max) => (v == null ? '' : String(v).slice(0, max));
    const sql = 'INSERT INTO report_ai_usage (record_key, system, run_id, turn_id, subject, attribution, surface, operation, task, task_id, task_ms,'
        + ' provider, model, effort, paid_by, paid_by_detail, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, cache_write_ttl,'
        + ' images, audio_seconds, video_seconds, list_cost_usd, charged_usd, fee_usd, cache_saved_usd, price_source, price_date,'
        + ' latency_ms, ttft_ms, attempts, outcome, streamed, tps, queue_ms, harness, place, error_class, fallbacks, cache_hit, tool_calls, region, at, day, source)'
        + ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        + ' ON CONFLICT (record_key) DO NOTHING';
    const r = await t.prepare(sql)
        .run(key, String(p.system || 'ai'), p.run_id || null, p.turn_id || null, p.subject || null, String(p.attribution || EMPTY),
            String(p.surface || EMPTY), text(p.operation, 64), text(p.task, 120), p.task_id || null, p.task_ms == null ? null : int(p.task_ms),
            p.provider || null, p.model || null, p.effort || null, String(p.paid_by || EMPTY), p.paid_by_detail || null,
            int(p.input), int(p.output), int(p.reasoning), int(p.cache_read), int(p.cache_write), p.cache_write_ttl || null,
            int(p.images), num(p.audio_seconds), num(p.video_seconds), money(p.list_cost_usd), money(p.charged_usd), money(p.fee_usd), money(p.cache_saved_usd),
            String(p.price_source || EMPTY), p.price_date || null, p.latency_ms == null ? null : int(p.latency_ms), p.ttft_ms == null ? null : int(p.ttft_ms),
            int(p.attempts) || 1, String(p.outcome || 'succeeded'), p.streamed === true ? true : p.streamed === false ? false : null,
            p.tps == null ? null : num(p.tps), p.queue_ms == null ? null : int(p.queue_ms), text(p.harness, 60), text(p.place, 40),
            p.error_class == null ? null : text(p.error_class, 60), p.fallbacks == null ? null : int(p.fallbacks),
            p.cache_hit === true ? true : p.cache_hit === false ? false : null, p.tool_calls == null ? null : int(p.tool_calls),
            p.region == null ? null : text(p.region, 40), at, day, String(source || 'events'));
    if (!Number(r && r.changes)) {
        // An erased person's call delivered late is not written (migrations/0023, server/identity/erased.js).
        if (p.subject && await isErased(t, p.subject)) return 'usage:erased';
        return 'usage:duplicate';
    }
    await recordPerformance(t, p, day);
    await recordTask(t, p, day);
    return 'usage:recorded';
}

// Use the exact storage key for reconciliation; an older slice for another model, payer, or person is independent.
const DAY_KEY = ['day', 'subject', 'attribution', 'system', 'surface', 'provider', 'model', 'effort', 'paid_by'];
const LEGACY_KEY = DAY_KEY.filter((k) => k !== 'effort');
const COUNT_FIELDS = ['calls', 'tokens_input', 'tokens_output', 'tokens_reasoning', 'tokens_cache_read',
    'tokens_cache_write', 'images', 'latency_ms', 'attempts'];
const TIME_FIELDS = ['audio_seconds', 'video_seconds'];
const COST_FIELDS = ['list_cost_usd', 'charged_usd', 'fee_usd', 'cache_saved_usd'];
const DAY_FIELDS = [...COUNT_FIELDS, ...TIME_FIELDS, ...COST_FIELDS];
const LEGACY_WHERE = LEGACY_KEY.map((k) => k === 'day' ? 'day = ?::date' : `${k} = ?`).join(' AND ');

// Lock legacy candidates before reading the old buckets or claiming new input. Competing job passes
// wait on these rows; a rollback returns both classifications and deltas to their prior state.
const CLAIM_LEGACY = `UPDATE report_ai_usage SET rollup_state = 3 WHERE day = ?::date AND rollup_state = 1
    RETURNING id::text AS id, (extract(epoch FROM received_at) * 1000000)::bigint::text AS received_us,
    day::text AS day, coalesce(subject, '') AS subject, attribution, system, surface,
    coalesce(provider, '') AS provider, coalesce(model, '') AS model, coalesce(effort, '') AS effort, paid_by,
    1 AS calls, ${DAY_FIELDS.filter((f) => f !== 'calls' && f !== 'latency_ms').join(', ')}, coalesce(latency_ms, 0) AS latency_ms`;
const markLegacy = (t, rows, state) => rows.length
    ? t.prepare('UPDATE report_ai_usage SET rollup_state = ? WHERE id = ANY(?::bigint[])').run(state, rows.map((r) => r.id))
    : null;

const CLAIM_PENDING = `WITH claimed AS (
    UPDATE report_ai_usage SET rollup_state = 2 WHERE day = ?::date AND rollup_state = 0 RETURNING *
) SELECT day::text AS day, coalesce(subject, '') AS subject, attribution, system, surface,
    coalesce(provider, '') AS provider, coalesce(model, '') AS model, coalesce(effort, '') AS effort, paid_by,
    COUNT(*)::bigint AS calls,
    ${COUNT_FIELDS.slice(1).map((f) => `SUM(coalesce(${f}, 0))::bigint AS ${f}`).join(', ')},
    ${[...TIME_FIELDS, ...COST_FIELDS].map((f) => `SUM(${f}) AS ${f}`).join(', ')},
    ${EVIDENCE_RAW}
  FROM claimed GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9`;

// The evidence (plan 107) travels with every delta. A bucket rolled up before the roll-ups kept their evidence
// (NULL) is not known: its old calls are written the way EVIDENCE_DAYS reads them (every call unpriced; no count
// when every count in the row is zero) and the new calls add what their raw records say, so a late call into an
// old bucket never turns its unknown price into a verified one.
const EVIDENCE_FIELDS = ['unpriced_calls', 'untokened_calls'];
const OLD = 'report_ai_usage_days.';
const OLD_UNTOKENED = UNTOKENED_SQL.replace(/\b(tokens_\w+|images|audio_seconds|video_seconds)\b/g, OLD + '$1');
const ADD_DAY = `INSERT INTO report_ai_usage_days (${DAY_KEY.concat(DAY_FIELDS, EVIDENCE_FIELDS).join(', ')})
    VALUES (?::date, ${DAY_KEY.concat(DAY_FIELDS, EVIDENCE_FIELDS).slice(1).map(() => '?').join(', ')})
    ON CONFLICT (${DAY_KEY.join(', ')}) DO UPDATE SET
    ${DAY_FIELDS.map((f) => `${f} = ${OLD}${f} + excluded.${f}`).join(', ')},
    unpriced_calls = COALESCE(${OLD}unpriced_calls, ${OLD}calls) + excluded.unpriced_calls,
    untokened_calls = COALESCE(${OLD}untokened_calls, CASE WHEN ${OLD_UNTOKENED} THEN ${OLD}calls ELSE 0 END) + excluded.untokened_calls,
    updated_at = now()`;
const addDay = (t, r) => t.prepare(ADD_DAY).run(...DAY_KEY.map((k) => r[k]),
    ...DAY_FIELDS.map((f) => COST_FIELDS.includes(f) ? money(r[f]) : r[f]), int(r.unpriced), int(r.untokened));

const timeTolerance = (v) => Number.EPSILON * Math.max(1, Math.abs(v)) * 32;

// The contract's measures are non-negative. A candidate that alone exceeds an entire saved bucket cannot
// be a member. The write timestamp is never used as proof of membership or to infer a guessed subset.
function couldBeInLegacy(saved, raw) {
    return COUNT_FIELDS.every((f) => BigInt(raw[f]) <= BigInt(saved[f]))
        && TIME_FIELDS.every((f) => Number(raw[f]) - Number(saved[f]) <= timeTolerance(Number(saved[f])))
        && COST_FIELDS.every((f) => money(raw[f]) <= money(saved[f]));
}

async function reconcileLegacy(t, day) {
    const groups = new Map();
    for (const raw of await t.prepare(CLAIM_LEGACY).all(day)) {
        const key = JSON.stringify(LEGACY_KEY.map((k) => raw[k]));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(raw);
    }
    for (const inputs of groups.values()) {
        const keys = LEGACY_KEY.map((k) => inputs[0][k]);
        const saved = await t.prepare(`SELECT *, (extract(epoch FROM updated_at) * 1000000)::bigint::text AS written_us FROM report_ai_usage_days WHERE ${LEGACY_WHERE} ORDER BY effort FOR UPDATE`).all(...keys);
        // Do not infer anything from corrupt/non-contract historical measurements.
        if ([...inputs, ...saved].some((r) => DAY_FIELDS.some((f) => !Number.isFinite(Number(r[f])) || Number(r[f]) < 0))) continue;
        const definitelyNew = [];
        for (const raw of inputs) {
            // A receipt cannot be in a snapshot written before it. An earlier receipt is
            // only a candidate: the old job did not record which rows it read.
            const possible = saved.filter((b) => (b.effort === '' || b.effort === raw.effort)
                && BigInt(raw.received_us) <= BigInt(b.written_us));
            if (!possible.length) continue; // without a snapshot, there is no evidence it was never counted
            if (possible.every((b) => !couldBeInLegacy(b, raw))) definitelyNew.push(raw);
            // Even a survivor matching every saved measure may be a different call. Leave
            // ambiguous receipts at state 3 and keep all legacy aggregate keys untouched.
        }
        await markLegacy(t, definitelyNew, 0);
    }
}

/** Reconcile legacy candidates, then claim and add the new calls of one day, inside the caller's transaction. */
async function rollupDayIn(t, day) {
    await reconcileLegacy(t, day);
    let n = 0;
    // Claim again for fresh deltas. A row arriving after this statement stays pending for the next pass.
    const pending = await t.prepare(CLAIM_PENDING).all(day);
    for (const r of pending) {
        await addDay(t, r);
        n += 1;
    }
    return n;
}

/**
 * The lock every transaction that rewrites a day takes (rollupDay, prune), across every process on the database: two
 * processes overlap at a deploy, and the row claims alone only keep them from counting a call twice. A transaction
 * lock, so it never outlives its transaction behind PgBouncer. A direct call waits for it; the job's pass
 * (wait: false) finds it held, stops and leaves the rest to the next pass.
 */
const ROLLUP_LOCK = 52033222;
async function takeRollupLock(t, wait) {
    if (wait) { await t.prepare('SELECT pg_advisory_xact_lock(?::bigint)').get(ROLLUP_LOCK); return true; }
    const r = await t.prepare('SELECT pg_try_advisory_xact_lock(?::bigint) AS ok').get(ROLLUP_LOCK);
    return Boolean(r && r.ok);
}

/**
 * Claim, reconcile legacy candidates, and add new calls in one transaction, even on concurrent passes. With
 * wait: false, null when another transaction holds ROLLUP_LOCK.
 */
async function rollupDay(store, day, { wait = true } = {}) {
    return store.tx(async (t) => (await takeRollupLock(t, wait) ? rollupDayIn(t, day) : null));
}

/**
 * Every pending day is due, regardless of age. Unresolved legacy rows wait for independent evidence. shouldStop() is
 * asked before each day, so a stopping process leaves after the day in hand; busy: true says another pass held the
 * lock (the pass never waits for it).
 */
async function rollup(store, { days = 14, shouldStop = () => false } = {}) {
    const recent = new Set((await store.db.prepare(
        'SELECT DISTINCT day::text AS day FROM report_ai_usage ORDER BY day DESC LIMIT ?').all(Math.max(1, days))).map((r) => r.day));
    const due = await store.db.prepare(
        'SELECT DISTINCT day::text AS day FROM report_ai_usage WHERE rollup_state < 2 ORDER BY day').all();
    let n = 0;
    let busy = false;
    for (const { day } of due) {
        if (shouldStop()) break;
        const rows = await rollupDay(store, day, { wait: false });
        if (rows === null) { busy = true; break; }
        n += rows;
    }
    const out = { days: due.length, rows: n, backfilled_days: due.filter((r) => !recent.has(r.day)).length };
    return busy ? { ...out, busy } : out;
}

// An unresolved legacy receipt (state 3) leaves at the cutoff like any record, but what it says stays on the saved
// bucket it may be part of: the legacy baseline (empty effort) first, else the bucket of its own rung. It is never
// added to calls or money, so the confirmed total stays the baseline and the reads can say what it may leave out.
const UNRESOLVED_FIELDS = ['unresolved_calls', 'unresolved_unpriced_calls', 'unresolved_list_cost_usd', 'unresolved_charged_usd', 'unresolved_fee_usd'];
const FOLD_UNRESOLVED = `WITH gone AS (
    DELETE FROM report_ai_usage WHERE day < ?::date AND rollup_state = 3 RETURNING *
) SELECT day::text AS day, coalesce(subject, '') AS subject, attribution, system, surface,
    coalesce(provider, '') AS provider, coalesce(model, '') AS model, coalesce(effort, '') AS effort, paid_by,
    COUNT(*)::bigint AS calls, SUM(CASE WHEN ${UNPRICED_SQL} THEN 1 ELSE 0 END)::bigint AS unpriced,
    SUM(list_cost_usd) AS list_cost_usd, SUM(charged_usd) AS charged_usd, SUM(fee_usd) AS fee_usd
  FROM gone GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9`;
const ADD_UNRESOLVED = `UPDATE report_ai_usage_days SET
    ${UNRESOLVED_FIELDS.map((f) => `${f} = ${f} + ?`).join(', ')}
    WHERE ${DAY_KEY.map((k) => k === 'day' ? 'day = ?::date' : `${k} = ?`).join(' AND ')}`;
// Without any saved bucket left for its key, the evidence gets a row of its own with no confirmed call in it.
const NEW_UNRESOLVED = `INSERT INTO report_ai_usage_days (${DAY_KEY.concat(UNRESOLVED_FIELDS).join(', ')})
    VALUES (?::date, ${DAY_KEY.concat(UNRESOLVED_FIELDS).slice(1).map(() => '?').join(', ')})
    ON CONFLICT (${DAY_KEY.join(', ')}) DO UPDATE SET
    ${UNRESOLVED_FIELDS.map((f) => `${f} = ${OLD}${f} + excluded.${f}`).join(', ')}`;

async function foldUnresolved(t, floor) {
    let n = 0;
    for (const g of await t.prepare(FOLD_UNRESOLVED).all(floor)) {
        const values = [int(g.calls), int(g.unpriced), money(g.list_cost_usd), money(g.charged_usd), money(g.fee_usd)];
        const saved = await t.prepare(`SELECT effort FROM report_ai_usage_days WHERE ${LEGACY_WHERE} AND effort IN (?, ?)
            ORDER BY effort <> ?, effort LIMIT 1 FOR UPDATE`).all(...LEGACY_KEY.map((k) => g[k]), EMPTY, g.effort, EMPTY);
        if (saved.length) {
            const target = { ...g, effort: saved[0].effort };
            await t.prepare(ADD_UNRESOLVED).run(...values, ...DAY_KEY.map((k) => target[k]));
        } else {
            await t.prepare(NEW_UNRESOLVED).run(...DAY_KEY.map((k) => g[k]), ...values);
        }
        n += int(g.calls);
    }
    return n;
}

/**
 * The raw records go after 90 days (rawFloor); the roll-ups stay. The raw event copies kept in report_events before
 * 12-22 (the same calls, naming the person) go with their records in the same transaction: a copy is matched to its
 * record by the record key, never by a date of its own, so a call and its copy can never expire on different days.
 * One cutoff, and no call leaves uncounted: in the same transaction every expiring day that still has a pending call
 * or a legacy candidate is rolled up first (rollupDayIn), then every record before the floor goes, an unresolved
 * legacy receipt (state 3) included: its saved bucket stays the baseline, never guessed at, and keeps what the receipt
 * said in its unresolved_* columns (foldUnresolved), so a read can say the total may be short. If that roll-up fails,
 * nothing is deleted and the next pass retries.
 */
async function prune(store, { now = Date.now(), days = RAW_RETENTION_DAYS, wait = true } = {}) {
    const floor = rawFloor(now, days);
    const run = typeof store.tx === 'function' ? (fn) => store.tx(fn) : (fn) => fn(store.db);
    return await run(async (t) => {
        if (!await takeRollupLock(t, wait)) return { raw: 0, events: 0, floor, rolled: 0, unresolved: 0, busy: true };
        const due = await t.prepare(
            'SELECT DISTINCT day::text AS day FROM report_ai_usage WHERE day < ?::date AND rollup_state < 2 ORDER BY day').all(floor);
        let rolled = 0;
        for (const { day } of due) rolled += await rollupDayIn(t, day);
        const unresolved = await foldUnresolved(t, floor);
        // Only accounted records go here: one written after this pass claimed its day waits for the next pass.
        const r = await t.prepare('DELETE FROM report_ai_usage WHERE day < ?::date AND rollup_state = 2').run(floor);
        const e = await t.prepare("DELETE FROM report_events e WHERE e.topic = 'ai.call.recorded'"
            + ' AND NOT EXISTS (SELECT 1 FROM report_ai_usage u WHERE u.record_key = ' + COPY_KEY_SQL + ')').run();
        return { raw: (Number(r && r.changes) || 0) + unresolved, events: Number(e && e.changes) || 0, floor, rolled, unresolved };
    });
}

/**
 * The charged cost of one call in a bucket (charged_usd / calls, null with no calls), as report.ai-usage-result@2 and
 * report.ai-usage-me-result@3 define it: both require a number whenever there are calls. A call without a price
 * (plan 107) came with a $0 charge the meter never learned, so on a bucket holding one this is only a floor, and on a
 * bucket of nothing but such calls it is not known: the answers say so beside it (unpricedHeader for the operator,
 * effortCostLine for the person), never by leaving the figure unqualified.
 */
const costPerCall = (calls, charged) => (calls > 0 ? money(num(charged) / calls) : null);

/** The same figure rounded down, for a sentence that calls it a floor: "at least" is never more than the records say. */
const costFloor = (calls, charged) => Math.floor(Math.round((num(charged) / calls) * 1e9) / 1e3) / 1e6;

/** One row of a group, ready to be answered with. Only the effort group carries cost_per_call (the S10
 * effort-versus-cost reading): every legacy group keeps its published report.ai-usage-result@1 shape. */
function rowOf(group, key, r) {
    const people = Number(r.people) || 0;
    const calls = Number(r.calls) || 0;
    return {
        group, key,
        calls,
        ...(group === 'effort' ? { cost_per_call: costPerCall(calls, r.charged_usd) } : {}),
        people: people >= PEOPLE_FLOOR ? people : 'fewer than 10',
        input: Number(r.tokens_input) || 0,
        output: Number(r.tokens_output) || 0,
        reasoning: Number(r.tokens_reasoning) || 0,
        cache_read: Number(r.tokens_cache_read) || 0,
        cache_write: Number(r.tokens_cache_write) || 0,
        images: Number(r.images) || 0,
        audio_seconds: Number(r.audio_seconds) || 0,
        video_seconds: Number(r.video_seconds) || 0,
        list_cost_usd: money(r.list_cost_usd),
        charged_usd: money(r.charged_usd),
        fee_usd: money(r.fee_usd),
        cache_saved_usd: money(r.cache_saved_usd),
    };
}

/** The day bounds of a from/to pair: either may be a day (YYYY-MM-DD) or a full timestamp. */
function bounds({ from = null, to = null } = {}) {
    const day = (v) => (v ? String(v).slice(0, 10) : null);
    return { from: day(from), to: day(to) };
}

/** The measures every group answers with. */
const MEASURES = 'COUNT(DISTINCT NULLIF(subject, ' + SQL_EMPTY + '))::bigint AS people,'
    + ' SUM(calls)::bigint AS calls, SUM(tokens_input)::bigint AS tokens_input, SUM(tokens_output)::bigint AS tokens_output,'
    + ' SUM(tokens_reasoning)::bigint AS tokens_reasoning, SUM(tokens_cache_read)::bigint AS tokens_cache_read,'
    + ' SUM(tokens_cache_write)::bigint AS tokens_cache_write, SUM(images)::bigint AS images,'
    + ' SUM(audio_seconds) AS audio_seconds, SUM(video_seconds) AS video_seconds,'
    + ' SUM(list_cost_usd) AS list_cost_usd, SUM(charged_usd) AS charged_usd, SUM(fee_usd) AS fee_usd, SUM(cache_saved_usd) AS cache_saved_usd,'
    + ' ' + EVIDENCE_DAYS;

/**
 * The usage rows of one group: 'day', 'site', 'model', 'effort', 'system' or 'paid_by'. A bucket that holds only
 * unresolved evidence (foldUnresolved: no confirmed call) is not a row of its own, the same as for a person: its calls
 * may be missing, not zero, and unresolvedUsage() answers for them.
 */
async function usage(store, opts = {}) {
    return (await usageWithEvidence(store, opts)).rows;
}

/**
 * usage() with what each row's money rests on: `unpriced` names every key holding calls without a price and how many
 * (plan 107). Their $0 charge is not a verified $0, so the row's charged_usd and cost_per_call are only a floor.
 */
async function usageWithEvidence(store, { from = null, to = null, group = 'day', subject = null } = {}) {
    const column = GROUPS[group];
    if (!column) throw new Error('group must be one of ' + Object.keys(GROUPS).join(', '));
    const { from: fromDay, to: toDay } = bounds({ from, to });
    const where = [];
    const args = [];
    if (fromDay) { where.push('day >= ?::date'); args.push(fromDay); }
    if (toDay) { where.push('day <= ?::date'); args.push(toDay); }
    if (subject) { where.push('subject = ?'); args.push(subject); }
    const sql = 'SELECT ' + column + ' AS bucket, ' + MEASURES + ' FROM report_ai_usage_days'
        + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' GROUP BY ' + column
        + ' HAVING SUM(calls) > 0 OR SUM(unresolved_calls) = 0 ORDER BY ' + column;
    const found = await store.db.prepare(sql).all(...args);
    const rows = [];
    const unpriced = {};
    for (const r of found) {
        const key = r.bucket == null ? EMPTY : String(r.bucket);
        rows.push(rowOf(group, key, r));
        if (int(r.unpriced) > 0) unpriced[key] = int(r.unpriced);
    }
    return { rows, unpriced };
}

/**
 * The operator's effort answer says which rungs hold calls without a price, beside the closed body: a JSON object of
 * rung and unpriced calls, `{"":3,"max":1}`, `{}` when every call was priced (always sent, so its absence never reads
 * as "all priced"). On a rung named there, cost_per_call and charged_usd are at least what is shown; on a rung whose
 * calls are all named there, they are not known. Non-ASCII is escaped, so a header always carries it.
 */
const UNPRICED_HEADER = 'OpenVibe-Unpriced-Calls';
const unpricedHeader = (unpriced) => JSON.stringify(unpriced || {})
    .replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/**
 * What the meter's totals may leave out (plan S10): the calls it could not tell were already in a day total saved
 * before its upgrade. They are never added to calls or money, so a total over the same rows is confirmed but may be
 * short by up to these. Two places hold them, read in one statement so a prune that moves one into the other between
 * two reads cannot count it twice or not at all: the unresolved_* columns the cutoff folded them into (foldUnresolved),
 * and the raw records still inside the retention at rollup_state 3, which the roll-ups do not count either.
 * The same window and person as usage(); every day when from and to are null, as openTotals() sums.
 */
async function unresolvedUsage(store, { from = null, to = null, subject = null } = {}) {
    const { from: fromDay, to: toDay } = bounds({ from, to });
    const where = [];
    const args = [];
    if (fromDay) { where.push('day >= ?::date'); args.push(fromDay); }
    if (toDay) { where.push('day <= ?::date'); args.push(toDay); }
    if (subject) { where.push('subject = ?'); args.push(subject); }
    const and = where.length ? ' AND ' + where.join(' AND ') : '';
    const sql = 'SELECT SUM(calls)::bigint AS calls, SUM(unpriced)::bigint AS unpriced, SUM(list_cost_usd) AS list_cost_usd,'
        + ' SUM(charged_usd) AS charged_usd, SUM(fee_usd) AS fee_usd FROM ('
        + 'SELECT unresolved_calls AS calls, unresolved_unpriced_calls AS unpriced, unresolved_list_cost_usd AS list_cost_usd,'
        + ' unresolved_charged_usd AS charged_usd, unresolved_fee_usd AS fee_usd FROM report_ai_usage_days WHERE unresolved_calls > 0' + and
        + ' UNION ALL SELECT 1, CASE WHEN ' + UNPRICED_SQL + ' THEN 1 ELSE 0 END, list_cost_usd, charged_usd, fee_usd'
        + ' FROM report_ai_usage WHERE rollup_state = 3' + and + ') u';
    const r = (await store.db.prepare(sql).all(...args, ...args))[0] || {};
    return {
        calls: int(r.calls), unpriced_calls: int(r.unpriced),
        list_cost_usd: money(r.list_cost_usd), charged_usd: money(r.charged_usd), fee_usd: money(r.fee_usd),
    };
}

/**
 * The same as one response header (the operator's and the open meter's bodies are closed contracts,
 * report.ai-usage-result and report.ai-usage-open-result, so the disclosure travels beside them):
 * `calls=1; unpriced_calls=0; list_cost_usd=0.032; charged_usd=0.016; fee_usd=0.004`. Always sent, calls=0 included,
 * so its absence never reads as "nothing left out".
 */
const UNRESOLVED_HEADER = 'OpenVibe-Unresolved';
const unresolvedHeader = (u) => ['calls', 'unpriced_calls', 'list_cost_usd', 'charged_usd', 'fee_usd'].map((k) => `${k}=${u[k]}`).join('; ');

/** The totals of the rows: the calls, the tokens and the money. */
function totalsOf(rows) {
    const t = { calls: 0, input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, images: 0, audio_seconds: 0, video_seconds: 0, list_cost_usd: 0, charged_usd: 0, fee_usd: 0, cache_saved_usd: 0 };
    for (const r of rows) {
        t.calls += r.calls; t.input += r.input; t.output += r.output; t.reasoning += r.reasoning;
        t.cache_read += r.cache_read; t.cache_write += r.cache_write; t.images += r.images;
        t.audio_seconds += r.audio_seconds; t.video_seconds += r.video_seconds;
        t.list_cost_usd += r.list_cost_usd; t.charged_usd += r.charged_usd; t.fee_usd += r.fee_usd; t.cache_saved_usd += r.cache_saved_usd;
    }
    for (const k of ['list_cost_usd', 'charged_usd', 'fee_usd', 'cache_saved_usd']) t[k] = money(t[k]);
    return t;
}

/** The daily rows of a range. */
async function daily(store, { from = null, to = null } = {}) {
    const { from: fromDay, to: toDay } = bounds({ from, to });
    const where = [];
    const args = [];
    if (fromDay) { where.push('day >= ?::date'); args.push(fromDay); }
    if (toDay) { where.push('day <= ?::date'); args.push(toDay); }
    const sel = 'SUM(calls)::bigint AS calls, SUM(tokens_input)::bigint AS tokens_input, SUM(tokens_output)::bigint AS tokens_output,'
        + ' SUM(tokens_reasoning)::bigint AS tokens_reasoning, SUM(tokens_cache_read)::bigint AS tokens_cache_read,'
        + ' SUM(tokens_cache_write)::bigint AS tokens_cache_write, SUM(list_cost_usd) AS list_cost_usd,'
        + ' SUM(charged_usd) AS charged_usd, SUM(fee_usd) AS fee_usd, SUM(cache_saved_usd) AS cache_saved_usd';
    const sql = 'SELECT day, ' + sel + ' FROM report_ai_usage_days' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' GROUP BY day ORDER BY day';
    return await store.db.prepare(sql).all(...args);
}

/**
 * The public totals: the tokens, the cache's share, the own-key share and the spend by week. No person, no site
 * and no key is in them.
 */
async function openTotals(store, { from = null, to = null } = {}) {
    const sel = 'SUM(calls)::bigint AS calls, SUM(tokens_input)::bigint AS tokens_input, SUM(tokens_output)::bigint AS tokens_output,'
        + ' SUM(tokens_reasoning)::bigint AS tokens_reasoning, SUM(tokens_cache_read)::bigint AS tokens_cache_read,'
        + ' SUM(tokens_cache_write)::bigint AS tokens_cache_write, SUM(list_cost_usd) AS list_cost_usd,'
        + ' SUM(charged_usd) AS charged_usd, SUM(fee_usd) AS fee_usd, SUM(cache_saved_usd) AS cache_saved_usd';
    const total = (await store.db.prepare('SELECT ' + sel + ' FROM report_ai_usage_days').all())[0] || {};
    const own = (await store.db.prepare('SELECT ' + sel + ' FROM report_ai_usage_days WHERE paid_by = ' + q + 'own_key' + q).all())[0] || {};
    const calls = Number(total.calls) || 0;
    const input = Number(total.tokens_input) || 0;
    const output = Number(total.tokens_output) || 0;
    const cacheRead = Number(total.tokens_cache_read) || 0;
    const cacheWrite = Number(total.tokens_cache_write) || 0;
    const prompt = input + cacheRead + cacheWrite;
    const ownTokens = (Number(own.tokens_input) || 0) + (Number(own.tokens_output) || 0) + (Number(own.tokens_cache_read) || 0) + (Number(own.tokens_cache_write) || 0);
    const allTokens = input + output + cacheRead + cacheWrite;
    const weeks = new Map();
    for (const r of await daily(store, { from, to })) {
        const w = weekOf(String(r.day).slice(0, 10));
        const cur = weeks.get(w) || { week: w, calls: 0, list_cost_usd: 0, charged_usd: 0, cache_saved_usd: 0 };
        cur.calls += Number(r.calls) || 0;
        cur.list_cost_usd = money(cur.list_cost_usd + (Number(r.list_cost_usd) || 0));
        cur.charged_usd = money(cur.charged_usd + (Number(r.charged_usd) || 0));
        cur.cache_saved_usd = money(cur.cache_saved_usd + (Number(r.cache_saved_usd) || 0));
        weeks.set(w, cur);
    }
    return {
        calls,
        tokens: { input, output, cache_read: cacheRead, cache_write: cacheWrite },
        cache_share: prompt > 0 ? Math.round((cacheRead / prompt) * 1e6) / 1e6 : 0,
        cache_saved_usd: money(total.cache_saved_usd),
        own_key_share: allTokens > 0 ? Math.round((ownTokens / allTokens) * 1e6) / 1e6 : 0,
        own_key_calls: Number(own.calls) || 0,
        list_cost_usd: money(total.list_cost_usd),
        charged_usd: money(total.charged_usd),
        fee_usd: money(total.fee_usd),
        spend_by_week: [...weeks.values()].sort((a, b) => (a.week < b.week ? -1 : 1)),
    };
}

/**
 * ADR-033: a person's own records and roll-ups, for the export of their account, in both forms a subject may be
 * stored in (usr_… and user:usr_…), the same as the account export. The rows leave with the account.
 */
async function exportFor(store, subject, { now = Date.now(), retentionDays = RAW_RETENTION_DAYS } = {}) {
    if (!subject) throw new TypeError('exportFor needs a subject');
    const forms = subjectForms(subject);
    // Only the records inside the retention: an expired one the prune has not reached yet is not exported.
    const records = await store.db.prepare('SELECT * FROM report_ai_usage WHERE subject = ANY(?::text[]) AND day >= ?::date ORDER BY at').all(forms, rawFloor(now, retentionDays));
    const days = await store.db.prepare('SELECT * FROM report_ai_usage_days WHERE subject = ANY(?::text[]) ORDER BY day').all(forms);
    return {
        subject,
        exported_at: new Date().toISOString(),
        records: records.map(exportRecord),
        days,
    };
}

/**
 * ADR-033: the same rows are erased with the account, with any raw event copy of their calls, and the erasure stays:
 * in one transaction under the erase lock, the subject is recorded erased (server/identity/erased.js) so a call
 * delivered later, the roll-up after it or an older release's raw copy cannot write them again. The roll-ups of other
 * people are not touched. The account deletion itself goes through server/identity/account-data.js.
 */
async function eraseFor(store, subject) {
    if (!subject) throw new TypeError('eraseFor needs a subject');
    const forms = subjectForms(subject);
    const run = typeof store.tx === 'function' ? (fn) => store.tx(fn) : (fn) => fn(store.db);
    return await run(async (t) => {
        await t.exec('SELECT pg_advisory_xact_lock($1::bigint)', [ERASE_LOCK]);
        await markErased(t, [subject]);
        const records = await t.prepare('DELETE FROM report_ai_usage WHERE subject = ANY(?::text[])').run(forms);
        const days = await t.prepare('DELETE FROM report_ai_usage_days WHERE subject = ANY(?::text[])').run(forms);
        const events = await t.prepare("DELETE FROM report_events WHERE topic = 'ai.call.recorded' AND payload->>'subject' = ANY(?::text[])").run(forms);
        return { subject, records: Number(records && records.changes) || 0, days: Number(days && days.changes) || 0, events: Number(events && events.changes) || 0 };
    });
}

// ── One person's own rows (plan L41 R1) ────────────────────────────────────────────────────────────────────────

const dayRegex = /^\d{4}-\d{2}-\d{2}$/;

/** A day (YYYY-MM-DD, or the day of an ISO timestamp), or null when it is not a real date. */
function parsePersonDay(value) {
    const s = String(value == null ? '' : value).slice(0, 10);
    if (!dayRegex.test(s)) return null;
    const d = new Date(`${s}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/** A day a number of days after (or before) another. */
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/**
 * The range of a personal answer: the last 30 days by default, and never more than 400. A from/to pair may be a
 * day or a timestamp; an impossible one throws a RangeError the route answers as 422.
 */
function personRange({ from = null, to = null, now = Date.now() } = {}) {
    const today = dayOf(now);
    const toDay = to == null || to === '' ? today : parsePersonDay(to);
    if (!toDay) throw new RangeError('to must be a day (YYYY-MM-DD)');
    let fromDay = from == null || from === '' ? addDays(toDay, -(DEFAULT_RANGE_DAYS - 1)) : parsePersonDay(from);
    if (!fromDay) throw new RangeError('from must be a day (YYYY-MM-DD)');
    if (fromDay > toDay) throw new RangeError('from must be on or before to');
    // At most 400 days: an older from is raised to the first day of a 400-day window ending at to.
    const earliest = addDays(toDay, -(MAX_RANGE_DAYS - 1));
    if (fromDay < earliest) fromDay = earliest;
    return { from: fromDay, to: toDay, days: daysBetween(fromDay, toDay) + 1 };
}

/** The column each of a person's groups buckets by. The time groups read the day and are rolled up here. */
const PERSON_BUCKETS = {
    day: 'day::text', week: 'day::text', month: 'day::text',
    provider: 'COALESCE(provider, ' + SQL_EMPTY + ')',
    model: 'COALESCE(model, ' + SQL_EMPTY + ')',
    effort: 'COALESCE(effort, ' + SQL_EMPTY + ')',
    surface: 'surface',
    paid_by: 'paid_by',
};

/** The same measures from the raw records (one row per call) and from the roll-ups (one row per day and group). */
const PERSON_MEASURES_RAW = 'COUNT(*)::bigint AS calls, SUM(tokens_input)::bigint AS input, SUM(tokens_output)::bigint AS output,'
    + ' SUM(tokens_cache_read)::bigint AS cached, SUM(tokens_cache_write)::bigint AS cache_write,'
    + ' SUM(list_cost_usd) AS cost, SUM(fee_usd) AS fee, SUM(charged_usd) AS charged, SUM(cache_saved_usd) AS saved, ' + EVIDENCE_RAW
    + ', 0 AS unresolved, 0 AS unresolved_unpriced, 0 AS unresolved_list_cost, 0 AS unresolved_charged, 0 AS unresolved_fee';
const PERSON_MEASURES_DAYS = 'SUM(calls)::bigint AS calls, SUM(tokens_input)::bigint AS input, SUM(tokens_output)::bigint AS output,'
    + ' SUM(tokens_cache_read)::bigint AS cached, SUM(tokens_cache_write)::bigint AS cache_write,'
    + ' SUM(list_cost_usd) AS cost, SUM(fee_usd) AS fee, SUM(charged_usd) AS charged, SUM(cache_saved_usd) AS saved, ' + EVIDENCE_DAYS
    + ', SUM(unresolved_calls)::bigint AS unresolved, SUM(unresolved_unpriced_calls)::bigint AS unresolved_unpriced,'
    + ' SUM(unresolved_list_cost_usd) AS unresolved_list_cost, SUM(unresolved_charged_usd) AS unresolved_charged,'
    + ' SUM(unresolved_fee_usd) AS unresolved_fee';

/** One person's rows of one bucket from one table (the caller passes an internal table and measure). */
async function personBuckets(store, { table, measure, bucket, subject, from, to }) {
    const sql = 'SELECT ' + bucket + ' AS bucket, ' + measure + ' FROM ' + table
        + ' WHERE subject = ? AND day >= ?::date AND day <= ?::date'
        + ' GROUP BY ' + bucket + ' ORDER BY ' + bucket;
    return await store.db.prepare(sql).all(subject, from, to);
}

const emptyPersonMeasure = () => ({ calls: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, cache_write_tokens: 0, cost_usd: 0, fee_usd: 0, charged_usd: 0, saved_usd: 0 });

/** One SQL row as the person's measures. */
function personMeasure(r) {
    return {
        calls: int(r.calls), input_tokens: int(r.input), output_tokens: int(r.output),
        cached_tokens: int(r.cached), cache_write_tokens: int(r.cache_write),
        cost_usd: num(r.cost), fee_usd: num(r.fee), charged_usd: num(r.charged), saved_usd: num(r.saved),
    };
}

/** Add one measure into another (the first is changed). */
function addPersonMeasure(total, m) {
    total.calls += m.calls;
    total.input_tokens += m.input_tokens;
    total.output_tokens += m.output_tokens;
    total.cached_tokens += m.cached_tokens;
    total.cache_write_tokens += m.cache_write_tokens;
    total.cost_usd += m.cost_usd;
    total.fee_usd += m.fee_usd;
    total.charged_usd += m.charged_usd;
    total.saved_usd += m.saved_usd;
    return total;
}

/** The measure as it is answered: whole counts, money to six decimals. */
function roundedPersonMeasure(m) {
    return {
        calls: int(m.calls),
        input_tokens: int(m.input_tokens),
        output_tokens: int(m.output_tokens),
        cached_tokens: int(m.cached_tokens),
        cache_write_tokens: int(m.cache_write_tokens),
        cost_usd: money(m.cost_usd),
        fee_usd: money(m.fee_usd),
        charged_usd: money(m.charged_usd),
        saved_usd: money(m.saved_usd),
    };
}

/** What one SQL row says about its evidence: the calls without a price and the calls without any count. */
const emptyEvidence = () => ({ unpriced_calls: 0, untokened_calls: 0 });
function addEvidence(total, r) {
    total.unpriced_calls += int(r.unpriced);
    total.untokened_calls += int(r.untokened);
    return total;
}

/**
 * The calls the meter could not match to a saved day total before their raw records expired (foldUnresolved): they
 * may be missing from the calls and the money. The money is what their records said: the list cost, the charge and
 * the fee, the priced ones among them only having a price.
 */
const emptyUnresolved = () => ({ calls: 0, unpriced_calls: 0, list_cost_usd: 0, charged_usd: 0, fee_usd: 0 });
function addUnresolved(total, r) {
    total.calls += int(r.unresolved);
    total.unpriced_calls += int(r.unresolved_unpriced);
    total.list_cost_usd = money(total.list_cost_usd + num(r.unresolved_list_cost));
    total.charged_usd = money(total.charged_usd + num(r.unresolved_charged));
    total.fee_usd = money(total.fee_usd + num(r.unresolved_fee));
    return total;
}

/** The key of a bucket: the Monday for a week, the month for a month, 'unknown' for an empty provider or surface. */
function personKey(group, bucket) {
    const value = bucket == null ? EMPTY : String(bucket);
    if (group === 'week') return weekOf(value);
    if (group === 'month') return value.slice(0, 7);
    return value || 'unknown';
}

/** What each way of paying cost over the same split of raw and roll-up tables. */
async function paidByTotals(store, splits, subject) {
    const map = new Map();
    const ev = new Map();
    for (const split of splits) {
        for (const r of await personBuckets(store, { ...split, bucket: 'paid_by', subject })) {
            const key = String(r.bucket == null ? EMPTY : r.bucket) || 'unknown';
            let m = map.get(key);
            if (!m) { m = emptyPersonMeasure(); map.set(key, m); ev.set(key, emptyEvidence()); }
            addPersonMeasure(m, personMeasure(r));
            addEvidence(ev.get(key), r);
        }
    }
    const out = {};
    const evidence = {};
    for (const [key, m] of [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        out[key] = roundedPersonMeasure(m);
        evidence[key] = ev.get(key);
    }
    return { out, evidence };
}

/** $0.41, or 'less than $0.01' — never a saving printed as $0.00. */
function usdText(v) {
    const n = money(v);
    if (n <= 0) return '$0.00';
    return n < 0.01 ? 'less than $0.01' : `$${n.toFixed(2)}`;
}

/**
 * Money as it was recorded, to the six decimals it is kept in and never rounded up: $0.016, $0.41, $1.00. For an
 * amount a total may leave out, where $0.02 for $0.016 would claim more is missing than the records say.
 */
function usdExact(v) {
    const n = money(v);
    if (n <= 0) return '$0.00';
    const [whole, frac] = n.toFixed(6).split('.');
    const digits = frac.replace(/0+$/, '');
    return `$${whole}.${digits.length >= 2 ? digits : digits.padEnd(2, '0')}`;
}

/** The words a range's length deserves in a sentence. */
function periodText(days) {
    if (days <= 1) return 'today';
    if (days <= 7) return 'this week';
    if (days <= 31) return 'this month';
    return `in the last ${days} days`;
}

const callsText = (n) => `${n} ${n === 1 ? 'call' : 'calls'}`;

/**
 * Two or three plain lines worked out from the numbers — rules, never an AI call. With no calls there is one.
 * The evidence (plan 107) keeps a missing price from reading as a verified $0 or a whole charge: a saving or a charge
 * over unpriced calls is 'at least' or 'not known', and calls without any count get a line of their own.
 */
function personInsights({ totals, by_paid_by, days, evidence = null }) {
    const unresolved = evidence && evidence.unresolved ? int(evidence.unresolved.calls) : 0;
    // Calls from before the meter's upgrade it could not match to a saved day total: the totals may leave them out.
    const unresolvedLine = () => {
        const unpricedOnes = int(evidence.unresolved.unpriced_calls);
        const worth = unpricedOnes >= unresolved ? 'with no price'
            : `charged ${usdExact(evidence.unresolved.charged_usd)}${unpricedOnes ? ` plus ${callsText(unpricedOnes)} with no price` : ''}`;
        return `These totals may be short by up to ${callsText(unresolved)} (${worth}): the meter could not tell whether ${unresolved === 1 ? 'it was' : 'they were'} already in a day total saved before its upgrade.`;
    };
    if (!totals.calls) return unresolved ? ['No confirmed AI calls in this window.', unresolvedLine()] : ['No AI calls in this window.'];
    const own = by_paid_by.own_key || { calls: 0 };
    const share = Math.round((own.calls / totals.calls) * 100);
    const unpriced = evidence && evidence.totals ? int(evidence.totals.unpriced_calls) : 0;
    const untokened = evidence && evidence.totals ? int(evidence.totals.untokened_calls) : 0;
    const unpricedPaid = evidence && evidence.by_paid_by
        ? PAYING.reduce((s, k) => s + (evidence.by_paid_by[k] ? int(evidence.by_paid_by[k].unpriced_calls) : 0), 0) : 0;
    const lines = [];
    if (share >= 100) lines.push('All your calls ran on your own keys, so no fee.');
    else if (share > 0) lines.push(`${share}% of your calls ran on your own keys, so no fee on those.`);
    else lines.push('None of your calls ran on your own keys.');
    if (totals.saved_usd > 0) lines.push(`The cache saved you ${unpriced ? 'at least ' : ''}${usdText(totals.saved_usd)} ${periodText(days)}.`);
    else if (unpriced) lines.push(`No cache savings on the priced calls; for ${callsText(unpriced)} without a price they are not known.`);
    else lines.push('No cache savings in this window.');
    if (unpricedPaid) {
        lines.push(totals.charged_usd > 0
            ? `Your priced calls cost ${usdText(totals.charged_usd)}${totals.fee_usd > 0 ? `, including ${usdText(totals.fee_usd)} in fees` : ''}; ${callsText(unpricedPaid)} OpenVibe pays for had no price, so the whole charge is not known.`
            : `What OpenVibe charged is not known: ${callsText(unpricedPaid)} it pays for had no price.`);
    } else if (totals.fee_usd > 0) lines.push(`Your calls cost ${usdText(totals.charged_usd)}, including ${usdText(totals.fee_usd)} in fees.`);
    else if (totals.charged_usd > 0) lines.push(`Your calls cost ${usdText(totals.charged_usd)}, with no fee.`);
    else lines.push('OpenVibe charged you nothing for these calls.');
    if (unresolved) lines.push(unresolvedLine());
    if (untokened) lines.push(`${callsText(untokened)} came without a token count; the tokens shown leave ${untokened === 1 ? 'it' : 'them'} out.`);
    return lines;
}

/** How a person's rung reads in a sentence: the empty rung is the one the calls did not record. */
const rungText = (key) => (key === 'unknown' ? 'the rung not recorded' : `the ${key} rung`);

/**
 * The line an effort answer owes its cost per call when a rung holds calls without a price (plan 107): there the figure
 * is at least what is shown (rounded down), and on a rung of nothing but such calls it is not known. The published
 * body is closed and needs a number for every rung with calls (report.ai-usage-me-result@3), so the line says it.
 * Null when every call was priced.
 */
function effortCostLine(rows, evidenceRows) {
    const parts = [];
    let unpriced = 0;
    for (const row of rows) {
        const n = evidenceRows[row.key] ? int(evidenceRows[row.key].unpriced_calls) : 0;
        if (!n || !row.calls) continue;
        unpriced += n;
        parts.push(n >= row.calls ? `not known on ${rungText(row.key)}`
            : `at least ${usdExact(costFloor(row.calls, row.charged_usd))} on ${rungText(row.key)}`);
    }
    if (!parts.length) return null;
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    return `The cost per call is ${list}: ${callsText(unpriced)} there had no price, so ${unpriced === 1 ? 'its' : 'their'} $0 is not a known charge.`;
}

/**
 * One person's own usage (plan L41 R1): their rows of one group, the totals, what each way of paying cost and two
 * or three plain lines. Raw records answer a range inside the 90-day retention; the roll-ups answer the part
 * beyond it, and `source` says which was read. A subject is required and is never taken from the query.
 */
async function personUsage(store, { subject, from = null, to = null, group = 'day', now = Date.now(), retentionDays = RAW_RETENTION_DAYS } = {}) {
    if (!subject) throw new TypeError('personUsage needs a subject');
    if (!PERSON_GROUPS.includes(group)) throw new RangeError('group must be one of ' + PERSON_GROUPS.join(', '));
    const range = personRange({ from, to, now });
    // The raw records run from the retention floor (the day prune keeps) to today; the roll-ups answer before it.
    const floor = rawFloor(now, retentionDays);
    const splits = [];
    if (range.from < floor) {
        splits.push({ table: 'report_ai_usage_days', measure: PERSON_MEASURES_DAYS, kind: 'rollups', from: range.from, to: range.to < addDays(floor, -1) ? range.to : addDays(floor, -1) });
    }
    if (range.to >= floor) {
        splits.push({ table: 'report_ai_usage', measure: PERSON_MEASURES_RAW, kind: 'raw', from: range.from > floor ? range.from : floor, to: range.to });
    }
    const source = splits.length === 2 ? 'raw+rollups' : splits[0].kind;
    const map = new Map();
    const ev = new Map();
    const unresolved = emptyUnresolved();
    for (const split of splits) {
        for (const r of await personBuckets(store, { ...split, bucket: PERSON_BUCKETS[group], subject })) {
            addUnresolved(unresolved, r);
            // A row holding only unresolved evidence has no confirmed call: it is not a bucket of its own.
            if (!int(r.calls) && int(r.unresolved)) continue;
            const key = personKey(group, r.bucket);
            let m = map.get(key);
            if (!m) { m = emptyPersonMeasure(); map.set(key, m); ev.set(key, emptyEvidence()); }
            addPersonMeasure(m, personMeasure(r));
            addEvidence(ev.get(key), r);
        }
    }
    // Only the effort group's rows carry cost_per_call; legacy groups, totals and by_paid_by keep the
    // published report.ai-usage-me-result@2 measure shape.
    const rows = [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, m]) => {
        const row = { key, ...roundedPersonMeasure(m) };
        if (group === 'effort') row.cost_per_call = costPerCall(row.calls, row.charged_usd);
        return row;
    });
    const totals = roundedPersonMeasure(rows.reduce((t, r) => addPersonMeasure(t, r), emptyPersonMeasure()));
    const paid = await paidByTotals(store, splits, subject);
    const by_paid_by = paid.out;
    // The evidence beside the measures (plan 107): which calls had no price or no count, per row, per payer and in all.
    const evidence = {
        totals: [...ev.values()].reduce((t, e) => ({ unpriced_calls: t.unpriced_calls + e.unpriced_calls, untokened_calls: t.untokened_calls + e.untokened_calls }), emptyEvidence()),
        unresolved,
        rows: Object.fromEntries(ev),
        by_paid_by: paid.evidence,
    };
    // The roll-ups are as fresh as their last roll-up, not as the read: say when that was.
    let rollupsAt = null;
    const rolled = splits.find((s) => s.kind === 'rollups');
    if (rolled) {
        const r = (await store.db.prepare('SELECT MAX(updated_at) AS at FROM report_ai_usage_days WHERE subject = ? AND day >= ?::date AND day <= ?::date')
            .all(subject, rolled.from, rolled.to))[0];
        rollupsAt = r && r.at ? new Date(r.at).toISOString() : null;
    }
    const insights = personInsights({ totals, by_paid_by, days: range.days, evidence });
    if (group === 'effort') {
        const line = effortCostLine(rows, evidence.rows);
        if (line) insights.push(line);
    }
    return {
        group, rows, totals, by_paid_by, insights, source,
        range: { from: range.from, to: range.to, days: range.days }, evidence, rollups_at: rollupsAt,
    };
}

/**
 * The answer as report.ai-usage-me-result publishes it: the window, the evidence and the read times stay with the
 * pages that render them (the contract is closed); the insight lines already say what the evidence means.
 */
function contractBody(result) {
    const { range, evidence, rollups_at: rollupsAt, read_at: readAt, ...body } = result || {};
    return body;
}

/**
 * One person's AI accounts (plan 107): each way of paying and the key or plan behind it (`paid_by_detail`, for
 * example 'claude-max' or 'anthropic ...a1b2'), what its calls were worth at the list prices each call was priced
 * with (`list_cost_usd`), what the meter says the payer was charged, and where the prices came from (`price_source`,
 * `price_date`). Only the raw records name the key or plan, so the range starts no earlier than the 90-day retention
 * and `from` says where it really starts. A call with no price source and no list cost has no price: it is counted
 * in `unpriced_calls`, never as a $0 value (so is a $0 call under 'no cache price' or 'unpriced', which
 * OpenVibe.AI answers when it had no rate card or an unpriced one), and an account with no priced call has `value_usd: null`.
 * The subject comes from the caller's session, never from a query.
 */
async function personAccounts(store, { subject, from = null, to = null, now = Date.now(), retentionDays = RAW_RETENTION_DAYS } = {}) {
    if (!subject) throw new TypeError('personAccounts needs a subject');
    const range = personRange({ from, to, now });
    const floor = rawFloor(now, retentionDays);
    const start = range.from > floor ? range.from : floor;
    const out = { source: 'raw', from: start, to: range.to, read_at: new Date(now).toISOString(), accounts: [] };
    if (range.to < floor) return out;
    // Priced: a typed source (a $0 typed price is a price) or a recorded cost. OpenVibe.AI also names 'no cache
    // price' and 'unpriced' when it had no rate card or an unpriced one; those calls are only priced by a cost.
    // The rule is the evidence rule above (PRICED_SQL), so this table and the meter's evidence agree on every call.
    const pricedSql = PRICED_SQL;
    const rows = await store.db.prepare('SELECT paid_by, COALESCE(paid_by_detail, ' + SQL_EMPTY + ') AS detail, price_source,'
        + ' ' + pricedSql + ' AS priced, COUNT(*)::bigint AS calls,'
        + ' SUM(list_cost_usd) AS value, SUM(charged_usd) AS charged, SUM(fee_usd) AS fee,'
        + ' MIN(price_date) AS first_price, MAX(price_date) AS last_price FROM report_ai_usage'
        + ' WHERE subject = ? AND day >= ?::date AND day <= ?::date GROUP BY paid_by, detail, price_source, ' + pricedSql).all(subject, start, range.to);
    const map = new Map();
    for (const r of rows) {
        const paidBy = String(r.paid_by || EMPTY) || 'unknown';
        const detail = String(r.detail || EMPTY).slice(0, 80);
        const key = `${paidBy}|${detail}`;
        let a = map.get(key);
        if (!a) { a = { paid_by: paidBy, detail: detail || null, calls: 0, priced_calls: 0, unpriced_calls: 0, value_usd: 0, charged_usd: 0, fee_usd: 0, prices: [] }; map.set(key, a); }
        const calls = int(r.calls);
        const source = String(r.price_source || EMPTY);
        const priced = r.priced === true || r.priced === 't' || r.priced === 1 ? calls : 0;
        a.calls += calls;
        a.priced_calls += priced;
        a.unpriced_calls += calls - priced;
        a.value_usd += num(r.value);
        a.charged_usd += num(r.charged);
        a.fee_usd += num(r.fee);
        if (priced) a.prices.push({ source: source || null, calls: priced, first_day: r.first_price || null, last_day: r.last_price || null });
    }
    out.accounts = [...map.values()].map((a) => ({
        ...a,
        value_usd: a.priced_calls ? money(a.value_usd) : null,
        charged_usd: money(a.charged_usd),
        fee_usd: money(a.fee_usd),
        prices: a.prices.sort((x, y) => y.calls - x.calls || String(x.source).localeCompare(String(y.source))),
    })).sort((x, y) => (y.value_usd || 0) - (x.value_usd || 0) || y.calls - x.calls || `${x.paid_by}|${x.detail}`.localeCompare(`${y.paid_by}|${y.detail}`));
    return out;
}

const LARGEST_MAX = 10;

/**
 * One person's most expensive calls in a range (plan 107, "Your largest AI jobs"): one row per call, read from the
 * raw records, the costliest first. Only calls with a cost the meter recorded above zero are listed; a model or site
 * the call did not name stays null, never a guess. The raw records reach back 90 days, so `from` is raised to the
 * retention floor and answered as the day it really starts. A subject is required and is never taken from the query.
 */
async function personLargest(store, { subject, from = null, to = null, limit = 5, now = Date.now(), retentionDays = RAW_RETENTION_DAYS } = {}) {
    if (!subject) throw new TypeError('personLargest needs a subject');
    const range = personRange({ from, to, now });
    const kept = Math.max(1, Number(retentionDays) || RAW_RETENTION_DAYS);
    const floor = rawFloor(now, kept);
    // A window that ends before the kept days asks for calls that were pruned: not an empty list, a 422.
    if (range.to < floor) throw new RangeError(`single calls are kept ${kept} days: to must be on or after ${floor}`);
    const fromDay = range.from > floor ? range.from : floor;
    const n = Math.max(1, Math.min(LARGEST_MAX, int(limit) || 5));
    const sql = 'SELECT day::text AS day, attribution, model, provider, list_cost_usd, charged_usd, tokens_input, tokens_output, tokens_cache_read'
        + ' FROM report_ai_usage WHERE subject = ? AND day >= ?::date AND day <= ?::date AND list_cost_usd > 0'
        + ' ORDER BY list_cost_usd DESC, at DESC, record_key LIMIT ?';
    const rows = fromDay > range.to ? [] : await store.db.prepare(sql).all(subject, fromDay, range.to, n);
    const named = (v) => (v == null || String(v).trim() === '' ? null : String(v));
    return {
        from: fromDay, to: range.to, source: 'raw',
        calls: rows.map((r) => ({
            day: String(r.day).slice(0, 10),
            site: named(String(r.attribution || '').replace(/^site:/, '')),
            model: named(r.model),
            provider: named(r.provider),
            cost_usd: money(r.list_cost_usd),
            charged_usd: money(r.charged_usd),
            input_tokens: int(r.tokens_input),
            output_tokens: int(r.tokens_output),
            cached_tokens: int(r.tokens_cache_read),
        })),
    };
}

/** A raw record as a person's export carries it: what the call said, without the roll-up's own state (rollup_state). */
const exportRecord = ({ rollup_state: rollupState, ...record }) => record;

/** The ledger as one object: the routes, the job and the account tools share it. */
function createAiUsage({ store, now = () => Date.now(), retentionDays = RAW_RETENTION_DAYS, log = console } = {}) {
    if (!store) return null;
    const days = Math.max(1, Number(retentionDays) || RAW_RETENTION_DAYS);
    return {
        store,
        groups: PERSON_GROUPS,
        // read_at is when the meter answered: the moment the rows were read, not when the caller fixed its window.
        forPerson: async (opts = {}) => {
            const out = await personUsage(store, { now: now(), retentionDays: days, ...opts });
            return { ...out, read_at: new Date(now()).toISOString() };
        },
        largestForPerson: (opts = {}) => personLargest(store, { now: now(), retentionDays: days, ...opts }),
        accountsForPerson: async (opts = {}) => {
            const out = await personAccounts(store, { now: now(), retentionDays: days, ...opts });
            return { ...out, read_at: new Date(now()).toISOString() };
        },
        usage: (opts = {}) => usage(store, opts),
        usageWithEvidence: (opts = {}) => usageWithEvidence(store, opts),
        performance: (opts = {}) => performance(store, { now: now(), ...opts }),
        openTotals: (opts = {}) => openTotals(store, opts),
        unresolved: (opts = {}) => unresolvedUsage(store, opts),
        totalsOf,
        rollup: (opts = {}) => rollup(store, opts),
        prune: (opts = {}) => prune(store, { now: now(), days, ...opts }),
        exportFor: (subject) => exportFor(store, subject, { now: now(), retentionDays: days }),
        eraseFor: (subject) => eraseFor(store, subject),
        recordUsage,
    };
}
module.exports = {
    GROUPS, PERSON_GROUPS, RAW_RETENTION_DAYS, DEFAULT_RANGE_DAYS, MAX_RANGE_DAYS, PEOPLE_FLOOR,
    recordKey, rawFloor, recordUsage, rollup, rollupDay, prune, ROLLUP_LOCK, usage, usageWithEvidence, unpricedHeader, UNPRICED_HEADER, unresolvedUsage, unresolvedHeader, UNRESOLVED_HEADER, exportRecord, costPerCall, personUsage, personAccounts, personLargest, personRange, contractBody, totalsOf, daily, openTotals,
    performance, exportFor, eraseFor, createAiUsage, weekOf, dayOf, money, usdText, usdExact, periodText, personInsights,
};
