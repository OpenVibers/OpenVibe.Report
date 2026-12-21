#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { pipeline } = require('node:stream/promises');
const { parseArgs } = require('node:util');
const { createGunzip } = require('node:zlib');
const { createTrafficCollector, trafficEntry } = require('../server/traffic/collect');
const { createIncidentLedger, recordId, hourOf, HOUR, FROM, TO } = require('../server/traffic/incident-backfill');

const RETAINED_ROTATIONS = 14;
const BATCH_SIZE = 4096;
const BATCH_BYTES = 8 * 1024 * 1024;
const MAX_LINE = 256 * 1024;
const iso = (time) => new Date(time).toISOString();

function validateRange(from, to) {
    if (!(from >= FROM && to <= TO && from < to)
        || (from !== FROM && hourOf(from) !== from) || (to !== TO && hourOf(to) !== to)) {
        throw new Error('Select UTC hours inside the Dec 17–21 traffic gap. Only the incident endpoints may be partial hours.');
    }
}

function timestamp(value) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::00)?Z$/.test(value)) {
        throw new Error('Use UTC timestamps such as 2026-12-18T00:00Z.');
    }
    const date = Date.parse(value);
    if (!Number.isFinite(date) || iso(date).slice(0, 16) !== value.slice(0, 16)) throw new Error('Invalid UTC timestamp.');
    return date;
}

