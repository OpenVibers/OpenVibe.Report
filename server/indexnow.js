'use strict';
/**
 * OpenVibe.Report's IndexNow publisher (openvibe-shared/indexnow): the key file and one ping when a public page is
 * published. INDEXNOW_KEY is an optional operator setting (8–128 alphanumeric characters); unset or malformed keeps
 * IndexNow off and logs one line. The shared client is silent under tests/drills unless a fetch is injected.
 */
const { createIndexNow, KEY_RE } = require('openvibe-shared/indexnow');

function createReportIndexNow({ config = {}, fetch = null, log = console } = {}) {
    const base = String((config && config.baseUrl) || 'https://openvibe.report').replace(/\/+$/, '');
    let origin = base;
    try { origin = new URL(base).origin; } catch { /* keep the configured string */ }
    const key = String((config && config.indexnow && config.indexnow.key) || '').trim();
    let client = createIndexNow({ host: origin, key: '', log });
    let active = false;
    if (key) {
        if (!KEY_RE.test(key)) {
            if (log && typeof log.warn === 'function') log.warn('[OpenVibe.Report] INDEXNOW_KEY ignored: it must be 8–128 alphanumeric characters');
        } else {
            try {
                client = createIndexNow({
                    host: origin,
                    key,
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
    return {
        client,
        keyFile,
        enabled: Boolean(active && client.enabled),
        /** Ping one public path on this site (fire-and-forget; shared module batches and never throws). */
        publish(path) {
            if (!active) return 0;
            const p = String(path || '');
            if (!p.startsWith('/')) return 0;
            return client.pingSoon([`${origin}${p}`]);
        },
    };
}

module.exports = { createReportIndexNow };
