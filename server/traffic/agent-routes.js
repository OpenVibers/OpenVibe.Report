'use strict';
// Only static labels from the shipped contract or a fixed API root can leave this module.
const { openapi } = require('openvibe-contracts');
const { ROWS } = require('./agents');
const { kindOf } = require('./paths');
// Our own services' route templates, by site, as their metrics name them (scripts/known-routes.js writes the file): the
// endpoints the contracts do not describe yet, so a call to one is named too. Values are ':id'; nothing here comes from
// a caller.
const known = require('./known-routes.json');
const origins = openapi.index();
const hosts = new Set([...origins.map(x => new URL(x.origin).hostname), ...Object.keys(known)]);
const knownParts = new Map(Object.entries(known).map(([host, list]) => [host, list.map(t => ({ template: t, parts: t.slice(1).split('/') }))
    .sort((a, b) => a.parts.filter(x => x === ':id').length - b.parts.filter(x => x === ':id').length)]));
const labels = new Set([...ROWS.map(x => x[0]), 'No user agent']);
const spec = new Map();
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE']);
const privateWord = /^(?:admin|staff|me|users?|auth|tokens?|settings|keys|internal|private|unlisted|accounts?|sessions?|messages?|members?|oauth|oidc|sso|fedcm|webhooks?)$/i;
const roots = new Set(['api', 'auth', 'internal', 'mcp', 'ws', 'graphql', 'oauth', 'oidc', 'sso', 'fedcm', 'beacon', 'rum', 'health', 'healthz', 'ready', 'metrics', 'webhook', 'webhooks', 'v1', 'v2', 'rpc', 'socket.io', 'events', 'cdn-cgi']);
const common = new Set(['/llms.txt','/llms-full.txt','/openapi.json','/sitemap.xml','/sitemap-index.xml','/robots.txt','/.well-known/agent.json','/.well-known/mcp.json','/feed.xml','/rss.xml','/atom.xml']);

function add(host, method, template, isPublic) {
    const route = { method, template, parts: template.slice(1).split('/'), isPublic };
    if (!spec.has(host)) spec.set(host, []);
    spec.get(host).push(route);
}
for (const { origin, service } of origins) {
    const host = new URL(origin).hostname;
    const doc = openapi.document(service);
    for (const [path, ops] of Object.entries(doc?.paths || {})) {
        if (kindOf('GET', path).kind !== 'api') continue;
        const template = path.replace(/\{[^{}\/]+\}/g, ':id');
        // Contract words, not arbitrary OpenAPI supplied by a caller. Never preserve literals that look like IDs.
        if (template.slice(1).split('/').some(s => s !== ':id' && !/^[a-zA-Z][a-zA-Z0-9._~-]{0,39}$/.test(s))) continue;
        for (const [key, op] of Object.entries(ops || {})) {
            const method = key.toUpperCase();
            if (!methods.has(method)) continue;
            const access = op?.['x-openvibe-visibility'];
            add(host, method, template, Array.isArray(access) && access.length === 1 && access[0] === 'public');
        }
    }
}
for (const path of ['/api/v1/stats','/api/v1/traffic','/api/v1/rundown','/api/v1/rundown/topics','/api/v1/rundown/t/:id','/api/v1/ai/results','/api/v1/agents','/api/v1/apis']) add('openvibe.report', 'GET', path, true);
for (const routes of spec.values()) routes.sort((a,b) => a.parts.filter(x=>x===':id').length-b.parts.filter(x=>x===':id').length);

function dimension(host, rawMethod, raw) {
    if (!hosts.has(host) || typeof raw !== 'string' || raw.length > 8192) return null;
    const path=raw.split(/[?#]/,1)[0];
    const method=methods.has(rawMethod) ? rawMethod : 'OTHER';
    const m=method==='HEAD'?'GET':method;
    if (m==='GET' && common.has(path)) return {template:path,method,version:'',documented:true,staffOnly:false};
    if (host==='openvibe.services' && path==='/mcp' && (m==='POST'||m==='GET')) return {template:'/mcp',method,version:'',documented:true,staffOnly:false};
    if (!path.startsWith('/') || kindOf(method,path).kind!=='api') return null;
    const original=path.slice(1).replace(/\/$/,'').split('/');
    let unsafe=false;
    const parts=original.map(s=>{
        try { const d=decodeURIComponent(s); if (/[\\/\x00-\x1f%]/.test(d) || d==='.' || d==='..' || !d) unsafe=true; return d; }
        catch { unsafe=true; return ''; }
    });
    let privatePath=unsafe || parts.some(s=>privateWord.test(s)) || /^\/events\/stream(?:\/|$)/i.test(path);
    const routes=spec.get(host)||[];
    const matches=r=>r.parts.length===parts.length && r.parts.every((s,i)=>s===parts[i] || s===':id');
    const hit=!unsafe && routes.find(r=>r.method===m && matches(r));
    if(hit) return {template:hit.template,method,version:hit.template.match(/^\/api\/(v\d{1,2})(?:\/|$)/)?.[1]||'',documented:true,staffOnly:privatePath||!hit.isPublic};
    if(!unsafe && routes.some(r=>!r.isPublic && matches(r))) privatePath=true;
    const own=!unsafe && (knownParts.get(host)||[]).find(matches);
    if(own) return {template:own.template,method,version:own.template.match(/^\/api\/(v\d{1,2})(?:\/|$)/)?.[1]||'',documented:false,staffOnly:privatePath};
    // Undocumented endpoints keep only the fixed root and a literal prefix from the local route grammar.
    // Once the grammar reaches a parameter or no longer matches, all remaining components are opaque.
    const root=parts[0]?.toLowerCase();
    const prefix=[roots.has(root)?root:':value'];
    if(root==='api' && ['v1','v2'].includes(parts[1])) prefix.push(parts[1]);
    if(!unsafe) {
        for(let n=prefix.length;n<parts.length && n<16;n++) {
            if(!routes.some(r=>r.parts.length>n && r.parts.slice(0,n+1).every((word,i)=>word!==':id' && word===parts[i]))) break;
            prefix.push(parts[n]);
        }
    }
    const count=Math.min(16,Math.max(prefix.length,parts.length));
    const template='/'+prefix.concat(Array(count-prefix.length).fill(':value')).join('/');
    return {template,method,version:prefix[0]==='api' && ['v1','v2'].includes(prefix[1])?prefix[1]:'',documented:false,staffOnly:privatePath};
}
function cap(known,template) {
    if(known.has(template)) return template;
    if(known.size>=200) return '/…';
    known.add(template);return template;
}
module.exports={dimension,cap,hosts,labels};
