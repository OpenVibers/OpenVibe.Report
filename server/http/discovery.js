'use strict';

/**
 * Crawl artifacts for openvibe.report, built with openvibe-shared/seo:
 *
 *   GET /robots.txt      the public pages are crawlable; the API is not
 *   GET /sitemap.xml     /, /stats, /design, /ai (and its benchmarks, models, method and compare), the Rundown's topics
 *   GET /llms.txt        a markdown map of the site and its machine-readable answers
 *
 * The sitemap lists only the pages this site owns; The Rundown pages carry rel=canonical to openvibe.live and are left
 * out, so the two sites never present the same page as two canonical URLs.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const seo = require('openvibe-shared/seo');
const { robotsGreeting } = require('openvibe-shared/agent-hospitality');
const express = require('express');

const SITE_NAME = 'OpenVibe.Report';
const DESCRIPTION = 'OpenVibe.Report is the Report room of the OpenVibe network: the open numbers every OpenVibe site publishes, The Rundown of what streamers talked about, and each stream\'s after-show report.';
const CACHE = 'public, max-age=3600';

function dayOf(value) {
    const m = String(value == null ? '' : value).match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
}

function siteUpdated() {
    try {
        return dayOf(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'STATUS.json'), 'utf8')).updated);
    } catch {
        return null;
    }
}

function createDiscoveryRoutes({ config, live, bench, sessionReports = null, meStats = null }) {
    const r = express.Router();
    const site = String(config.baseUrl || 'https://openvibe.report').replace(/\/+$/, '');
    const abs = (p) => `${site}${p}`;

    r.get('/robots.txt', (_req, res) => {
        res.type('text/plain').set('Cache-Control', CACHE).send(
            robotsGreeting().join('\n') + '\n'
            + '# openvibe.report: the public pages are for search and AI crawlers; the JSON API is not.\n'
            + `# Agent manifest: ${abs('/.well-known/agent.json')}\n`
            + seo.robotsTxt({ sitemaps: [abs('/sitemap.xml')], disallow: ['/api/'] }),
        );
    });

    // The public agent reports as RSS and Atom through openvibe-shared/seo.feedXml: public only (the sharing system's
    // answer), dated, with a stable updated time when there are no reports yet.
    async function sendFeed(req, res, format) {
        const reps = sessionReports && typeof sessionReports.listPublicNewest === 'function'
            ? await sessionReports.listPublicNewest({ limit: 50 })
            : [];
        const items = (Array.isArray(reps) ? reps : []).filter((rep) => rep && rep.id && rep.task && rep.task.title && Number.isFinite(Date.parse(rep.created_at || '')))
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 50).map((rep) => {
                const at = new Date(rep.created_at).toISOString();
                return {
                    title: String(rep.task.title).slice(0, 200),
                    link: abs(`/s/${encodeURIComponent(rep.id)}`),
                    guid: `urn:openvibe.report:s:${rep.id}`,
                    description: String(rep.summary || '').replace(/\s+/g, ' ').trim().slice(0, 500) || `${rep.task.title} on OpenVibe.Report.`,
                    published: at,
                    updated: at,
                };
            });
        const updated = items.length ? items[0].updated : '1970-01-01T00:00:00.000Z';
        const xml = seo.feedXml({
            title: 'OpenVibe.Report: public agent reports',
            link: abs('/'),
            description: 'Public agent session reports on OpenVibe.Report: what was asked, what came out and the proof, newest first.',
            language: 'en',
            publisher: { name: 'OpenVibe.Report', url: abs('/') },
            updated,
            selfUrl: abs(`/feed.${format === 'rss' ? 'xml' : 'atom'}`),
            items,
        }, { format });
        const etag = `"${crypto.createHash('sha256').update(xml).digest('hex').slice(0, 32)}"`;
        // Titles and summaries can leave public access when an owner revokes a report: make every fetch revalidate
        // the ETag so a cached feed never keeps serving a now-private report.
        res.type(format === 'rss' ? 'application/rss+xml; charset=utf-8' : 'application/atom+xml; charset=utf-8')
            .set('Cache-Control', 'public, max-age=0, must-revalidate').set('ETag', etag);
        if (String(req.headers['if-none-match'] || '').split(',').some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) return res.status(304).end();
        return res.send(xml);
    }
    r.get('/feed.xml', (req, res, next) => Promise.resolve(sendFeed(req, res, 'rss')).catch(next));
    r.get('/feed.atom', (req, res, next) => Promise.resolve(sendFeed(req, res, 'atom')).catch(next));

    r.get('/sitemap.xml', async (_req, res) => {
        // The /ai pages moved to OpenVibe.Compare on 2026-11-13; its sitemap lists them.
        const [reports, people] = await Promise.all([
            sessionReports ? sessionReports.listPublic({ limit: 500 }) : [],
            meStats ? meStats.listPublished({ limit: 500 }).catch(() => []) : [],
        ]);
        const lastmod = siteUpdated();
        // Only the pages this site owns. /rundown and its topic, episode and speaker pages carry rel=canonical to
        // OpenVibe.Live's Rundown, so listing them here would advertise a duplicate.
        const pages = [
            { loc: abs('/'), changefreq: 'daily', priority: 1.0 },
            { loc: abs('/stats'), changefreq: 'daily', priority: 0.9 },
            { loc: abs('/state'), changefreq: 'weekly', priority: 0.8 },
            { loc: abs('/datasets'), changefreq: 'daily', priority: 0.9 },
            { loc: abs('/traffic'), changefreq: 'daily', priority: 0.8 },
            { loc: abs('/design'), changefreq: 'weekly', priority: 0.6 },
            { loc: abs('/glossary'), changefreq: 'weekly', priority: 0.6 },
            ...reports.map((rep) => ({ loc: abs('/s/' + encodeURIComponent(rep.id)), changefreq: 'daily', priority: 0.6 })),
            // A person's public stats page is crawlable only when they published a section; the private default is
            // never in the sitemap. The last modification is the snapshot they last computed.
            ...people.filter((p) => p && p.username).map((p) => ({
                loc: abs(`/u/${encodeURIComponent(p.username)}`), changefreq: 'weekly', priority: 0.5,
                ...(dayOf(p.generated_at) ? { lastmod: dayOf(p.generated_at) } : {}),
            })),
        ].map((p) => ({ ...p, ...(lastmod && !p.lastmod ? { lastmod } : {}) }));
        res.type('application/xml').set('Cache-Control', 'no-store').send(seo.sitemapXml(pages));
    });

    // The site as llms.txt describes it, shared by /llms.txt and /llms-full.txt (SEO-33).
    const llmsSite = () => ({
            name: SITE_NAME,
            summary: 'Every number on OpenVibe, honest: the network\'s open stats, The Rundown of what streamers talked about, every stream\'s after-show report, and the AI results Bench publishes.',
            details: 'The numbers and the write-ups are read from OpenVibe.Network, OpenVibe.Live and OpenVibe.Bench, cached in this process for a few minutes, and shown as the sources answer them. Nothing here is about a person.',
            markdown: true,
            base: site,
            sections: [
                { title: 'Start here', links: [
                    { title: 'OpenVibe.Report', url: abs('/'), note: 'the Report room' },
                    { title: 'Open numbers', url: abs('/stats'), note: 'page views, accounts and traffic for every OpenVibe site' },
                    { title: 'State of OpenVibe', url: abs('/state'), note: 'the week in dated numbers and topics, with a Markdown twin' },
                    { title: 'Open datasets', url: abs('/datasets'), note: 'daily page views/new accounts and public OpenVibe.Live streams/viewers as JSON and CSV under CC BY 4.0' },
                    { title: 'Who visits OpenVibe', url: abs('/traffic'), note: 'people and bots on every site, and who reads llms.txt, robots.txt and sitemaps' },
                    { title: 'Design health', url: abs('/design'), note: 'how closely each site follows the shared design kit, read from its code; per site at /design/<site>' },
                    { title: 'Glossary', url: abs('/glossary'), note: 'the OpenVibe terms whose official page lives on OpenVibe.Report, each with its summary and official page; JSON at /api/glossary' },
                    { title: 'The Rundown', url: 'https://openvibe.live/rundown', note: 'what streamers talked about, topic by topic (OpenVibe.Live is its canonical home)' },
                    { title: 'AI model comparison', url: 'https://openvibe.compare/ai', note: 'the leaderboard, ratings, prices and measured speed of every AI model now live on OpenVibe.Compare' },
                    { title: 'The AI Arena', url: 'https://openvibe.compare/arena', note: 'two anonymous answers to one prompt; your vote moves the ratings' },
                ] },
                // A JSON API is what an agent came for, not something to skip (AGT-5 review).
                { title: 'API', links: [
                    { title: 'Open stats (JSON)', url: abs('/api/v1/stats?days=7'), note: '?days=7, 30 or 90' },
                    { title: 'Open dataset (JSON)', url: abs('/datasets/network-daily.json?days=30'), note: 'daily page views and new accounts, CC BY 4.0' },
                    { title: 'Open dataset (CSV)', url: abs('/datasets/network-daily.csv?days=30'), note: 'the same table for spreadsheets' },
                    { title: 'OpenVibe.Live daily dataset (JSON)', url: abs('/datasets/live-daily.json?days=30'), note: 'public stream creators, stream hours and peak viewers per day, CC BY 4.0' },
                    { title: 'OpenVibe.Live daily dataset (CSV)', url: abs('/datasets/live-daily.csv?days=30'), note: 'the same Live table for spreadsheets' },
                    { title: 'Design health (JSON)', url: abs('/api/v1/design-health'), note: 'every site; /api/v1/design-health/<site> for one' },
                    { title: 'The Rundown (JSON)', url: abs('/api/v1/rundown') },
                    { title: 'Topics (JSON)', url: abs('/api/v1/rundown/topics') },
                    { title: 'New AI results (RSS)', url: 'https://openvibe.compare/ai/feed.xml' },
                    { title: 'New AI results (JSON)', url: abs('/api/v1/ai/results') },
                ] },
            ],
            optional: [
                { title: 'Feeds', url: abs('/feed.xml'), note: `RSS for new public agent reports; Atom at ${abs('/feed.atom')}` },
                { title: 'Sitemap', url: abs('/sitemap.xml') },
                { title: 'Full text for language models', url: abs('/llms-full.txt') },
                { title: 'Release metadata (JSON)', url: abs('/release.json') },
                { title: 'OpenVibe.Network', url: 'https://openvibe.network', note: 'the network and its open stats' },
                { title: 'OpenVibe.Live', url: 'https://openvibe.live', note: 'the streams, The Rundown and the after-show reports' },
            ],
        });
    const commandLine = () => `## Command line

Public JSON and Markdown with curl and jq:

\`\`\`sh
curl -fsS '${abs('/api/v1/stats?days=7')}' | jq '{pageviews: .totals.pageviews, sites: .totals.sites_open}'
curl -fsS '${abs('/api/v1/rundown')}' | jq '.on_air | length'
curl -fsS '${abs('/api/v1/design-health')}' | jq '.sites | length'
curl -fsS -H 'Accept: text/markdown' '${abs('/state')}' | head -20
\`\`\`
`;
    r.get('/llms.txt', (_req, res) => {
        res.type('text/plain').set('Cache-Control', CACHE).send(`${seo.llmsTxt(llmsSite())}\n${commandLine()}`);
    });
    // The same, in full (SEO-33): what the site is, then every page llms.txt lists with what it holds.
    r.get('/llms-full.txt', (_req, res) => {
        const d = llmsSite();
        res.type('text/plain').set('Cache-Control', CACHE).send(seo.llmsFull({
            site: d.name, summary: d.summary, base: abs('/'),
            sections: [
                { title: 'About', pages: [{ title: d.name, url: abs('/'), text: [d.summary, d.details].filter(Boolean).join('\n\n') }] },
                ...(d.sections || []).map((x) => ({ title: x.title, pages: (x.links || []).map((l) => ({ title: l.title, url: l.url, text: l.note || '' })) })),
                { title: 'Command line', pages: [{ title: 'curl and jq recipes', url: abs('/llms.txt'), text: commandLine().replace(/^## Command line\n\n/, '') }] },
            ],
        }));
    });

    return r;
}

module.exports = { createDiscoveryRoutes, DESCRIPTION, SITE_NAME };
