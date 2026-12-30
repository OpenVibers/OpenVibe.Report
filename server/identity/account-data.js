'use strict';

/**
 * Account export and deletion → Report (ADR-033; openvibe-sdk/account-data; plan 7.10, 12-09). The rows a person owns
 * here are their agent session reports (report_sessions.owner), their default audience for them
 * (report_session_defaults) and the share rows of their reports, their own AI meter records and day roll-ups
 * (report_ai_usage[_days]), their private stats snapshot with its publish switches (report_me_stats), their saved
 * Report views (report_views, their share rows erased with the rest) and, for a creator, their ended streams
 * (report_streams, read and erased by ./creator-streams). The network's metrics and the Rundown pages are not a
 * person's rows. The database stores bare usr_ ids.
 *
 * The AI meter's raw copies: before 12-22 every ai.call.recorded payload was also kept in report_events, which names
 * the person. A deletion removes those copies too, so the export, the 90-day expiry and the erase all answer for the
 * same collected calls. EXEMPT names every other table with a person-shaped column and why it is not a person's row;
 * test/account-data.test.js fails when a new one is neither covered nor exempted.
 *
 * One cutoff: the raw AI records are exported only from the retention's first day (ai-usage rawFloor, the day the
 * prune keeps), so a record past the retention is never exported even when the prune has not run yet.
 *
 * A confirmed erasure stays erased (server/identity/erased.js): the deletion records the account and its aliases in
 * report_erased_subjects (hashed), and every table below refuses a later row naming them, so an AI call delivered
 * late, the roll-up, an in-flight snapshot or a late session report cannot bring the person back. Each table is
 * erased in both forms a subject may be stored in (usr_… and user:usr_…), the share rows too. The deletion's
 * transaction holds the erase lock from its first statement, so a write racing it either lands first and is erased,
 * or waits and is refused. The same trigger fences a report's share row and members and the raw AI call copy an older
 * release still writes, so neither the share half of a report write that finishes late nor an N-1 ingest brings the
 * person back; a session report's row and its share row commit in one transaction (server/session-reports.js). A
 * creator's ended streams carry it too (migrations/0024), so a late or corrected live.stream.ended naming an erased
 * creator leaves no row. The other copies of a creator's stream facts (the raw live.stream.* copies and the public
 * dataset rows keyed by their id, ../analytics/raw-events) are erased with the account, and the creator's streams are
 * fenced by id, so a later copy about one of them that does not name the creator writes nothing either.
 */
const { createAccountData, TOPICS } = require('openvibe-sdk/account-data');
const aiUsage = require('../analytics/ai-usage');
const { eraseChannelDays } = require('../analytics/channel-days');
const { ERASE_LOCK, subjectForms, markErased } = require('./erased');
const creatorStreams = require('./creator-streams');
const { eraseCreator } = require('../analytics/raw-events');

const SERVICE = 'report';
const ROW_LIMIT = 5000;
/** The raw AI records' export file: written by extraExport below, with the retention's cutoff. */
const AI_USAGE_FILE = 'ai_usage.json';
// Every table here carries the report_refuse_erased trigger (migrations/0023); the account-data test checks it.
// `says` is how a person reads the file: the export note and the home page's "Your data" line are built from it, so
// neither can name something the copy does not carry. report_ai_usage has no file of its own: extraExport writes
// ai_usage.json from it with the retention's cutoff.
const TABLES = [
    { table: 'report_sessions', subject: 'owner', value: subjectForms, file: 'session_reports.json', erase: 'delete', says: 'your agent session reports' },
    { table: 'report_session_revisions', subject: 'owner', value: subjectForms, file: 'session_report_revisions.json', erase: 'delete', says: 'the dated list of what changed in each report' },
    { table: 'report_session_defaults', subject: 'owner_subject', value: subjectForms, file: 'session_report_defaults.json', erase: 'delete', says: 'the audience your new reports start with' },
    { table: 'report_view_visibility', subject: 'subject', value: subjectForms, file: 'view_visibility.json', erase: 'delete', says: 'your Show my real numbers choice' },
    { table: 'report_ai_usage', subject: 'subject', value: subjectForms, file: null, erase: 'delete', says: 'your AI usage records' },
    { table: 'report_ai_usage_days', subject: 'subject', value: subjectForms, file: 'ai_usage_days.json', order: 'day', erase: 'delete', says: 'your AI usage day totals' },
    { table: 'report_me_stats', subject: 'subject', value: subjectForms, file: 'my_stats.json', order: 'updated_at', erase: 'delete', says: 'your own stats with what you chose to publish' },
    { table: 'report_views', subject: 'owner', value: subjectForms, file: 'report_views.json', erase: 'delete', says: 'your saved Report views' },
];
// Files the table map cannot read, in the order they follow TABLES in the copy and in the sentence that names them.
const EXTRA = [
    { file: creatorStreams.FILE, says: 'the numbers of your ended streams' },
];
// Who each report is shared with lives in the sharing system's rows (shares, share_members), which name other people:
// those rows are erased with the account (extraErase below) but are not exported, so the copy must not claim them.
const NOT_EXPORTED = 'Who each report is shared with is not in the copy';

