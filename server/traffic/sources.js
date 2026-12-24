'use strict';
/**
 * Where a person came from (plan AD.40 v2): a referrer → the source as people say it, or null when it is not an arrival
 * (a page of the same site). Only the referring site is ever kept, never its path or query.
 *
 *   sourceOf(referrer, host, query?) → 'Direct' | 'Google' | 'ChatGPT' | 'X' | 'openvibe.live' | 'example.com' | null
 *   (query, when the log carries it: utm_source=chatgpt.com counts as ChatGPT, referrer or not — 12-17, M17)
 */
const NAMED = [
    // Gemini first: its address ends in google.com, so after Google it was never reached (12-23).
    [/(^|\.)gemini\.google\.com$/, 'Gemini'],
    [/(^|\.)google\.[a-z.]+$/, 'Google'], [/(^|\.)bing\.com$/, 'Bing'], [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
    [/(^|\.)search\.yahoo\.com$|(^|\.)yahoo\.co(m|\.jp)$/, 'Yahoo'], [/(^|\.)yandex\.[a-z]+$/, 'Yandex'], [/(^|\.)baidu\.com$/, 'Baidu'],
    [/(^|\.)ecosia\.org$/, 'Ecosia'], [/(^|\.)search\.brave\.com$/, 'Brave Search'], [/(^|\.)qwant\.com$/, 'Qwant'], [/(^|\.)kagi\.com$/, 'Kagi'],
    [/(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/, 'ChatGPT'], [/(^|\.)perplexity\.ai$/, 'Perplexity'], [/(^|\.)claude\.ai$/, 'Claude'],
    [/(^|\.)copilot\.microsoft\.com$/, 'Copilot'], [/(^|\.)chat\.deepseek\.com$/, 'DeepSeek'],
    [/(^|\.)you\.com$/, 'You.com'], [/(^|\.)phind\.com$/, 'Phind'],
    [/(^|\.)t\.co$|(^|\.)x\.com$|(^|\.)twitter\.com$/, 'X'], [/(^|\.)facebook\.com$|(^|\.)fb\.com$|(^|\.)l\.facebook\.com$/, 'Facebook'],
    [/(^|\.)instagram\.com$/, 'Instagram'], [/(^|\.)reddit\.com$/, 'Reddit'], [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, 'YouTube'],
    [/(^|\.)tiktok\.com$/, 'TikTok'], [/(^|\.)discord(app)?\.com$/, 'Discord'], [/(^|\.)linkedin\.com$|(^|\.)lnkd\.in$/, 'LinkedIn'],
    [/(^|\.)news\.ycombinator\.com$/, 'Hacker News'], [/(^|\.)github\.com$/, 'GitHub'], [/(^|\.)twitch\.tv$/, 'Twitch'], [/(^|\.)kick\.com$/, 'Kick'],
    [/(^|\.)bsky\.app$/, 'Bluesky'], [/(^|\.)t\.me$|(^|\.)telegram\.org$/, 'Telegram'], [/(^|\.)whatsapp\.com$/, 'WhatsApp'],
];

/** The referral sources that are AI chat search (the daily AI table's referral kind, 12-17 M17). */
const AI_SOURCES = new Set(['ChatGPT', 'Perplexity', 'Claude', 'Gemini', 'Copilot', 'You.com', 'Phind']);

/** Campaign tags that name their AI source when the referrer names none (a copied chat link). A tag is a
 * referral signal anyone can paste onto any link — never verification — so a referrer that names its
 * source outranks it (12-17, D19 review). */
const UTM_SOURCES = { 'chatgpt.com': 'ChatGPT' };

function sourceOf(referrer, host, query = '') {
    const utm = String(query || '').includes('utm_source=') ? String(new URLSearchParams(String(query)).get('utm_source') || '').toLowerCase() : '';
    const r = String(referrer || '').trim();
    if (!r || r === '-') return (utm && UTM_SOURCES[utm]) || 'Direct';
    let ref;
    try { ref = new URL(r).hostname.toLowerCase(); } catch { return (utm && UTM_SOURCES[utm]) || 'Direct'; }
    if (!ref) return (utm && UTM_SOURCES[utm]) || 'Direct';
    const h = String(host || '').toLowerCase();
    if (ref === h || ref === `www.${h}` || `www.${ref}` === h) return (utm && UTM_SOURCES[utm]) || null;   // a page of the same site: not an arrival (a copied chat link's tag still names its source)
    for (const [re, name] of NAMED) if (re.test(ref)) return name;   // the referrer outranks the tag: a signal, not verification
    return ref.replace(/^www\./, '').slice(0, 80);
}

/** Cloudflare's country header → a two-letter code, or '' (XX unknown, T1 Tor kept as itself). */
function countryOf(cc) {
    const c = String(cc || '').toUpperCase();
    return /^[A-Z][A-Z0-9]$/.test(c) && c !== 'XX' ? c : '';
}

/** Every name sourceOf can give a known site (companies.js names its products by these). */
const SOURCE_NAMES = new Set(NAMED.map(([, name]) => name));

module.exports = { sourceOf, countryOf, AI_SOURCES, SOURCE_NAMES };
