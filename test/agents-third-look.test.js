'use strict';
const assert=require('node:assert/strict');
const {parseHTML}=require('linkedom');
const {view}=require('../server/views/agent-report');
const {data,apiData,detailData,apiRow}=require('./helpers/agents-third-look');
const {report}=require('../server/traffic/agent-report');
const query={days:'7',site:'openvibe.report',sort:'requests',group:'ai',q:'fixture'};
const doc=parseHTML(view(data(),{},query)).document;
const api=parseHTML(view(apiData(),{api:true},query)).document;
const cases=[];function check(name,fn){try{fn();console.log(name+': pass');}catch(err){cases.push(name+': '+err.message);}}
check('one group legend on each page',()=>{for(const d of [doc,api]){assert.equal(d.querySelectorAll('.ar-legend').length,1);assert.equal(d.querySelectorAll('.ar-filters .ovk-chips').length,0);assert.equal(d.querySelector('input[type=hidden][name=group]').value,'ai');const active=d.querySelector('.ar-legend [aria-current]');assert.match(active.textContent,/AI crawlers/);const p=new URL(active.getAttribute('href'),'https://example.invalid').searchParams;assert.equal(p.get('q'),'fixture');assert.equal(p.get('site'),'openvibe.report');assert.equal(p.get('group'),'ai');}});
check('stable non-trending filter placeholder',()=>{for(const d of [doc,api]){const input=d.querySelector('.ar-filters input[name=q]');assert.equal(input.getAttribute('placeholder'),'Agent or API name');assert.equal(input.getAttribute('data-ov-trending'),'off');}});
check('one confirmed row and fold claims without combining evidence',()=>{const rows=[...doc.querySelectorAll('.ar-agent-line')];const primary=rows.filter(r=>r.querySelector('.ar-name')?.textContent.includes('ChatGPT-User'));assert.equal(primary.length,1);assert.match(primary[0].querySelector('.ar-name').textContent,/✓ Verified/);assert.match(primary[0].querySelector('.ar-requests .ar-num').getAttribute('title'),/^9,046/);const fold=primary[0].nextElementSibling.querySelector('details');assert.ok(fold&&!fold.hasAttribute('open'));assert.match(fold.querySelector('summary').textContent,/318 more claim this name/);assert.match(fold.textContent,/Not verified/);assert.match(fold.textContent,/Claim failed/);assert.match(fold.textContent,/requests, not people/i);assert.equal(rows.filter(r=>r.querySelector('.ar-name')?.textContent.includes('Other program')).length,2,'different unnamed kinds stay separate');assert.doesNotMatch(rows.find(r=>r.querySelector('.ar-name')?.textContent.includes('Claude-User')).textContent,/✓ Verified/);});
check('large change uses a true rounded multiple',()=>{const changes=[...doc.querySelectorAll('.ar-agent-line .ar-change_pct .ar-num')];assert.ok(changes.some(x=>x.textContent==='×180'));assert.ok(changes.some(x=>x.textContent==='↑ 1,000%'));assert.ok(changes.some(x=>x.textContent==='—'));assert.ok(changes.some(x=>x.textContent==='0%'));assert.doesNotMatch(doc.querySelector('.ar-agent-table').textContent,/17,992%/);});
check('endpoint rows aggregate by method/site/name and keep caller links',()=>{
    const rows=[...api.querySelectorAll('.ar-api-table > [role=row]:not(.ar-head)')];assert.equal(rows.length,3,'four callers = one GET endpoint, different method/site stay distinct');
    const r=rows[0];assert.equal(r.querySelector('.ar-endpoint-line').textContent,'GET /api/frame/online');assert.equal(r.querySelector('.ar-site').textContent,'openvibe.report');
    assert.match(r.querySelector('.ar-requests .ar-num').getAttribute('title'),/^350/);assert.equal(r.querySelector('.ar-bytes .ar-num').textContent,'35 KB');assert.equal(r.querySelector('.ar-avg_ms .ar-num').textContent,'10');assert.equal(r.querySelector('.ar-errors .ar-num').textContent,'0');assert.equal(r.querySelector('.ar-change_pct .ar-num').textContent,'↑ 250%');
    assert.deepEqual([...r.querySelectorAll('.ar-callers a')].map(a=>a.getAttribute('href').split('?')[0]),['/agents/ChatGPT-User','/agents/Claude-User','/agents/GPTBot']);
    const link=new URL(r.querySelector('.ar-endpoint-link').getAttribute('href'),'https://example.invalid');assert.equal(link.pathname,'/apis/openvibe.report/%2Fapi%2Fframe%2Fonline');assert.equal(link.searchParams.get('method'),'GET');assert.equal(link.searchParams.has('q'),false,'detail may show every caller');
    assert.equal(rows[1].querySelector('.ar-errors .ar-num').textContent,'—','unknown error count stays unknown');assert.equal(rows[1].querySelector('.ar-change_pct .ar-num').textContent,'—','no baseline is not zero');
    const detail=parseHTML(view(apiData(),{api:true,site:'openvibe.report',template:'/api/frame/online'},{method:'GET'})).document;assert.equal(detail.querySelectorAll('.ar-table [role=row]:not(.ar-head)').length,6,'detail keeps supplied per-caller rows, not top three');
});
check('single agent omits redundant controls and empty sections',()=>{
    const d=parseHTML(view(detailData(),{agent:'ChatGPT-User'},{})).document;assert.equal(d.querySelectorAll('.ar-tiles .rp-tile').length,3);assert.equal(d.querySelector('.ar-legend'),null);assert.equal(d.querySelector('select[name=kind]'),null);assert.equal(d.querySelector('.ar-about').previousElementSibling.tagName,'H1');assert.match(d.querySelector('.ar-about').textContent,/Publisher’s public address ranges/);
    assert.ok(![...d.querySelectorAll('.ar>section h2')].some(h=>/Sites|Responses by site|UTC hours|Kinds of request|Published address families|APIs and offers/.test(h.textContent)));const empty=parseHTML(view({...data(),rows:[],overview:{...data().overview,requests:null}},{})).document;assert.match(empty.querySelector('.ar').textContent,/Nothing counted yet/);assert.equal(empty.querySelector('.ar-chart'),null);
    const emptyApi=parseHTML(view({...apiData(),rows:[]},{api:true},{})).document;assert.match(emptyApi.querySelector('.ar').textContent,/Nothing counted yet/);assert.equal(emptyApi.querySelector('.ar-table'),null);
});
// SQL is never sent to a real database. The mock returns only rows selected by the generated predicates.
const raw=(agent,n,extra={})=>({...apiRow(agent,n,extra),ms:n*10,limited:0,unsigned:0});
const current=[raw('ChatGPT-User',150),raw('Claude-User',100),raw('OpenVibe',50,{who:'own'}),raw('GPTBot',10,{method:'POST'})], prior=[raw('ChatGPT-User',50),raw('Claude-User',50)];
function store(split='2026-01-01T00:00:00Z'){
    const calls=[];let routeReads=0;
    return {now:()=>Date.parse('2026-12-26T12:00:00Z'),calls,db:{prepare(sql){return {get:async()=>({starts_at:split}),all:async(...params)=>{calls.push({sql,params});if(!sql.includes('report_agent_api_hours'))return [];let data=(routeReads++?prior:current).slice();if(sql.includes("who<>'own'"))data=data.filter(r=>r.who!=='own');if(sql.includes("who IN ('own')"))data=data.filter(r=>r.who==='own');if(sql.includes('method=?'))data=data.filter(r=>r.method===params.at(-1));return data;}};}}};
}
(async()=>{
    const s=store(), all=await report(s,{days:'7'},{api:true,html:true});assert.equal(all.rows.length,3);assert.ok(all.rows.every(r=>r.who!=='own'));assert.equal(all.previousRows.length,2);assert.ok(s.calls.some(x=>x.sql.includes("who<>'own'")));
    const own=await report(store(),{group:'own'},{api:true,html:true});assert.deepEqual(own.rows.map(r=>r.agent),['OpenVibe']);
    const json=await report(store(),{},{api:true});assert.ok(json.rows.some(r=>r.agent==='OpenVibe'));assert.equal(Object.hasOwn(json,'previousRows'),false,'public per-caller API stays unchanged');
    const search=await report(store(),{q:'ChatGPT-User'},{api:true,html:true});assert.deepEqual(search.rows.map(r=>r.agent),['ChatGPT-User','Claude-User'],'search matches an endpoint but keeps all eligible callers');
    const detail=await report(store(),{method:'GET'},{api:true,html:true,site:'openvibe.report',template:'/api/frame/online'});assert.ok(detail.rows.every(r=>r.method==='GET'));assert.deepEqual(detail.rows.map(r=>r.agent),['ChatGPT-User','Claude-User']);
    const unknown=await report(store('2026-12-26T00:00:00Z'),{days:'7'},{api:true,html:true});assert.equal(unknown.previousRows,null,'incomplete baseline is unknown');
    console.log('endpoint scope, search, method and previous coverage: pass');assert.deepEqual(cases,[]);
})().catch(e=>{console.error(e);process.exitCode=1;});
