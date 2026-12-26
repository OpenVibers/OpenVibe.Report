'use strict';

/**
 * Agent Streams S3: the report of every agent session (report.session@1).
 *
 * A session report is one agent session's story: what was asked, what came out, what it cost, how it ended. It is
 * written by the first-party service that ran the session (Codes, Actor, Live) through
 * POST /internal/session-reports under the capability report.session.write, and the write is idempotent per
 * (source, task ref): the same session's task always answers the same report, so a repeat never makes a second one.
 *
 * What is never in a report: the raw transcript (the source service keeps it for the owner, privately), a secret
 * (the house redactor - openvibe-sdk/redact - runs over every text field before anything is stored) and code or
 * diffs (a pull request is a link; its content shows only when the repository is public).
 */
const { redact } = require('openvibe-sdk/redact');
const contracts = require('openvibe-contracts');
const { ERASE_LOCK, isErased } = require('./identity/erased');

const ID_RE = /^rps_[0-9A-HJKMNP-TV-Z]{26}$/;
const SOURCES = new Set(['codes', 'actor', 'desk', 'node']);
// A task ref as it may appear in a link: the ids Codes, Actor, Live and Node send (tsk_…, ags_…, a ULID).
const TASK_REF_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const VISIBILITIES = new Set(['private', 'unlisted', 'public']);

/** The house redactor over one string. The SDK answers { text, count }. */
function scrub(text) {
    if (typeof text !== 'string' || !text) return text;
    const out = redact(text);
    return out && typeof out.text === 'string' ? out.text : text;
}

/** The house redactor over every string inside a value (strings, arrays, plain objects). */
function scrubDeep(value) {
    if (typeof value === 'string') return scrub(value);
    if (Array.isArray(value)) return value.map(scrubDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v);
        return out;
    }
    return value;
}

function str(value, max) {
    if (value == null) return null;
    const s = String(value);
    return s.length > max ? s.slice(0, max) : s;
}

function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

/**
 * The body of POST /internal/session-reports → the report it stores. Every text field goes through the redactor
 * first, so a secret or an .env line never reaches the database.
 */
function cleanBody(body) {
    const b = body && typeof body === 'object' ? body : {};
    const task = b.task && typeof b.task === 'object' ? b.task : {};
    const source = SOURCES.has(b.source) ? b.source : null;
    const title = str(scrub(task.title), 200);
    const ref = str(scrub(task.ref), 200);
    if (!source) throw new Error('source is missing or unknown');
    if (!title || !ref) throw new Error('the task needs a title and a ref');
    const owner = str(b.owner, 64);
    if (!owner) throw new Error('owner is missing');
    const outcome = ['done', 'stopped', 'failed'].includes(b.outcome) ? b.outcome : 'done';
    const summary = str(scrub(b.summary), 600);
    if (!summary) throw new Error('summary is missing');
    const timeline = (Array.isArray(b.timeline) ? b.timeline : []).slice(0, 200).map((s) => ({
        at: s && s.at ? String(s.at) : null,
        title: str(scrub(s && s.title), 120) || '',
        status: ['started', 'passed', 'failed', 'skipped'].includes(s && s.status) ? s.status : 'started',
        detail: s && s.detail ? str(scrub(s.detail), 500) : null,
        tests: s && s.tests ? { passed: num(s.tests.passed) || 0, failed: num(s.tests.failed) || 0 } : null,
        cost_usd: s && s.cost_usd != null ? num(s.cost_usd) : null,
    })).filter((s) => s.title);
    const outputs = (Array.isArray(b.outputs) ? b.outputs : []).slice(0, 50).map((o) => ({
        kind: ['pr', 'file', 'page', 'deploy', 'clip', 'vod'].includes(o && o.kind) ? o.kind : 'file',
        url: o && o.url ? str(o.url, 2048) : null,
        title: str(scrub(o && o.title), 200) || '',
        state: o && o.state ? str(scrub(o.state), 60) : null,
    })).filter((o) => o.title);
    const p = b.proof && typeof b.proof === 'object' ? b.proof : {};
    const proof = {
        tests: p.tests ? { passed: num(p.tests.passed) || 0, failed: num(p.tests.failed) || 0 } : null,
        screenshots: (Array.isArray(p.screenshots) ? p.screenshots : []).slice(0, 20).map((s) => str(s, 200)).filter(Boolean),
        review: p.review ? {
            verdict: str(scrub(p.review.verdict), 40) || '',
            notes: p.review.notes ? str(scrub(p.review.notes), 2000) : null,
        } : null,
    };
    if (proof.review && !proof.review.verdict) proof.review = null;
    const stream = b.stream && typeof b.stream === 'object' && b.stream.ags_id
        ? { ags_id: str(b.stream.ags_id, 64), vod_id: b.stream.vod_id ? str(b.stream.vod_id, 120) : null }
        : null;
    return {
        owner,
        source,
        task_ref: ref,
        task_title: title,
        task_url: task.url ? str(task.url, 2048) : null,
        started_at: b.started_at ? String(b.started_at) : null,
        ended_at: b.ended_at ? String(b.ended_at) : null,
        worked_seconds: Math.max(0, Math.round(num(b.worked_seconds) || 0)),
        outcome,
        stopped_because: b.stopped_because ? str(scrub(b.stopped_because), 300) : null,
        summary,
        timeline,
        outputs,
        proof,
        cost_usd: b.cost_usd != null ? num(b.cost_usd) : null,
        models: (Array.isArray(b.models) ? b.models : []).slice(0, 20).map((m) => str(scrub(m), 120)).filter(Boolean),
        highlights: (Array.isArray(b.highlights) ? b.highlights : []).slice(0, 5).map((h) => str(scrub(h), 200)).filter(Boolean),
        stream,
        visibility: VISIBILITIES.has(b.visibility) ? b.visibility : 'private',
        stream_only: Boolean(b.stream_only),
    };
}

