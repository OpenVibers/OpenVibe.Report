'use strict';
/**
 * Is a crawler who it says it is? (plan AD.40.) Search engines publish how to check: the address's reverse name ends in
 * their domain, and that name resolves back to the same address (forward-confirmed reverse DNS). Anyone can write
 * "Googlebot" in a user agent; only Google's machines pass this.
 *
 *   createVerifier({ dns, fetchImpl, lists, listTtlMs }) → verify(address, suffixes | { cidr }) → 'yes' | 'no' | ''
 *   ('' = could not tell: a lookup failed)
 *
 * Some crawlers publish address ranges instead of names (12-17, M17): GPTBot, OAI-SearchBot and
 * ChatGPT-User (OpenAI, one list each), PerplexityBot, and Anthropic's bots (one combined list). Their rows carry { cidr: '<list>' }; the verifier fetches the
 * publisher's list (LISTS below), caches it for a day, and says yes only when the address is inside a
 * published prefix. A list that cannot be fetched verifies nobody — never a guess from the name alone.
 *
 * The answer is cached in memory for a day, by address and claim; the address is never written anywhere.
 */
const dnsPromises = require('dns').promises;

const DAY = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 2500;

function withTimeout(promise, signal) {
    signal?.throwIfAborted();
    let timer, abort;
    const waits = [promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), TIMEOUT_MS); })];
    if (signal) waits.push(new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
    }));
    return Promise.race(waits).finally(() => {
        clearTimeout(timer);
        if (abort) signal.removeEventListener('abort', abort);
    });
}

function createVerifier({ dns = dnsPromises, now = () => Date.now(), max = 20000, fetchImpl = null, lists = null, listTtlMs = DAY } = {}) {
    const cache = new Map();   // `${suffixes}|${address}` → { answer, at }

    async function check(address, suffixes, signal) {
        signal?.throwIfAborted();
        let names;
        try { names = await withTimeout(dns.reverse(address), signal); } catch (err) {
            signal?.throwIfAborted();
            return err && (err.code === 'ENOTFOUND' || err.code === 'ENODATA') ? 'no' : '';
        }
        const host = (names || []).map((n) => String(n).toLowerCase().replace(/\.$/, '')).find((n) => suffixes.some((s) => n.endsWith(s)));
        if (!host) return 'no';
        try {
            signal?.throwIfAborted();
            const family = address.includes(':') ? 6 : 4;
            const back = await withTimeout(family === 6 ? dns.resolve6(host) : dns.resolve4(host), signal);
            return (back || []).includes(address) ? 'yes' : 'no';
        } catch (err) {
            signal?.throwIfAborted();
            return err && (err.code === 'ENOTFOUND' || err.code === 'ENODATA') ? 'no' : '';
        }
    }

    /** Published prefix lists by key (12-17, M17): fetched at most once a day; failures verify nobody. */
    const listCache = new Map();
    async function prefixesFor(key, signal) {
        signal?.throwIfAborted();
        const hit = listCache.get(key);
        if (hit && now() - hit.at < listTtlMs) return hit.prefixes;
        if (lists && Array.isArray(lists[key])) {
            const prefixes = parsePrefixList(lists[key]);
            listCache.set(key, { at: now(), prefixes });
            return prefixes;
        }
        const def = LISTS[key];
        if (!def) return [];
        try {
            const fetcher = fetchImpl || globalThis.fetch;
            const res = await fetcher(def.url, { headers: { accept: 'application/json, text/plain' }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000) });
            if (!res || !res.ok) throw new Error(`status ${res && res.status}`);
            const prefixes = parsePrefixList(await res.text());
            signal?.throwIfAborted();
            listCache.set(key, { at: now(), prefixes });
            return prefixes;
        } catch {
            signal?.throwIfAborted();
            listCache.set(key, { at: now(), prefixes: [] });
            return [];
        }
    }

    return async function verify(address, suffixes, { signal } = {}) {
        signal?.throwIfAborted();
        if (suffixes && !Array.isArray(suffixes) && suffixes.cidr) {
            if (!address) return '';
            const prefixes = await prefixesFor(String(suffixes.cidr), signal);
            return prefixes.some((cidr) => ipInCidr(String(address), cidr)) ? 'yes' : '';
        }
        if (!address || !Array.isArray(suffixes) || !suffixes.length) return '';
        const key = `${suffixes.join(',')}|${address}`;
        const hit = cache.get(key);
        if (hit && now() - hit.at < DAY) return hit.answer;
        const answer = await check(String(address), suffixes, signal);
        signal?.throwIfAborted();
        if (answer) {
            if (cache.size >= max) cache.delete(cache.keys().next().value);
            cache.set(key, { answer, at: now() });
        }
        return answer;
    };
}

