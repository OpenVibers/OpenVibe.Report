'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');

const HOUR = 3_600_000;
const FROM = Date.parse('2026-12-17T12:09:00Z');
const TO = Date.parse('2026-12-21T22:37:00Z');
const MUTEX = 'nginx-incident:lock';
const checkpoint = (hour) => 'nginx-backfill:' + new Date(hour).toISOString();
const hourOf = (time) => Math.floor(time / HOUR) * HOUR;

function recordId(line) {
    return createHash('sha256').update(line.endsWith('\r') ? line.slice(0, -1) : line).digest('base64url');
}

function createIncidentLedger(store, trafficEntry) {
    function incidentHour(line) {
        const time = trafficEntry(line)?.t;
        return time >= FROM && time < TO ? hourOf(time) : null;
    }

    async function hourLedger(hour) {
        // Keep the incident's receipts with the existing cursors. The migration hold also
        // prevents adding a new table before the backfill can run.
        const key = checkpoint(hour);
        const row = await store.db.prepare('SELECT inode FROM report_traffic_cursor WHERE source = ?').get(key);
        const data = row ? JSON.parse(row.inode) : {};
        const live = new Map(data.live || []);
        const counted = new Map(data.counted || []);
        let changed = false;

        return {
            get counted() { return [...counted.values()].reduce((sum, count) => sum + count, 0); },
            count(id, occurrences = null) {
                // A log can contain byte-identical requests. Take the greater observed
                // multiplicity from the two readers, instead of counting the readers' sum.
                const next = occurrences ?? (live.get(id) || 0) + 1;
                if (occurrences === null) { live.set(id, next); changed = true; }
                if ((counted.get(id) || 0) >= next) return false;
                counted.set(id, next);
                changed = true;
                return true;
            },
            async save() {
                if (!changed) return;
                const data = JSON.stringify({ live: [...live], counted: [...counted] });
                await store.db.prepare(`INSERT INTO report_traffic_cursor (source, inode, position, lines)
                    VALUES (?, ?, 0, ?) ON CONFLICT (source) DO UPDATE SET inode = EXCLUDED.inode, lines = EXCLUDED.lines`).run(key, data, this.counted);
            },
        };
    }

    async function lock(file) {
        // Callers hold this row lock until their totals and cursor or receipts commit.
        await store.db.prepare(`INSERT INTO report_traffic_cursor (source, inode, position, lines)
            VALUES (?, 'pending', 0, 0) ON CONFLICT (source) DO NOTHING`).run(MUTEX);
        const mutex = await store.db.prepare('SELECT inode FROM report_traffic_cursor WHERE source = ? FOR UPDATE').get(MUTEX);
        if (mutex.inode !== 'pending') return;
        const cursor = await store.db.prepare("SELECT inode, position FROM report_traffic_cursor WHERE source = 'nginx'").get();
        if (Number(cursor?.position) > 0) {
            // The pre-backfill collector stored only its current inode and committed byte offset.
            for (const name of [file, file + '.1']) {
                let handle;
                try { handle = await fs.promises.open(name, 'r'); }
                catch (error) { if (error.code === 'ENOENT') continue; throw error; }
                try {
                    const stat = await handle.stat();
                    if (String(stat.ino) !== String(cursor.inode) || stat.size < Number(cursor.position)) continue;
                    const input = handle.createReadStream({ end: Number(cursor.position) - 1, autoClose: false });
                    const ledgers = new Map();
                    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
                        const hour = incidentHour(line);
                        if (hour === null) continue;
                        if (!ledgers.has(hour)) ledgers.set(hour, await hourLedger(hour));
                        ledgers.get(hour).count(recordId(line));
                    }
                    for (const ledger of ledgers.values()) await ledger.save();
                    break;
                } finally {
                    await handle.close();
                }
            }
        }
        await store.db.prepare("UPDATE report_traffic_cursor SET inode = 'ready' WHERE source = ?").run(MUTEX);
    }

    async function filterLive(lines) {
        const ledgers = new Map();
        const selected = [];
        for (const line of lines) {
            const hour = incidentHour(line);
            if (hour === null) { selected.push(line); continue; }
            if (!ledgers.has(hour)) ledgers.set(hour, await hourLedger(hour));
            if (ledgers.get(hour).count(recordId(line))) selected.push(line);
        }
        for (const ledger of ledgers.values()) await ledger.save();
        return selected;
    }

    return { lock, hourLedger, filterLive };
}

module.exports = { createIncidentLedger, recordId, hourOf, HOUR, FROM, TO };
