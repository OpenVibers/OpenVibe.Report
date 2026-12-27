'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const h=require('openvibe-shared/browser-harness');
const {boot}=require('./helpers/boot');
const {createTrafficCollector}=require('../server/traffic/collect');
if(!h.findChrome()){console.log('agent analytics browser skipped: no Chrome');process.exit(0);}
(async()=>{
 const t=await boot({db:true}),dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-chrome-'));let browser;
 try{
   const coll=createTrafficCollector({store:t.ctx.store,verify:async()=>'yes',recent:null});
   const line=JSON.stringify({t:new Date().toISOString(),h:'openvibe.report',m:'GET',u:'/api/v1/rundown/topics',ua:'GPTBot',a:'192.0.2.8',s:200,b:100,rt:0.01});
   await t.ctx.store.tx(async()=>coll.writeRows(await coll.aggregate(Array(6).fill(line))));
   browser=await h.launch({tmpDir:dir});
   // Every page at the narrowest and the widest, the two lists between them, and the other two themes on the first
   // page: 16 of the 48 combinations, so a busy machine finishes inside the runner's minute.
   const API='/apis/openvibe.report/'+encodeURIComponent('/api/v1/rundown/topics');
   const plan=[[360,'dark',['/agents','/agents/GPTBot','/apis',API]],[1280,'dark',['/agents','/agents/GPTBot','/apis',API]],
     [390,'dark',['/agents','/apis']],[768,'dark',['/agents','/apis']],...[390,1280].flatMap(w=>['light','black'].map(x=>[w,x,['/agents']]))];
   for(const [width,theme,routes] of plan){
     const context=await browser.newContext(),p=await h.openPage(browser,context,{width,height:860,block:['https://*']});
     try{
       await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme==='light'?'light':'dark'},{name:'prefers-reduced-motion',value:'reduce'}]});
       const themeId=theme==='light'?'daylight':'vibe';
       await p.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('ov_theme',JSON.stringify({id:${JSON.stringify(themeId)}}));localStorage.setItem('ov_display',JSON.stringify({scheme:'manual',seasonal:'off',motion:'off',oled:${JSON.stringify(theme==='black'?'on':'off')}}));`});
       await p.send('Network.setCookie',{name:'ov_theme_id',value:themeId,url:t.base});
       for(const route of routes){
         await p.goto(t.base+route,{maxMs:6000,quietMs:100,minMs:50});
         // The shared picker and the deferred local enhancer load independently.
         await p.evaluate(`(async()=>{const until=Date.now()+3000;while(Date.now()<until&&!document.querySelector('.ar-filters button[type=submit][hidden]'))await new Promise(r=>setTimeout(r,50));})()`);
         const m=await p.evaluate(`(()=>{const first=document.querySelector('.ar [role=cell]'),stat=document.querySelector('.ar [role=cell]:not(.ar-endpoint)'),end=document.querySelector('.ar-api-table .ar-endpoint > small'),b=document.querySelector('.ar-filters .ov-sel:not([hidden])')||document.querySelector('.ar-filters select'),apply=document.querySelector('.ar-filters button[type=submit]');b?.focus();return {mode:document.documentElement.dataset.themeMode,oled:document.documentElement.dataset.ovOled,overflow:document.documentElement.scrollWidth-innerWidth,body:first?.textContent,height:b?.getBoundingClientRect().height,focused:document.activeElement===b,applyHidden:apply?.hidden,mobile:stat?.querySelector('small')&&getComputedStyle(stat.querySelector('small')).display,endpoint:end&&getComputedStyle(end).display};})()`);
         assert.equal(m.mode,theme==='light'?'light':'dark');if(theme==='black')assert.equal(m.oled,'on');assert.ok(m.body,route);assert.ok(m.overflow<=1,JSON.stringify({width,theme,route,m}));assert.ok(m.height>=44 && m.focused,JSON.stringify({width,theme,route,m}));assert.ok(m.applyHidden,JSON.stringify({width,theme,route,m}));
         if(width<900){if(route==='/agents'&&width<700)assert.equal(m.mobile,'none','compact agent rows do not repeat headers');else assert.notEqual(m.mobile,'none',JSON.stringify({width,theme,route,m}));if(route==='/apis')assert.equal(m.endpoint,'none','a full-width endpoint cell does not repeat its header');}
         if(process.env.OV_PROOF_DIR && (width===390||width===1280) && theme==='light' && route==='/agents'){
           await p.evaluate('window.scrollTo(0,0)');
           const shot=await p.send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(process.env.OV_PROOF_DIR,'agents-after-'+width+'.png'),Buffer.from(shot.data,'base64'));
         }
       }
     }finally{await p.close();await context.dispose();}
   }
   console.log('16 synthetic mounted page/width/theme combinations passed');
 }finally{if(browser)await browser.close();await t.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
