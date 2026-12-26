'use strict';

/**
 * Every migration has a number of its own. The SDK migrator refuses a folder with two files of one number ("two
 * migrations numbered NNNN") and Report then cannot boot (server/db.js runs it before serving), so a branch that adds
 * NNNN after main took it fails here rather than at deploy.
 */
const assert = require('assert');
const fs = require('fs');
const { MIGRATIONS } = require('../server/db');
const { testDb } = require('./helpers/db');

(async () => {
    const seen = new Map();
    for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
        const n = f.split('_')[0];
        assert.ok(!seen.has(n), `${f} and ${seen.get(n)} are both numbered ${n}`);
        seen.set(n, f);
    }
    console.log('ok - no two migrations share a number');

    // The real migrator over the real folder: it throws on a shared number, the AI meter's evidence columns
    // (plan 107) land after main's session report unread mark, and the traffic landings table (plan 108) after both.
    const t = await testDb();
    try {
        const cols = await t.db.prepare(`SELECT column_name FROM information_schema.columns
            WHERE table_name = 'report_ai_usage_days' AND column_name IN ('unpriced_calls', 'untokened_calls')
            ORDER BY column_name`).all();
        assert.deepStrictEqual(cols.map((r) => r.column_name), ['unpriced_calls', 'untokened_calls']);
        const unread = await t.db.prepare(`SELECT COUNT(*)::int AS n FROM information_schema.columns
            WHERE table_name = 'report_sessions' AND column_name = 'owner_unread'`).get();
        assert.strictEqual(unread.n, 1, 'main\'s 0021 ran too');
        // Plan 108's landing counts come after main's 0023-0027 (0028), so the table exists beside theirs.
        const landings = await t.db.prepare(`SELECT COUNT(*)::int AS n FROM information_schema.tables
            WHERE table_name = 'report_traffic_landings'`).get();
        assert.strictEqual(landings.n, 1, 'the traffic landings migration ran');
        const mains = await t.db.prepare(`SELECT table_name FROM information_schema.tables
            WHERE table_name IN ('report_erased_subjects', 'report_session_revisions', 'report_views') ORDER BY table_name`).all();
        assert.deepStrictEqual(mains.map((r) => r.table_name), ['report_erased_subjects', 'report_session_revisions', 'report_views'],
            'main\'s 0023, 0025 and 0027 ran too');
    } finally { await t.close(); }
    console.log('ok - the SDK migrator runs the folder');
})().catch((e) => { console.error(e); process.exit(1); });
