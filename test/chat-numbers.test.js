'use strict';
const assert = require('node:assert/strict');
const { boot } = require('./helpers/boot');
const { fixture, clock } = require('./helpers/chat-numbers');
function section(html, id) {
    const at=html.indexOf('aria-labelledby="'+id+'"'); assert.ok(at>=0);
    return html.slice(at,html.indexOf('</section>',at));
}
(async()=>{
    const t=await boot(fixture());
    try {
        const response=await t.get('/stats?days=30'); assert.equal(response.status,200);
        const chat=section(response.text,'rp-chat-h');
        assert.match(chat,/The last 30 days/);
        assert.match(section((await t.get('/stats?days=7')).text,'rp-chat-h'),/The last 7 days/);
        for (const [name,n] of [['Rooms opened',32],['People in chat',7],['Wrote something',3],['Only read',4]]) {
            assert.ok(chat.includes('rp-tile-l">'+name+'</span><b class="rp-tile-v">'+n+'</b>'));
        }
        assert.match(chat,/Sat 26 Dec: 12 rooms opened so far/);
        assert.match(chat,/Fri 18 Dec: not counted/);
        assert.match(chat,/Thu 17 Dec: 0 rooms opened/);
        assert.match(chat,/Sat 26 Dec: 3 new people so far/);
        assert.match(chat,/Only read: not counted by day/);
        assert.doesNotMatch(chat,/Chatters|Lurkers|on pace|Dashed|fixture-scope-group|2026-12-11|Fri 11 Dec|Messages per/);
        assert.match(chat,/5 quiet days, Dec 19 to 23/);
        assert.match(chat,/Show as a table/); assert.match(chat,/How this is counted/);
        assert.ok(chat.indexOf('Sat, Dec 26')<chat.indexOf('Fri, Dec 25'));
        assert.match(section(response.text,'rp-mail-h'),/Account check/);
    } finally {await t.close();}
    for (const opts of [{failed:true},{dayRows:[{day:'2026-02-30',opens:2},{day:'2026-12-24',views:10}]}]) {
        const t=await boot(fixture(opts));
        try {
            const chat=section((await t.get('/stats')).text,'rp-chat-h');
            assert.match(chat,/People in chat<\/span><b class="rp-tile-v">7/);
            assert.doesNotMatch(chat,/Chat by day|role="slider"|quiet days/);
        } finally {await t.close();}
    }
    const {comparison, render}=require('../server/views/chat-numbers');
    const now='2027-01-01';
    function full(start,n){const daily=Array.from({length:7},(_,i)=>({day:'2026-12-'+(start+i),opens:20,people:10,chats:7}));return{daily,observedAt:'2027-01-01T00:00:00Z',from:daily[0].day,to:daily.at(-1).day,totals:{opens:n},people:{total:n}};}
    const cur=full(23,150),prev=full(16,100);
    assert.match(comparison(cur,prev,'opens',7,now),/↑ 50%/);
    assert.match(comparison(full(23,50),prev,'opens',7,now),/↓ 50%/);
    assert.equal(comparison({...cur,observedAt:cur.to+'T12:00:00Z'},prev,'opens',7,now),'');
    assert.equal(comparison(cur,prev,'people',7,now),'');
    assert.equal(comparison(cur,full(16,99),'opens',7,now),'');
    assert.equal(comparison(cur,{...prev,daily:prev.daily.slice(1)},'opens',7,now),'');
    assert.equal(comparison(cur,prev,'opens',7,cur.to),'');
    assert.equal(comparison(cur,full(15,100),'opens',7,now),'');
    assert.doesNotMatch(render({people:{hidden:true,total:2,chat:{lurkers:2}}},clock,7),/People in chat|Only read/);
    console.log('Chat numbers: labels, period, actual, gaps, comparison boundaries, hidden split, offline and unchanged Email passed');
})().catch(e=>{console.error(e);process.exitCode=1});
