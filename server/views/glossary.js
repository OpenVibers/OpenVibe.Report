'use strict';

/**
 * The Glossary page (plan-link-graph-1218 piece 7): the OpenVibe terms whose official page lives on
 * OpenVibe.Report, from the network registry, with DefinedTerm structured data. Server-rendered and
 * readable without JavaScript.
 */
const kit = require('openvibe-shared/kit');
const { layout } = require('./index');

const esc = kit.esc;

function glossary({ terms = [], baseUrl = 'https://openvibe.report', registryVersion = null } = {}) {
    const site = String(baseUrl || 'https://openvibe.report').replace(/\/+$/, '');
    const list = Array.isArray(terms) ? terms.filter((t) => t && t.id && t.label && t.url) : [];
    const description = 'OpenVibe.Report glossary: the OpenVibe sites, tools and report terms whose official page lives on OpenVibe.Report, each with a plain summary and its registry page.';
    const items = list.map((t) => `<div class="rp-glossary-term" style="min-width:0;border:1px solid var(--border, var(--line, #333));border-radius:12px;background:var(--bg-card, transparent);padding:12px 14px">`
        + `<dt style="margin:0 0 4px;font-weight:700"><a href="${esc(t.url)}" rel="noopener">${esc(t.label)}</a></dt>`
        + `<dd style="margin:0;color:var(--text-secondary, inherit);font-size:0.9rem;line-height:1.45">${esc(t.summary)}</dd></div>`).join('');
    const jsonLd = [{
        '@context': 'https://schema.org',
        '@type': 'DefinedTermSet',
        '@id': `${site}/glossary#termset`,
        name: 'OpenVibe.Report glossary',
        url: `${site}/glossary`,
        description,
        ...(list.length ? {
            hasDefinedTerm: list.map((t) => ({
                '@type': 'DefinedTerm',
                '@id': `${site}/glossary#${encodeURIComponent(t.id)}`,
                name: t.label,
                description: t.summary,
                url: t.url,
                ...(t.sameAs ? { sameAs: t.sameAs } : {}),
            })),
        } : {}),
    }];
    const body = `<header class="rp-page-h"><p class="rp-kicker">Glossary</p><h1>OpenVibe.Report glossary</h1>
<p class="rp-lede">The OpenVibe terms whose official page lives on OpenVibe.Report, straight from the network term registry: each with a plain summary and the page it names.</p></header>
<section aria-labelledby="rp-glossary-h"><h2 id="rp-glossary-h">Terms on OpenVibe.Report</h2>
${list.length ? `<dl class="rp-glossary" style="display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));margin:0">${items}</dl>` : '<p class="rp-fine">The glossary is being rebuilt from the OpenVibe term registry. Try again in a few minutes.</p>'}
<p class="rp-fine">Also as JSON at <a href="/api/glossary"><code>/api/glossary</code></a>${registryVersion ? ` · registry version ${esc(registryVersion)}` : ''} · every OpenVibe site is listed at <a href="https://openvibe.network/glossary" rel="noopener">openvibe.network/glossary</a>.</p></section>`;
    return layout({
        title: 'Glossary — OpenVibe.Report',
        description,
        body,
        active: '/glossary',
        path: '/glossary',
        robots: 'index, follow',
        jsonLd,
    });
}

module.exports = { glossary };
