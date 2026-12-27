'use strict';
const kit=require('openvibe-shared/kit');
const {layout,spark}=require('./index');
const {WHO}=require('../traffic/agents');
const {hosts}=require('../traffic/agent-routes');
const e=kit.esc, enc=encodeURIComponent;
function table(title,columns,rows){
    if(!rows.length)return '<section><h2>'+e(title)+'</h2><p>No publishable counts in this window.</p></section>';
    return '<section><h2>'+e(title)+'</h2><div class="ar-table" role="table" aria-label="'+e(title)+'"><div role="row" class="ar-head">'+columns.map(([s])=>'<span role="columnheader">'+e(s)+'</span>').join('')+'</div>'+rows.map(row=>'<div role="row">'+columns.map(([s,fn])=>'<div role="cell"><small aria-hidden="true">'+e(s)+'</small>'+fn(row)+'</div>').join('')+'</div>').join('')+'</div></section>';
}
function f(v){return v==null?'—':new Intl.NumberFormat('en',{maximumFractionDigits:3}).format(v);}
const metric=(name,key)=>[name,r=>e(f(r[key]))];
function view(data,options,query={}){
    const {agent,api,template,staff}=options,title=staff?'Service traffic':template?'Who calls '+template:agent|| (api?'APIs and agent offers':'Agents and bots');
    const root=staff?'/agents/staff/services':agent?'/agents/'+enc(agent):api?'/apis':'/agents';
    const here=template?'/apis/'+enc(options.site)+'/'+enc(template):root;
    const link=(path,text)=>'<a href="'+e(path)+'">'+e(text)+'</a>';
    const params=new URLSearchParams();for(const k of ['days','site','kind','sort','q'])if(typeof query[k]==='string')params.set(k,query[k].slice(0,100));
    const carry=params.size?'?'+params:'';
    const apiHref=r=>'/apis/'+enc(r.host)+'/'+enc(r.template)+carry;
    const filters='<form method="get" class="ar-filters"><label>Search <input name="q" value="'+e(query.q||'')+'"></label>'+
        [['days','Period',[[1,'24 hours'],[7,'7 days'],[30,'30 days'],[90,'90 days']],data.days],
        ['site','Site',[['','All sites'],...[...hosts].sort().map(h=>[h,h])],query.site||''],
        ['kind','Kind',[['','All kinds'],...Object.entries(WHO).filter(([k])=>!['person','own'].includes(k))],query.kind||''],
        ['sort','Sort by',['requests','agent','maker','kind','verification','bytes','seconds','missing','refused','change'].map(k=>[k,k]),query.sort||'requests']]
        .map(([key,label,values,sel])=>'<label>'+e(label)+' <select name="'+key+'">'+values.map(([v,l])=>'<option value="'+e(String(v))+'"'+(String(v)===String(sel)?' selected':'')+'>'+e(l)+'</option>').join('')+'</select></label>').join('')+'<button>Apply</button></form>';
    const counts=[metric('Requests','requests'),['GB',r=>e(f(r.bytes/1e9))],metric('Server seconds','seconds'),metric('Missing','missing'),metric('Refused','refused')];
    const agentCols=[['Agent',r=>(staff?e(r.agent):link('/agents/'+enc(r.agent)+carry,r.agent))+(r.maker?' · '+e(r.maker):'')+'<br>'+e(WHO[r.kind]||r.kind)+' · '+e(r.verification)+(r.activity?'<br>'+e(r.activity):'')],...counts, ['Change',r=>e(f(r.change))+spark(r.daily,{preserve:true,label:'Requests by day'})]];
    const apiCols=[['Site · template',r=>link(apiHref(r),r.host+' '+r.template)],['Method · version',r=>e([r.method,r.version].filter(Boolean).join(' · ')||'—')],...counts,metric('Average ms','avg_ms'),metric('OK','ok'),metric('Redirects','redirects'),metric('Errors','errors')];
    const breakdown=(title,key,rows)=>table(title,[[title,r=>e(String(r[key]))],...counts],rows);
    const body='<div class="ar"><header class="rp-page-h"><p class="rp-kicker">Traffic</p><h1>'+e(title)+'</h1><p>Well-behaved crawlers are welcome. These are request counts, not people. Counts from one to four are hidden.</p><nav class="rp-tabs">'+link('/traffic','Traffic')+link('/agents','Agents')+link('/apis','APIs')+'</nav></header>'+
        filters+'<p>'+e(data.from.slice(0,16).replace('T',' '))+' to '+e(data.until.slice(0,16).replace('T',' '))+' UTC. '+e(data.coverage)+'</p>'+
        (staff?'<p>The current source identifies the OpenVibe family, not an authenticated calling service. It does not establish which service called another.</p>':'')+
        (api?table(title,template?[['Agent',r=>link('/agents/'+enc(r.agent)+carry,r.agent)],...apiCols]:apiCols,data.rows):table('Agents in this window',agentCols,data.rows))+
        (staff?breakdown('Destination sites','host',data.destinations):'')+
        (template?table('Total across agents',apiCols,data.totals):'')+
        (agent?'<p>'+e(data.about||'')+' '+(data.source?link(data.source,'Maker’s crawler documentation'):'')+'</p>'+table('APIs and offers',apiCols,data.apis)+
            breakdown('Sites','host',data.sites)+breakdown('Kinds of request','kind',data.kinds)+breakdown('UTC hours','hour',data.hours)+breakdown('Published address families','family',data.families)+
            table('Responses by site',[['Site',r=>e(r.host)],metric('Rate limit (429)','limited'),metric('Sign-in required (401)','unsigned'),metric('Missing (404/410)','missing')],data.refusals)+
            table('Daily traffic',[['UTC day',r=>e(r.day)],metric('Requests','n'),metric('Bytes','bytes')],data.rows.flatMap(r=>r.daily))+
            '<p>Missing: 404 or 410. Refused: other 4xx. HTTP 429 indicates a rate limit; 401 means sign-in required. No source addresses are retained.</p>':'')+
        (template?'<p>'+link('https://'+options.site+(options.site==='openvibe.report'?'/developers':'/openapi.json'),'Public API documentation')+'</p>':'')+'</div>';
    return layout({title,description:'Aggregate traffic from known agents, and their use of documented public APIs.',body,active:'/agents',path:here,numbers:true,robots:staff?'noindex, nofollow':undefined});
}
module.exports={view};
