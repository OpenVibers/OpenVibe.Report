'use strict';
// The actual three SSR views and pinned Shared assets, over loopback only. No
// customer/source records: all dates, counts, sites and recent request rows are fixtures.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const h=require('openvibe-shared/browser-harness');
const {periodOf,networkOf}=require('../server/analytics/overview');
const views=require('../server/views');
if(process.env.OV_SKIP_BROWSER==='1'||!h.findChrome()){console.log('overview-finish-chrome: skipped (no Chrome)');process.exit(0);}
const now=Date.parse('2026-12-27T12:00:00Z'), day=i=>new Date(now-i*86400000).toISOString().slice(0,10);
const series=(base)=>Array.from({length:30},(_,i)=>({day:day(29-i),n:base+((i*17)%31)}));
const daily=series(100), people=series(50);
const raw={generated_at:new Date(now).toISOString(),window_days:30,totals:{pageviews:6240,pageviews_prev:5830},
    accounts:{new:145,prev:122,daily:series(4)},pageviews_daily:daily,
    sites:[{id:'live',name:'OpenVibe.Live',host:'openvibe.live',url:'https://openvibe.live/',pageviews:3200,pageviews_prev:3000,unique_visitors:1400,visitors_prev:1300,daily,visitors_daily:people,change_pct:7,accounts:{new:46,prev:40,daily:series(3)}},
        {id:'chat',name:'OpenVibe.Chat',host:'openvibe.chat',pageviews:3040,unique_visitors:1800,daily:series(80),visitors_daily:series(40)},
        {id:'wiki',name:'OpenVibe.Wiki',host:'openvibe.wiki',pageviews:null,unique_visitors:null,daily:[]}],live:{live_now:23,watching:84}};
const traffic={bot_requests:5440,people_requests:4010,errors:25,avg_ms:182,people_daily:series(100),bots_daily:series(150),errors_daily:series(0),speed_daily:series(160),
    sources:[{source:'Direct',requests:600},{source:'Search',requests:240}],
    pages:[{host:'openvibe.live',path:'/',requests:195},{host:'openvibe.chat',path:'/global',requests:173}],
    countries:[{country:'US',requests:235},{country:'CA',requests:175}],devices:[{device:'mobile',requests:340},{device:'desktop',requests:230}]};
