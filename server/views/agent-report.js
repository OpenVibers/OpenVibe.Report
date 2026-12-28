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
// Change is a percentage increase: current/prior = 1 + change/100. Use two significant digits for large multiples.
const multiple=v=>'×'+new Intl.NumberFormat('en',{maximumSignificantDigits:2}).format(1+v/100);
const glyph={ai:'spark',search:'search',seo:'chart',preview:'link',script:'code',own:'globe',other:'robot'};
const format={requests:compact,bytes:v=>v==null?'—':v>=1e9?exact(v/1e9)+' GB':v>=1e6?exact(v/1e6)+' MB':v>=1e3?exact(v/1e3)+' KB':exact(v)+' B',
    seconds:v=>v==null?'—':v>=3600?exact(v/3600)+' h':v>=60?exact(v/60)+' min':exact(v)+' s',
    error_pct:v=>v==null?'—':exact(v)+'%',change_pct:v=>v==null?'—':v>1000?multiple(v):(v>0?'↑ ':v<0?'↓ ':'')+exact(Math.abs(v))+'%'};
const units={bytes:'bytes',seconds:'seconds',error_pct:'percent',change_pct:'percent'};
function number(v,key){return '<span class="ar-num" title="'+e(exact(v)+(v==null?'':' '+(units[key]||'')))+'" aria-label="'+e(exact(v)+(v==null?'':' '+(units[key]||'')))+'">'+e((format[key]||compact)(v))+'</span>';}
const metric=(name,key)=>[name,r=>number(r[key],key),key];
function table(title,columns,rows,cls='',after=null){
    if(!rows?.length)return '';
    return '<section><h2>'+e(title)+'</h2><div class="ar-table '+e(cls)+'" role="table" aria-label="'+e(title)+'"><div role="row" class="ar-head">'+columns.map(([s,_,key])=>'<span role="columnheader" class="ar-'+e(key||'label')+'">'+e(s)+'</span>').join('')+'</div>'+rows.map(row=>'<div role="row"'+(after?' class="ar-agent-line"':'')+'>'+columns.map(([s,fn,key])=>'<div role="cell" class="ar-'+e(key||'label')+'"><small aria-hidden="true">'+e(s)+'</small>'+fn(row)+'</div>').join('')+'</div>'+(after?after(row):'')).join('')+'</div></section>';
}
function legend(groupHref,selected){
    return '<nav class="ar-legend" aria-label="Filter the agent list"><a href="'+e(groupHref(''))+'"'+(!selected?' aria-current="true"':'')+'>All groups</a>'+Object.entries(GROUPS).map(([g,label])=>'<a href="'+e(groupHref(g))+'"'+(selected===g?' aria-current="true"':'')+'><span class="ar-key ar-stack-'+g+'" aria-hidden="true"></span>'+e(label)+'</a>').join('')+'</nav>';
}
// Rows are already privacy-thresholded public aggregates. Keep each verification status separate; a claim is
// not evidence of the verified caller. The generic Other program bucket is not a name shared by one identity.
function agentRows(rows){
    const buckets=new Map();
    for(const r of rows){
        const key=r.agent==='Other program'?r:JSON.stringify([r.agent,r.kind]);
        if(!buckets.has(key))buckets.set(key,[]);
        buckets.get(key).push(r);
    }
    const result=[];
    for(const bucket of buckets.values()){
        const verified=bucket.filter(r=>r.verification==='Verified');
        const primary=verified[0]||bucket[0];
        result.push({...primary,claims:bucket.filter(r=>r!==primary&&r.verification!=='Verified'),index:rows.indexOf(primary)});
        for(const other of verified.slice(1))result.push({...other,claims:[],index:rows.indexOf(other)});
    }
    return result.sort((a,b)=>a.index-b.index);
}
function claimsOf(row){
    if(!row.claims.length)return '';
    const total=row.claims.reduce((sum,r)=>sum+r.requests,0);
    const label=total?exact(total)+' more claim this name':'Other claims in the comparison window';
    return '<div class="ar-claim-row" role="row"><div role="cell" aria-colspan="7"><details class="ar-claims"><summary>'+e(label)+'</summary><p class="ar-quiet">These are requests, not people; their names are not confirmed as this caller.</p><ul class="ar-claim-list">'+row.claims.map(r=>'<li><b>'+e(r.verification)+'</b><dl>'+[['Requests','requests'],['Data','bytes'],['Our servers’ time','seconds'],['Errors','error_pct'],['Change','change_pct']].map(([label,key])=>'<div><dt>'+e(label)+'</dt><dd>'+number(r[key],key)+'</dd></div>').join('')+'</dl>'+spark(r.daily,{preserve:true,label:'Claimed requests by day'})+'</li>').join('')+'</ul></details></div></div>';
}
function charts(data,groupHref,selected,detail=false){
    const groupLegend=detail?'':legend(groupHref,selected);
    if(!data.overview||data.overview.requests==null)return groupLegend;
    const o=data.overview, daily=o.daily||[], points=k=>daily.map(d=>({day:d.day,n:d[k]}));
    const cards=[['Requests by programs',o.requests,'requests'],['Data',o.bytes,'bytes'],['Agents seen',o.agents,'agents'],['Share beside browsers',o.share==null?null:Math.round(o.share*1000)/10,'share']].filter(([, ,key])=>!detail||key!=='agents');
    const tiles='<div class="ar-tiles'+(detail?' ar-tiles--detail':'')+'">'+cards.map(([label,value,key])=>'<section class="rp-tile"><span>'+e(label)+'</span><b>'+ (key==='share'?number(value,'error_pct'):number(value,key))+'</b>'+
        (key==='agents'?'<span class="ar-quiet">'+e(o.new_agents)+' new this week</span>':'')+
        spark(key==='share'?daily.map(d=>({day:d.day,n:d.share==null?null:Math.round(d.share*1000)/10})):points(key),{preserve:true,label})+'</section>').join('')+'</div>';
    const W=720,H=166,max=Math.max(1,...daily.map(d=>d.requests)),bw=W/Math.max(1,daily.length);
    const bars=daily.map((d,i)=>{
        let y=H;
        return Object.keys(GROUPS).map(g=>{
            const n=d.groups[g]||0;if(!n)return '';
            const height=H*n/max;y-=height;
            return '<rect class="ar-stack-'+g+'" x="'+(i*bw+1).toFixed(2)+'" y="'+y.toFixed(2)+'" width="'+Math.max(1,bw-2).toFixed(2)+'" height="'+height.toFixed(2)+'"><title>'+e(d.day+' · '+GROUPS[g]+' · '+exact(n)+' requests')+'</title></rect>';
        }).join('');
    }).join('');
    if(!daily.some(d=>d.requests!=null))return tiles+groupLegend;
    return tiles+'<section class="ar-chart"><h2>'+ (detail?'Requests by day':'Requests by day and group')+'</h2>'+
        (daily.length?'<svg role="img" aria-label="'+(detail?'Daily requests':'Daily requests by group; select a group below to filter')+'" viewBox="0 0 '+W+' '+H+'">'+bars+'</svg>':'<p>No publishable days in this window.</p>')+
        groupLegend+'</section>';
}
const endpointKey=r=>JSON.stringify([r.host,r.method,r.template]);
function endpointRows(rows,previousRows,sort){
    const groups=new Map(), previous=new Map();
    for(const r of previousRows||[])previous.set(endpointKey(r),(previous.get(endpointKey(r))||0)+r.requests);
    for(const r of rows){const key=endpointKey(r);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);}
    const output=[];
    for(const [key,list] of groups){
        const {host,template,method}=list[0], sum=k=>list.every(r=>Number.isFinite(r[k]))?list.reduce((s,r)=>s+r[k],0):null;
        const requests=sum('requests'), seconds=sum('seconds'), prior=previousRows==null?null:previous.get(key);
        const diff=prior>=5?requests-prior:null, change=diff==null||Math.abs(diff)>0&&Math.abs(diff)<5?null:diff;
        const callers=new Map();for(const r of list){const k=JSON.stringify([r.agent,r.who]);if(!callers.has(k))callers.set(k,{agent:r.agent,who:r.who,requests:0});callers.get(k).requests+=r.requests;}
        output.push({host,template,method,requests,bytes:sum('bytes'),avg_ms:requests&&seconds!=null?Math.round(seconds*1000/requests):null,errors:sum('errors'),change,change_pct:change==null?null:Math.round(change/prior*100),
            callers:[...callers.values()].sort((a,b)=>b.requests-a.requests||a.agent.localeCompare(b.agent)).slice(0,3),documented:list.every(r=>r.documented)});
    }
    const key=({agent:'template',maker:'host',kind:'method',change:'change'})[sort]||sort||'requests';
    return output.sort((a,b)=>typeof a[key]==='string'?a[key].localeCompare(b[key]):(b[key]??-Infinity)-(a[key]??-Infinity)||a.host.localeCompare(b.host)||a.template.localeCompare(b.template));
}
function view(data,options,query={}){
    const {agent,api,template,staff}=options,title=staff?'Service traffic':template?'Who calls '+(query.method?query.method+' ':'')+template:agent|| (api?'APIs and agent offers':'Agents and bots');
    const root=staff?(api?'/apis/staff':'/agents/staff/services'):agent?'/agents/'+enc(agent):api?'/apis':'/agents';
    const here=template?'/apis/'+enc(options.site)+'/'+enc(template):root;
    const link=(path,text)=>'<a href="'+e(path)+'">'+e(text)+'</a>';
    const params=new URLSearchParams();for(const k of ['days','site','kind','group','sort','q','method'])if(typeof query[k]==='string')params.set(k,query[k].slice(0,100));
    const url=(path,changes={})=>{const p=new URLSearchParams(params);for(const [k,v]of Object.entries(changes)){if(v)p.set(k,v);else p.delete(k);}return path+(p.size?'?'+p:'');};
    const apiHref=r=>url('/apis/'+enc(r.host)+'/'+enc(r.template),{method:r.method,q:''});
    const agentHref=r=>url('/agents/'+enc(r.agent),{kind:r.agent==='Other program'?r.kind||r.who:query.kind,method:'',q:''});
    const groupHref=g=>url(here,{group:g,kind:''});
    const filters='<form action="'+e(here)+'" method="get" class="ar-filters" data-ar-filters><label class="ar-search-field">Search <input name="q" data-ov-trending="off" placeholder="Agent or API name" value="'+e(query.q||'')+'"></label>'+
        [['days','Period',[[1,'24 hours'],[7,'7 days'],[30,'30 days'],[90,'90 days']],data.days],
        ['site','Site',[['','All sites'],...[...hosts].sort().map(h=>[h,h])],query.site||''],
        ...(agent?[]:[['kind','Kind',[['','All kinds'],...Object.entries(WHO).filter(([k])=>k!=='person')],query.kind||'']]),
        ['sort','Sort by',api&&!template&&!staff?[['requests','Requests'],['agent','Endpoint'],['maker','Site'],['bytes','Data'],['avg_ms','Average ms'],['errors','Errors'],['change','Change']]:[['requests','Requests'],['agent','Name'],['maker','Maker'],['kind','Kind'],['verification','Verification'],['bytes','Data'],['seconds',"Our servers’ time"],['missing','Missing'],['refused','Refused'],['change','Change']],query.sort||'requests']]
        .map(([name,label,options,value])=>kit.selectRow({name,label,options,value})).join('')+
        '<input type="hidden" name="group" value="'+e(Object.hasOwn(GROUPS,query.group)?query.group:'')+'">'+(agent&&query.kind?'<input type="hidden" name="kind" value="'+e(query.kind)+'">':'')+(template&&query.method?'<input type="hidden" name="method" value="'+e(query.method)+'">':'')+
        '<button type="submit">Apply</button></form><script src="'+e(asset('js/agent-report.js'))+'" defer></script>';
    const counts=[metric('Requests','requests'),metric('Data','bytes'),metric("Our servers’ time",'seconds'),metric('Missing','missing'),metric('Refused','refused')];
    const agentCols=[['Agent',r=>{const icon=kit.icon(glyph[r.group]||'globe',{size:24})||'<span class="ar-glyph-letter" aria-hidden="true">'+e(r.agent.slice(0,1))+'</span>';
        const info='<span class="ar-name-copy"><span class="ar-name-title">'+e(r.agent)+'</span><span class="ar-quiet">'+e(r.maker||WHO[r.kind]||r.kind)+(r.agent==='Other program'?' · '+e(WHO[r.kind]||r.kind):'')+
            (r.verification==='Verified'?' <span class="ar-verified">✓ Verified</span>':' · '+e(r.verification))+'</span></span>';
        return '<div class="ar-agent-name">'+(staff?icon+info:'<a class="ar-agent-link" href="'+e(agentHref(r))+'">'+icon+info+'</a>')+'</div>';},'name'],
        metric('Requests','requests'),metric('Data','bytes'),metric("Our servers’ time",'seconds'),metric('Errors','error_pct'),metric('Change','change_pct'),
        ['Daily curve',r=>spark(r.daily,{preserve:true,label:'Requests by day'}),'curve']];
    const apiCols=[['Site · template',r=>(r.staff_only?e(r.host+' '+r.template)+' <span class="ar-quiet">Staff only</span>':link(apiHref(r),r.host+' '+r.template))+(r.documented?'':'<span class="ar-quiet">not in the docs</span>')],['Method · version',r=>e([r.method,r.version].filter(Boolean).join(' · ')||'—')],...counts,metric('Average ms','avg_ms'),metric('OK','ok'),metric('Redirects','redirects'),metric('Errors','errors')];
    const endpointCols=[['Endpoint',r=>'<a class="ar-endpoint-link" href="'+e(apiHref(r))+'"><small class="ar-site">'+e(r.host)+'</small><b class="ar-endpoint-line">'+e(r.method+' '+r.template)+'</b>'+(r.documented?'':'<span class="ar-quiet">not in the docs</span>')+'</a>','endpoint'],
        metric('Requests','requests'),metric('Data','bytes'),metric('Average ms','avg_ms'),metric('Errors','errors'),metric('Change','change_pct'),['Biggest callers',r=>'<div class="ar-callers">'+r.callers.map(c=>'<a href="'+e(agentHref(c))+'">'+e(c.agent+(c.agent==='Other program'?' · '+(WHO[c.who]||c.who):''))+' <span class="ar-quiet">'+e(compact(c.requests))+'</span></a>').join('')+'</div>','callers']];
    // A list shows its biggest rows; the rest is one press away (1,100 endpoints made /apis 185,000 px tall on a phone).
    const all=query.all==='1';
    const list=(title,columns,rows,cls,shown=40)=>table(title,columns,all?rows:(rows||[]).slice(0,shown),cls)+
        (!all&&rows&&rows.length>shown?'<p class="ar-more"><a href="'+e(url(here,{all:'1'}))+'" rel="nofollow">Show all '+e(exact(rows.length))+'</a></p>':'');
    const breakdown=(title,key,rows)=>list(title,[[title,r=>e(String(r[key]))],...counts],rows,'',12);
    const lists=()=>Object.entries(GROUPS).map(([g,label])=>{
        const rows=data.rows.filter(r=>r.group===g);if(!rows.length)return '';
        const t=table(label,agentCols,agentRows(rows),'ar-agent-table',claimsOf);
        return ['script','own'].includes(g)&&query.group!==g&&!staff?'<details class="ar-fold"><summary>'+e(label)+' · '+rows.length+' rows</summary>'+t+'</details>':t;
    }).join('')||'<p>Nothing counted yet</p>';
    const subjectRow=data.rows.find(r=>r.verification==='Verified')||data.rows[0];
    const description=agent&&subjectRow ? '<p class="ar-about">'+e(subjectRow.maker||WHO[subjectRow.kind]||'')+' · '+e(data.about||'')+' · '+e(data.verified_how||'')+
        (subjectRow.verification==='Verified'?' · ✓ Verified':'')+(subjectRow.first_seen?' · First seen '+e(subjectRow.first_seen)+' UTC':'')+(data.source?' · '+link(data.source,'Maker’s page'):'')+'</p>':'';
    const hours=(data.hours||[]).slice().sort((a,b)=>Number(a.hour)-Number(b.hour)), byHour=new Map(hours.map(x=>[Number(x.hour),x.requests]));
    const peakHour=Math.max(1,...byHour.values());
    const heat=hours.length?'<section><h2>UTC hours</h2><div class="ar-hours">'+Array.from({length:24},(_,i)=>'<span title="'+e(i+':00 UTC · '+exact(byHour.get(i))+' requests')+'" aria-label="'+e(i+':00 UTC · '+exact(byHour.get(i))+' requests')+'" class="'+(byHour.has(i)?'ar-hour-on':'')+'" style="--ar-heat:'+Math.round((byHour.get(i)||0)/peakHour*100)+'%">'+i+'</span>').join('')+'</div></section>':'';
    const sites=(data.sites||[]).filter(r=>r.requests>=10), small=(data.sites||[]).filter(r=>r.requests<10);
    const body='<div class="ar"><header class="rp-page-h"><p class="rp-kicker">Traffic</p><h1>'+e(title)+'</h1>'+description+'<p>Requests, not people. Counts from one to four are hidden. Verified marks independently confirmed callers; other names classify programs.</p><nav class="rp-tabs">'+link('/traffic','Traffic')+link('/agents','Agents')+link('/apis','APIs')+'</nav></header>'+
        (!api?charts(data,groupHref,query.group,!!agent):legend(groupHref,query.group))+filters+'<p>'+e(data.from.slice(0,16).replace('T',' '))+' to '+e(data.until.slice(0,16).replace('T',' '))+' UTC. '+e(data.coverage)+'</p>'+
        '<nav class="ar-exports">'+link(url(here,{format:'csv'}),'CSV')+link(url(here,{format:'json'}),'JSON')+'</nav>'+
        (staff?'<p>The current source identifies the OpenVibe family, not an authenticated calling service. It does not establish which service called another. '+link('/apis/staff','Staff-only API split')+'</p>':'')+
        (api?(template||staff?table(title,[['Caller',r=>link(agentHref(r),r.agent)+(r.agent==='Other program'?' · '+e(WHO[r.who]||r.who):'')],...apiCols],data.rows):list(title,endpointCols,endpointRows(data.rows,data.previousRows,query.sort),'ar-api-table'))||'<p>Nothing counted yet</p>':!agent?lists():'')+
        (staff?breakdown('Destination sites','host',data.destinations):'')+
        (agent?list('APIs and offers',apiCols,data.apis,'',20)+breakdown('Sites','host',sites)+(small.length?'<details class="ar-fold"><summary>Sites under ten requests</summary>'+breakdown('Smaller sites','host',small)+'</details>':'')+
            breakdown('Kinds of request','kind',data.kinds)+heat+breakdown('Published address families','family',data.families)+
            table('Responses by site',[['Site',r=>e(r.host)],metric('Rate limit (429)','limited'),metric('Sign-in required (401)','unsigned'),metric('Missing (404/410)','missing')],data.refusals)+
            '<p>Missing: 404 or 410. Refused: other 4xx. HTTP 429 indicates a rate limit; 401 means sign-in required. No source addresses are retained.</p>':'')+'</div>';
    return layout({title,description:'Aggregate traffic from named programs and their sanitized API use.',body,active:'/agents',path:here,numbers:true,robots:staff?'noindex, nofollow':undefined});
}
module.exports={view};
