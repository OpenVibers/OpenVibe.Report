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
check('a long list shows its biggest rows and one press for the rest',()=>{
    const many={...apiData(),rows:Array.from({length:100},(_,i)=>apiRow('GPTBot',1000-i,{template:'/api/v1/things/'+String.fromCharCode(97+i%26)+'x'.repeat(1+Math.floor(i/26))}))};
    const rows=d=>d.querySelectorAll('.ar-api-table > [role=row]:not(.ar-head)').length;
    const short=parseHTML(view(many,{api:true},{days:'7'})).document, more=short.querySelector('.ar-more a');
    assert.equal(rows(short),40);assert.equal(more.textContent,'Show all 100');
    const next=new URL(more.getAttribute('href'),'https://example.invalid');assert.equal(next.searchParams.get('all'),'1');assert.equal(next.searchParams.get('days'),'7');
    const full=parseHTML(view(many,{api:true},{days:'7',all:'1'})).document;assert.equal(rows(full),100);assert.equal(full.querySelector('.ar-more'),null);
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
// Inert synthetic rows. Each generated predicate is applied in order, so an excluded row can never reappear.
function scoped(rows){
    return {now:()=>Date.parse('2026-12-26T12:00:00Z'),db:{prepare(sql){return {get:async()=>({starts_at:'2026-01-01T00:00:00Z'}),all:async(...params)=>{
        if(!sql.includes('report_agent_api_hours'))return [];
        const pars=params.slice(2);
        const tests=sql.slice(sql.indexOf(' WHERE ')+7).split(' GROUP BY ')[0].split(' AND ').map(c=>{
            if(c==="who<>'own'")return r=>r.who!=='own';
            const group=/^who IN \((.+)\)$/.exec(c);if(group){const list=group[1].split(',').map(x=>x.slice(1,-1));return r=>list.includes(r.who);}
            const eq=/^(agent|host|who|template|method)=\?$/.exec(c);if(eq){const v=pars.shift();return r=>r[eq[1]]===v;}
            return ()=>true;
        });
        return rows.filter(r=>tests.every(t=>t(r)));
    }};}}};
}
async function explicitKindAndMethodExport(){
    const kinds=[raw('ChatGPT-User',15),raw('OpenVibe',15,{who:'own'})];
    assert.deepEqual((await report(scoped(kinds),{kind:'own'},{api:true,html:true})).rows.map(r=>[r.agent,r.requests]),[['OpenVibe',15]],'explicit OpenVibe Kind shows own as the main rows');
    assert.deepEqual((await report(scoped(kinds),{},{api:true,html:true})).rows.map(r=>r.agent),['ChatGPT-User'],'default page leaves own out');
    assert.deepEqual((await report(scoped(kinds),{group:'own'},{api:true,html:true})).rows.map(r=>[r.agent,r.requests]),[['OpenVibe',15]],'own group control');
    const html=parseHTML(view(await report(scoped(kinds),{kind:'own'},{api:true,html:true}),{api:true},{kind:'own'})).document;
    assert.match(html.querySelector('.ar-api-table').textContent,/OpenVibe/);
    // One endpoint: public GET 15, POST 20, own GET 25. The page and its exports must cover the same rows.
    const rows=[raw('ChatGPT-User',15),raw('GPTBot',20,{method:'POST'}),raw('OpenVibe',25,{who:'own'})];
    const {mount}=require('../server/http/agent-report');const routes={};mount({get:(path,fn)=>{routes[path]=fn;}},{store:scoped(rows)});
    const call=async query=>{const res={headers:{},code:200,set(k,v){this.headers[k]=v;return this;},status(c){this.code=c;return this;},type(t){this.kind=t;return this;},send(b){this.body=b;return this;},json(b){this.body=b;return this;}};
        await routes['/apis/:site/:template']({params:{site:'openvibe.report',template:'/api/frame/online'},query},res);assert.equal(res.code,200);return res;};
    const page=parseHTML((await call({method:'GET'})).body).document;
    const shown=[...page.querySelectorAll('.ar-table [role=row]:not(.ar-head)')].map(r=>r.textContent);assert.equal(shown.length,1);assert.match(shown[0],/ChatGPT-User/);
    const links=Object.fromEntries([...page.querySelectorAll('.ar-exports a')].map(a=>[a.textContent,new URL(a.getAttribute('href'),'https://example.invalid')]));
    const exported=Object.fromEntries(links.JSON.searchParams);assert.equal(exported.method,'GET');
    assert.deepEqual((await call(exported)).body.rows.map(r=>[r.agent,r.method,r.requests]),[['ChatGPT-User','GET',15]],'JSON export keeps the selected scope');
    const csv=(await call(Object.fromEntries(links.CSV.searchParams))).body;assert.match(csv,/ChatGPT-User/);assert.doesNotMatch(csv,/GPTBot|OpenVibe/,'CSV export keeps the selected scope');
    const legacy=(await call({format:'json'})).body;assert.deepEqual(legacy.rows.map(r=>r.requests).sort((a,b)=>a-b),[15,20,25],'no method keeps the legacy per-caller shape');assert.equal(Object.hasOwn(legacy,'previousRows'),false);
    assert.deepEqual((await call({format:'json',method:'get'})).body.rows.length,3,'an invalid method is ignored, not applied');
    // A method-name search on an endpoint page: the page and both linked exports answer with the same rows.
    for(const [method,agent,n] of [['GET','ChatGPT-User',15],['POST','GPTBot',20]])for(const q of [method,agent]){
        const res=await call({method,q});const searched=parseHTML(res.body).document;
        const lines=[...searched.querySelectorAll('.ar-table [role=row]:not(.ar-head)')].map(r=>r.textContent);assert.equal(lines.length,1,method+' q='+q+' page');assert.match(lines[0],new RegExp(agent));
        const out=Object.fromEntries([...searched.querySelectorAll('.ar-exports a')].map(a=>[a.textContent,Object.fromEntries(new URL(a.getAttribute('href'),'https://example.invalid').searchParams)]));
        assert.equal(out.JSON.q,q);assert.equal(out.JSON.method,method);
        const j=await call(out.JSON);assert.equal(j.code,200);assert.deepEqual(j.body.rows.map(r=>[r.agent,r.method,r.requests]),[[agent,method,n]],method+' q='+q+' JSON export');
        const c=await call(out.CSV);assert.equal(c.code,200);assert.equal(c.kind,'text/csv');const body=c.body.trim().split('\r\n');assert.equal(body.length,2,method+' q='+q+' CSV export');assert.match(body[1],new RegExp(agent));
    }
    assert.deepEqual((await call({format:'json',q:'ChatGPT'})).body.rows.map(r=>r.agent),['ChatGPT-User'],'no method: caller-name search unchanged');
}
(async()=>{
    const s=store(), all=await report(s,{days:'7'},{api:true,html:true});assert.equal(all.rows.length,3);assert.ok(all.rows.every(r=>r.who!=='own'));assert.equal(all.previousRows.length,2);assert.ok(s.calls.some(x=>x.sql.includes("who<>'own'")));
    const own=await report(store(),{group:'own'},{api:true,html:true});assert.deepEqual(own.rows.map(r=>r.agent),['OpenVibe']);
    const json=await report(store(),{},{api:true});assert.ok(json.rows.some(r=>r.agent==='OpenVibe'));assert.equal(Object.hasOwn(json,'previousRows'),false,'public per-caller API stays unchanged');
    const search=await report(store(),{q:'ChatGPT-User'},{api:true,html:true});assert.deepEqual(search.rows.map(r=>r.agent),['ChatGPT-User','Claude-User'],'search matches an endpoint but keeps all eligible callers');
    const detail=await report(store(),{method:'GET'},{api:true,html:true,site:'openvibe.report',template:'/api/frame/online'});assert.ok(detail.rows.every(r=>r.method==='GET'));assert.deepEqual(detail.rows.map(r=>r.agent),['ChatGPT-User','Claude-User']);
    const unknown=await report(store('2026-12-26T00:00:00Z'),{days:'7'},{api:true,html:true});assert.equal(unknown.previousRows,null,'incomplete baseline is unknown');
    console.log('endpoint scope, search, method and previous coverage: pass');
    await explicitKindAndMethodExport();console.log('explicit-kind-and-method-export: pass');
    assert.deepEqual(cases,[]);
})().catch(e=>{console.error(e);process.exitCode=1;});