function rowToReport(row) {
    if (!row) return null;
    const json = (v, fallback) => {
        if (v == null) return fallback;
        if (typeof v === 'object') return v;
        try { return JSON.parse(v); } catch { return fallback; }
    };
    return {
        id: row.id,
        owner: row.owner,
        source: row.source,
        task: { title: row.task_title, ref: row.task_ref, url: row.task_url || null },
        started_at: row.started_at,
        ended_at: row.ended_at,
        worked_seconds: Number(row.worked_seconds) || 0,
        outcome: row.outcome,
        stopped_because: row.stopped_because || null,
        summary: row.summary,
        timeline: json(row.timeline, []),
        outputs: json(row.outputs, []),
        proof: json(row.proof, { tests: null, screenshots: [], review: null }),
        cost_usd: row.cost_usd == null ? null : Number(row.cost_usd),
        models: json(row.models, []),
        highlights: json(row.highlights, []),
        stream: json(row.stream, null),
        visibility: row.visibility,
        created_at: row.created_at,
    };
}

function createSessionReports({ store, config, log = console, sharing = null, onPublic = null }) {
    const db = store && store.db;
    const base = String((config && config.baseUrl) || 'https://openvibe.report').replace(/\/+$/, '');
    const urlFor = (id) => `${base}/s/${id}`;
    const shares = sharing || require('./sharing');

    /**
     * The owner's default audience for new reports (their own page sets it). No row is Only me, which is the S3
     * default; the writing service's own visibility names one when it has a reason to.
     */
    async function defaultAudience(owner) {
        if (!db || !owner) return null;
        try {
            const row = await db.prepare('SELECT audience FROM report_session_defaults WHERE owner_subject = ?').get(String(owner));
            return row && shares.AUDIENCES.includes(row.audience) ? row.audience : null;
        } catch { return null; }
    }

    /** Set the owner's default for the reports they make from now on. */
    async function setDefaultAudience(owner, audience) {
        if (!db) throw new Error('no database');
        if (!shares.AUDIENCES.includes(audience)) throw new Error('unknown audience');
        await db.prepare(`INSERT INTO report_session_defaults (owner_subject, audience, updated_at) VALUES (?, ?, now())
            ON CONFLICT (owner_subject) DO UPDATE SET audience = excluded.audience, updated_at = now()`).run(String(owner), audience);
        return audience;
    }

    /**
     * The audience a new report of this owner starts with: what the writing service named, else the owner's default,
     * else Only me.
     *
     * A service naming Everyone or the link means it: that is the report's own audience. A service naming `private`
     * has made no choice (it is the S3 default every writer sends), so the person's own default decides — "New
     * reports: Only me ▾" on /you is theirs to change, and a tool that writes a report must not overrule it.
     * The old column is written from the answer, so an older release reads the same thing.
     */
    async function startingAudience(owner, named) {
        if (named === 'public' || named === 'unlisted') return shares.audienceFor(named);
        const own = await defaultAudience(owner);
        return own || 'private';
    }

    /**
     * Store the report. Idempotent per (source, task ref): a repeat answers the report that is already there.
     * The share row is registered in the same request as the write, with the audience the report starts with; a
     * report that already has one keeps it (the owner's choice in the sheet is never overruled by a repeat write).
     *
     * `refresh: false` (writeStream's stream-only stand-in) never revises a report that is there: that body is not a
     * newer version of anything, only Live's placeholder for a session no tool finished.
     */
    async function write(body, { refresh = true } = {}) {
        if (!db) throw new Error('no database');
        const clean = cleanBody(body);
        const audience = await startingAudience(clean.owner, body && body.visibility);
        clean.visibility = shares.visibilityFor(audience);
        const id = 'rps_' + contracts.ids.ulid();
        // The report and its share row commit together. The report's insert takes the erase lock shared
        // (migrations/0023) and holds it to the commit, so an account deletion either comes after both and erases
        // both, or comes before both and both are refused: the share half can never land after the deletion.
        const together = typeof db.tx === 'function' ? (fn) => db.tx(fn) : (fn) => fn();
        try {
            return await together(() => insertAndRegister(id, clean));
        } catch (err) {
            const again = await db.prepare('SELECT id FROM report_sessions WHERE source = ? AND task_ref = ?')
                .get(clean.source, clean.task_ref);
            if (!again) throw err;
            const revision = refresh ? await revise(again.id, clean, body) : null;
            return { id: again.id, url: urlFor(again.id), created: false, ...(revision ? { revision } : {}) };
        }
    }

    /**
     * Whether the owner lets a newer version from the writing tool update their reports (plan 106; off). A read that
     * failed is null, never false: /you must not tell an owner whose switch is On that it is Off.
     */
    async function refreshOnSource(owner) {
        if (!db || !owner) return false;
        try {
            const row = await db.prepare('SELECT refresh_on_source FROM report_session_defaults WHERE owner_subject = ?').get(String(owner));
            return Boolean(row && row.refresh_on_source);
        } catch (err) {
            log.warn(`[SessionReports] the refresh switch could not be read: ${err && err.message}`);
            return null;
        }
    }

    /** Turn that on or off. A new row keeps the Only me default, which is what no row means. */
    async function setRefreshOnSource(owner, on) {
        if (!db) throw new Error('no database');
        await db.prepare(`INSERT INTO report_session_defaults (owner_subject, refresh_on_source, updated_at) VALUES (?, ?, now())
            ON CONFLICT (owner_subject) DO UPDATE SET refresh_on_source = excluded.refresh_on_source, updated_at = now()`).run(String(owner), Boolean(on));
        return Boolean(on);
    }

    /**
     * A repeat write for a report that exists. Only with REPORT_SESSION_REVISIONS on, only for the same owner, only
     * when that owner has opted in, and only for a newer version: the content is updated in place and one dated
     * revision says what changed. An identical repeat changes nothing.
     *
     * Newer means a later ended_at than the stored one (the contract's own time of the version; it carries no other
     * counter). An older retry, or a different body with the same ended_at whose order cannot be told, changes nothing,
     * so a late retry never replaces a newer report.
     *
     * A field the version leaves out keeps what is stored; a field it names replaces it, and null or an empty list
     * clears it (nextVersion). So a summary-only update keeps the proof, the steps and the review's notes.
     *
     * Everything is decided under locks in one transaction: the report row (FOR UPDATE: two updates queue and the
     * second sees the first), the owner's switch (FOR SHARE: turning it off waits for, or wins over, an update that is
     * running; it is never read before the transaction) and the share row (FOR SHARE: an audience change waits until
     * this commits, then its own sync takes the Search copy where the new audience says). The audience (share row and
     * old column), the stream and the creation date are never written, so a report never becomes more public by being
     * refreshed; the Search copy is refreshed only for the audience read under that lock. The answer is the new
     * revision number, or null.
     *
     * First of all the erase lock, shared (migrations/0023), before any row lock: an account deletion either finished
     * before (its reports are gone, or the owner is in the tombstones, and nothing is written) or waits for this to
     * commit and erases the update with the rest. Taking it later would deadlock against the deletion, which holds it
     * and then waits for the report row this has locked.
     */
    async function revise(id, clean, body = {}) {
        if (!config || !config.sessionRevisions) return null;
        const out = await db.tx(async () => {
            await db.prepare('SELECT pg_advisory_xact_lock_shared(?::bigint)').get(ERASE_LOCK);
            if (await isErased(db, clean.owner)) return null;
            const before = rowToReport(await db.prepare('SELECT * FROM report_sessions WHERE id = ? FOR UPDATE').get(id));
            if (!before || before.owner !== clean.owner) return null;
            const consent = await db.prepare('SELECT refresh_on_source FROM report_session_defaults WHERE owner_subject = ? FOR SHARE').get(String(clean.owner));
            if (!consent || !consent.refresh_on_source) return null;
            if (!isNewer(before.ended_at, clean.ended_at)) return null;
            const next = nextVersion(before, body, clean);
            const changes = changesBetween(before, next);
            if (!changes.length) return null;
            const share = await db.prepare('SELECT audience FROM shares WHERE service = ? AND kind = ? AND resource_id = ? FOR SHARE')
                .get('report', 'session-report', id);
            const audience = share && (shares.AUDIENCES || []).includes(share.audience) ? share.audience
                : (typeof shares.audienceFor === 'function' ? shares.audienceFor(before.visibility) : 'private');
            await db.prepare(`UPDATE report_sessions SET task_title = ?, task_url = ?, started_at = ?, ended_at = ?, worked_seconds = ?,
                    outcome = ?, stopped_because = ?, summary = ?, timeline = ?::jsonb, outputs = ?::jsonb, proof = ?::jsonb,
                    cost_usd = ?, models = ?::jsonb, highlights = ?::jsonb, updated_at = now() WHERE id = ?`)
                .run(next.task_title, next.task_url, next.started_at, next.ended_at, next.worked_seconds, next.outcome,
                    next.stopped_because, next.summary, JSON.stringify(next.timeline), JSON.stringify(next.outputs),
                    JSON.stringify(next.proof), next.cost_usd, JSON.stringify(next.models), JSON.stringify(next.highlights), id);
            const seq = await db.prepare('SELECT COALESCE(MAX(revision), 0) + 1 AS n FROM report_session_revisions WHERE report_id = ?').get(id);
            const n = Number(seq && seq.n) || 1;
            await db.prepare('INSERT INTO report_session_revisions (report_id, revision, owner, revised_at, changes) VALUES (?, ?, ?, now(), ?::jsonb)')
                .run(id, n, clean.owner, JSON.stringify(changes));
            // A report in Everyone has a Search copy: it follows the new text in this transaction, never at the next
            // sweep. A savepoint keeps a failed sync from aborting the update; the hourly sweep is the backstop.
            if (audience === 'public') {
                try {
                    const index = require('./search-index').instance && require('./search-index').instance();
                    if (index && typeof index.syncReport === 'function') await db.tx(() => index.syncReport(id, audience));
                } catch (err) { log.warn(`[SessionReports] the search copy of ${id} was not refreshed: ${err.message}`); }
            }
            return n;
        });
        return out || null;
    }

    /** A report's revisions, newest first: when and what changed. */
    async function revisions(id) {
        if (!db || !ID_RE.test(String(id || ''))) return [];
        const rows = await db.prepare('SELECT revision, revised_at, changes FROM report_session_revisions WHERE report_id = ? ORDER BY revision DESC LIMIT 50').all(String(id));
        return rows.map((r) => ({
            revision: Number(r.revision),
            revised_at: r.revised_at instanceof Date ? r.revised_at.toISOString() : String(r.revised_at),
            changes: typeof r.changes === 'string' ? JSON.parse(r.changes) : (r.changes || []),
        }));
    }

    /** Inside write()'s transaction: the report row, then its share row. */
    async function insertAndRegister(id, clean) {
        const inserted = await db.prepare(`INSERT INTO report_sessions
            (id, owner, source, task_ref, task_title, task_url, started_at, ended_at, worked_seconds, outcome,
             stopped_because, summary, timeline, outputs, proof, cost_usd, models, highlights, stream, visibility,
             owner_unread, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?, true, now(), now())`)
            .run(id, clean.owner, clean.source, clean.task_ref, clean.task_title, clean.task_url,
                clean.started_at, clean.ended_at, clean.worked_seconds, clean.outcome, clean.stopped_because,
                clean.summary, JSON.stringify(clean.timeline), JSON.stringify(clean.outputs), JSON.stringify(clean.proof),
                clean.cost_usd, JSON.stringify(clean.models), JSON.stringify(clean.highlights),
                clean.stream ? JSON.stringify(clean.stream) : null, clean.visibility);
        // The owner's account was erased (migrations/0023): the late report is not kept and gets no share row.
        if (!Number(inserted && inserted.changes)) return { id: null, url: null, created: false, erased: true };
        // The sharing row is the access authority from now on; the column above is what an older release reads.
        // A failure here never loses the report (its own savepoint rolls back alone): the report is written, and the
        // backfill registers it on the next pass.
        try {
            await (typeof db.tx === 'function' ? db.tx(() => shares.register(id, clean.owner, clean.visibility)) : shares.register(id, clean.owner, clean.visibility));
        } catch (err) {
            log.warn(`[SessionReports] the share row of ${id} was not registered: ${err && err.message ? err.message : err}`);
        }
        if (clean.visibility === 'public' && typeof onPublic === 'function') {
            const announce = () => { try { onPublic(id); } catch { /* a ping failure never fails the write */ } };
            if (typeof db.afterCommit === 'function') db.afterCommit(announce);
            else announce();
        }
        return { id, url: urlFor(id), created: true };
    }

    /** One report, by id. */
    async function get(id) {
        if (!db || !ID_RE.test(String(id || ''))) return null;
        const row = await db.prepare('SELECT * FROM report_sessions WHERE id = ?').get(id);
        return rowToReport(row);
    }

    /**
     * One report by the session it is about: the source and the task ref the tool wrote it with (DESK-04). The Dock
     * knows a finished session only by that id, so this is how its row reaches the report.
     */
    async function getByTask(source, taskRef) {
        if (!db || !SOURCES.has(source) || !TASK_REF_RE.test(String(taskRef || ''))) return null;
        const row = await db.prepare('SELECT * FROM report_sessions WHERE source = ? AND task_ref = ?').get(source, String(taskRef));
        return rowToReport(row);
    }

    /** The owner opened their report: its one unread mark clears. Nobody else's visit touches it. */
    async function markRead(id, owner) {
        if (!db || !ID_RE.test(String(id || '')) || !owner) return false;
        const out = await db.prepare('UPDATE report_sessions SET owner_unread = false WHERE id = ? AND owner = ? AND owner_unread RETURNING id')
            .run(String(id), String(owner));
        return Boolean(out && out.rows && out.rows.length);
    }

    /**
     * The owner's unread reports: how many, and the newest one as the single item to show. Only the owner ever asks,
     * so the item carries the title and the way back to the session, never anything the report page would hide.
     *
     * The count and the item come from one statement (the window count is taken before the LIMIT), so they are one
     * snapshot: a mark that clears or appears while the badge is read can never give a count without its item.
     */
    async function unreadFor(owner) {
        if (!db || !owner) return { unread: 0, report: null };
        const row = await db.prepare(
            `SELECT *, count(*) OVER () AS unread_total FROM report_sessions WHERE owner = ? AND owner_unread
             ORDER BY created_at DESC, id DESC LIMIT 1`).get(String(owner));
        const unread = Number(row && row.unread_total) || 0;
        const rep = unread ? rowToReport(row) : null;
        if (!rep) return { unread: 0, report: null };
        return {
            unread,
            report: {
                id: rep.id, url: urlFor(rep.id), title: rep.task.title, source: rep.source, task_ref: rep.task.ref,
                outcome: rep.outcome, ended_at: rep.ended_at, created_at: rep.created_at,
            },
        };
    }

    /**
     * Live's stream part: the agent stream a session streamed on.
     *
     * The tool that ran the session wrote the report; when the stream ends, the stream is added to that report
     * (matched by the same source and task ref). When there is no such report - the session was the stream itself and
     * no tool finished it - a stream-only report is written instead.
     */
    async function writeStream({ source, task_ref: taskRef, ags_id: agsId, vod_id: vodId = null, owner = null, task = null, started_at: startedAt = null, ended_at: endedAt = null, worked_seconds: workedSeconds = 0, visibility = 'private' } = {}) {
        if (!db) throw new Error('no database');
        if (!agsId) throw new Error('the agent stream id is missing');
        const attached = await attachStream({ source, task_ref: taskRef, stream: { ags_id: agsId, vod_id: vodId } });
        if (attached) return { ...attached, created: false, stream_only: false };
        if (!owner) throw new Error('the owner is missing');
        const title = (task && task.title) || 'An agent session';
        const ref = taskRef || agsId;
        // The tool's own report can land between attachStream and this insert (the session and its stream end
        // together). The stand-in then meets that report and must never replace it as if it were a newer version.
        return write({
            owner,
            source: source || 'desk',
            task: { title, ref },
            started_at: startedAt,
            ended_at: endedAt,
            worked_seconds: workedSeconds,
            outcome: 'done',
            summary: 'The agent streamed this session; there is no tool to finish it, so this is the stream itself.',
            timeline: [],
            outputs: vodId ? [{ kind: 'vod', title: 'The recording', url: null }] : [],
            proof: { tests: null, screenshots: [], review: null },
            cost_usd: null,
            models: [],
            highlights: [],
            stream: { ags_id: agsId, vod_id: vodId || null },
            visibility,
            stream_only: true,
        }, { refresh: false });
    }

    /**
     * The public reports, newest first. Only these are ever listed, indexed or in the sitemap.
     *
     * "Public" is the sharing system's answer, not the column's: a report whose owner moved it to Specific people or
     * Only me after it was written is out of every list the moment they save, even before a backfill touches its
     * column — and one the owner opened to Everyone is listed even if its column still says private. The column is the
     * fallback for a report that has no share row yet (an old release, a row the backfill has not reached), which is
     * what keeps an N-1 read correct.
     */
    async function listPublic({ limit = 24, after = null } = {}) {
        if (!db) return [];
        const cap = Math.max(1, Math.min(500, Number(limit) || 24));
        const base = `SELECT r.* FROM report_sessions r
             LEFT JOIN shares s ON s.service = 'report' AND s.kind = 'session-report' AND s.resource_id = r.id
             WHERE COALESCE(s.audience, CASE r.visibility
                     WHEN 'public' THEN 'public' WHEN 'unlisted' THEN 'link' ELSE 'private' END) = 'public'`;
        const rows = after == null
            ? await db.prepare(`${base} ORDER BY r.id ASC LIMIT ?`).all(cap)
            : await db.prepare(`${base} AND r.id > ? ORDER BY r.id ASC LIMIT ?`).all(String(after), cap);
        return rows.map(rowToReport);
    }

    /**
     * The public reports, newest first, for a page or feed. Effective public visibility (the sharing system's row,
     * falling back to the legacy column), newest-first ordering and the limit all happen in SQL before the LIMIT, so
     * a long history can never hide newer reports behind an ID-ordered first page.
     */
    async function listPublicNewest({ limit = 24 } = {}) {
        if (!db) return [];
        const cap = Math.max(1, Math.min(200, Number(limit) || 24));
        const rows = await db.prepare(`SELECT r.* FROM report_sessions r
             LEFT JOIN shares s ON s.service = 'report' AND s.kind = 'session-report' AND s.resource_id = r.id
             WHERE COALESCE(s.audience, CASE r.visibility
                     WHEN 'public' THEN 'public' WHEN 'unlisted' THEN 'link' ELSE 'private' END) = 'public'
             ORDER BY r.created_at DESC, r.id DESC LIMIT ?`).all(cap);
        return rows.map(rowToReport);
    }

    /** The public reports written today (the Rundown's "What agents built today"). */
    async function listPublicToday({ limit = 24, now = () => new Date() } = {}) {
        const all = await listPublic({ limit: 200 });
        const d = now();
        const day = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        return all.filter((r) => String(r.created_at || '').slice(0, 10) === day).slice(0, limit);
    }

    /**
     * The public reports whose task says the agent worked on this topic (S7). Only Everyone's reports are read
     * (listPublic is the sharing system's public answer), and the topic's whole name must appear as a whole phrase:
     * "login" is not "login page", and a name inside another word is never a match.
     */
    async function listPublicMatchingTopic(title, { limit = 6 } = {}) {
        const phrase = normalizeTopic(title);
        if (!phrase) return [];
        const all = await listPublic({ limit: 500 });
        const re = new RegExp(`(^| )${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`);
        return all.filter((r) => {
            const text = [r.task && r.task.title, r.summary, ...(Array.isArray(r.highlights) ? r.highlights : [])]
                .map(normalizeTopic).filter(Boolean).join(' ');
            return re.test(text);
        }).slice(0, Math.max(1, Math.min(20, Number(limit) || 6)));
    }

    /** A person's own reports, newest first (their page and their default's "apply to all"). */
    async function listForOwner(owner, { limit = 24 } = {}) {
        if (!db || !owner) return [];
        const rows = await db.prepare(
            'SELECT * FROM report_sessions WHERE owner = ? ORDER BY created_at DESC, id DESC LIMIT ?')
            .all(String(owner), Math.max(1, Math.min(200, Number(limit) || 24)));
        return rows.map(rowToReport);
    }

    /** One report with the audience it has now (the page's chip and the owner's Share button). */
    async function getWithAudience(id) {
        const rep = await get(id);
        if (!rep) return null;
        return { ...rep, audience: await shares.audienceOf(rep) };
    }

    /**
     * Live's stream part: the agent stream a session streamed on, matched by the same source and task ref the tool
     * used. The tool's report keeps its id; the stream is added to it.
     */
    async function attachStream({ source, task_ref: taskRef, stream }) {
        if (!db || !stream || !stream.ags_id) return null;
        const out = await db.prepare(
            'UPDATE report_sessions SET stream = ?::jsonb, updated_at = now() WHERE source = ? AND task_ref = ? RETURNING id')
            .run(JSON.stringify({ ags_id: stream.ags_id, vod_id: stream.vod_id || null }), source, taskRef);
        const id = out && out.rows && out.rows[0] && out.rows[0].id;
        return id ? { id, url: urlFor(id) } : null;
    }

    return {
        write, writeStream, get, getByTask, markRead, unreadFor, getWithAudience, listPublic, listPublicNewest, listPublicToday, listForOwner, attachStream, urlFor,
        defaultAudience, setDefaultAudience, startingAudience, listPublicMatchingTopic,
        refreshOnSource, setRefreshOnSource, revisions,
    };
}

