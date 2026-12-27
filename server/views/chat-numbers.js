'use strict';
const { esc } = require('openvibe-shared/kit');
const { count, rows, table } = require('./numbers-daily');
const DAY = 86400000;
// Media's dated rows count new people and daily room writers, not distinct
// people in the selected window. No daily read-only or message count exists.
const measures = [
    ['opens', 'Rooms opened', 'rooms opened', a => a.totals?.opens],
    ['people', 'People in chat', 'new people', a => a.people?.hidden ? null : a.people?.total],
    ['chats', 'Wrote something', 'daily room writers', a => a.people?.hidden ? null : a.people?.chat?.chatters],
    ['readers', 'Only read', 'people who only read', a => a.people?.hidden ? null : a.people?.chat?.lurkers],
];
const iso = n => new Date(n).toISOString().slice(0, 10);
const ms = day => Date.parse(day + 'T00:00:00Z');
const dayKey = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(ms(d)) && iso(ms(d)) === d;
const fmt = v => v.toLocaleString('en-US');
const label = day => new Date(ms(day)).toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' }).replace(',', '');
const fields = ['opens','people','chats'];
const firstWhole = '2026-12-15';
function series(chat, today, days) {
    const last = dayKey(chat.to) && chat.to < today ? chat.to : today;
    const first = iso(ms(last) - (days - 1) * DAY);
    const byDay = new Map(rows(chat.daily, fields).filter(r => r.day >= first && r.day >= firstWhole && r.day <= last).map(r => [r.day,r]));
    if (![...byDay.values()].some(r => fields.some(k => r[k] !== null))) return [];
    const start = first > firstWhole ? first : firstWhole;
    const out = [];
    for (let i = ms(start); i <= ms(last); i += DAY) {
        const day = iso(i);
        out.push(byDay.get(day) || {day, opens:null, people:null, chats:null});
    }
    return out;
}
// A dated row is positive evidence of coverage; a missing row is not a zero.
// Never compare a current partial day or a previous answer for another window.
function comparison(current, previous, key, days, today) {
    const complete = a => a && dayKey(a.from) && dayKey(a.to) && a.from >= firstWhole && a.to < today
        && Date.parse(a.observedAt) >= ms(a.to)+DAY
        && ms(a.to)-ms(a.from) === (days-1)*DAY && series(a,today,days).filter(r=>r.opens!=null).length === days;
    // Media keeps the last visit/post for each actor, not a historical daily
    // distinct-person ledger. A retrospective lookup cannot prove this delta.
    if (key !== 'opens') return '';
    if (!complete(current) || !complete(previous) || ms(current.from)-ms(previous.to)!==DAY) return '';
    const value=measures.find(m=>m[0]===key)[3];
    const before=count(value(previous)), after=count(value(current));
    if (before==null || before<100 || after==null) return '';
    const percent=Math.round((after-before)*100/before);
    return '<small class="rp-chat-change">'+(percent>0?'↑ ':percent<0?'↓ ':'→ ')+Math.abs(percent)+'% vs prior period</small>';
}
function spark(daily,k) {
    if (!daily.some(r=>r[k]!=null)) return '<small class="rp-chat-nodays">Not counted by day</small>';
    const high=Math.max(1,...daily.map(r=>r[k]||0));
    const commands=[], gaps=[]; let connected=false;
    daily.forEach((r,i)=>{
        if (r[k]==null) {
            const step=96/Math.max(1,daily.length-1);
            gaps.push('<rect x="'+Math.max(0,2+(i-.5)*step).toFixed(2)+'" y="1" width="'+Math.min(100,step).toFixed(2)+'" height="23" fill="url(#chat-gap-'+k+')"/>');
            connected=false; return;
        }
        const x=(2+i*96/Math.max(1,daily.length-1)).toFixed(2), y=(22-19*r[k]/high).toFixed(2);
        commands.push((connected?'L':'M')+x+' '+y, 'l0.01 0'); connected=true;
    });
    return '<svg class="rp-chat-spark" viewBox="0 0 100 25" preserveAspectRatio="none" aria-hidden="true"><defs><pattern id="chat-gap-'+k+'" patternUnits="userSpaceOnUse" width="4" height="4"><line x1="0" y1="4" x2="4" y2="0" stroke="currentColor" opacity=".4"/></pattern></defs>'+gaps.join('')+'<path d="'+commands.join(' ')+'"/></svg>';
}
function axis(values) {
    const peak=Math.max(1,...values.filter(v=>v!=null)), raw=peak/2, exponent=10**Math.floor(Math.log10(raw));
    const step=Math.max(1, [1,2,5,10].find(x=>x*exponent>=raw)*exponent);
    return step*2;
}
function panel(daily, metric, today, active) {
    const [k, title, unit]=metric, any=daily.some(r=>r[k]!=null), top=axis(daily.map(r=>r[k]));
    const attrs='id="chat-plot-'+k+'" data-plot="'+k+'"'+(active?'':' hidden');
    if (!any) return '<div '+attrs+'><p>'+esc(title)+': not counted by day.</p></div>';
    const text = r => label(r.day)+': '+(r[k]==null?'not counted':fmt(r[k])+' '+unit+(r.day===today?' so far':''));
    const last=daily.at(-1);
    return '<div '+attrs+'><output id="chat-read-'+k+'" class="rp-chat-read" aria-live="polite">'+esc(text(last))+'</output>'
        +'<div class="rp-chat-plot"><div class="rp-chat-axis" aria-hidden="true"><span>'+fmt(top)+'</span><span>'+fmt(top/2)+'</span><span>0</span></div>'
        +'<div class="rp-chat-bars" tabindex="0" role="slider" aria-describedby="chat-read-'+k+'" aria-label="'+esc(title)+' by UTC day" aria-valuemin="1" aria-valuemax="'+daily.length+'" aria-valuenow="'+daily.length+'" aria-valuetext="'+esc(text(last))+'">'
        +daily.map((r,i)=>'<span aria-hidden="true" class="rp-chat-day'+(r[k]==null?' is-missing':'')+(r.day===today?' is-today':'')+(r===last?' is-picked':'')+(i%Math.max(3,Math.ceil(daily.length/10))===0?' has-label':'')+'" data-day="'+i+'" data-read="'+esc(text(r))+'">'
            +(r[k]!=null?'<i style="height:'+Math.min(100,r[k]/top*100).toFixed(3)+'%"></i>':'')+'<small>'+Number(r.day.slice(8))+'</small></span>').join('')
        +'</div></div>'+(daily.some(r=>r[k]==null)?'<small class="rp-chat-key"><i aria-hidden="true"></i> Not counted</small>':'')+'</div>';
}
function render(chat,chartNow,days,{compact=false,compare=true}={}) {
    if (!chat) return '';
    const today=iso(chartNow), daily=series(chat,today,days);
    const shown=measures.filter(([key,,,value])=>count(value(chat))!=null || !compact && daily.some(r=>r[key]!=null));
    if (!shown.length) return '';
    const selected = compact ? shown.find(m=>daily.some(row=>row[m[0]]!=null)) : shown[0];
    return '<section class="rp-chat-numbers" aria-labelledby="rp-chat-h"><h2 id="rp-chat-h">Chat</h2>'
        +(compact?'':'<p class="rp-chat-period">The last '+days+' days <span>· UTC</span></p>')+'<div class="rp-tiles rp-metric-grid">'
        +shown.map(([k,title,,value],i)=>{
            const measurable=daily.some(r=>r[k]!=null),body='<span class="rp-tile-l">'+title+'</span><b class="rp-tile-v">'+(count(value(chat))==null?'Not counted':fmt(value(chat)))+'</b>'+(compare?comparison(chat,chat.previous,k,days,today):'')+(compact&&!measurable?'':spark(daily,k));
            return compact&&!measurable?'<div class="rp-tile">'+body+'</div>':'<button type="button" class="rp-tile" data-chat-metric="'+k+'" aria-pressed="'+(selected&&selected[0]===k)+'" aria-controls="chat-plot-'+k+'">'+body+'</button>';
        }).join('')
        +'</div>'+shown.map(m=>compact&&!daily.some(r=>r[m[0]]!=null)?'':panel(daily,m,today,selected&&selected[0]===m[0])).join('')
        +'<div class="rp-chat-links">'+table(daily,[['opens','Rooms opened'],['people','New people'],['chats','Daily room writers']],'Chat by day',chartNow)
        +(compact?'':'<details class="rp-number-details"><summary>How this is counted</summary><p class="rp-fine">Room opens count visits, not distinct rooms. People in chat counts distinct people during the period. Wrote something and Only read split those people by whether they posted. By day, Media counts new people and writers once per room; it does not count daily read-only people. Direct messages are never counted. Daily coverage starts 15 Dec 2026. Missing days are not counted; zero is a measured zero. Today is the count so far, not a forecast.</p></details>')+'</div></section>';
}
module.exports={ render, series, comparison };
