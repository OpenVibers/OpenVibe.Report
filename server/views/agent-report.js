'use strict';
const kit=require('openvibe-shared/kit');
const {layout,spark}=require('./index');
const {WHO}=require('../traffic/agents');
const {GROUPS}=require('../traffic/agent-report');
const {hosts}=require('../traffic/agent-routes');
const {asset}=require('../assets');
const e=kit.esc, enc=encodeURIComponent;
const exact=v=>v==null?'Unknown':new Intl.NumberFormat('en',{maximumFractionDigits:2}).format(v);
const compact=v=>v==null?'—':new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(v);
const glyph={ai:'spark',search:'search',seo:'chart',preview:'link',script:'code',own:'globe',other:'robot'};
const format={requests:compact,bytes:v=>v==null?'—':v>=1e9?exact(v/1e9)+' GB':v>=1e6?exact(v/1e6)+' MB':v>=1e3?exact(v/1e3)+' KB':exact(v)+' B',
    seconds:v=>v==null?'—':v>=3600?exact(v/3600)+' h':v>=60?exact(v/60)+' min':exact(v)+' s',
    error_pct:v=>v==null?'—':exact(v)+'%',change_pct:v=>v==null?'—':(v>0?'↑ ':v<0?'↓ ':'')+exact(Math.abs(v))+'%'};
