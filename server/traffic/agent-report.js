'use strict';
const {labels,hosts}=require('./agent-routes');
const {WHO,WHO_LINE}=require('./agents');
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
const sortKeys=new Set(['agent','maker','kind','verification','requests','bytes','seconds','missing','refused','change']);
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
    return {days,end,from,previous:from-days*DAY,site:String(query.site||''),kind:String(query.kind||''),q:String(query.q||'').toLowerCase().slice(0,80),sort:sortKeys.has(query.sort)?query.sort:'requests'};
}
async function report(store,query={},options={}){
    const {agent,api,template,site,staff=false}=options;
    const p=args(query,store.now?.()||Date.now()), dated=x=>new Date(x).toISOString();
    const startRow=await store.db.prepare('SELECT starts_at FROM report_agent_coverage WHERE singleton').get();
    const starts=startRow?.starts_at ? dated(new Date(startRow.starts_at).getTime()):null;
    const before=starts?'Not split by API before '+starts.slice(0,10)+' UTC.':'No API collection start recorded.';
    const validAgent=!agent || labels.has(agent)||agent==='Other program';
    if(!validAgent || (site&&!hosts.has(site)) || (!staff && agent==='OpenVibe')) return null;
    async function groups(by,start,end,{detailed=false,time='day',extra=[]}={}){
        // Historic daily totals remain intact. Exact hour detail is available only since collection began.
        const hourly=detailed||p.days===1, table=hourly?'report_agent_hours':'report_traffic_days', col=hourly?'hour':'day';
        const dims={agent:identity,who:'who',verified:'verified',family:'family',kind:'kind',host:'host',day:hourly?"to_char(hour AT TIME ZONE 'UTC','YYYY-MM-DD')":"to_char(day,'YYYY-MM-DD')",hour:"extract(hour from hour AT TIME ZONE 'UTC')",template:'template',method:'method',version:'version'};
        const cols=by.map(k=>dims[k]+' AS '+k);
        const sums=fields.filter(k=>hourly||!['limited','unsigned'].includes(k)).map(k=>'SUM('+k+') AS '+k);
        const where=[col+'>=?::'+(hourly?'timestamptz':'date'),col+'<?::'+(hourly?'timestamptz':'date'),"who "+(staff?"= 'own'":"NOT IN ('own','person')"),'host IN ('+allowedHosts+')',...extra];
        const pars=[dated(start),dated(end)];
        if(agent){where.push(identity+'=?');pars.push(agent);}
        if(p.site||site){where.push('host=?');pars.push(site||p.site);}
        if(p.kind){where.push('who=?');pars.push(p.kind);}
        if(template){where.push('template=?');pars.push(template);}
        const sql='SELECT '+[...cols,...sums].join(',')+' FROM '+table+' WHERE '+where.join(' AND ')+' GROUP BY '+by.map((_,i)=>i+1).join(',');
        return store.db.prepare(sql).all(...pars);
    }
    const header={days:p.days,from:dated(p.from),until:dated(Math.min(p.end,store.now?.()||Date.now())),coverage:before};
    const routes=async(by)=> (await groups(by,p.from,p.end,{detailed:true,extra:["template<>''"]})).filter(r=>Number(r.requests)>=5).map(r=>({...Object.fromEntries(by.map(k=>[k,r[k]])),...count(r)})).sort((a,b)=>b.requests-a.requests);
    if(api){
        const rows=await routes(template?['host','template','method','version','agent']:['host','template','method','version']);
        if(p.q)for(let i=rows.length-1;i>=0;i--)if(![rows[i].template,rows[i].host,rows[i].agent].some(x=>x&&x.toLowerCase().includes(p.q)))rows.splice(i,1);
        if(['bytes','seconds','missing','refused'].includes(p.sort))rows.sort((a,b)=>(b[p.sort]??-1)-(a[p.sort]??-1));
        const total=template?(await routes(['host','template','method','version'])):null;
        if(template&&!total.length)return null;
        return {...header,rows,...(total?{totals:total}:{})};
    }
    const dims=['agent','who','verified'];
    const [curr,prev,days]=await Promise.all([groups(dims,p.from,p.end),groups(dims,p.previous,p.from),groups([...dims,'day'],p.from,p.end)]);
    const key=x=>JSON.stringify([x.agent,x.who,x.verified]), current=new Map(curr.map(x=>[key(x),x])), previous=new Map(prev.map(x=>[key(x),x]));
    const curves=new Map();
    for(const d of days){const k=key(d),list=curves.get(k)||[];list.push({day:d.day,n:show(Number(d.requests)),bytes:oneFour(Number(d.requests))?null:Number(d.bytes)});curves.set(k,list);}
    const firstRows=await store.db.prepare("SELECT "+identity+" AS agent,who,verified, MIN(first_at) AS first_at FROM report_traffic_days WHERE host IN ("+allowedHosts+") AND who "+(staff?"= 'own'":"NOT IN ('own','person')")+" GROUP BY 1,2,3").all();
    const firstSeen=new Map(firstRows.map(r=>[key(r),Date.parse(r.first_at)]));
    const rows=[];
    for(const k of new Set([...current.keys(),...previous.keys()])){
        const c=current.get(k),b=previous.get(k),r=c||b, n=Number(c?.requests||0), prior=Number(b?.requests||0);
        if(Math.max(n,prior)<5 || oneFour(n) || (!n&&oneFour(prior))) continue;
        const xs=curves.get(k)||[];
        const diff=oneFour(prior)||oneFour(Math.abs(n-prior))?null:n-prior;
        const fullHour=p.days!==1||(starts&&Date.parse(starts)<=p.previous);
        const row={agent:r.agent,kind:r.who,maker:maker.get(r.agent)||null,verification:r.verified==='yes'?'Verified':r.verified==='no'?'Claim failed':'Not verified',
            ...(c?count(c):count(Object.fromEntries(fields.map(k=>[k,0])))),change:fullHour?diff:null,
            activity:!fullHour?null:!n?'Vanished this period':firstSeen.get(k)>=p.from?'First seen this period (retained history)':!prior?'Returned this period':null,daily:xs.sort((a,b)=>a.day.localeCompare(b.day))};
        if(!p.q||[row.agent,row.kind,row.maker].some(s=>s&&s.toLowerCase().includes(p.q))) rows.push(row);
    }
    rows.sort((a,b)=> typeof a[p.sort]==='string'||typeof b[p.sort]==='string'?String(a[p.sort]||'').localeCompare(String(b[p.sort]||'')):(b[p.sort]??-Infinity)-(a[p.sort]??-Infinity)||a.agent.localeCompare(b.agent));
    const breakdown=async(by,detailed)=> (await groups([by],p.from,p.end,{detailed})).filter(r=>Number(r.requests)>=5).map(r=>({[by]:r[by],...count(r)}));
    if(!agent)return {...header,rows,...(staff?{destinations:await breakdown('host',false)}:{})};
    if(!rows.length)return null;
    return {...header,rows,about:WHO_LINE[rows[0].kind],source:about[rows[0].maker]||null,apis:await routes(['host','template','method','version']),
        sites:await breakdown('host',false),kinds:await breakdown('kind',true),hours:await breakdown('hour',true),families:(await breakdown('family',true)).filter(r=>r.family),refusals:await breakdown('host',true)};
}
module.exports={report,args,WHO};
