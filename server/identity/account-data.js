'use strict';

/**
 * Account export and deletion → Report (ADR-033; openvibe-sdk/account-data; plan 7.10, 12-09). The rows a person owns
 * here are their agent session reports (report_sessions.owner), their default audience for them
 * (report_session_defaults) and the share rows of their reports, their own AI meter records and day roll-ups
 * (report_ai_usage[_days]) and their private stats snapshot with its publish switches (report_me_stats). The
 * network's metrics and the Rundown pages are not a person's rows. The database stores bare usr_ ids.
 *
 * The AI meter's raw copies: before 12-22 every ai.call.recorded payload was also kept in report_events, which names
 * the person. A deletion removes those copies too, so the export, the 90-day expiry and the erase all answer for the
 * same collected calls. EXEMPT names every other table with a person-shaped column and why it is not a person's row;
 * test/account-data.test.js fails when a new one is neither covered nor exempted.
 */
const { createAccountData, TOPICS } = require('openvibe-sdk/account-data');

const SERVICE = 'report';
const TABLES = [
    { table: 'report_sessions', subject: 'owner', value: (usr) => usr, file: 'session_reports.json', erase: 'delete' },
    { table: 'report_session_defaults', subject: 'owner_subject', value: (usr) => usr, file: 'session_report_defaults.json', erase: 'delete' },
    { table: 'report_view_visibility', subject: 'subject', value: (usr) => usr, file: 'view_visibility.json', erase: 'delete' },
    { table: 'report_ai_usage', subject: 'subject', value: (usr) => usr, file: 'ai_usage.json', order: 'at', erase: 'delete' },
    { table: 'report_ai_usage_days', subject: 'subject', value: (usr) => usr, file: 'ai_usage_days.json', order: 'day', erase: 'delete' },
    { table: 'report_me_stats', subject: 'subject', value: (usr) => usr, file: 'my_stats.json', order: 'updated_at', erase: 'delete' },
];

const EXEMPT = Object.freeze({
    account_data_events: 'the export and deletion log itself: it keeps a redelivered deletion from running twice',
    config_snapshots: 'the operator who changed a setting (created_by), an audit of the service, not a person\'s data',
    report_index_revisions: 'owner is the Rundown topic namespace sent to Search, not a person',
    share_members: 'erased by extraErase below with the shares that name the person',
    share_access_requests: 'erased by extraErase below with the shares that name the person',
});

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
                await t.exec(`DELETE FROM report_events WHERE topic = 'ai.call.recorded' AND payload->>'subject' = $1`, [id]);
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
        note: 'Your agent session reports, how you share them, your Show my real numbers choice, your AI usage records and day totals, and your own stats with what you chose to publish. The network\'s metrics and the Rundown are not yours to export.',
        log,
    });
}

module.exports = { create, TABLES, EXEMPT, TOPICS, SERVICE };
