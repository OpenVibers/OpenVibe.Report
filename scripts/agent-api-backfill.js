'use strict';
// Manual, route-only, closed-day import from explicit authorized local log copies.
// The default is a read-only summary; never starts a collector or reads any implicit runtime address.
const fs=require('node:fs');
const {createInterface}=require('node:readline');
const {createGunzip}=require('node:zlib');
const {parseArgs}=require('node:util');
const {trafficEntry,statusBucket}=require('../server/traffic/collect');
const {classify}=require('../server/traffic/agents');
const {createRouteBuckets}=require('../server/traffic/route-buckets');
const DAY=86400000, HOUR=3600000;
function dayBounds(day,now=Date.now()){
    const from=Date.parse(day+'T00:00:00Z');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(from)||new Date(from).toISOString().slice(0,10)!==day||
        from+DAY>Math.floor(now/DAY)*DAY||from<Math.floor(now/DAY)*DAY-14*DAY)
        throw new Error('Choose one complete UTC day in the last 14 days.');
    return [from,from+DAY];
}
async function backfill({store,day,files,apply=false,now=Date.now()}){
    const [from,to]=dayBounds(day,now);
    if(!files?.length)throw new Error('Supply explicit local log copies.');
    if(apply&&!store)throw new Error('An authorized local store is required to apply.');
    const rows=new Map(),buckets=createRouteBuckets(store,'history'),seen=new Set();
    let earliest=Infinity,latest=-Infinity;
    for(const file of files){
        const before=fs.statSync(file);
        if(!before.isFile())throw new Error('Log copy is not a regular file.');
        const id=before.dev+':'+before.ino;
        if(seen.has(id))throw new Error('The same log copy was supplied more than once.');
        seen.add(id);
        const input=fs.createReadStream(file);
        const stream=file.endsWith('.gz')?input.pipe(createGunzip()):input;
        try{
            for await(const line of createInterface({input:stream,crlfDelay:Infinity})){
                const entry=trafficEntry(line);
                if(!entry)continue;
                const {d,t,host}=entry;
                earliest=Math.min(earliest,t);latest=Math.max(latest,t);
                if(t<from||t>=to)continue;
                const who=classify(d.ua);
                const r={host,day,...who,method:d.m,uriPath:String(d.u||'').split('?')[0],status:Number(d.s)||0,bytes:Number(d.b)||0,ms:Math.round((Number(d.rt)||0)*1000)};
                await buckets.add(rows,r,statusBucket(r.status),new Date(Math.floor(t/HOUR)*HOUR).toISOString());
                if(rows.size>200000)throw new Error('Too many route buckets for one day; import safely with an offline aggregate.');
            }
        }finally{stream.destroy();input.destroy();}
        const after=fs.statSync(file);
        if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw new Error('Log copy changed during import.');
    }
    if(earliest>from || latest<to)throw new Error('Log copies do not span this complete day.');
    if(apply)await store.tx(async()=>{
        // The day marker serializes concurrent imports; live rows are separate and never changed.
        await store.db.prepare('INSERT INTO report_agent_api_days(day) VALUES (?::date) ON CONFLICT(day) DO UPDATE SET updated_at=now()').run(day);
        await store.db.prepare("DELETE FROM report_agent_api_hours WHERE source='history' AND hour>=?::timestamptz AND hour<?::timestamptz").run(new Date(from).toISOString(),new Date(to).toISOString());
        await buckets.write(rows.values());
    });
    return {day,requests:[...rows.values()].reduce((n,r)=>n+r.requests,0),buckets:rows.size,applied:apply};
}
async function main(){
    const {values}=parseArgs({options:{day:{type:'string'},log:{type:'string',multiple:true},apply:{type:'boolean'},database:{type:'string'}}});
    if(values.apply&&!values.database)throw new Error('--apply requires an explicit authorized local database.');
    let store;
    if(values.apply){
        // No runtime configuration, credentials or implicit remote destination.
        const {createDb}=require('openvibe-sdk/db');
        const {createStore}=require('../server/db');
        const url=new URL(values.database);
        if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!['postgres:','postgresql:'].includes(url.protocol))throw new Error('Apply requires a local database address.');
        store=createStore(createDb({url:values.database,service:'report-agent-api-backfill',max:1}));
    }
    try{console.log(JSON.stringify(await backfill({store,day:values.day||'',files:values.log,apply:!!values.apply})));}finally{await store?.close();}
}
if(require.main===module)main().catch(error=>{console.error('[agent-api-backfill] '+error.message);process.exitCode=1;});
module.exports={backfill,dayBounds};
