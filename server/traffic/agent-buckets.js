'use strict';
const {dimension,cap,hosts,labels}=require('./agent-routes');
const fields=['requests','ok','redirects','missing','refused','errors','limited','unsigned','bytes','ms'];
const dims=['hour','host','who','agent','verified','family','kind','template','method','version'];
const sql='INSERT INTO report_agent_hours ('+[...dims,...fields].join(',')+') VALUES ('+[...dims,...fields].map(()=>'?').join(',')+') ON CONFLICT ('+dims.join(',')+') DO UPDATE SET '+fields.map(k=>k+'=report_agent_hours.'+k+'+EXCLUDED.'+k).join(',');
function createBuckets(store){
    const cache=new Map();
    function add(rows,r,verified,bucket,hour) {
        if(!hosts.has(r.host)||r.who==='person') return;
        const agent=labels.has(r.agent)?r.agent:'Other program';
        let template='',method='',version='';
        const d=verified==='yes' && labels.has(r.agent) && dimension(r.host,r.method,r.uriPath);
        if(d && d.documented && !d.staffOnly){
            const k=r.day+'|'+r.host;
            let known=cache.get(k);
            if(!known){
                return store.db.prepare("SELECT DISTINCT template FROM report_agent_hours WHERE hour>=?::date AND hour<(?::date+1) AND host=? AND template NOT IN ('','/…')").all(r.day,r.day,r.host).then(found=>{
                    cache.set(k,new Set(found.map(x=>x.template)));
                    if(cache.size>4000) cache.delete(cache.keys().next().value);
                    return add(rows,r,verified,bucket,hour);
                });
            }
            template=cap(known,d.template);
            if(template!=='/…'){method=d.method;version=d.version;}
        }
        const kind=r.kind==='asset' && /\.(png|jpe?g|gif|avif|svg|webp)$/i.test(r.uriPath)?'picture':
            /\.(vtt|srt)$/i.test(r.uriPath)?'transcript':r.kind==='file' && /\.md$/i.test(r.uriPath)?'markdown':r.kind;
        const ip=verified==='yes' && r.verify?.cidr ? require('node:net').isIP(r.address) : 0;
        const family=ip===4?'IPv4':ip===6?'IPv6':'';
        const key=[hour,r.host,r.who,agent,verified,family,kind,template,method,version];
        const id=key.join('|'); let row=rows.get(id);
        if(!row){row=Object.fromEntries(dims.map((x,i)=>[x,key[i]]));for(const x of fields)row[x]=0;rows.set(id,row);}
        row.requests++; if(bucket)row[bucket]++;
        if(r.status===429)row.limited++; if(r.status===401)row.unsigned++;
        row.bytes+=r.bytes;row.ms+=r.ms;
    }
    async function write(rows,signal){for(const row of rows||[]){signal?.throwIfAborted();await store.db.prepare(sql).run(...[...dims,...fields].map(k=>row[k]));}}
    return {add,write,reset:()=>cache.clear()};
}
module.exports={createBuckets,fields};
