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

const GROUPS = { day: 'day', site: 'attribution', model: 'model', effort: 'effort', system: 'system', paid_by: 'paid_by' };
/** The groups a person may ask for their own rows. */
const PERSON_GROUPS = Object.freeze(['day', 'week', 'month', 'provider', 'model', 'effort', 'surface', 'paid_by']);
const RAW_RETENTION_DAYS = 90;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 400;
const DAY_MS = 86400000;
const PEOPLE_FLOOR = 10;
const EMPTY = '';
// The empty string as SQL writes it (two quotes), and one quote on its own.
const SQL_EMPTY = String.fromCharCode(39, 39);
const q = String.fromCharCode(39);

const num = (v) => (v === null || v === undefined || v === '' ? 0 : (Number.isFinite(Number(v)) ? Number(v) : 0));
const int = (v) => Math.trunc(num(v));
/** Six decimals, the way money is written here. */
const money = (v) => Math.round(num(v) * 1e6) / 1e6;

/** The idempotency key of a record: the system and the run (or the turn). */
const recordKey = (p) => `${String(p.system || 'ai')}|${p.run_id || p.turn_id || ''}`;

/** The day of a timestamp (YYYY-MM-DD). */
const dayOf = (v) => (v instanceof Date ? v : new Date(v)).toISOString().slice(0, 10);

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
    if (!Number(r && r.changes)) return 'usage:duplicate';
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
    ${[...TIME_FIELDS, ...COST_FIELDS].map((f) => `SUM(${f}) AS ${f}`).join(', ')}
  FROM claimed GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9`;

const ADD_DAY = `INSERT INTO report_ai_usage_days (${DAY_KEY.concat(DAY_FIELDS).join(', ')})
    VALUES (?::date, ${DAY_KEY.concat(DAY_FIELDS).slice(1).map(() => '?').join(', ')})
    ON CONFLICT (${DAY_KEY.join(', ')}) DO UPDATE SET
    ${DAY_FIELDS.map((f) => `${f} = report_ai_usage_days.${f} + excluded.${f}`).join(', ')}, updated_at = now()`;
const addDay = (t, r) => t.prepare(ADD_DAY).run(...DAY_KEY.map((k) => r[k]),
    ...DAY_FIELDS.map((f) => COST_FIELDS.includes(f) ? money(r[f]) : r[f]));

/** Only change historical attribution when the surviving inputs account for the whole old bucket. */
function completeLegacy(saved, rows) {
    return COUNT_FIELDS.every((f) => BigInt(saved[f]) === rows.reduce((n, r) => n + BigInt(r[f]), 0n))
        && TIME_FIELDS.every((f) => {
            const sum = rows.reduce((n, r) => n + Number(r[f]), 0);
            return Math.abs(Number(saved[f]) - sum) <= timeTolerance(sum);
        })
        && COST_FIELDS.every((f) => money(saved[f]) === money(rows.reduce((n, r) => n + Number(r[f]), 0)));
}

const timeTolerance = (v) => Number.EPSILON * Math.max(1, Math.abs(v)) * 32;

// The contract's measures are non-negative. A candidate that alone exceeds an entire saved bucket cannot
// be a member. The write timestamp is never used as proof of membership or to infer a guessed subset.
function couldBeInLegacy(saved, raw) {
    return COUNT_FIELDS.every((f) => BigInt(raw[f]) <= BigInt(saved[f]))
        && TIME_FIELDS.every((f) => Number(raw[f]) - Number(saved[f]) <= timeTolerance(Number(saved[f])))
        && COST_FIELDS.every((f) => money(raw[f]) <= money(saved[f]));
}

function totalsByEffort(rows) {
    const groups = new Map();
    for (const r of rows) {
        if (!groups.has(r.effort)) groups.set(r.effort, []);
        groups.get(r.effort).push(r);
    }
    return [...groups.values()].map((group) => ({
        ...group[0],
        ...Object.fromEntries(COUNT_FIELDS.map((f) => [f, group.reduce((n, r) => n + BigInt(r[f]), 0n).toString()])),
        ...Object.fromEntries([...TIME_FIELDS, ...COST_FIELDS].map((f) => [f, group.reduce((n, r) => n + Number(r[f]), 0)])),
    }));
}

async function reconcileLegacy(t, day) {
    const groups = new Map();
    for (const raw of await t.prepare(CLAIM_LEGACY).all(day)) {
        const key = JSON.stringify(LEGACY_KEY.map((k) => raw[k]));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(raw);
    }
    let n = 0;
    for (const inputs of groups.values()) {
        const keys = LEGACY_KEY.map((k) => inputs[0][k]);
        const saved = await t.prepare(`SELECT *, (extract(epoch FROM updated_at) * 1000000)::bigint::text AS written_us FROM report_ai_usage_days WHERE ${LEGACY_WHERE} ORDER BY effort FOR UPDATE`).all(...keys);
        // Do not infer anything from corrupt/non-contract historical measurements.
        if ([...inputs, ...saved].some((r) => DAY_FIELDS.some((f) => !Number.isFinite(Number(r[f])) || Number(r[f]) < 0))) continue;
        const target = new Map(saved.map((b) => [b.effort, { bucket: b, rows: [], ambiguous: false }]));
        const definitelyNew = [];
        for (const raw of inputs) {
            // Compare database timestamps at microsecond precision, and only to exclude
            // snapshots written before this receipt. Earlier is still not proof of inclusion.
            const possible = saved.filter((b) => (b.effort === '' || b.effort === raw.effort)
                && BigInt(raw.received_us) <= BigInt(b.written_us));
            if (!possible.length) continue; // absent snapshot, not evidence that it wasn't previously counted
            const fits = possible.filter((b) => couldBeInLegacy(b, raw));
            if (!fits.length) definitelyNew.push(raw);
            else if (fits.length === 1) target.get(fits[0].effort).rows.push(raw);
            else for (const b of fits) target.get(b.effort).ambiguous = true;
        }
        await markLegacy(t, definitelyNew, 0);
        for (const { bucket, rows, ambiguous } of target.values()) {
            if (ambiguous || !rows.length || !completeLegacy(bucket, rows)) continue;
            // No subset guess: either the entire remaining set reconciles on every measure or we leave the
            // old total intact and keep its uncertain raw evidence. Known effort already has the right key.
            if (bucket.effort === '' && rows.some((r) => r.effort !== '')) {
                await t.prepare(`DELETE FROM report_ai_usage_days WHERE ${LEGACY_WHERE} AND effort = ''`).run(...keys);
                for (const r of totalsByEffort(rows)) {
                    await addDay(t, r);
                    n++;
                }
            }
            await markLegacy(t, rows, 2);
        }
    }
    return n;
}

/** Claim, reconcile legacy candidates, and add new calls in one transaction, even on concurrent passes. */
async function rollupDay(store, day) {
    return store.tx(async (t) => {
        let n = await reconcileLegacy(t, day);
        // Claim again for fresh deltas. A row arriving after this statement stays pending for the next pass.
        const pending = await t.prepare(CLAIM_PENDING).all(day);
        for (const r of pending) {
            await addDay(t, r);
            n += 1;
        }
        return n;
    });
}

/** Every pending day is due, regardless of age. Unresolved legacy rows wait for independent evidence. */
async function rollup(store, { days = 14 } = {}) {
    const recent = new Set((await store.db.prepare(
        'SELECT DISTINCT day::text AS day FROM report_ai_usage ORDER BY day DESC LIMIT ?').all(Math.max(1, days))).map((r) => r.day));
    const due = await store.db.prepare(
        'SELECT DISTINCT day::text AS day FROM report_ai_usage WHERE rollup_state < 2 ORDER BY day').all();
    let n = 0;
    for (const { day } of due) n += await rollupDay(store, day);
    return { days: due.length, rows: n, backfilled_days: due.filter((r) => !recent.has(r.day)).length };
}

/** Don't remove uncovered raw rows, even if they arrived between the roll-up and the prune. */
async function prune(store, { now = Date.now(), days = RAW_RETENTION_DAYS } = {}) {
    const floor = new Date(now - days * DAY_MS).toISOString().slice(0, 10);
    const r = await store.db.prepare('DELETE FROM report_ai_usage WHERE day < ?::date AND rollup_state = 2').run(floor);
    return { raw: Number(r && r.changes) || 0 };
}

/** One row of a group, ready to be answered with. Only the effort group carries cost_per_call (the S10
 * effort-versus-cost reading): every legacy group keeps its published report.ai-usage-result@1 shape. */
function rowOf(group, key, r) {
    const people = Number(r.people) || 0;
    const calls = Number(r.calls) || 0;
    return {
        group, key,
        calls,
        ...(group === 'effort' ? { cost_per_call: calls > 0 ? money((Number(r.charged_usd) || 0) / calls) : null } : {}),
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
    + ' SUM(list_cost_usd) AS list_cost_usd, SUM(charged_usd) AS charged_usd, SUM(fee_usd) AS fee_usd, SUM(cache_saved_usd) AS cache_saved_usd';

/** The usage rows of one group: 'day', 'site', 'model', 'effort', 'system' or 'paid_by'. */
async function usage(store, { from = null, to = null, group = 'day', subject = null } = {}) {
    const column = GROUPS[group];
    if (!column) throw new Error('group must be one of ' + Object.keys(GROUPS).join(', '));
    const { from: fromDay, to: toDay } = bounds({ from, to });
    const where = [];
    const args = [];
    if (fromDay) { where.push('day >= ?::date'); args.push(fromDay); }
    if (toDay) { where.push('day <= ?::date'); args.push(toDay); }
    if (subject) { where.push('subject = ?'); args.push(subject); }
    const sql = 'SELECT ' + column + ' AS bucket, ' + MEASURES + ' FROM report_ai_usage_days'
        + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' GROUP BY ' + column + ' ORDER BY ' + column;
    const rows = await store.db.prepare(sql).all(...args);
    return rows.map((r) => rowOf(group, r.bucket == null ? EMPTY : r.bucket, r));
}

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
 * ADR-033: a person's own records and roll-ups, for the export of their account. The rows leave with the account.
 */
async function exportFor(store, subject) {
    if (!subject) throw new TypeError('exportFor needs a subject');
    const records = await store.db.prepare('SELECT * FROM report_ai_usage WHERE subject = ? ORDER BY at').all(subject);
    const days = await store.db.prepare('SELECT * FROM report_ai_usage_days WHERE subject = ? ORDER BY day').all(subject);
    return {
        subject,
        exported_at: new Date().toISOString(),
        records: records.map(({ rollup_state, ...record }) => record),
        days,
    };
}

/** ADR-033: the same rows are erased with the account. The roll-ups of other people are not touched. */
async function eraseFor(store, subject) {
    if (!subject) throw new TypeError('eraseFor needs a subject');
    const records = await store.db.prepare('DELETE FROM report_ai_usage WHERE subject = ?').run(subject);
    const days = await store.db.prepare('DELETE FROM report_ai_usage_days WHERE subject = ?').run(subject);
    return { subject, records: Number(records && records.changes) || 0, days: Number(days && days.changes) || 0 };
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
    + ' SUM(list_cost_usd) AS cost, SUM(fee_usd) AS fee, SUM(charged_usd) AS charged, SUM(cache_saved_usd) AS saved';
const PERSON_MEASURES_DAYS = 'SUM(calls)::bigint AS calls, SUM(tokens_input)::bigint AS input, SUM(tokens_output)::bigint AS output,'
    + ' SUM(tokens_cache_read)::bigint AS cached, SUM(tokens_cache_write)::bigint AS cache_write,'
    + ' SUM(list_cost_usd) AS cost, SUM(fee_usd) AS fee, SUM(charged_usd) AS charged, SUM(cache_saved_usd) AS saved';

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
    for (const split of splits) {
        for (const r of await personBuckets(store, { ...split, bucket: 'paid_by', subject })) {
            const key = String(r.bucket == null ? EMPTY : r.bucket) || 'unknown';
            let m = map.get(key);
            if (!m) { m = emptyPersonMeasure(); map.set(key, m); }
            addPersonMeasure(m, personMeasure(r));
        }
    }
    const out = {};
    for (const [key, m] of [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) out[key] = roundedPersonMeasure(m);
    return out;
}

/** $0.41, or 'less than $0.01' — never a saving printed as $0.00. */
function usdText(v) {
    const n = money(v);
    if (n <= 0) return '$0.00';
    return n < 0.01 ? 'less than $0.01' : `$${n.toFixed(2)}`;
}

/** The words a range's length deserves in a sentence. */
function periodText(days) {
    if (days <= 1) return 'today';
    if (days <= 7) return 'this week';
    if (days <= 31) return 'this month';
    return `in the last ${days} days`;
}

/**
 * Two or three plain lines worked out from the numbers — rules, never an AI call. With no calls there is one.
 */
function personInsights({ totals, by_paid_by, days }) {
    if (!totals.calls) return ['No AI calls in this window.'];
    const own = by_paid_by.own_key || { calls: 0 };
    const share = Math.round((own.calls / totals.calls) * 100);
    const lines = [];
    if (share >= 100) lines.push('All your calls ran on your own keys, so no fee.');
    else if (share > 0) lines.push(`${share}% of your calls ran on your own keys, so no fee on those.`);
    else lines.push('None of your calls ran on your own keys.');
    if (totals.saved_usd > 0) lines.push(`The cache saved you ${usdText(totals.saved_usd)} ${periodText(days)}.`);
    else lines.push('No cache savings in this window.');
    if (totals.fee_usd > 0) lines.push(`Your calls cost ${usdText(totals.charged_usd)}, including ${usdText(totals.fee_usd)} in fees.`);
    else if (totals.charged_usd > 0) lines.push(`Your calls cost ${usdText(totals.charged_usd)}, with no fee.`);
    else lines.push('OpenVibe charged you nothing for these calls.');
    return lines;
}

/**
 * One person's own usage (plan L41 R1): their rows of one group, the totals, what each way of paying cost and two
 * or three plain lines. Raw records answer a range inside the 90-day retention; the roll-ups answer the part
 * beyond it, and `source` says which was read. A subject is required and is never taken from the query.
 */
async function personUsage(store, { subject, from = null, to = null, group = 'day', now = Date.now() } = {}) {
    if (!subject) throw new TypeError('personUsage needs a subject');
    if (!PERSON_GROUPS.includes(group)) throw new RangeError('group must be one of ' + PERSON_GROUPS.join(', '));
    const range = personRange({ from, to, now });
    // The raw records run from the retention floor (the day prune keeps) to today; the roll-ups answer before it.
    const floor = addDays(dayOf(now), -RAW_RETENTION_DAYS);
    const splits = [];
    if (range.from < floor) {
        splits.push({ table: 'report_ai_usage_days', measure: PERSON_MEASURES_DAYS, kind: 'rollups', from: range.from, to: range.to < addDays(floor, -1) ? range.to : addDays(floor, -1) });
    }
    if (range.to >= floor) {
        splits.push({ table: 'report_ai_usage', measure: PERSON_MEASURES_RAW, kind: 'raw', from: range.from > floor ? range.from : floor, to: range.to });
    }
    const source = splits.length === 2 ? 'raw+rollups' : splits[0].kind;
    const map = new Map();
    for (const split of splits) {
        for (const r of await personBuckets(store, { ...split, bucket: PERSON_BUCKETS[group], subject })) {
            const key = personKey(group, r.bucket);
            let m = map.get(key);
            if (!m) { m = emptyPersonMeasure(); map.set(key, m); }
            addPersonMeasure(m, personMeasure(r));
        }
    }
    // Only the effort group's rows carry cost_per_call; legacy groups, totals and by_paid_by keep the
    // published report.ai-usage-me-result@2 measure shape.
    const rows = [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, m]) => {
        const row = { key, ...roundedPersonMeasure(m) };
        if (group === 'effort') row.cost_per_call = row.calls > 0 ? money(row.charged_usd / row.calls) : null;
        return row;
    });
    const totals = roundedPersonMeasure(rows.reduce((t, r) => addPersonMeasure(t, r), emptyPersonMeasure()));
    const by_paid_by = await paidByTotals(store, splits, subject);
    return { group, rows, totals, by_paid_by, insights: personInsights({ totals, by_paid_by, days: range.days }), source };
}

/** The ledger as one object: the routes, the job and the account tools share it. */
function createAiUsage({ store, now = () => Date.now(), log = console } = {}) {
    if (!store) return null;
    return {
        store,
        groups: PERSON_GROUPS,
        forPerson: (opts = {}) => personUsage(store, { now: now(), ...opts }),
        usage: (opts = {}) => usage(store, opts),
        performance: (opts = {}) => performance(store, { now: now(), ...opts }),
        openTotals: (opts = {}) => openTotals(store, opts),
        totalsOf,
        rollup: (opts = {}) => rollup(store, opts),
        prune: (opts = {}) => prune(store, { now, ...opts }),
        exportFor: (subject) => exportFor(store, subject),
        eraseFor: (subject) => eraseFor(store, subject),
        recordUsage,
    };
}
module.exports = {
    GROUPS, PERSON_GROUPS, RAW_RETENTION_DAYS, DEFAULT_RANGE_DAYS, MAX_RANGE_DAYS, PEOPLE_FLOOR,
    recordKey, recordUsage, rollup, rollupDay, prune, usage, personUsage, personRange, totalsOf, daily, openTotals,
    performance, exportFor, eraseFor, createAiUsage, weekOf, dayOf, money, usdText, periodText, personInsights,
};
