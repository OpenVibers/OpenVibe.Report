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
    const stream = b.stream && typeof b.stream === 'object' && b.stream.ags_id ? cleanStream(b.stream) : null;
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

// A time as the writers send it: ISO 8601 with a zone, or Live's zone-less UTC ("2026-12-21 10:05:00"). Anything else -
// a bare number, a word, 30 February - is not a time, and nothing is placed on it.
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/** A time as epoch milliseconds, or NaN when it is not a real time. */
function moment(value) {
    if (value instanceof Date) return value.getTime();
    const m = TIME_RE.exec(String(value == null ? '' : value).trim());
    if (!m) return NaN;
    const [, y, mo, d, h, mi, sec = '00', frac = '', zone = 'Z'] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +h > 23 || +mi > 59 || +sec > 59) return NaN;
    if (new Date(Date.UTC(+y, +mo - 1, +d)).getUTCDate() !== +d) return NaN;
    const z = zone.toUpperCase() === 'Z' ? 'Z' : zone.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec}${frac.slice(0, 4)}${z}`);
}

/** A moment as ISO text, or null when it is not a real time. */
function when(value) {
    const t = moment(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * The recording's verified playback timeline, in Live's shape (media-proxy/vod-time.js): each part is a half-open
 * range of stream time [stream_offset_sec, +duration_sec) that plays from start_sec in the recording. A stream that
 * resumed after a gap is several parts joined back to back; a trimmed one starts its first part after second 0. An
 * incomplete or self-contradicting timeline is not verified: null, and no step is placed on it.
 */
function cleanParts(parts) {
    if (!Array.isArray(parts) || !parts.length || parts.length > 500) return null;
    const num = (v) => (v != null && String(v).trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
    const out = [];
    for (const p of parts) {
        const off = num(p && p.stream_offset_sec), start = num(p && p.start_sec), dur = num(p && p.duration_sec);
        if (off == null || off < 0 || start == null || start < 0 || dur == null || !(dur > 0)) return null;
        out.push({ stream_offset_sec: off, start_sec: start, duration_sec: dur });
    }
    out.sort((a, b) => a.stream_offset_sec - b.stream_offset_sec);
    const overlaps = (list, key) => list.some((p, i) => i > 0 && list[i - 1][key] + list[i - 1].duration_sec > p[key]);
    if (overlaps(out, 'stream_offset_sec')) return null;
    if (overlaps([...out].sort((a, b) => a.start_sec - b.start_sec), 'start_sec')) return null;
    return out;
}

/**
 * The stream part as a writer sends it, as stored: its id, the recording it left, when it ran, the recording's state,
 * whether its writer finalized it, and - only for a ready recording - its verified playback timeline.
 *
 * The states, and what makes each:
 *   - pending: there is no recording yet (no vod id);
 *   - unverified: there is a recording, but no verified timeline for it - Live's stream-end message as it is today
 *     (a vod id, no `recording`, no `parts`), a timeline sent without finalizing, an incomplete one, or a finalized
 *     recording without one. It is linked for the owner; no step is placed in it;
 *   - ready: the writer finalized it - `recording: 'ready'` with a vod id - and sent its verified timeline (`parts`)
 *     with it. Only then is a step placed in it;
 *   - unavailable: the writer said it is gone.
 * `finalized` says the writer sent `recording: 'ready'` for this recording. The timeline belongs to the recording it
 * came with: it is stored only on a ready recording and never moves to another.
 */
function cleanStream(st) {
    const s = st && typeof st === 'object' ? st : {};
    const vod = s.vod_id != null && String(s.vod_id).trim() ? str(String(s.vod_id).trim(), 120) : null;
    return shapeStream(s, vod, s.recording === 'ready' && Boolean(vod));
}

function shapeStream(s, vod, finalized) {
    const parts = cleanParts(s.parts);
    let recording;
    if (s.recording === 'unavailable') recording = 'unavailable';
    else if (finalized && parts) recording = 'ready';
    else recording = vod ? 'unverified' : 'pending';
    return {
        ags_id: str(s.ags_id, 64),
        vod_id: vod,
        started_at: when(s.started_at),
        ended_at: when(s.ended_at),
        recording,
        finalized: recording !== 'unavailable' && finalized,
        parts: recording === 'ready' ? parts : null,
    };
}

/**
 * A stored stream part as the page and the merge read it. A part stored before the states existed (Report's older
 * `{ ags_id, vod_id }`) was never finalized: unverified when it has a recording, pending when it has none.
 */
function storedStream(st) {
    if (!st || typeof st !== 'object' || !st.ags_id) return null;
    const vod = st.vod_id != null && String(st.vod_id).trim() ? String(st.vod_id).trim() : null;
    return shapeStream(st, vod, Boolean(vod) && st.finalized === true);
}

/**
 * A stream part that arrives again for the same stream - Live retries, the stream-end message and the recording's
 * finalization overlap or come in either order, an older Live sends no times - merges with what is stored, and the
 * answer does not depend on the order:
 *   - a finalized recording is only replaced by another finalization (a replacement recording, with its own timeline
 *     or none, never the old one's) or by the writer saying it is unavailable; a message that does not finalize never
 *     takes it back;
 *   - otherwise a recording replaces no recording or an older unfinalized one;
 *   - a recording marked unavailable stays so until the writer finalizes one again;
 *   - the bounds are those of the message whose recording is kept (the timeline was measured on them); a missing time
 *     is filled from the other.
 * A different stream replaces the old one.
 */
function mergeStream(existing, incoming) {
    const next = cleanStream(incoming);
    const old = storedStream(existing);
    if (!old || old.ags_id !== next.ags_id) return next;
    let rec;
    if (next.recording === 'unavailable') rec = { ...next, vod_id: next.vod_id || old.vod_id };
    else if (next.finalized) rec = next;
    else if (old.finalized || old.recording === 'unavailable') rec = old;
    else if (next.vod_id) rec = next;
    else rec = old;
    const lead = rec === old ? old : next;
    const other = lead === old ? next : old;
    return {
        ags_id: next.ags_id,
        vod_id: rec.vod_id,
        started_at: lead.started_at || other.started_at,
        ended_at: lead.ended_at || other.ended_at,
        recording: rec.recording,
        finalized: rec.finalized,
        parts: rec.recording === 'ready' ? rec.parts : null,
    };
}

/**
 * Where a moment of the session plays in its recording, in whole seconds, or null. Only a verified playback timeline
 * places it: the moment must fall inside the stream's bounds and inside one part (half-open, so a moment on a join
 * belongs to the part that starts there); one in a gap, a trimmed piece, past the end, before the start, on a stream
 * without a timeline or on a time that is not a time gets nothing.
 */
function recordingSecond(at, stream) {
    const parts = cleanParts(stream && stream.parts);
    if (!parts) return null;
    const t = moment(at), start = moment(stream.started_at);
    if (!Number.isFinite(t) || !Number.isFinite(start) || t < start) return null;
    if (stream.ended_at != null) {
        const end = moment(stream.ended_at);
        if (!Number.isFinite(end) || t >= end) return null;
    }
    const s = (t - start) / 1000;
    const part = parts.find((p) => s >= p.stream_offset_sec && s < p.stream_offset_sec + p.duration_sec);
    if (!part) return null;
    let sec = Math.floor(part.start_sec + s - part.stream_offset_sec);
    if (sec < part.start_sec) sec = Math.ceil(part.start_sec);
    return sec < part.start_sec + part.duration_sec ? sec : null;
}

/**
 * A report as someone other than its owner may read it, on the page, in the JSON and in Search alike. The stream Live
 * attached and its recording are the owner's: the stream may have been private while the report is shared, so the
 * stream part is left out (absent, not null, so nothing tells whether there was one) and so is a recording or clip
 * the writer gave no address for (an older stream-only report's placeholder).
 */
function forViewer(rep, isOwner = false) {
    if (!rep || isOwner) return rep;
    const { stream: _stream, ...rest } = rep;
    return {
        ...rest,
        outputs: (Array.isArray(rep.outputs) ? rep.outputs : []).filter((o) => !(o && (o.kind === 'vod' || o.kind === 'clip') && !o.url)),
    };
}

// What a stream-only report says until the tool that ran the session writes its own; how a late tool report is
// recognised so it takes that report's place instead of being dropped.
const STREAM_ONLY_SUMMARY = 'The agent streamed this session; there is no tool to finish it, so this is the stream itself.';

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
     */
    async function write(body) {
        if (!db) throw new Error('no database');
        const clean = cleanBody(body);
        const audience = await startingAudience(clean.owner, body && body.visibility);
        clean.visibility = shares.visibilityFor(audience);
        const id = 'rps_' + contracts.ids.ulid();
        try {
            await db.prepare(`INSERT INTO report_sessions
                (id, owner, source, task_ref, task_title, task_url, started_at, ended_at, worked_seconds, outcome,
                 stopped_because, summary, timeline, outputs, proof, cost_usd, models, highlights, stream, visibility,
                 owner_unread, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?, true, now(), now())`)
                .run(id, clean.owner, clean.source, clean.task_ref, clean.task_title, clean.task_url,
                    clean.started_at, clean.ended_at, clean.worked_seconds, clean.outcome, clean.stopped_because,
                    clean.summary, JSON.stringify(clean.timeline), JSON.stringify(clean.outputs), JSON.stringify(clean.proof),
                    clean.cost_usd, JSON.stringify(clean.models), JSON.stringify(clean.highlights),
                    clean.stream ? JSON.stringify(clean.stream) : null, clean.visibility);
            // The sharing row is the access authority from now on; the column above is what an older release reads.
            // A failure here never loses the report: it is written, and the backfill registers it on the next pass.
            await shares.register(id, clean.owner, clean.visibility);
            if (clean.visibility === 'public' && typeof onPublic === 'function') {
                const announce = () => { try { onPublic(id); } catch { /* a ping failure never fails the write */ } };
                if (typeof db.afterCommit === 'function') db.afterCommit(announce);
                else announce();
            }
            return { id, url: urlFor(id), created: true };
        } catch (err) {
            const again = await db.prepare('SELECT * FROM report_sessions WHERE source = ? AND task_ref = ?')
                .get(clean.source, clean.task_ref);
            if (!again) throw err;
            // The report is its owner's: another person's write for the same task never reads or changes it.
            if (again.owner !== clean.owner) throw new Error('the task ref belongs to another report');
            await reconcile(rowToReport(again), clean, body);
            return { id: again.id, url: urlFor(again.id), created: false };
        }
    }

    /**
     * A second write for a report that is already there, in either order. The stream and the tool report the same
     * session separately, and either may come first or be retried:
     *   - a stream-only write that finds the tool's report adds its stream to it (the race between Live's attach and
     *     its stream-only write);
     *   - the tool's report that finds a stream-only one takes its place: its summary, steps and proof replace the
     *     placeholder, the stream (with its times and recording) stays, and a time the tool did not send keeps the
     *     stream's;
     *   - anything else is a retry and changes nothing.
     *
     * The tool's content is shared no wider than the tool's own write would have been: the report's audience becomes
     * the narrower of what it has now and what this write starts with (startingAudience), before the content is
     * there. A later write never widens it. The stream part is merged on its own (mergeStreamInto), so a stream
     * message that lands at the same moment is never overwritten by what this write read before it.
     */
    async function reconcile(existing, clean, raw) {
        if (clean.stream_only) {
            if (clean.stream) await mergeStreamInto(existing.id, raw && raw.stream);
            return;
        }
        if (!isStreamOnly(existing)) return;
        const allowed = await startingAudience(clean.owner, raw && raw.visibility);
        const narrowed = await shares.narrow(existing, allowed);
        if (narrowed.changed) {
            await db.prepare('UPDATE report_sessions SET visibility = ?, updated_at = now() WHERE id = ?')
                .run(shares.visibilityFor(narrowed.audience), existing.id);
        }
        await db.prepare(`UPDATE report_sessions SET task_title = ?, task_url = COALESCE(?, task_url),
                started_at = COALESCE(?, started_at), ended_at = COALESCE(?, ended_at),
                worked_seconds = GREATEST(?, worked_seconds), outcome = ?, stopped_because = ?, summary = ?,
                timeline = ?::jsonb, outputs = ?::jsonb, proof = ?::jsonb, cost_usd = ?, models = ?::jsonb,
                highlights = ?::jsonb, updated_at = now()
            WHERE id = ? AND summary = ?`)
            .run(clean.task_title, clean.task_url, clean.started_at, clean.ended_at, clean.worked_seconds, clean.outcome,
                clean.stopped_because, clean.summary, JSON.stringify(clean.timeline), JSON.stringify(clean.outputs),
                JSON.stringify(clean.proof), clean.cost_usd, JSON.stringify(clean.models), JSON.stringify(clean.highlights),
                existing.id, STREAM_ONLY_SUMMARY);
        if (clean.stream) await mergeStreamInto(existing.id, raw && raw.stream);
    }

    function isStreamOnly(rep) {
        return Boolean(rep && rep.summary === STREAM_ONLY_SUMMARY && !(Array.isArray(rep.timeline) && rep.timeline.length));
    }

    /**
     * Merge a stream message into the stored stream part, atomically: the write only lands on the stream it was merged
     * with (compare and set), and a message that lost the race merges again with what the winner stored. Two
     * overlapping messages - the stream's end and its recording's finalization - both count, in either order.
     */
    async function mergeStreamInto(id, incoming) {
        for (let attempt = 0; attempt < 8; attempt += 1) {
            const row = await db.prepare('SELECT stream FROM report_sessions WHERE id = ?').get(id);
            if (!row) return null;
            const current = rowToReport({ stream: row.stream }).stream;
            const next = mergeStream(current, incoming);
            const out = await db.prepare(`UPDATE report_sessions SET stream = ?::jsonb, updated_at = now()
                WHERE id = ? AND stream IS NOT DISTINCT FROM ?::jsonb RETURNING id`)
                .run(JSON.stringify(next), id, current == null ? null : JSON.stringify(current));
            if (out && out.rows && out.rows.length) return next;
        }
        throw new Error('the stream part kept changing; try again');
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
    async function writeStream({ source, task_ref: taskRef, ags_id: agsId, vod_id: vodId = null, owner = null, task = null, started_at: startedAt = null, ended_at: endedAt = null, worked_seconds: workedSeconds = 0, visibility = 'private', recording = null, parts = null } = {}) {
        if (!db) throw new Error('no database');
        if (!agsId) throw new Error('the agent stream id is missing');
        // The stream is its owner's: it is only ever added to that person's report.
        if (!owner) throw new Error('the owner is missing');
        const raw = { ags_id: agsId, vod_id: vodId, started_at: startedAt, ended_at: endedAt, recording, parts };
        // The same source and ref the stream-only report is written under, so a retry (or an older Live that sends no
        // task ref) finds that report again instead of dropping what it brings.
        const src = source || 'desk';
        const ref = taskRef || agsId;
        const attached = await attachStream({ source: src, task_ref: ref, owner, stream: raw });
        if (attached) return { ...attached, created: false, stream_only: false };
        const title = (task && task.title) || 'An agent session';
        return write({
            owner,
            source: src,
            task: { title, ref },
            started_at: startedAt,
            ended_at: endedAt,
            worked_seconds: workedSeconds,
            outcome: 'done',
            summary: STREAM_ONLY_SUMMARY,
            timeline: [],
            // The recording is the stream part itself, which only the owner is shown; no placeholder output for it.
            outputs: [],
            proof: { tests: null, screenshots: [], review: null },
            cost_usd: null,
            models: [],
            highlights: [],
            stream: raw,
            visibility,
            stream_only: true,
        });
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
     * used, and only on the same owner's report. The tool's report keeps its id; the stream is added to it, merged
     * with what an earlier delivery of the same stream already stored.
     */
    async function attachStream({ source, task_ref: taskRef, owner, stream }) {
        if (!db || !stream || !stream.ags_id || !owner || !source || !taskRef) return null;
        const row = await db.prepare('SELECT id FROM report_sessions WHERE source = ? AND task_ref = ? AND owner = ?')
            .get(String(source), String(taskRef), String(owner));
        if (!row) return null;
        await mergeStreamInto(row.id, stream);
        return { id: row.id, url: urlFor(row.id) };
    }

    return {
        write, writeStream, get, getByTask, markRead, unreadFor, getWithAudience, listPublic, listPublicNewest, listPublicToday, listForOwner, attachStream, urlFor,
        defaultAudience, setDefaultAudience, startingAudience, listPublicMatchingTopic,
    };
}

/** A topic or a report's text as words: lower case, accents folded, punctuation and markup gone. */
function normalizeTopic(value) {
    return String(value || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

module.exports = {
    createSessionReports, cleanBody, scrub, scrubDeep, rowToReport, normalizeTopic, ID_RE, SOURCES, TASK_REF_RE,
    cleanStream, storedStream, mergeStream, cleanParts, recordingSecond, forViewer, moment, STREAM_ONLY_SUMMARY,
};
