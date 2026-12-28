'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');

const HOUR = 3_600_000;
const RETAINED_ROTATIONS = 14;
const FROM = Date.parse('2026-12-17T12:09:00Z');
const TO = Date.parse('2026-12-21T22:37:00Z');
const MUTEX = 'nginx-incident:lock';
const checkpoint = (hour) => 'nginx-backfill:' + new Date(hour).toISOString();
const hourOf = (time) => Math.floor(time / HOUR) * HOUR;

/** logrotate's names with delaycompress: the active file, `.1`, then `.2.gz` … `.14.gz`. */
function rotationName(file, rotation) {
    return rotation === 0 ? file : rotation === 1 ? file + '.1' : file + '.' + rotation + '.gz';
}

/** The newline-terminated lines of an open rotation up to `end`, the lines the pre-backfill collector counted. */
async function* committedLines(handle, { gzip, end, signal }) {
    signal?.throwIfAborted();
    const input = handle.createReadStream({ start: 0, end, autoClose: false, signal });
    const unzip = gzip ? createGunzip() : null;
    const unpack = unzip ? pipeline(input, unzip) : null;
    unpack?.catch(() => {}); // The iterator below also observes errors from the gzip stream.
    const stream = unzip || input;
    stream.setEncoding('utf8');
    let pending = '';
    try {
        for await (const chunk of stream) {
            signal?.throwIfAborted();
            const parts = (pending + chunk).split('\n');
            pending = parts.pop();
            yield* parts;
        }
    } finally {
        if (unpack) await unpack;
    }
}

function recordId(line) {
    return createHash('sha256').update(line.endsWith('\r') ? line.slice(0, -1) : line).digest('base64url');
}

function createIncidentLedger(store, trafficEntry, { afterRead, keepAliveMs = 5000 } = {}) {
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

    const inGap = (line) => incidentHour(line) !== null;

    /**
     * Keeps the transaction's connection in use while logs are read or crawlers are looked up: the database ends a
     * transaction that asks nothing for half a minute, and one day's rotation takes longer than that to read.
     */
    async function awake(work) {
        let asking = null;
        const timer = setInterval(() => {
            asking ||= Promise.resolve().then(() => store.db.prepare('SELECT 1 AS awake').get()).catch(() => {}).finally(() => { asking = null; });
        }, keepAliveMs);
        try { return await work(); } finally { clearInterval(timer); await asking; }
    }

    async function seedLegacy(file, cursor, signal) {
        signal?.throwIfAborted();
        // The pre-backfill collector stored only its current inode and committed byte offset. It counted the cursor's
        // file up to that offset. When it resumed after the incident, neither the active file nor `.1` held its old
        // inode, so it read the then-active file from byte 0 and followed every later rotation from its start: each
        // older rotation that holds a record from after the incident was counted in full.
        const opened = [];
        const open = async (rotation) => {
            signal?.throwIfAborted();
            const name = rotationName(file, rotation);
            let handle;
            try { handle = await fs.promises.open(name, 'r'); }
            catch (error) { if (error.code === 'ENOENT') return null; throw error; }
            const entry = { name, rotation, handle, stat: await handle.stat() };
            opened.push(entry);
            return entry;
        };
        try {
            let current = null;
            for (const rotation of [0, 1]) {
                const entry = await open(rotation);
                if (entry && String(entry.stat.ino) === String(cursor.inode) && entry.stat.size >= Number(cursor.position)) {
                    current = entry;
                    break;
                }
            }
            if (!current) return;
            const receipts = [];
            if (Number(cursor.position) > 0) {
                for await (const line of committedLines(current.handle, { gzip: false, end: Number(cursor.position) - 1, signal })) {
                    const hour = incidentHour(line);
                    if (hour !== null) receipts.push([hour, recordId(line)]);
                }
            }
            for (let rotation = current.rotation + 1; rotation <= RETAINED_ROTATIONS; rotation++) {
                const entry = await open(rotation);
                if (!entry || !entry.stat.size) break;
                const found = [];
                let resumed = false;
                for await (const line of committedLines(entry.handle, { gzip: rotation >= 2, end: entry.stat.size - 1, signal })) {
                    const time = trafficEntry(line)?.t;
                    if (time >= TO) resumed = true;
                    else if (time >= FROM) found.push([hourOf(time), recordId(line)]);
                }
                if (!resumed) break;
                for (const receipt of found) receipts.push(receipt);   // hundreds of thousands: a spread overflows the stack
            }
            signal?.throwIfAborted();
            afterRead?.();
            for (const { name, stat } of opened) {
                const now = await fs.promises.stat(name).catch(() => null);
                if (!now || now.dev !== stat.dev || now.ino !== stat.ino) {
                    throw new Error('Traffic logs rotated while the incident receipts were read. Rerun after rotation.');
                }
            }
            const ledgers = new Map();
            for (const [hour, id] of receipts) {
                signal?.throwIfAborted();
                if (!ledgers.has(hour)) ledgers.set(hour, await hourLedger(hour));
                ledgers.get(hour).count(id);
            }
            for (const ledger of ledgers.values()) { signal?.throwIfAborted(); await ledger.save(); }
        } finally {
            for (const { handle } of opened) await handle.close();
        }
    }

    async function lock(file, signal) {
        signal?.throwIfAborted();
        // Callers hold this row lock until their totals and cursor or receipts commit.
        await store.db.prepare(`INSERT INTO report_traffic_cursor (source, inode, position, lines)
            VALUES (?, 'pending', 0, 0) ON CONFLICT (source) DO NOTHING`).run(MUTEX);
        const mutex = await store.db.prepare('SELECT inode FROM report_traffic_cursor WHERE source = ? FOR UPDATE').get(MUTEX);
        signal?.throwIfAborted();
        if (mutex.inode !== 'pending') return;
        const cursor = await store.db.prepare("SELECT inode, position FROM report_traffic_cursor WHERE source = 'nginx'").get();
        if (cursor) await awake(() => seedLegacy(file, cursor, signal));
        signal?.throwIfAborted();
        await store.db.prepare("UPDATE report_traffic_cursor SET inode = 'ready' WHERE source = ?").run(MUTEX);
    }

    async function filterLive(lines, signal) {
        const ledgers = new Map();
        const selected = [];
        for (const line of lines) {
            signal?.throwIfAborted();
            const hour = incidentHour(line);
            if (hour === null) { selected.push(line); continue; }
            if (!ledgers.has(hour)) ledgers.set(hour, await hourLedger(hour));
            if (ledgers.get(hour).count(recordId(line))) selected.push(line);
        }
        for (const ledger of ledgers.values()) { signal?.throwIfAborted(); await ledger.save(); }
        return selected;
    }

    return { lock, hourLedger, filterLive, inGap, awake };
}

module.exports = { createIncidentLedger, recordId, rotationName, hourOf, HOUR, FROM, TO, RETAINED_ROTATIONS };