/** "a, b and c": what Report adds to a person's copy, in the order of TABLES, then EXTRA. */
function exportedList() {
    const says = [...TABLES, ...EXTRA].map((t) => t.says);
    return says.length > 1 ? `${says.slice(0, -1).join(', ')} and ${says[says.length - 1]}` : says.join('');
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const NOTE = `${cap(exportedList())}. ${NOT_EXPORTED}; it is erased with the account. The network's metrics and the Rundown are not yours to export.`;

const EXEMPT = Object.freeze({
    account_data_events: 'the export and deletion log itself: it keeps a redelivered deletion from running twice',
    config_snapshots: 'the operator who changed a setting (created_by), an audit of the service, not a person\'s data',
    report_index_revisions: 'owner is the Rundown topic namespace sent to Search, not a person',
    share_members: 'erased by extraErase below with the shares that name the person',
    share_access_requests: 'erased by extraErase below with the shares that name the person',
});

/** The db handle the deletion runs on: its transaction takes the erase lock before anything else. */
function lockingDb(db) {
    const wrapped = Object.create(db);
    wrapped.tx = (fn, opts) => db.tx(async (t) => {
        await t.exec('SELECT pg_advisory_xact_lock($1::bigint)', [ERASE_LOCK]);
        return fn(t);
    }, opts);
    return wrapped;
}

/** The person's raw AI records inside the retention, newest first, cut at the export's row limit. */
async function exportAiUsage(db, subject, { now, retentionDays, rowLimit = ROW_LIMIT }) {
    const limit = Math.max(1, Number(rowLimit) || ROW_LIMIT);
    const floor = aiUsage.rawFloor(now(), retentionDays);
    const rows = await db.many(`SELECT * FROM report_ai_usage WHERE subject = ANY($1::text[]) AND day >= $2::date ORDER BY at DESC LIMIT ${limit + 1}`,
        [subjectForms(subject), floor]);
    if (!rows.length) return [];
    const cut = rows.length > limit;
    // What each call said, without the roll-up's own state (aiUsage.exportRecord), the same as the ledger's export.
    const files = [{ name: AI_USAGE_FILE, content: rows.slice(0, limit).map(aiUsage.exportRecord), truncated: cut }];
    if (cut) files.push({ name: 'ai_usage_truncated.json', content: { file: AI_USAGE_FILE, rows: limit, note: `Only the newest ${limit} AI call records are in ${AI_USAGE_FILE}; the day totals in ai_usage_days.json cover every call.` } });
    return files;
}

/**
 * Inside the deletion's transaction, after the table map: the tombstones, a creator's channel day counts, the raw AI
 * call copies, the share rows, the other copies of the creator's stream facts and, last, the creator's streams.
 * A share row names its owner and members by canonical subject: the person's own reports' shares go, and so does every
 * place they are named on someone else's. Children first: members, transfers and requests.
 */
async function eraseExtra(t, subjects, counts) {
    // The tombstones first: every later write naming the account or an alias is refused from here on.
    await markErased(t, subjects);
    // The creator's per-channel day counts are stored under their usernames, not their id: they go here, while the
    // stream rows and raw copies that say which names and days were theirs are still here (eraseCreator and
    // eraseStreams, below, remove those).
    const days = await eraseChannelDays(t, subjects);
    if (counts && typeof counts.add === 'function') {
        counts.add(counts.erased, 'channel_days', days.erased);
        counts.add(counts.retained, 'channel_days_shared', days.retained);
    }
    for (const subject of subjects) {
        // A share names its person as { type, id }; the id is whatever the writing service sent, so both forms.
        const forms = subjectForms(subject);
        const copies = await t.exec(`DELETE FROM report_events WHERE topic = 'ai.call.recorded' AND payload->>'subject' = ANY($1::text[])`, [forms]);
        if (counts && typeof counts.add === 'function') counts.add(counts.erased, 'report_events', Number(copies) || 0);
        await t.exec(`DELETE FROM share_members WHERE service='${SERVICE}' AND subject->>'id' = ANY($1::text[])`, [forms]);
        await t.exec(`DELETE FROM share_transfers WHERE service='${SERVICE}' AND (from_subject->>'id' = ANY($1::text[]) OR to_subject->>'id' = ANY($1::text[]))`, [forms]);
        await t.exec(`DELETE FROM share_access_requests WHERE service='${SERVICE}' AND subject->>'id' = ANY($1::text[])`, [forms]);
        const owned = await t.many(`SELECT kind, resource_id FROM shares WHERE service='${SERVICE}' AND owner_subject->>'id' = ANY($1::text[])`, [forms]);
        for (const row of owned) {
            for (const table of ['share_members', 'share_transfers', 'share_access_requests']) {
                await t.exec(`DELETE FROM ${table} WHERE service='${SERVICE}' AND kind=$1 AND resource_id=$2`, [row.kind, row.resource_id]);
            }
            await t.exec(`DELETE FROM shares WHERE service='${SERVICE}' AND kind=$1 AND resource_id=$2`, [row.kind, row.resource_id]);
        }
    }
    const counted = counts && typeof counts.add === 'function' ? counts : { erased: null, add: () => {} };
    // The other copies of the creator's stream facts: the raw live.stream.* copies and the public rows keyed by the
    // id's hash, found through the streams below, which are still there (server/analytics/raw-events.js). It also
    // fences those streams by id against a late copy that does not name the creator.
    const { counts: streamCopies, streamIds } = await eraseCreator(t, subjects);
    for (const [k, n] of Object.entries(streamCopies)) counted.add(counted.erased, k, n);
    // Last, so any step above that reads the creator's streams still finds them. These are the rows the export carries:
    // the rows naming the creator and every row of a stream found above (one an anonymous correction left unnamed).
    // An earlier-release deletion (eraseEarlier) sends no confirmation, so it has no counts to add to.
    await creatorStreams.eraseStreams(t, subjects, counted, streamIds);
}

/**
 * Deletions an earlier release applied. Before this release a deletion erased the session reports only: the person's
 * AI meter records and day totals, the raw AI call copies, the stats snapshot and a creator's ended
 * streams stayed, and no tombstone was written.
 * That deletion is in account_data_events, so a redelivery answers "unchanged" and would never erase them. Every
 * deletion there without a tombstone is erased here the way a deletion is now (the table map in both forms, then
 * eraseExtra), each in its own transaction under the erase lock; the same catches a deletion an older release running
 * beside this one applies after the deployment. Network already has that deletion's confirmation, so none is sent.
 * The ledger keeps only the account, not the aliases an earlier release was given; those cannot be recovered here.
 * Returns how many deletions were erased; a failed query throws, never reads as "none left".
 */
async function eraseEarlier(db, { limit = 200 } = {}) {
    const pending = await db.many(`SELECT DISTINCT a.subject FROM account_data_events a WHERE a.kind = 'deletion'
        AND NOT EXISTS (SELECT 1 FROM report_erased_subjects s
            WHERE s.subject_sha256 = encode(sha256(convert_to(regexp_replace(btrim(a.subject), '^user:', ''), 'UTF8')), 'hex'))
        ORDER BY a.subject LIMIT ${Math.max(1, Number(limit) || 200)}`);
    const locked = lockingDb(db);
    let n = 0;
    for (const { subject } of pending) {
        await locked.tx(async (t) => {
            for (const e of TABLES) await t.exec(`DELETE FROM "${e.table}" WHERE "${e.subject}" = ANY($1::text[])`, [e.value(subject)]);
            await eraseExtra(t, [subject], null);
        });
        n += 1;
    }
    return n;
}

function create({ db, log = console, now = () => Date.now(), retentionDays = aiUsage.RAW_RETENTION_DAYS, rowLimit = ROW_LIMIT } = {}) {
    return createAccountData({
        db: lockingDb(db),
        service: SERVICE,
        tables: TABLES,
        rowLimit,
        // The raw AI records (from the retention's cutoff), then the creator's streams: the order the note names them.
        extraExport: async (q, subject, opts) => [
            ...await exportAiUsage(q, subject, { now, retentionDays, rowLimit: opts && opts.rowLimit }),
            ...await creatorStreams.exportStreams(q, subject, opts),
        ],
        extraErase: eraseExtra,
        note: NOTE,
        log,
    });
}

module.exports = { create, eraseEarlier, TABLES, EXTRA, EXEMPT, TOPICS, SERVICE, NOTE, NOT_EXPORTED, exportedList, lockingDb, AI_USAGE_FILE };
