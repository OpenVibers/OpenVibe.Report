'use strict';

/**
 * Account export and deletion → Report (ADR-033; openvibe-sdk/account-data; plan 7.10, 12-09). The rows a person owns
 * here are their agent session reports (report_sessions.owner), their default audience for them
 * (report_session_defaults) and the share rows of their reports. The network's metrics, the AI ledger's roll-ups and
 * the Rundown pages are not a person's rows. The database stores bare usr_ ids.
 */
const { createAccountData, TOPICS } = require('openvibe-sdk/account-data');

const SERVICE = 'report';
const TABLES = [
    { table: 'report_sessions', subject: 'owner', value: (usr) => usr, file: 'session_reports.json', erase: 'delete' },
    { table: 'report_session_revisions', subject: 'owner', value: (usr) => usr, file: 'session_report_revisions.json', erase: 'delete' },
    { table: 'report_session_defaults', subject: 'owner_subject', value: (usr) => usr, file: 'session_report_defaults.json', erase: 'delete' },
    { table: 'report_view_visibility', subject: 'subject', value: (usr) => usr, file: 'view_visibility.json', erase: 'delete' },
];

function create({ db, log = console } = {}) {
    return createAccountData({
        db,
        service: SERVICE,
        tables: TABLES,
        // A share row names its owner and members by canonical subject: the person's own reports' shares go, and so
        // does every place they are named on someone else's. Children first: members, transfers and requests.
        extraErase: async (t, subjects) => {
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
        },
        note: 'Your agent session reports, how you share them and your Show my real numbers choice. The network\'s metrics and the Rundown are not yours to export.',
        log,
    });
}

module.exports = { create, TABLES, TOPICS, SERVICE };