const prev={bot_requests:4000,errors:41,avg_ms:210};
const activity={window_minutes:10,read_at:new Date(now).toISOString(),pages:[{host:'openvibe.live',path:'/',requests:42},{host:'openvibe.chat',path:'/global',requests:25}]};
const bots=[{host:'openvibe.live',who:'search',requests:17},{host:'openvibe.chat',who:'ai_crawler',requests:10}];
const app=express();app.use('/shared',require('openvibe-shared/serve').handler());app.use(express.static(path.join(__dirname,'../public')));
app.get('/stats',(req,res)=>{const range=periodOf(req.query,now),net=networkOf(raw,range);res.send(views.stats({stats:raw,days:range.days,chartNow:now,views:{sites:{rows:[{site:'live',engaged:650}]}},overview:{range,network:net,traffic,trafficPrevious:prev,trends:raw.sites}}));});
app.get('/stats/sites/:id',(req,res)=>{const range=periodOf(req.query,now),site=networkOf(raw,range).sites.find(s=>s.id===req.params.id);res.send(views.statsSite({site,range,traffic,trafficPrevious:prev,media:{views:900,engaged:650},live:raw.live,chartNow:now,sourceAt:raw.generated_at}));});
app.get('/stats/live',(req,res)=>res.send(views.statsLive(activity,bots)));
app.get('/api/v1/analytics/live',(_,res)=>res.json({read_at:'2026-12-27T12:01:00Z',pages:[],bots:[]}));
(async()=>{
 const started=Date.now(), server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
 const base='http://127.0.0.1:'+server.address().port,tmp=fs.mkdtempSync(path.join(os.tmpdir(),'report-overview-finish-'));let browser;
 const proof=process.env.OV_PROOF_DIR;
 if(proof)fs.mkdirSync(proof,{recursive:true});
 try{
  browser=await h.launch({tmpDir:tmp});
  for(const width of [390,1280])for(const theme of ['dark','light']){
   const context=await browser.newContext(), p=await h.openPage(browser,context,{width,height:900,block:['https://*']});
   try{
    await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
    await p.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('ov_theme',JSON.stringify({id:${JSON.stringify(theme==='dark'?'vibe':'daylight')}}));localStorage.setItem('ov_display',JSON.stringify({scheme:'manual',seasonal:'off'}));`});
    for(const [slug,url]of [['overview','/stats'],['site','/stats/sites/live'],['live','/stats/live']]){
     await p.goto(base+url,{maxMs:4000,quietMs:40,minMs:30});
     await h.eventually(async()=>assert.ok(await p.evaluate("!!document.querySelector('.rp-analytics')")),{timeout:2000});
     const info=await p.evaluate(`(()=>{const root=document.querySelector('.rp-analytics'),tiles=root.querySelector('.rp-analytics-tiles'),pairs=root.querySelector('.rp-analytics-pair'),vis=n=>n.getClientRects().length>0;return {overflow:document.documentElement.scrollWidth,phrase:root.textContent.includes('We do not count this yet'),tiles:tiles?.children.length||0,cols:tiles?getComputedStyle(tiles).gridTemplateColumns.split(' ').length:0,pairs:pairs?getComputedStyle(pairs).gridTemplateColumns.split(' ').length:0,charts:[...root.querySelectorAll('[data-rp-chart]')].filter(vis).length,apply:[...root.querySelectorAll('button')].some(b=>b.textContent.trim()==='Apply'),compare:root.querySelector('[role=switch]')?.getAttribute('aria-checked'),notes:[...root.querySelectorAll('summary')].filter(s=>s.textContent==='How these are counted').length};})()`);
     assert.ok(info.overflow<=width+1,`${slug}/${width}/${theme}: overflow ${info.overflow}`);
     assert.equal(info.phrase,false);assert.equal(info.apply,false);assert.equal(info.notes,1);
     if(slug!=='live'){assert.equal(info.tiles,5);assert.equal(info.cols,width===390?2:5,'the tiles fill their row');assert.equal(info.charts,1);assert.equal(info.compare,'true');}
     assert.equal(info.pairs,width===390?1:2);
     if(proof){
      const target=path.join(proof,`report-${slug}-${width}-${theme}.jpg`);
      if(!process.env.OV_PROOF_REUSE||!fs.existsSync(target)){
       await p.send('Page.bringToFront');
       const shot=await p.send('Page.captureScreenshot',{format:'jpeg',quality:82});fs.writeFileSync(target,Buffer.from(shot.data,'base64'));
      }
     }
     if(slug==='overview'){
      await p.evaluate("document.querySelector('[data-rp-metric=views-chart]').click()");
      const gap=await p.evaluate(`(()=>{const panel=document.querySelector('[data-rp-chart=views-chart]'),g=panel.querySelector('.rp-chart-gap'),next=panel.querySelector('[data-date="2026-12-27"]');return {visible:!panel.hidden,charts:[...document.querySelectorAll('[data-rp-chart]')].filter(c=>!c.hidden).length,fill:getComputedStyle(g).fill,dash:!!panel.querySelector('.rp-chart-gap-dash'),noOverlap:g.getBoundingClientRect().right<=next.getBoundingClientRect().left,label:document.querySelector('[data-rp-metric=views-chart]').getAttribute('aria-current')};})()`);
      assert.deepEqual(gap,{visible:true,charts:1,fill:'none',dash:true,noOverlap:true,label:'true'});
      assert.ok(await p.evaluate("!![...document.querySelectorAll('#rp-site-table tbody td')].find(c=>c.textContent.trim()==='—'&&(c.title||c.querySelector('[title]')) )"),'unknown row has a quiet dash with a reason');
     }else if(slug==='live'){
      await p.evaluate("window.__oldList=document.getElementById('rp-live-pages');document.dispatchEvent(new Event('visibilitychange'));");
      await h.eventually(async()=>assert.equal(await p.evaluate("document.getElementById('rp-live-pages').textContent.trim()"),'Quiet right now'),{timeout:2000});
      assert.ok(await p.evaluate("window.__oldList===document.getElementById('rp-live-pages')&&document.getElementById('rp-live-bots').textContent.trim()==='Quiet right now'"));
     }
    }
   }finally{await p.close();await context.dispose();}
  }
  console.log('overview-finish-chrome: 12 local page checks, 390/1280 dark/light, one selected chart, hollow gap, live refresh; '+((Date.now()-started)/1000).toFixed(1)+'s');
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
