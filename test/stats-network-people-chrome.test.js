'use strict';
// The genuine /stats HTML and shared table, with a fictional public aggregate and no remote requests.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const h = require('openvibe-shared/browser-harness');
const { boot, stubFetch, defaults } = require('./helpers/boot');
if (!h.findChrome() || process.env.OV_SKIP_BROWSER === '1') {
    if (process.env.OV_REQUIRE_BROWSER === '1') throw Error('Chrome required');
    console.log('stats-network-people-chrome: skipped (no Chrome)'); process.exit(0);
}
(async () => {
    const now = Date.parse('2027-01-02T09:20:10Z');
    const data = { ...defaults().stats, window_days: 30, generated_at: new Date(now).toISOString(), sites: [
        { id: 'live', name: 'OpenVibe.Live', host: 'openvibe.live', unique_visitors: 47, pageviews: 90 },
        { id: 'chat', name: 'OpenVibe.Chat', host: 'openvibe.chat', unique_visitors: 31, pageviews: 70 },
    ] };
    const other = stubFetch({stats:data});
    const t = await boot({ now: () => now, fetchImpl: async (url, opts) => new URL(url).pathname === '/api/v1/frame/today'
        ? new Response(JSON.stringify({day:'2027-01-02',people_here_now:23,people_today:1234}),{headers:{'content-type':'application/json','cache-control':'public, max-age=50'}}) : other(url, opts) });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'report-network-people-'));
    let browser;
    try {
        browser = await h.launch({tmpDir:dir,args:['--no-proxy-server','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
        for (const width of [390,1280]) for (const theme of ['dark','light']) {
            const ctx=await browser.newContext(), p=await h.openPage(browser,ctx,{width,height:900,block:['https://*']});
            try {
                await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
                const themeId=theme==='dark'?'vibe':'daylight';
                await p.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('ov_theme',JSON.stringify({id:${JSON.stringify(themeId)}}));localStorage.setItem('ov_display',JSON.stringify({scheme:'manual',seasonal:'off'}));`});
                await p.goto(t.base+'/stats',{maxMs:8000,quietMs:80,minMs:40});
                await h.eventually(async()=>assert.ok(await p.evaluate("!!document.querySelector('#rp-site-table th button')")),{timeout:8000});
                const model=await p.evaluate(`(()=>{const root=document.querySelector('#rp-network-people');const headers=[...document.querySelectorAll('#rp-site-table th')];const i=headers.findIndex(x=>x.textContent.includes('Visitors'));return {counts:[...root.querySelectorAll('.rp-tile')].map(x=>[x.querySelector('.rp-tile-l').textContent,x.querySelector('.rp-tile-v').textContent]),sites:[...document.querySelectorAll('#rp-site-table tbody tr')].map(row=>[row.cells[0].textContent,row.cells[i]?.textContent]),fit:root.scrollWidth<=root.clientWidth+1&&[...root.querySelectorAll('.rp-tile')].every(x=>x.scrollWidth<=x.clientWidth+1),page:document.documentElement.scrollWidth}})()`);
                assert.deepEqual(model.counts,[['Here now','23'],['People today','1,234']],`${width} ${theme}: public network counts`);
                assert.deepEqual(model.sites,[['OpenVibe.Live','47'],['OpenVibe.Chat','31']],`${width} ${theme}: period Visitors are independent`);
                assert.ok(model.fit&&model.page<=width+1,`${width} ${theme}: no overflow`);
                const hit=await p.evaluate(`(()=>{const el=document.getElementById('rp-site-search');el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,h:r.height,w:r.width};})()`);
                if(width===390){await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});await p.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:hit.x,y:hit.y}]});await p.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
                else await p.evaluate("document.getElementById('rp-site-search').focus()");
                assert.equal(await p.evaluate('document.activeElement.id'),'rp-site-search');
                await p.send('Input.insertText',{text:'chat'});
                await h.eventually(async()=>assert.deepEqual(await p.evaluate("[...document.querySelectorAll('#rp-site-table tbody tr .rp-site-link')].map(x=>x.textContent)"),['OpenVibe.Chat']),{timeout:3000});
                await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9}); await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
                assert.ok(await p.evaluate("document.activeElement.matches('#rp-site-table th button')"),`${width} ${theme}: table sorting reachable by keyboard`);
                assert.deepEqual(p.state.errors.filter(e=>e.source==='exception').map(e=>e.text),[]);
                console.log(`${width} ${theme}: network counts, period visitors, no overflow and touch/keyboard search`);
            } finally {await p.close();await ctx.dispose();}
        }
    } finally { try { await browser?.close(); } finally { await t.close(); fs.rmSync(dir,{recursive:true,force:true}); } }
})().catch(e=>{console.error(e);process.exitCode=1;});
