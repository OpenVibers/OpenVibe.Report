'use strict';
// Only reviewed public operations: strings in log lines can select a label, never supply one.
const {openapi} = require('openvibe-contracts');
const {ROWS} = require('./agents');
const hosts = new Set(openapi.index().map(x => new URL(x.origin).hostname));
const labels = new Set(ROWS.map(x => x[0]));
const spec = new Map();
function add(host, method, template) {
    if (!spec.has(host)) spec.set(host,new Map());
    const paths=spec.get(host), key=method+' '+template.split('/').length;
    const parts=template.split('/');
    const routes=paths.get(key)||[]; routes.push({parts,template}); paths.set(key,routes);
}
// Only endpoints that are *exclusively* public. Never incorporate arbitrary untrusted OpenAPI documents.
const origins = openapi.index();
for (const {origin,service} of origins) {
    const host=new URL(origin).hostname;
    const doc=openapi.document(service);
    for (const [path,ops] of Object.entries(doc?.paths||{})) {
        if(!/^\/api\//.test(path) || /\/(?:admin|staff|me|users?|auth|tokens?|settings|keys|internal|private|unlisted|accounts?|sessions?|messages?|members?|events\/stream)(?:\/|$)/i.test(path)) continue;
        const access=ops.get?.['x-openvibe-visibility'];
        if(Array.isArray(access) && access.length===1 && access[0]==='public') add(host,'GET',path.replace(/\{[^{}\/]+\}/g,':id'));
    }
}
for(const path of ['/api/v1/stats','/api/v1/traffic','/api/v1/rundown','/api/v1/rundown/topics','/api/v1/rundown/t/:id','/api/v1/ai/results','/api/v1/agents','/api/v1/apis']) add('openvibe.report','GET',path);
for(const methods of spec.values())for(const routes of methods.values()) routes.sort((a,b)=>a.parts.filter(x=>x===':id').length-b.parts.filter(x=>x===':id').length);
const common = new Set(['/llms.txt','/llms-full.txt','/openapi.json','/sitemap.xml','/sitemap-index.xml','/robots.txt','/.well-known/agent.json','/.well-known/mcp.json','/feed.xml','/rss.xml','/atom.xml']);
function dimension(host,method,raw) {
    if(!hosts.has(host)||typeof raw!=='string') return null;
    const p=raw.split('?',1)[0], m=method==='HEAD'?'GET':method;
    let template;
    if(m==='GET' && common.has(p)) template=p;
    else if(host==='openvibe.services' && p==='/mcp' && (m==='POST'||m==='GET')) template='/mcp';
    else if(m==='GET' && p.startsWith('/api/') && p.length<=2048) {
        const parts=p.split('/');
        const all=spec.get(host)?.get(m+' '+parts.length)||[];
        const hit=all.find(r=>r.parts.every((s,i)=>s===parts[i] || (s===':id' && /^[a-zA-Z0-9_@.~-]+$/.test(parts[i]) && !['.','..'].includes(parts[i]))));
        if(hit) template=hit.template;
    }
    if(!template) return null;
    return {template,method,version:template.match(/^\/api\/(v\d+)\//)?.[1]||''};
}
function cap(known,template) {
    if(known.has(template)) return template;
    if(known.size>=200) return '/…';
    known.add(template);return template;
}
module.exports={dimension,cap,hosts,labels};
