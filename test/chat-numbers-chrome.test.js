'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const h=require('openvibe-shared/browser-harness');
const {boot}=require('./helpers/boot'), {fixture}=require('./helpers/chat-numbers');
if(process.env.OV_SKIP_BROWSER==='1'||!h.findChrome()){console.log('chat-numbers-chrome: skipped (no Chrome)');process.exit(0);}
(async()=>{
    const t=await boot(fixture()), tmp=fs.mkdtempSync(path.join(os.tmpdir(),'chat-figures-'));
    let browser;
    try{
        browser=await h.launch({tmpDir:tmp});
        for(const width of [320,360,390,768,1280]) for(const theme of ['daylight','vibe','abyss']){
            const ctx=await browser.newContext(), p=await h.openPage(browser,ctx,{width,height:850,block:['https://*']});
            try{
                await p.send('Network.setCookie',{name:'ov_theme_id',value:theme,url:t.base});
                await p.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('ov_theme',JSON.stringify({id:${JSON.stringify(theme)}}));localStorage.setItem('ov_display',JSON.stringify({scheme:'manual',seasonal:'off'}));`});
                await p.goto(t.base+'/stats?days=30',{maxMs:10000});
                const size=await p.evaluate(`(()=>{const s=document.querySelector('.rp-chat-numbers'), b=s.querySelector('.rp-chat-bars');s.scrollIntoView();
                    return { theme:document.documentElement.dataset.themeMode,overflow:document.documentElement.scrollWidth-innerWidth,
                    chat:s.scrollWidth-s.clientWidth,targets:[...s.querySelectorAll('button,summary')].map(x=>x.getBoundingClientRect().height),
                    series:s.querySelectorAll('[data-plot]:not([hidden])').length, selected:s.querySelector('[aria-pressed=true]').dataset.chatMetric,
                    axis:s.querySelector('.rp-chat-axis').innerText,labels:b.querySelectorAll('.has-label').length,
                    spark:s.querySelector('.rp-chat-spark path').getAttribute('d'), gap:getComputedStyle(b.querySelector('.is-missing')).backgroundImage,
                    partial:getComputedStyle(b.querySelector('.is-today i')).opacity,initial:b.getAttribute('aria-valuetext'),
                    links:[...s.querySelectorAll('summary')].map(x=>x.getBoundingClientRect().top), email:document.querySelectorAll('#email .rp-tile').length};})()`);
                assert.equal(size.theme,theme==='daylight'?'light':'dark');
                assert.ok(size.chat<=1 && size.overflow<=1,JSON.stringify({width,theme,size}));
                assert.ok(size.targets.every(h=>h>=44)); assert.equal(size.email,3);
                assert.equal(size.series,1);assert.equal(size.selected,'opens');
                assert.deepEqual(size.axis.split('\n').filter(Boolean),['20','10','0']);
                assert.ok(size.labels>=2);assert.ok(size.spark.split('M').length>=3);assert.match(size.gap,/gradient/);
                assert.ok(Number(size.partial)<1);assert.equal(size.initial,'Sat 26 Dec: 12 rooms opened so far');
                assert.ok(Math.abs(size.links[0]-size.links[1])<=1);
                const rect=await p.evaluate(`(()=>{const b=document.querySelector('[data-plot=opens] .rp-chat-bars');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.left+r.width*(3.5/12),y:r.top+20,left:r.left,w:r.width};})()`);
                await p.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:rect.x,y:rect.y});
                const read=()=>p.evaluate("document.querySelector('[data-plot]:not([hidden]) output').textContent");
                await h.eventually(async()=>assert.match(await read(),/Fri 18 Dec: not counted/));
                await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
                await p.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:rect.left+rect.w*.125,y:rect.y}]});
                await p.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
                await h.eventually(async()=>assert.match(await read(),/Wed 16 Dec: 0 rooms opened/));
                await p.evaluate("document.querySelector('[data-chat-metric=people]').click();document.querySelector('[data-plot=people] .rp-chat-bars').focus()");
                await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
                await h.eventually(async()=>assert.equal(await read(),'Fri 25 Dec: 2 new people'));
                const ax=await p.send('Accessibility.getFullAXTree');
                assert.ok(ax.nodes.some(n=>!n.ignored&&n.role?.value==='slider'&&n.name?.value==='People in chat by UTC day'&&n.description?.value==='Fri 25 Dec: 2 new people'));
                await p.evaluate("document.querySelector('[data-chat-metric=readers]').click()");
                assert.match(await p.evaluate("document.querySelector('[data-plot]:not([hidden])').textContent"),/Only read: not counted by day/);
                const opened=await p.evaluate(`(()=>{const s=document.querySelector('.rp-chat-numbers'),d=s.querySelector('details');d.querySelector('summary').click();return {open:d.open,text:d.innerText,over:document.documentElement.scrollWidth-innerWidth};})()`);
                assert.equal(opened.open,true);assert.match(opened.text,/5 quiet days/);assert.ok(opened.over<=1);
                console.log('chat figures: '+width+'px '+theme+' passed');
            }finally{await p.close();await ctx.dispose();}
        }
    }finally{if(browser)await browser.close();await t.close();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