/** A value as JSON with its keys sorted: jsonb reorders keys, so a plain stringify would see a change that is not. */
function canon(value) {
    if (Array.isArray(value)) return '[' + value.map(canon).join(',') + ']';
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canon(value[k])).join(',') + '}';
    }
    return JSON.stringify(value === undefined ? null : value);
}

const at = (v) => { const t = v == null ? NaN : new Date(v).getTime(); return Number.isFinite(t) ? t : null; };
const testsOf = (p) => (p && p.tests ? { passed: Number(p.tests.passed) || 0, failed: Number(p.tests.failed) || 0 } : null);

/** True when a version's ended_at is later than the stored one's (an unknown stored time is older than any). */
function isNewer(storedEnd, incomingEnd) {
    const next = at(incomingEnd);
    if (next === null) return false;
    const prior = at(storedEnd);
    return prior === null || next > prior;
}

const named = (o, k) => Boolean(o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined);

/**
 * The report a newer version leaves, in cleanBody's shape. The title, the summary and the end time are required and
 * always come from the version. Every other field the version names (a value, null or an empty list) replaces the
 * stored one, so a tool can clear a field; a field it leaves out keeps what is stored. Inside the proof the same holds
 * for tests, screenshots and the review, and a review that leaves its notes out keeps the stored notes.
 */
