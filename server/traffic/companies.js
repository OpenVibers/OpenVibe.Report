'use strict';
/**
 * What crawlers bring back (the owner, 12-23: "so I see which are worth their bandwidth"): each company that runs a
 * crawler, with its bots (names as agents.js gives them) and the products people arrive from (names as sources.js
 * gives them). The traffic page sets what a company's bots read beside the visits its products sent, over one window.
 *
 * Only companies that have both are listed: a crawler whose company sends no referrer (Applebot, Amazonbot) has
 * nothing to set beside it, and a link-preview-only company (X, LinkedIn) runs no crawler.
 * test/traffic-returns.test.js checks every name here still exists in agents.js and sources.js.
 */
const COMPANIES = [
    { company: 'OpenAI', agents: ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User'], sources: ['ChatGPT'] },
    { company: 'Anthropic', agents: ['ClaudeBot', 'Claude-SearchBot', 'Claude-User'], sources: ['Claude'] },
    { company: 'Perplexity', agents: ['PerplexityBot', 'Perplexity-User'], sources: ['Perplexity'] },
    { company: 'Google', agents: ['Googlebot', 'GoogleOther', 'Google-CloudVertexBot', 'Google Gemini fetcher'], sources: ['Google', 'Gemini'] },
    { company: 'Microsoft', agents: ['Bingbot'], sources: ['Bing', 'Copilot'] },
    { company: 'DuckDuckGo', agents: ['DuckDuckBot', 'DuckAssistBot'], sources: ['DuckDuckGo'] },
    { company: 'Meta', agents: ['Meta AI crawler', 'Meta fetcher', 'Facebook preview'], sources: ['Facebook', 'Instagram', 'meta.ai'] },
    { company: 'ByteDance', agents: ['Bytespider', 'TikTokSpider'], sources: ['TikTok'] },
    { company: 'Mistral', agents: ['MistralAI-User'], sources: ['chat.mistral.ai'] },
    { company: 'DeepSeek', agents: ['DeepSeekBot'], sources: ['DeepSeek'] },
    { company: 'You.com', agents: ['YouBot'], sources: ['You.com'] },
    { company: 'Yandex', agents: ['YandexBot'], sources: ['Yandex'] },
    { company: 'Baidu', agents: ['Baiduspider'], sources: ['Baidu'] },
    { company: 'Yahoo', agents: ['Yahoo Slurp'], sources: ['Yahoo'] },
    { company: 'Brave', agents: ['Brave Search'], sources: ['Brave Search'] },
    { company: 'Qwant', agents: ['Qwant'], sources: ['Qwant'] },
];

module.exports = { COMPANIES };
