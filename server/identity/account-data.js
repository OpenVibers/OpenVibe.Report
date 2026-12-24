'use strict';

/**
 * Account export and deletion → Report (ADR-033; openvibe-sdk/account-data; plan 7.10, 12-09). The rows a person owns
 * here are their agent session reports (report_sessions.owner), their default audience for them
 * (report_session_defaults), the share rows of their reports and, for a creator, their ended streams (report_streams,
 * read and erased by ./creator-streams). The other copies of a creator's stream facts (the raw live.stream.* copies and
 * the public dataset rows keyed by their id, ../analytics/raw-events) are erased with the account. The network's
 * metrics, the AI ledger's roll-ups and the Rundown pages are not a person's rows. The database stores bare usr_ ids.
 */
const { createAccountData, TOPICS } = require('openvibe-sdk/account-data');
const creatorStreams = require('./creator-streams');
const { eraseCreator } = require('../analytics/raw-events');

const SERVICE = 'report';
// `says` is how a person reads the file: the export note and the home page's "Your data" line are built from it, so
// neither can name something the copy does not carry.
const TABLES = [
    { table: 'report_sessions', subject: 'owner', value: (usr) => usr, file: 'session_reports.json', erase: 'delete', says: 'your agent session reports' },
    { table: 'report_session_defaults', subject: 'owner_subject', value: (usr) => usr, file: 'session_report_defaults.json', erase: 'delete', says: 'the audience your new reports start with' },
    { table: 'report_view_visibility', subject: 'subject', value: (usr) => usr, file: 'view_visibility.json', erase: 'delete', says: 'your Show my real numbers choice' },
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

function create({ db, log = console, rowLimit } = {}) {
    return createAccountData({
        db,
        service: SERVICE,
        tables: TABLES,
        ...(rowLimit ? { rowLimit } : {}),
        extraExport: (q, subject, opts) => creatorStreams.exportStreams(q, subject, opts),
        // A share row names its owner and members by canonical subject: the person's own reports' shares go, and so
        // does every place they are named on someone else's. Children first: members, transfers and requests.
        extraErase: async (t, subjects, counts) => {
            for (const subject of subjects) {
                const id = String(subject).replace(/^user:/, '');
                await t.exec(`DELETE FROM share_members WHERE service='${SERVICE}' AND subject->>'id' = $1`, [id]);
                await t.exec(`DELETE FROM share_transfers WHERE service='${SERVICE}' AND (from_subject->>'id' = $1 OR to_subject->>'id' = $1)`, [id]);
                await t.exec(`DELETE FROM share_access_requests WHERE service='${SERVICE}' AND subject->>'id' = $1`, [id]);
                const owned = await t.many(`SELECT kind, resource_id FROM shares WHERE service='${SERVICE}' AND owner_subject->>'id' = $1`, [id]);
                for (const row of owned) {
                    for (const table of ['share_members', 'share_transfers', 'share_access_requests']) {
                        await t.exec(`DELETE FROM ${table} WHERE service='${SERVICE}' AND kind=$1 AND resource_id=$2`, [row.kind, row.resource_id]);
                    }
                    await t.exec(`DELETE FROM shares WHERE service='${SERVICE}' AND kind=$1 AND resource_id=$2`, [row.kind, row.resource_id]);
                }
            }
            // The other copies of the creator's stream facts: the raw live.stream.* copies and the public rows keyed by the
            // id's hash, found through the streams below, which are still there (server/analytics/raw-events.js). It also
            // fences the account and those streams against a late event, under the lock ingest shares.
            const copies = await eraseCreator(t, subjects);
            for (const [k, n] of Object.entries(copies)) counts.add(counts.erased, k, n);
            // Last, so any step above that reads the creator's streams still finds them. These are the rows the export carries.
            await creatorStreams.eraseStreams(t, subjects, counts);
        },
        note: NOTE,
        log,
    });
}

module.exports = { create, TABLES, EXTRA, TOPICS, SERVICE, NOTE, NOT_EXPORTED, exportedList };