function nextVersion(before, body, clean) {
    const b = body && typeof body === 'object' ? body : {};
    const task = b.task && typeof b.task === 'object' ? b.task : {};
    const prior = before.proof && typeof before.proof === 'object' ? before.proof : {};
    let proof;
    if (!named(b, 'proof')) {
        proof = { tests: prior.tests || null, screenshots: prior.screenshots || [], review: prior.review || null };
    } else if (!b.proof || typeof b.proof !== 'object') {
        proof = { tests: null, screenshots: [], review: null };
    } else {
        const p = b.proof;
        let review = named(p, 'review') ? clean.proof.review : (prior.review || null);
        if (review && named(p, 'review') && !named(p.review, 'notes')) review = { ...review, notes: (prior.review && prior.review.notes) || null };
        proof = {
            tests: named(p, 'tests') ? clean.proof.tests : (prior.tests || null),
            screenshots: named(p, 'screenshots') ? clean.proof.screenshots : (prior.screenshots || []),
            review,
        };
    }
    const pick = (key, fromClean, stored) => (named(b, key) ? fromClean : stored);
    return {
        ...clean,
        task_title: clean.task_title,
        task_url: named(task, 'url') ? clean.task_url : (before.task.url || null),
        started_at: pick('started_at', clean.started_at, before.started_at),
        ended_at: clean.ended_at,
        worked_seconds: pick('worked_seconds', clean.worked_seconds, before.worked_seconds),
        outcome: ['done', 'stopped', 'failed'].includes(b.outcome) ? b.outcome : before.outcome,
        stopped_because: pick('stopped_because', clean.stopped_because, before.stopped_because || null),
        summary: clean.summary,
        timeline: pick('timeline', clean.timeline, before.timeline),
        outputs: pick('outputs', clean.outputs, before.outputs),
        proof,
        cost_usd: pick('cost_usd', clean.cost_usd, before.cost_usd),
        models: pick('models', clean.models, before.models),
        highlights: pick('highlights', clean.highlights, before.highlights),
    };
}