const units={bytes:'bytes',seconds:'seconds',error_pct:'percent',change_pct:'percent'};
function number(v,key){return '<span class="ar-num" title="'+e(exact(v)+(v==null?'':' '+(units[key]||'')))+'" aria-label="'+e(exact(v)+(v==null?'':' '+(units[key]||'')))+'">'+e((format[key]||compact)(v))+'</span>';}
const metric=(name,key)=>[name,r=>number(r[key],key),key];
function table(title,columns,rows,cls=''){
    if(!rows?.length)return '<section><h2>'+e(title)+'</h2><p>No publishable counts in this window.</p></section>';
    return '<section><h2>'+e(title)+'</h2><div class="ar-table '+e(cls)+'" role="table" aria-label="'+e(title)+'"><div role="row" class="ar-head">'+columns.map(([s,_,key])=>'<span role="columnheader" class="ar-'+e(key||'label')+'">'+e(s)+'</span>').join('')+'</div>'+rows.map(row=>'<div role="row">'+columns.map(([s,fn,key])=>'<div role="cell" class="ar-'+e(key||'label')+'"><small aria-hidden="true">'+e(s)+'</small>'+fn(row)+'</div>').join('')+'</div>').join('')+'</div></section>';
}
function charts(data,groupHref,selected){
    if(!data.overview)return '';
    const o=data.overview, daily=o.daily||[], points=k=>daily.map(d=>({day:d.day,n:d[k]}));
    const cards=[['Requests by programs',o.requests,'requests'],['Data',o.bytes,'bytes'],['Agents seen',o.agents,'agents'],['Share beside browsers',o.share==null?null:Math.round(o.share*1000)/10,'share']];
    const tiles='<div class="ar-tiles">'+cards.map(([label,value,key])=>'<section class="rp-tile"><span>'+e(label)+'</span><b>'+ (key==='share'?number(value,'error_pct'):number(value,key))+'</b>'+
        (key==='agents'?'<span class="ar-quiet">'+e(o.new_agents)+' new this week</span>':'')+
        spark(key==='share'?daily.map(d=>({day:d.day,n:d.share==null?null:Math.round(d.share*1000)/10})):points(key),{preserve:true,label})+'</section>').join('')+'</div>';
    const W=720,H=166,max=Math.max(1,...daily.map(d=>d.requests)),bw=W/Math.max(1,daily.length);
    const bars=daily.map((d,i)=>{
        let y=H;
        return Object.keys(GROUPS).map(g=>{
            const n=d.groups[g]||0;if(!n)return '';
            const height=H*n/max;y-=height;
            return '<a href="'+e(groupHref(g))+'" tabindex="-1"><rect class="ar-stack-'+g+'" x="'+(i*bw+1).toFixed(2)+'" y="'+y.toFixed(2)+'" width="'+Math.max(1,bw-2).toFixed(2)+'" height="'+height.toFixed(2)+'"><title>'+e(d.day+' · '+GROUPS[g]+' · '+exact(n)+' requests')+'</title></rect></a>';
        }).join('');
    }).join('');
    return tiles+'<section class="ar-chart"><h2>Requests by day and group</h2>'+
        (daily.length?'<svg role="img" aria-label="Daily requests by group; select a group below to filter" viewBox="0 0 '+W+' '+H+'">'+bars+'</svg>':'<p>No publishable days in this window.</p>')+
        '<nav class="ar-legend" aria-label="Filter the agent list"><a href="'+e(groupHref(''))+'"'+(!selected?' aria-current="true"':'')+'>All groups</a>'+Object.entries(GROUPS).map(([g,label])=>'<a href="'+e(groupHref(g))+'"'+(selected===g?' aria-current="true"':'')+'><span class="ar-key ar-stack-'+g+'"></span>'+e(label)+'</a>').join('')+'</nav></section>';
}
function view(data,options,query={}){
    const {agent,api,template,staff}=options,title=staff?'Service traffic':template?'Who calls '+template:agent|| (api?'APIs and agent offers':'Agents and bots');
    const root=staff?(api?'/apis/staff':'/agents/staff/services'):agent?'/agents/'+enc(agent):api?'/apis':'/agents';
    const here=template?'/apis/'+enc(options.site)+'/'+enc(template):root;
    const link=(path,text)=>'<a href="'+e(path)+'">'+e(text)+'</a>';
    const params=new URLSearchParams();for(const k of ['days','site','kind','group','sort','q'])if(typeof query[k]==='string')params.set(k,query[k].slice(0,100));
    const url=(path,changes={})=>{const p=new URLSearchParams(params);for(const [k,v]of Object.entries(changes)){if(v)p.set(k,v);else p.delete(k);}return path+(p.size?'?'+p:'');};
    const apiHref=r=>url('/apis/'+enc(r.host)+'/'+enc(r.template));
    const agentHref=r=>url('/agents/'+enc(r.agent),{kind:r.agent==='Other program'?r.kind||r.who:query.kind});
    const groupHref=g=>url(here,{group:g,kind:''});
    const filters='<form action="'+e(here)+'" method="get" class="ar-filters" data-ar-filters><label>Search <input name="q" placeholder="Agent or API name" value="'+e(query.q||'')+'"></label>'+
        [['days','Period',[[1,'24 hours'],[7,'7 days'],[30,'30 days'],[90,'90 days']],data.days],
        ['site','Site',[['','All sites'],...[...hosts].sort().map(h=>[h,h])],query.site||''],
        ['kind','Kind',[['','All kinds'],...Object.entries(WHO).filter(([k])=>k!=='person')],query.kind||''],
        ['sort','Sort by',[['requests','Requests'],['agent','Name'],['maker','Maker'],['kind','Kind'],['verification','Verification'],['bytes','Data'],['seconds',"Our servers’ time"],['missing','Missing'],['refused','Refused'],['change','Change']],query.sort||'requests']]
        .map(([name,label,options,value])=>kit.selectRow({name,label,options,value})).join('')+
        kit.chips({name:'group',single:true,options:[['','All groups',!query.group],...Object.entries(GROUPS).map(([g,label])=>[g,label,g===query.group])]})+
        '<button type="submit">Apply</button></form><script src="'+e(asset('js/agent-report.js'))+'" defer></script>';
    const counts=[metric('Requests','requests'),metric('Data','bytes'),metric("Our servers’ time",'seconds'),metric('Missing','missing'),metric('Refused','refused')];
    const agentCols=[['Agent',r=>'<div class="ar-agent-name">'+(kit.icon(glyph[r.group]||'globe',{size:24})||'<span class="ar-glyph-letter" aria-hidden="true">'+e(r.agent.slice(0,1))+'</span>')+'<div>'+
        (staff?e(r.agent):link(agentHref(r),r.agent))+'<div class="ar-quiet">'+e(r.maker||WHO[r.kind]||r.kind)+(r.agent==='Other program'?' · '+e(WHO[r.kind]||r.kind):'')+(r.verification==='Verified'?' <span class="ar-verified">✓ Verified</span>':'')+'</div></div></div>','name'],
        metric('Requests','requests'),metric('Data','bytes'),metric("Our servers’ time",'seconds'),metric('Errors','error_pct'),metric('Change','change_pct'),
        ['Daily curve',r=>spark(r.daily,{preserve:true,label:'Requests by day'}),'curve']];
    const apiCols=[['Site · template',r=>(r.staff_only?e(r.host+' '+r.template)+' <span class="ar-quiet">Staff only</span>':link(apiHref(r),r.host+' '+r.template))+(r.documented?'':'<span class="ar-quiet">not in the docs</span>')],['Method · version',r=>e([r.method,r.version].filter(Boolean).join(' · ')||'—')],...counts,metric('Average ms','avg_ms'),metric('OK','ok'),metric('Redirects','redirects'),metric('Errors','errors')];
    const breakdown=(title,key,rows)=>table(title,[[title,r=>e(String(r[key]))],...counts],rows);
    const lists=()=>Object.entries(GROUPS).map(([g,label])=>{
        const rows=data.rows.filter(r=>r.group===g);if(!rows.length)return '';
        const t=table(label,agentCols,rows,'ar-agent-table');
        return ['script','own'].includes(g)&&query.group!==g&&!staff?'<details class="ar-fold"><summary>'+e(label)+' · '+rows.length+' rows</summary>'+t+'</details>':t;
    }).join('')||'<p>No publishable counts in this window.</p>';
    const description=agent&&data.rows[0] ? '<div class="ar-identity"><p>'+e(data.rows[0].maker||WHO[data.rows[0].kind]||'')+' · '+e(data.about||'')+'</p><p>'+e(data.verified_how||'')+
        (data.rows.some(r=>r.verification==='Verified')?' · ✓ Verified':'')+(data.rows[0].first_seen?' · First seen '+e(data.rows[0].first_seen)+' UTC':'')+
        (data.source?' · '+link(data.source,'Maker’s page'):'')+'</p></div>':'';
    const hours=(data.hours||[]).slice().sort((a,b)=>Number(a.hour)-Number(b.hour)), byHour=new Map(hours.map(x=>[Number(x.hour),x.requests]));
    const peakHour=Math.max(1,...byHour.values());
    const heat='<section><h2>UTC hours</h2><div class="ar-hours">'+Array.from({length:24},(_,i)=>'<span title="'+e(i+':00 UTC · '+exact(byHour.get(i))+' requests')+'" aria-label="'+e(i+':00 UTC · '+exact(byHour.get(i))+' requests')+'" class="'+(byHour.has(i)?'ar-hour-on':'')+'" style="--ar-heat:'+Math.round((byHour.get(i)||0)/peakHour*100)+'%">'+i+'</span>').join('')+'</div></section>';
    const sites=(data.sites||[]).filter(r=>r.requests>=10), small=(data.sites||[]).filter(r=>r.requests<10);
    const body='<div class="ar"><header class="rp-page-h"><p class="rp-kicker">Traffic</p><h1>'+e(title)+'</h1><p>Requests, not people. Counts from one to four are hidden. Verified marks independently confirmed callers; other names classify programs.</p><nav class="rp-tabs">'+link('/traffic','Traffic')+link('/agents','Agents')+link('/apis','APIs')+'</nav></header>'+
        description+(!api?charts(data,groupHref,query.group):'')+filters+'<p>'+e(data.from.slice(0,16).replace('T',' '))+' to '+e(data.until.slice(0,16).replace('T',' '))+' UTC. '+e(data.coverage)+'</p>'+
        '<nav class="ar-exports">'+link(url(here,{format:'csv'}),'CSV')+link(url(here,{format:'json'}),'JSON')+'</nav>'+
        (staff?'<p>The current source identifies the OpenVibe family, not an authenticated calling service. It does not establish which service called another. '+link('/apis/staff','Staff-only API split')+'</p>':'')+
        (api?table(title,[['Caller',r=>link(agentHref(r),r.agent)+(r.agent==='Other program'?' · '+e(WHO[r.who]||r.who):'')],...apiCols],data.rows):!agent?lists():'')+
        (staff?breakdown('Destination sites','host',data.destinations):'')+
        (agent?table('APIs and offers',apiCols,data.apis)+breakdown('Sites','host',sites)+(small.length?'<details class="ar-fold"><summary>Sites under ten requests</summary>'+breakdown('Smaller sites','host',small)+'</details>':'')+
            breakdown('Kinds of request','kind',data.kinds)+heat+breakdown('Published address families','family',data.families)+
            table('Responses by site',[['Site',r=>e(r.host)],metric('Rate limit (429)','limited'),metric('Sign-in required (401)','unsigned'),metric('Missing (404/410)','missing')],data.refusals)+
            '<p>Missing: 404 or 410. Refused: other 4xx. HTTP 429 indicates a rate limit; 401 means sign-in required. No source addresses are retained.</p>':'')+'</div>';
    return layout({title,description:'Aggregate traffic from named programs and their sanitized API use.',body,active:'/agents',path:here,numbers:true,robots:staff?'noindex, nofollow':undefined});
}
module.exports={view};