/** Where each published range list lives (12-17, M17). A wrong or moved URL verifies nobody: the count
 * simply stays unverified, so check these when a bot goes dark. */
// Checked 12-17 (Claude): each publisher's JSON ({ creationTime, prefixes: [{ ipv4Prefix | ipv6Prefix }] }).
// The old .txt guesses 404 or hit a bot wall. Anthropic's list is linked from its crawler article
// ("If a crawler has a source IP address on this list, it indicates that the crawler is coming from
// Anthropic") and covers ClaudeBot, Claude-User and Claude-SearchBot together (12-17, D19 review).
const LISTS = {
    'openai-gptbot': { url: 'https://openai.com/gptbot.json' },
    'openai-search': { url: 'https://openai.com/searchbot.json' },
    'openai-user': { url: 'https://openai.com/chatgpt-user.json' },
    perplexity: { url: 'https://www.perplexity.ai/perplexitybot.json' },
    anthropic: { url: 'https://claude.com/crawling/bots.json' },
};

const CIDR_TOKEN = /^[0-9a-fA-F:.]+\/\d{1,3}$/;
const IP_TOKEN = /^[0-9a-fA-F:.]+$/;

/** A publisher's list as CIDR strings: OpenAI's JSON shape ({prefixesv4:[{prefix}]…}), a JSON array,
 * or plain text (one prefix or address a token). Anything unrecognized is skipped, never trusted. */
function parsePrefixList(input) {
    const out = [];
    const seen = new Set();
    const take = (v) => {
        if (typeof v === 'string') {
            const s = v.trim();
            if ((CIDR_TOKEN.test(s) || IP_TOKEN.test(s)) && !seen.has(s)) { seen.add(s); out.push(s); }
        } else if (Array.isArray(v)) {
            for (const x of v) take(x);
        } else if (v && typeof v === 'object') {
            if (typeof v.prefix === 'string') take(v.prefix);
            else for (const x of Object.values(v)) take(x);
        }
    };
    if (Array.isArray(input)) { take(input); return out; }
    const text = String(input || '');
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try { take(JSON.parse(trimmed)); return out; } catch { /* fall through to the text scan */ }
    }
    for (const tok of trimmed.split(/\s+/)) take(tok);
    return out;
}

/** An IPv4/IPv6 address as { value, bits } BigInt, or null when it is not one. */
function ipToBigInt(ip) {
    const s = String(ip || '').trim().toLowerCase();
    const v4 = (x) => {
        const parts = x.split('.');
        if (parts.length !== 4 || parts.some((p) => !/^\d+$/.test(p) || Number(p) > 255)) return null;
        return parts.reduce((a, p) => (a << 8n) | BigInt(p), 0n);
    };
    if (s.includes('.') && !s.includes(':')) {
        const value = v4(s);
        return value == null ? null : { value, bits: 32 };
    }
    if (!s.includes(':')) return null;
    let tail = s;
    let embedded = null;
    const lastColon = s.lastIndexOf(':');
    if (s.slice(lastColon + 1).includes('.')) {
        embedded = v4(s.slice(lastColon + 1));
        if (embedded == null) return null;
        tail = `${s.slice(0, lastColon)}:0:0`;
    }
    const halves = tail.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':') : [];
    const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    if (halves.length === 1 && head.length !== 8) return null;
    if (head.length + rest.length > 8) return null;
    const groups = [...head, ...Array(8 - head.length - rest.length).fill('0'), ...rest];
    if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
    if (embedded != null) {
        groups[6] = (embedded >> 16n).toString(16);
        groups[7] = (embedded & 0xffffn).toString(16);
    }
    return { value: groups.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n), bits: 128 };
}

/** Is `ip` inside `cidr` ("203.0.113.0/24", "2001:db8::/32", or a bare address)? Families must match. */
function ipInCidr(ip, cidr) {
    const a = ipToBigInt(ip);
    if (!a) return false;
    const [base, plenRaw] = String(cidr || '').split('/');
    const b = ipToBigInt(base);
    if (!b || b.bits !== a.bits) return false;
    const plen = plenRaw === undefined ? a.bits : Number(plenRaw);
    if (!Number.isInteger(plen) || plen < 0 || plen > a.bits) return false;
    if (plen === 0) return true;
    const shift = BigInt(a.bits - plen);
    return (a.value >> shift) === (b.value >> shift);
}

module.exports = { createVerifier, parsePrefixList, ipInCidr, LISTS };