/**
 * What a newer version changed, as plain facts: a field's name, and the old and new value only where that is a word or
 * a count (outcome, tests, steps, outputs, time, cost, the review's verdict). Text is never copied into a revision:
 * "the summary was rewritten" says it changed without keeping the old words.
 */
function changesBetween(before, after) {
    const out = [];
    const ifDiff = (field, a, b, withValues = true) => { if (canon(a) !== canon(b)) out.push(withValues ? { field, from: a, to: b } : { field }); };
    ifDiff('title', before.task.title, after.task_title, false);
    ifDiff('task_link', before.task.url || null, after.task_url, false);
    ifDiff('summary', before.summary, after.summary, false);
    ifDiff('outcome', before.outcome, after.outcome);
    ifDiff('stopped_because', before.stopped_because || null, after.stopped_because, false);
    ifDiff('worked_seconds', before.worked_seconds, after.worked_seconds);
    if (at(before.started_at) !== at(after.started_at) || at(before.ended_at) !== at(after.ended_at)) out.push({ field: 'times' });
    if (canon(before.timeline) !== canon(after.timeline)) out.push({ field: 'steps', from: before.timeline.length, to: after.timeline.length });
    if (canon(before.outputs) !== canon(after.outputs)) out.push({ field: 'outputs', from: before.outputs.length, to: after.outputs.length });
    ifDiff('tests', testsOf(before.proof), testsOf(after.proof));
    const verdict = (p) => (p && p.review && p.review.verdict) || null;
    ifDiff('review', verdict(before.proof), verdict(after.proof));
    const notes = (p) => (p && p.review && p.review.notes) || null;
    ifDiff('review_notes', notes(before.proof), notes(after.proof), false);
    const shots = (p) => ((p && p.screenshots) || []);
    if (canon(shots(before.proof)) !== canon(shots(after.proof))) out.push({ field: 'screenshots', from: shots(before.proof).length, to: shots(after.proof).length });
    ifDiff('cost_usd', before.cost_usd, after.cost_usd);
    ifDiff('models', before.models, after.models, false);
    ifDiff('highlights', before.highlights, after.highlights, false);
    return out;
}

/** A topic or a report's text as words: lower case, accents folded, punctuation and markup gone. */
function normalizeTopic(value) {
    return String(value || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

module.exports = { changesBetween, nextVersion, isNewer, createSessionReports, cleanBody, scrub, scrubDeep, rowToReport, normalizeTopic, ID_RE, SOURCES, TASK_REF_RE };
