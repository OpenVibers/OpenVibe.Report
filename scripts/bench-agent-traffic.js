'use strict';
// Two real collectors, same million synthetic lines, fresh DB and independent checkpoints.
// node scripts/bench-agent-traffic.js [path-to-baseline-collect.js]
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const {testDb}=require('../test/helpers/db');
const {createStore}=require('../server/db');
const {createTrafficCollector}=require(process.argv[2]?path.resolve(process.argv[2]):'../server/traffic/collect');
(async()=>{
    const db=await testDb({}),store=createStore(db.db),dir=fs.mkdtempSync(path.join(os.tmpdir(),'ar-bench-')),file=path.join(dir,'synthetic.log');
    const coll=createTrafficCollector({store,file,recent:null,verify:async()=>'yes'}), chunk=20000;
    // 50% browsers, 25% verified crawlers, 25% unverified libraries, several sites and paths.
    const lines=Array.from({length:chunk},(_,i)=>JSON.stringify({t:'2027-01-02T01:'+String(i%60).padStart(2,'0')+':00Z',h:i%3?'openvibe.report':'openvibe.live',m:'GET',u:['/news','/llms.txt','/api/v1/rundown/topics','/api/v1/rundown/t/fixture-123'][i%4],ua:['Mozilla/5.0','Mozilla/5.0','curl/8','GPTBot'][i%4],s:i%31?200:404,b:301,rt:0.012,a:'192.0.2.8'})).join('\n')+'\n';
    let ms=0,n=0;
    try{for(let i=0;i<51;i++){fs.writeFileSync(file+'.next',lines);if(fs.existsSync(file))fs.renameSync(file,file+'.1');fs.renameSync(file+'.next',file);
        const started=performance.now(),out=await coll.runOnce(),d=performance.now()-started;
        if(out.lines!==chunk)throw Error(JSON.stringify(out));if(i){ms+=d;n+=out.lines;}}
        console.log(JSON.stringify({lines:n,collector_ms:Math.round(ms),batch:chunk,write_and_rotation_excluded:true}));
    }finally{await db.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
