'use strict';
// Published aggregate counts only: no request identities, database, account or producer lookups.
const base={days:7,from:'2026-12-20T00:00:00.000Z',until:'2026-12-27T00:00:00.000Z',coverage:'Synthetic fixture',rows:[]};
const row=(agent,requests,verification,extra={})=>({agent,requests,verification,kind:'ai_assistant',group:'ai',maker:'Fixture maker',bytes:requests*100,seconds:requests/10,error_pct:0,change_pct:0,daily:[{day:'2026-12-24',n:5},{day:'2026-12-25',n:requests}],...extra});
function data(){
    return {...base,rows:[
        row('ChatGPT-User',200,'Not verified'), row('ChatGPT-User',9046,'Verified',{change_pct:17992}),row('ChatGPT-User',118,'Claim failed'),
        row('Claude-User',500,'Not verified',{change_pct:1000}), row('GPTBot',50,'Verified',{kind:'ai_crawler',change_pct:null}),
        row('Other program',12,'Not verified',{kind:'bot',group:'other',maker:null}),row('Other program',7,'Not verified',{kind:'monitor',group:'other',maker:null}),
    ],overview:{requests:9933,bytes:993300,agents:5,new_agents:0,share:.3,daily:[{day:'2026-12-24',requests:100,bytes:10000,agents:5,share:.2,groups:{ai:88,other:12}},{day:'2026-12-25',requests:9833,bytes:983300,agents:5,share:.3,groups:{ai:9826,other:7}}]}};
}
const apiRow=(agent,requests,extra={})=>({agent,who:'ai_assistant',host:'openvibe.report',template:'/api/frame/online',method:'GET',version:null,documented:true,requests,bytes:requests*100,seconds:requests*.01,avg_ms:10,missing:0,refused:0,ok:requests,redirects:0,errors:0,...extra});
function apiData(){return {...base,rows:[apiRow('ChatGPT-User',150),apiRow('Claude-User',100),apiRow('GPTBot',75),apiRow('curl',25,{who:'script'}),apiRow('GPTBot',10,{method:'POST',errors:null}),apiRow('GPTBot',7,{host:'openvibe.live'})],previousRows:[apiRow('ChatGPT-User',50),apiRow('Claude-User',50)]};}
function detailData(){return {...data(),rows:data().rows.filter(r=>r.agent==='ChatGPT-User'),about:'fetches a page because a person asked',verified_how:'Publisher’s public address ranges',source:'https://example.invalid/',apis:[],sites:[],kinds:[],hours:[],families:[],refusals:[]};}
module.exports={data,apiData,detailData,row,apiRow};
