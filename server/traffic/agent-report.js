'use strict';
const {labels,hosts}=require('./agent-routes');
const {WHO,WHO_LINE,ROWS}=require('./agents');
const {COMPANIES}=require('./companies');
const {normaliseDays}=require('./query');
const {fields}=require('./agent-buckets');
const DAY=86400000, HOUR=3600000;
const maker=new Map(COMPANIES.flatMap(c=>c.agents.map(a=>[a,c.company])));
const about={OpenAI:'https://platform.openai.com/docs/bots',Anthropic:'https://support.claude.com/en/articles/8896518',Google:'https://developers.google.com/search/docs/crawling-indexing/overview-google-crawlers',Microsoft:'https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0'};
const oneFour=n=>n>0&&n<5;
const show=n=>oneFour(n)?null:n;
const quote=x=>"'"+x.replaceAll("'","''")+"'";
const allowedHosts=[...hosts].map(quote).join(','), allowedNames=[...labels].map(quote).join(',');
const identity="CASE WHEN agent IN ("+allowedNames+") THEN agent ELSE 'Other program' END";
const GROUPS={ai:'AI crawlers and assistants',search:'Search engines',seo:'SEO tools',preview:'Previews',script:'Scripts and libraries',own:"OpenVibe's own",other:'Other bots and monitors'};
const GROUP_WHO={ai:['ai_crawler','ai_assistant'],search:['search'],seo:['seo'],preview:['preview'],script:['script'],own:['own'],other:['bot','monitor']};
const groupOf=who=>Object.keys(GROUP_WHO).find(g=>GROUP_WHO[g].includes(who))||'other';
const sortKeys=new Set(['agent','maker','kind','verification','requests','bytes','seconds','missing','refused','change','avg_ms','errors']);
function count(row){
    const n=Number(row.requests), out={requests:n,bytes:Number(row.bytes),seconds:Number(row.ms)/1000,avg_ms:n?Math.round(Number(row.ms)/n):null};
    for(const k of ['ok','redirects','missing','refused','errors','limited','unsigned']) out[k]=row[k]==null?null:show(Number(row[k]));
    // A single small cell can otherwise be recovered by subtracting its siblings from the total.
    const partition=['ok','redirects','missing','refused','errors'];
    if(partition.some(k=>oneFour(Number(row[k])))){
        const other=partition.filter(k=>Number(row[k])>=5).sort((a,b)=>Number(row[b])-Number(row[a]))[0];
        if(other)out[other]=null;
    }
    return out;
}
function args(query={},now=Date.now()){
    const days=normaliseDays(query.days), end=days===1?(Math.floor(now/HOUR)+1)*HOUR:(Math.floor(now/DAY)+1)*DAY;
    const from=end-days*DAY;
    return {days,end,from,previous:from-days*DAY,site:String(query.site||''),kind:String(query.kind||''),group:typeof query.group==='string'&&Object.hasOwn(GROUPS,query.group)?query.group:'',q:String(query.q||'').toLowerCase().slice(0,80),sort:sortKeys.has(query.sort)?query.sort:'requests'};
}
async function report(store,query={},options={}){
    const {agent,api,template,site,staff=false,html=false}=options;
    const p=args(query,store.now?.()||Date.now()), dated=x=>new Date(x).toISOString();
    if(!html&&['avg_ms','errors'].includes(p.sort))p.sort='requests';
    const startRow=await store.db.prepare('SELECT starts_at FROM report_agent_coverage WHERE singleton').get();
    const starts=startRow?.starts_at ? dated(new Date(startRow.starts_at).getTime()):null;
    const splitRow=await store.db.prepare('SELECT starts_at FROM report_agent_api_coverage WHERE singleton').get();
    const archives=await store.db.prepare('SELECT day::text AS day FROM report_agent_api_days WHERE day>=?::date AND day<?::date ORDER BY day').all(dated(p.from),dated(p.end));
    // Said only when the window begins before the first day whose endpoints are named.
    const named=archives[0]?.day||(splitRow?.starts_at?dated(new Date(splitRow.starts_at).getTime()).slice(0,10):null);
    const before=!named?'No endpoint is named yet.':named>dated(p.from).slice(0,10)?'Endpoints are named from '+named+' UTC.':'';
    const validAgent=!agent || labels.has(agent)||agent==='Other program';
    if(!validAgent || (site&&!hosts.has(site))) return null;
    async function groups(by,start,end,{detailed=false,time='day',extra=[]}={}){
        // Historic daily totals remain intact. Exact hour detail is available only since collection began.
        const hourly=detailed||p.days===1, table=hourly?'report_agent_hours':'report_traffic_days', col=hourly?'hour':'day';
        const dims={agent:identity,who:'who',verified:'verified',family:'family',kind:'kind',host:'host',day:hourly?"to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD')":"to_char(day,'YYYY-MM-DD')",hour:"extract(hour from hour AT TIME ZONE 'UTC')",template:'template',method:'method',version:'version'};
        const cols=by.map(k=>dims[k]+' AS '+k);
        const sums=fields.filter(k=>hourly||!['limited','unsigned'].includes(k)).map(k=>'SUM('+k+') AS '+k);
        const where=[col+'>=?::'+(hourly?'timestamptz':'date'),col+'<?::'+(hourly?'timestamptz':'date'),"who "+(staff?"= 'own'":"<> 'person'"),'host IN ('+allowedHosts+')',...extra];
        const pars=[dated(start),dated(end)];
        if(agent){where.push(identity+'=?');pars.push(agent);}
        if(p.site||site){where.push('host=?');pars.push(site||p.site);}
        if(p.kind){where.push('who=?');pars.push(p.kind);}
        if(p.group){where.push('who IN ('+GROUP_WHO[p.group].map(quote).join(',')+')');}
        if(template){where.push('template=?');pars.push(template);}
        const sql='SELECT '+[...cols,...sums].join(',')+' FROM '+table+' WHERE '+where.join(' AND ')+' GROUP BY '+by.map((_,i)=>i+1).join(',');
        return store.db.prepare(sql).all(...pars);
    }
    const header={days:p.days,from:dated(p.from),until:dated(Math.min(p.end,store.now?.()||Date.now())),coverage:before};
    // A validated method on an endpoint page selects the page's scope in every format; without one JSON/CSV keep their legacy shape.
    const method=api&&template&&typeof query.method==='string'&&/^[A-Z]{1,12}$/.test(query.method)?query.method:'';
    const selected=html||!!method;
    const routes=async(by,start=p.from,end=p.end)=>{
        // A restored closed day selects history, otherwise only the live split. Neither source changes the hourly totals.
        const where=["hour>=?::timestamptz","hour<?::timestamptz","who<>'person'","host IN ("+allowedHosts+")",
            "(source='history')=(EXISTS (SELECT 1 FROM report_agent_api_days d WHERE d.day=(hour AT TIME ZONE 'UTC')::date))"];
        const pars=[dated(start),dated(end)];
        if(!staff)where.push('NOT staff_only');
        // OpenVibe's own calls are left out by default; choosing their group or Kind shows them.
        if(api&&selected&&!staff&&p.group!=='own'&&p.kind!=='own')where.push("who<>'own'");
        if(agent){where.push('agent=?');pars.push(agent);}
        if(p.site||site){where.push('host=?');pars.push(site||p.site);}
        if(p.kind){where.push('who=?');pars.push(p.kind);}
        if(p.group)where.push('who IN ('+GROUP_WHO[p.group].map(quote).join(',')+')');
        if(template){where.push('template=?');pars.push(template);}
        if(method){where.push('method=?');pars.push(method);}
        const sums=fields.map(k=>'SUM('+k+') AS '+k), keys=[...by,'documented',...(staff?['staff_only']:[])];
        return (await store.db.prepare('SELECT '+[...keys,...sums].join(',')+' FROM report_agent_api_hours WHERE '+where.join(' AND ')+' GROUP BY '+keys.join(',')).all(...pars))
            .filter(r=>Number(r.requests)>=5).map(r=>({...Object.fromEntries(keys.map(k=>[k,r[k]])),...count(r)})).sort((a,b)=>b.requests-a.requests);
    };
    if(api){
        const dims=['host','template','method','version','agent','who'];
        let rows=await routes(dims);
        // The selected scope (the page, or an export carrying its method) also searches the method name; legacy exports do not.
        const matches=r=>[r.template,r.host,r.agent,...(selected?[r.method]:[])].some(x=>x&&x.toLowerCase().includes(p.q));
        if(p.q){
            if(html&&!template&&!staff){ // A search finds matching endpoints, then shows all their eligible callers.
                const key=r=>JSON.stringify([r.host,r.template,r.method]);
                const matched=new Set(rows.filter(matches).map(key));rows=rows.filter(r=>matched.has(key(r)));
            }else rows=rows.filter(matches);
        }
        if(['bytes','seconds','missing','refused'].includes(p.sort))rows.sort((a,b)=>(b[p.sort]??-1)-(a[p.sort]??-1));
        if(template&&!rows.length)return null;
        // The HTML endpoint overview compares only published caller rows with the same preceding window.
        // Incomplete expanded coverage is unknown, not a zero. Public JSON/CSV stay in their existing per-caller shape.
        const prior=html&&!staff&&!template&&splitRow?.starts_at&&Date.parse(splitRow.starts_at)<=p.previous
            ?await routes(dims,p.previous,p.from):null;
        return {...header,rows,...(html&&!staff&&!template?{previousRows:prior}:{})};
    }
    const dims=['agent','who','verified'];
    const [curr,prev,days]=await Promise.all([groups(dims,p.from,p.end),groups(dims,p.previous,p.from),groups([...dims,'day'],p.from,p.end)]);
    const key=x=>JSON.stringify([x.agent,x.who,x.verified]), current=new Map(curr.map(x=>[key(x),x])), previous=new Map(prev.map(x=>[key(x),x]));
    const curves=new Map();
    for(const d of days){const k=key(d),list=curves.get(k)||[];list.push({day:d.day,n:show(Number(d.requests)),bytes:oneFour(Number(d.requests))?null:Number(d.bytes)});curves.set(k,list);}
    const firstRows=await store.db.prepare("SELECT "+identity+" AS agent,who,verified, MIN(first_at) AS first_at FROM report_traffic_days WHERE host IN ("+allowedHosts+") AND who "+(staff?"= 'own'":"<> 'person'")+" GROUP BY 1,2,3").all();
    const firstSeen=new Map(firstRows.map(r=>[key(r),Date.parse(r.first_at)]));
    const rows=[];
    for(const k of new Set([...current.keys(),...previous.keys()])){
        const c=current.get(k),b=previous.get(k),r=c||b, n=Number(c?.requests||0), prior=Number(b?.requests||0);
        if(Math.max(n,prior)<5 || oneFour(n) || (!n&&oneFour(prior))) continue;
        const xs=curves.get(k)||[];
        const diff=oneFour(prior)||oneFour(Math.abs(n-prior))?null:n-prior;
        const fullHour=p.days!==1||(starts&&Date.parse(starts)<=p.previous);
        const row={agent:r.agent,kind:r.who,group:groupOf(r.who),maker:maker.get(r.agent)||(r.who==='own'?'OpenVibe':null),first_seen:firstSeen.has(k)?dated(firstSeen.get(k)).slice(0,10):null,verification:r.verified==='yes'?'Verified':r.verified==='no'?'Claim failed':'Not verified',
            ...(c?count(c):count(Object.fromEntries(fields.map(k=>[k,0])))),change:fullHour?diff:null,change_pct:fullHour&&diff!=null&&prior>=5?Math.round(diff/prior*100):null,error_pct:[c?.missing,c?.refused,c?.errors].some(v=>oneFour(Number(v)))?null:n?Math.round((Number(c?.missing||0)+Number(c?.refused||0)+Number(c?.errors||0))/n*1000)/10:0,
            activity:!fullHour?null:!n?'Vanished this period':firstSeen.get(k)>=p.from?'First seen this period (retained history)':!prior?'Returned this period':null,daily:xs.sort((a,b)=>a.day.localeCompare(b.day))};
        if(!p.q||[row.agent,row.kind,row.maker].some(s=>s&&s.toLowerCase().includes(p.q))) rows.push(row);
    }
    rows.sort((a,b)=> typeof a[p.sort]==='string'||typeof b[p.sort]==='string'?String(a[p.sort]||'').localeCompare(String(b[p.sort]||'')):(b[p.sort]??-Infinity)-(a[p.sort]??-Infinity)||a.agent.localeCompare(b.agent));
    const breakdown=async(by,detailed)=> (await groups([by],p.from,p.end,{detailed})).filter(r=>Number(r.requests)>=5).map(r=>({[by]:r[by],...count(r)})).sort((a,b)=>b.requests-a.requests);
    const dayMap=new Map(),dayNames=new Map();
    for(let at=Math.floor(p.from/DAY)*DAY;at<p.end;at+=DAY){
        const day=dated(at).slice(0,10);dayMap.set(day,{day,groups:{},requests:null,bytes:null,agents:null});
    }
    for(const row of rows)for(const point of row.daily){
        const d=dayMap.get(point.day)||{day:point.day,groups:{},requests:0,bytes:0,agents:0};
        if(point.n!=null){d.groups[row.group]=(d.groups[row.group]||0)+point.n;d.requests=(d.requests||0)+point.n;d.bytes=(d.bytes||0)+(point.bytes||0);if(point.n>0){const names=dayNames.get(point.day)||new Set();names.add(row.agent+'|'+row.kind);dayNames.set(point.day,names);d.agents=names.size;}}
        dayMap.set(point.day,d);
    }
    const daily=[...dayMap.values()].sort((a,b)=>a.day.localeCompare(b.day));
    const total=rows.reduce((t,r)=>({requests:t.requests+r.requests,bytes:t.bytes+r.bytes,seconds:t.seconds+r.seconds}),{requests:0,bytes:0,seconds:0});
    const names=new Set(rows.filter(r=>r.requests>0).map(r=>r.agent+'|'+r.kind));
    const recentNames=new Set(rows.filter(r=>r.requests>0&&r.first_seen>=dated((store.now?.()||Date.now())-7*DAY).slice(0,10)).map(r=>r.agent+'|'+r.kind));
    const peopleCol=p.days===1?'hour':'day',peopleCast=p.days===1?'timestamptz':'date';
    const peopleWhere=[peopleCol+'>=?::'+peopleCast,peopleCol+'<?::'+peopleCast,"who='person'",'host IN ('+allowedHosts+')'];
    const peoplePars=[dated(p.from),dated(p.end)];
    if(p.site||site){peopleWhere.push('host=?');peoplePars.push(site||p.site);}
    const dayExpr=p.days===1?"to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD')":'day::text';
    const browserRows=await store.db.prepare('SELECT '+dayExpr+' AS day,SUM(requests) AS requests FROM '+(p.days===1?'report_traffic_hours':'report_traffic_days')+' WHERE '+peopleWhere.join(' AND ')+' GROUP BY 1').all(...peoplePars);
    const people=browserRows.reduce((n,r)=>n+Number(r.requests),0);
    const share=oneFour(people)||oneFour(total.requests)||!rows.length||!people&&!total.requests?null:total.requests/(people+total.requests);
    const peopleMap=new Map(browserRows.map(r=>[String(r.day).slice(0,10),Number(r.requests)]));
    for(const d of daily){const n=peopleMap.get(d.day)||0;d.share=d.requests==null||oneFour(n)||!n&&!d.requests?null:d.requests/(n+d.requests);}
    const overview={...(rows.length?total:{requests:null,bytes:null,seconds:null}),agents:rows.length?names.size:null,new_agents:rows.length?recentNames.size:null,share,daily};

    if(!agent)return {...header,rows,overview,groups:GROUPS,...(staff?{destinations:await breakdown('host',false)}:{})};
    if(!rows.length)return null;
    const proof=ROWS.find(r=>r[0]===agent)?.[3];
    return {...header,rows,overview,groups:GROUPS,about:WHO_LINE[rows[0].kind],source:about[rows[0].maker]||null,
        verified_how:proof?.cidr?'Publisher’s public address ranges':Array.isArray(proof)?'Publisher’s confirmed DNS names':'No independent verification method recorded',
        apis:await routes(['host','template','method','version']),
        sites:await breakdown('host',false),kinds:await breakdown('kind',true),hours:await breakdown('hour',true),families:(await breakdown('family',true)).filter(r=>r.family),refusals:await breakdown('host',true)};
}
module.exports={report,args,WHO,GROUPS,GROUP_WHO};
