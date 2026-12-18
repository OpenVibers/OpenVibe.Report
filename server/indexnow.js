'use strict';
/**
 * OpenVibe.Report's IndexNow publisher (openvibe-shared/indexnow): the key file and one ping when a public page is
 * published. INDEXNOW_KEY is an optional operator setting (8–128 alphanumeric characters); unset or malformed keeps
 * IndexNow off and logs one line. The shared client is silent under tests/drills unless a fetch is injected.
 *
 * Pings are queued after commit and rechecked for current public visibility at dispatch: a rolled-back share change
 * never queues, and a report made private again before the batch sends is left out.
 */
const { createIndexNow, KEY_RE } = require('openvibe-shared/indexnow');

const BATCH_MS = 30_000;

function createReportIndexNow({ config = {}, fetch = null, log = console, batchMs = BATCH_MS } = {}) {
    const base = String((config && config.baseUrl) || 'https://openvibe.report').replace(/\/+$/, '');
    let origin = base;
    try { origin = new URL(base).origin; } catch { /* keep the configured string */ }
    const key = String((config && config.indexnow && config.indexnow.key) || '').trim();
    const drill = Boolean(config && config.drill);
    let client = createIndexNow({ host: origin, key: '', drill, log });
    let active = false;
    if (key) {
        if (!KEY_RE.test(key)) {
            if (log && typeof log.warn === 'function') log.warn('[OpenVibe.Report] INDEXNOW_KEY ignored: it must be 8–128 alphanumeric characters');
        } else {
            try {
                client = createIndexNow({
                    host: origin,
                    key,
                    drill,
                    ...(fetch ? { fetch } : {}),
                    ...(config.indexnow.endpoint ? { endpoint: config.indexnow.endpoint } : {}),
                    log,
                });
                active = true;
            } catch (err) {
                if (log && typeof log.warn === 'function') log.warn(`[OpenVibe.Report] INDEXNOW_KEY ignored: ${String((err && err.message) || err).slice(0, 160)}`);
            }
        }
    }
    const keyFile = active ? key : null;
    const pending = new Map();   // path -> async () => boolean (is it public now?)
    let timer = null;

    async function flush() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (!pending.size) return { sent: 0, status: 0, skipped: 'empty' };
        const entries = [...pending.entries()];
        pending.clear();
        if (!active || !client.enabled) return { sent: 0, status: 0, skipped: 'test-or-drill' };
        const urls = [];
        for (const [path, check] of entries) {
            let ok = false;
            try { ok = typeof check === 'function' ? Boolean(await check()) : true; } catch { ok = false; }
            if (ok) urls.push(`${origin}${path}`);
        }
        if (!urls.length) return { sent: 0, status: 0, skipped: 'not-public' };
        return client.ping(urls);
    }

    return {
        client,
        keyFile,
        enabled: Boolean(active && client.enabled),
        /** Queue one public path after commit; `isPublic` is rechecked at dispatch before the shared client sends. */
        publish(path, isPublic = null) {
            if (!active || !client.enabled) return 0;
            const p = String(path || '');
            if (!p.startsWith('/')) return 0;
            if (isPublic != null && typeof isPublic !== 'function') return 0;
            pending.set(p, isPublic);
            if (!timer) {
                timer = setTimeout(() => { void flush(); }, Math.max(1, Number(batchMs) || BATCH_MS));
                if (timer.unref) timer.unref();
            }
            return pending.size;
        },
        flush,
    };
}

module.exports = { createReportIndexNow, BATCH_MS };
