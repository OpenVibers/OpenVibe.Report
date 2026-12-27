'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {boot}=require('./helpers/boot');
const {backfill}=require('../scripts/agent-api-backfill');
const {createTrafficCollector}=require('../server/traffic/collect');
(async()=>{
 const now=Date.parse('2026-12-27T12:00:00Z'),day='2026-12-26';
 const t=await boot({db:true,now:()=>now}),dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-api-history-'));
 try{
  const store=t.ctx.store,file=path.join(dir,'fixture.jsonl');
  const line=(stamp,ua,u)=>JSON.stringify({t:stamp,h:'openvibe.report',m:'GET',u,ua,s:200,b:100,rt:0.01})+'\n';
  const data=line(day+'T00:00:00Z','Mozilla/5.0','/')+line(day+'T12:00:00Z','curl/8','/api/v1/unmapped/@somebody?token=hidden').repeat(6)+line('2026-12-27T00:00:00Z','Mozilla/5.0','/');
  fs.writeFileSync(file,data);
  const coll=createTrafficCollector({store,verify:async()=>'',recent:null});
  await store.tx(async()=>coll.writeRows(await coll.aggregate([line(day+'T12:00:00Z','curl/8','/api/v1/unmapped/@somebody?token=hidden').trim()])));
  const getGeneral=()=>store.db.prepare('SELECT SUM(requests) AS n FROM report_traffic_days').get();
  const before=await getGeneral();
  const preview=await backfill({store,day,files:[file],now});
  assert.equal(preview.requests,6);assert.equal(preview.applied,false);
  await backfill({store,day,files:[file],now,apply:true});
  await backfill({store,day,files:[file],now,apply:true});
  const split=(await t.get('/api/v1/apis')).json();
  assert.equal(split.rows.length,1);assert.equal(split.rows[0].requests,6);
  assert.deepEqual(await getGeneral(),before,'manual import never changes traffic totals');
  assert.doesNotMatch(JSON.stringify(split),/@somebody|token=hidden/);
  const raw=await store.db.prepare('SELECT * FROM report_agent_api_hours').all();
  assert.doesNotMatch(JSON.stringify(raw),/@somebody|token=hidden/);
  await assert.rejects(backfill({store,day,files:[file,file],now,apply:true}),/more than once/);
  fs.writeFileSync(file,line(day+'T12:00:00Z','curl/8','/api/v1/unmapped'));
  await assert.rejects(backfill({store,day,files:[file],now,apply:true}),/complete day/);
  assert.equal((await t.get('/api/v1/apis')).json().rows[0].requests,6);
  console.log('day replay: same day twice, incomplete and duplicate files, no other count changed');
 }finally{await t.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
