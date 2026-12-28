'use strict';
// Separate API dimensions from the existing hourly facts; no personal fields supplied to storage.
const { dimension, cap, hosts, labels } = require('./agent-routes');
const { fields } = require('./agent-buckets');
const dims = ['hour','host','who','agent','template','method','version','documented','staff_only','source'];
const sql = 'INSERT INTO report_agent_api_hours ('+[...dims,...fields].join(',')+') VALUES ('+
    [...dims,...fields].map(()=>'?').join(',')+') ON CONFLICT ('+dims.join(',')+
    ') DO UPDATE SET '+fields.map(k=>k+'=report_agent_api_hours.'+k+'+EXCLUDED.'+k).join(',');

function createRouteBuckets(store, source='live') {
    const cache=new Map();
    async function add(rows,r,category,hour) {
        if (!hosts.has(r.host) || r.who==='person') return;
        const d=dimension(r.host,r.method,r.uriPath);
        if(!d) return;
        const key=r.day+'|'+r.host+'|'+d.staffOnly;
        if(!cache.has(key)){
            const found=source==='history'?[]:await store.db.prepare(
                "SELECT DISTINCT template FROM report_agent_api_hours WHERE hour>=?::date AND hour<(?::date+1) AND host=? AND staff_only=? AND source='live' AND template<>'/…'"
            ).all(r.day,r.day,r.host,d.staffOnly);
            cache.set(key,new Set(found.map(x=>x.template)));
            if(cache.size>4000) cache.delete(cache.keys().next().value);
        }
        const template=cap(cache.get(key),d.template);
        const values=[hour,r.host,r.who,labels.has(r.agent)?r.agent:'Other program',template,
            template==='/…'?'':d.method,template==='/…'?'':d.version,template==='/…'?false:d.documented,d.staffOnly,source];
        const id=JSON.stringify(values);
        let row=rows.get(id);
        if(!row){
            row=Object.fromEntries(dims.map((k,i)=>[k,values[i]]));
            for(const k of fields) row[k]=0;
            rows.set(id,row);
        }
        row.requests++; if(category)row[category]++;
        if(r.status===429)row.limited++;
        if(r.status===401)row.unsigned++;
        row.bytes+=r.bytes; row.ms+=r.ms;
    }
    async function write(rows,signal){
        for(const row of rows||[]){
            signal?.throwIfAborted();
            await store.db.prepare(sql).run(...[...dims,...fields].map(k=>row[k]));
        }
    }
    return {add,write,reset:()=>cache.clear()};
}
module.exports={createRouteBuckets};