function snapshots(file) {
    const files = [];
    for (let rotation = RETAINED_ROTATIONS; rotation >= 0; rotation--) {
        const name = rotation === 0 ? file : rotation === 1 ? file + '.1' : file + '.' + rotation + '.gz';
        try {
            const stat = fs.statSync(name);
            if (!stat.isFile()) throw new Error('Traffic input is not a file: ' + path.basename(name));
            files.push({ name, rotation, stat });
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    for (let i = 1; i < files.length; i++) {
        if (files[i - 1].rotation - files[i].rotation > 1) throw new Error('An intervening traffic log rotation is missing.');
    }
    if (!files.length) throw new Error('No traffic logs found.');
    return files;
}

function checkSnapshot({ name, rotation, stat }, current) {
    if (stat.dev !== current.dev || stat.ino !== current.ino || stat.size > current.size
        || (rotation !== 0 && (stat.size !== current.size || stat.mtimeMs !== current.mtimeMs))) {
        throw new Error('Traffic logs changed during the scan. Rerun after rotation.');
    }
}

async function* completeLines(stream, retired) {
    stream.setEncoding('utf8');
    let pending = '';
    for await (const chunk of stream) {
        const parts = (pending + chunk).split('\n');
        pending = parts.pop();
        if (pending.length > MAX_LINE) throw new Error('Traffic log line exceeds the supported size.');
        yield* parts;
    }
    if (retired && pending) {
        if (!trafficEntry(pending)) throw new Error('A retired traffic rotation ends in an invalid record.');
        yield pending;
    }
}

async function scan(snapshot, visit) {
    if (!snapshot.stat.size) return;
    const handle = await fs.promises.open(snapshot.name, 'r');
    try {
        checkSnapshot(snapshot, await handle.stat());
        const input = handle.createReadStream({ end: snapshot.stat.size - 1, autoClose: false });
        const gzip = snapshot.rotation >= 2 ? createGunzip() : null;
        const unpack = gzip ? pipeline(input, gzip) : null;
        unpack?.catch(() => {}); // The iterator below also observes errors from the gzip stream.
        try {
            for await (const line of completeLines(gzip || input, snapshot.rotation !== 0)) await visit(line);
        } finally {
            if (unpack) await unpack;
        }
    } finally {
        await handle.close();
    }
}

async function backfill({ file, store, verify, from = FROM, to = TO, apply = false }) {
    validateRange(from, to);
    if (apply && !store) throw new Error('A Report database connection is required with --apply.');
    const files = snapshots(file);
    const totals = new Map();
    const hours = new Set();
    const boundaryRows = new Map();

    const directory = apply ? fs.mkdtempSync(path.join(os.tmpdir(), 'ov-traffic-backfill-')) : null;
    const collector = apply ? createTrafficCollector({ store, verify, recent: null }) : null;
    const incident = apply ? createIncidentLedger(store, trafficEntry) : null;
    const staged = new Map();
    let batchSize = 0;
    let batchBytes = 0;
    let oldest = Infinity;
    let newest = -Infinity;
    let written = 0;
    let skipped = 0;
    function flush() {
        for (const [hour, lines] of staged) {
            fs.appendFileSync(path.join(directory, String(hour)), lines.join('\n') + '\n', { mode: 0o600 });
        }
        staged.clear();
        batchSize = 0;
        batchBytes = 0;
    }

    try {
        for (const [index, snapshot] of files.entries()) {
            let validRows = 0;
            await scan(snapshot, async (line) => {
                const entry = trafficEntry(line);
                if (!entry) return;
                validRows++;
                const { t } = entry;
                oldest = Math.min(oldest, t);
                newest = Math.max(newest, t);
                const hour = hourOf(t);
                if (t < FROM || t >= TO) {
                    if (hour === hourOf(FROM) || hour === hourOf(TO)) {
                        boundaryRows.set(hour, (boundaryRows.get(hour) || 0) + 1);
                    }
                }
                if (t < from || t >= to) return;
                const day = iso(hour).slice(0, 10);
                totals.set(day, (totals.get(day) || 0) + 1);
                if (!apply) return;

                hours.add(hour);
                if (!staged.has(hour)) staged.set(hour, []);
                staged.get(hour).push(line);
                batchBytes += Buffer.byteLength(line);
                if (++batchSize === BATCH_SIZE || batchBytes >= BATCH_BYTES) flush();
            });
            if (index > 0 && index < files.length - 1 && !validRows) {
                throw new Error('Empty intervening traffic log rotation: ' + path.basename(snapshot.name));
            }
        }
        for (const snapshot of files) checkSnapshot(snapshot, fs.statSync(snapshot.name));
        if (oldest > from || newest < to) throw new Error('Traffic logs do not span the whole requested interval.');
        if (apply) flush();

        for (const hour of [...hours].sort((a, b) => a - b)) {
            const result = await store.tx(async () => {
                await incident.lock(file);
                const ledger = await incident.hourLedger(hour);
                const existing = await store.db.prepare(
                    'SELECT COALESCE(SUM(requests), 0) AS requests FROM report_traffic_hours WHERE hour = ?::timestamptz',
                ).get(iso(hour));
                if (Number(existing.requests) > ledger.counted + (boundaryRows.get(hour) || 0)) {
                    throw new Error('Existing traffic cannot be reconciled with retained records for ' + iso(hour) + '.');
                }
                const occurrences = new Map();
                const selected = [];
                let bytes = 0;
                let inserted = 0;
                let alreadyCounted = 0;
                async function writeBatch() {
                    await collector.writeRows(await collector.aggregate(selected));
                    selected.length = 0;
                    bytes = 0;
                }
                const input = fs.createReadStream(path.join(directory, String(hour)));
                for await (const line of createInterface({ input, crlfDelay: Infinity })) {
                    const id = recordId(line);
                    const count = (occurrences.get(id) || 0) + 1;
                    occurrences.set(id, count);
                    if (!ledger.count(id, count)) { alreadyCounted++; continue; }
                    inserted++;
                    selected.push(line);
                    bytes += Buffer.byteLength(line);
                    if (selected.length === BATCH_SIZE || bytes >= BATCH_BYTES) await writeBatch();
                }
                if (selected.length) await writeBatch();
                await ledger.save();
                return { inserted, alreadyCounted };
            });
            written += result.inserted;
            skipped += result.alreadyCounted;
        }
        return { days: Object.fromEntries([...totals].sort()), written, skipped };
    } finally {
        if (directory) fs.rmSync(directory, { recursive: true, force: true });
    }
}

async function main(args = process.argv.slice(2)) {
    const { values } = parseArgs({ args, options: {
        from: { type: 'string' }, to: { type: 'string' }, log: { type: 'string' },
        'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, help: { type: 'boolean' },
    } });
    if (values.help) {
        console.log('Usage: node scripts/traffic-backfill.js [--dry-run | --apply] [--from UTC] [--to UTC] [--log PATH]');
        console.log('Default: dry run of 2026-12-17T12:09Z up to 2026-12-21T22:37Z (exclusive). Subranges use UTC hour boundaries.');
        console.log('--apply uses the Report runtime DATABASE_URL. Run with the service environment on the nginx host.');
        return;
    }
    if (values.apply && values['dry-run']) throw new Error('Choose --dry-run or --apply.');
    const from = values.from ? timestamp(values.from) : FROM;
    const to = values.to ? timestamp(values.to) : TO;
    validateRange(from, to);
    const { jobs, db } = require('../server/config').load();
    const file = values.log || jobs.trafficLog;
    if (!file) throw new Error('Set --log to the nginx traffic log base path.');
    let store, verify;
    if (values.apply) {
        if (!db.url) throw new Error('Use the Report runtime DATABASE_URL with --apply.');
        const { createDb } = require('openvibe-sdk/db');
        const { createStore } = require('../server/db');
        const { createVerifier } = require('../server/traffic/verify');
        store = createStore(createDb({ url: db.url, service: 'report-traffic-backfill', max: 1 }));
        verify = createVerifier();
    }
    try {
        const totals = await backfill({ file, from, to, store, verify, apply: values.apply });
        console.log('Archived traffic requests by UTC day:');
        for (const [day, count] of Object.entries(totals.days)) console.log(day + ' ' + count);
        if (values.apply) console.log(totals.written + ' written, ' + totals.skipped + ' already counted.');
        else console.log('Dry run. No database connection or writes.');
    } finally {
        await store?.close();
    }
}

if (require.main === module) {
    main().catch((error) => { console.error('[traffic-backfill] ' + error.message); process.exitCode = 1; });
}

module.exports = { backfill, main };
