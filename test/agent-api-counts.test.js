'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {boot} = require('./helpers/boot');
const {createTrafficCollector} = require('../server/traffic/collect');
const {dimension, cap} = require('../server/traffic/agent-routes');
(async () => {
    const host = 'openvibe.report', day = new Date().toISOString(), addr = '192.0.2.8';
    const detail = '/api/v1/rundown/t/private-name-123?token=ignored';
    assert.equal(dimension(host,'GET', detail).template,'/api/v1/rundown/t/:id');
    for (const p of ['/api/private/a','/me','/mcp/tools/private','/api/v1/rundown/t/a/b']) assert.equal(dimension(host,'GET',p),null);
    assert.equal(dimension('not-listed.invalid','GET',detail),null);
    const seen=new Set(); for(let i=0;i<200;i++) assert.equal(cap(seen,'/'+i),'/'+i);
    assert.equal(cap(seen,'/200'),'/…'); assert.equal(cap(seen,'/199'),'/199');
    const t=await boot({db:true}), dir=fs.mkdtempSync(path.join(os.tmpdir(),'report-agent-'));
    const file=path.join(dir,'access.log');
    const line=(ua,u=detail,status=200)=>JSON.stringify({t:day,h:host,m:'GET',u,s:status,b:100,rt:0.05,a:addr,ua})+'\n';
    const collect=createTrafficCollector({store:t.ctx.store,file,recent:null,verify:async()=> 'yes'});
    try{
        fs.writeFileSync(file,line('GPTBot').repeat(4)+line('Mozilla/5.0').repeat(5)+line('curl/8').repeat(6));
        assert.equal((await collect.runOnce()).lines,15);
        let api=(await t.get('/api/v1/apis')).json();
        assert.equal(api.rows.length,0,'four suppressed, browser and unverified library have no template');
        fs.appendFileSync(file,line('GPTBot')); fs.renameSync(file,file+'.1'); fs.writeFileSync(file,line('GPTBot',detail,429));
        assert.equal((await collect.runOnce()).lines,2); assert.equal((await collect.runOnce()).lines,0);
        api=(await t.get('/api/v1/apis')).json();
        assert.equal(api.rows[0].requests,6); assert.equal(api.rows[0].refused,null);
        assert.equal(api.rows[0].template,'/api/v1/rundown/t/:id');
        const agents=(await t.get('/api/v1/agents')).json();
        assert.ok(agents.rows.some(x=>x.agent==='curl' && x.verification==='Not verified'));
        assert.ok(agents.rows.some(x=>x.agent==='GPTBot' && x.requests===6 && x.verification==='Verified'));
        const agent=(await t.get('/api/v1/agents/GPTBot')).json();
        assert.equal(agent.families[0].family,'IPv4');assert.equal(agent.apis[0].ok,null,'complementary class also suppressed');
        assert.equal(agent.apis[0].method,'GET'); assert.equal(agent.apis[0].version,'v1');
        assert.equal(agents.rows.find(x=>x.agent==='GPTBot').activity,'First seen this period (retained history)');
        assert.deepEqual((await t.get('/api/v1/agents?site=not-listed.invalid')).json().rows,[]);
        assert.equal((await t.get('/api/v1/agents?days=1')).json().rows.find(x=>x.agent==='GPTBot').requests,6);
        assert.equal((await t.get('/api/v1/agents?q=CuRl')).json().rows.length,1);
        assert.equal((await t.get('/api/v1/apis?kind=script')).json().rows.length,0);
        assert.equal((await t.get('/agents/GPTBot')).status,200);
        assert.equal((await t.get('/agents/never-seen')).status,404);
        assert.equal((await t.get('/agents/staff/services')).status,401);
        const handlers=new Map();require('../server/http/agent-report').mount({get:(path,fn)=>handlers.set(path,fn)},{store:t.ctx.store});
        async function staffRead(role){
            const res={headers:{},code:200,set(k,v){this.headers[k]=v;return this;},status(n){this.code=n;return this;},type(){return this;},send(body){this.body=body;}};
            await handlers.get('/agents/staff/services')({params:{},query:{},user:{role}},res);return res;
        }
        assert.equal((await staffRead('user')).code,403);
        const staff=await staffRead('admin');assert.equal(staff.code,200);assert.equal(staff.headers['Cache-Control'],'private, no-store');
        assert.match(staff.body,/not an authenticated calling service/);
        assert.equal((await t.get('/api/v1/agents/OpenVibe')).status,404);
        const stored=await t.ctx.store.db.prepare('SELECT * FROM report_agent_hours').all();
        for(const s of ['private-name','token=','192.0.2.8','Mozilla','never-seen']) assert.ok(!JSON.stringify([stored,api,agents,agent]).includes(s));
        console.log('agent/API counts: privacy, threshold, rotation, routes and public/staff separation pass');
    } finally {await t.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
