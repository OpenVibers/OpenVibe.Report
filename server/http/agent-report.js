'use strict';
const {report}=require('../traffic/agent-report');
const {view}=require('../views/agent-report');
const {staff}=require('openvibe-contracts');
function csv(data){
    const list=[];
    for(const [section,rows] of Object.entries(data))if(Array.isArray(rows))for(const row of rows)if(row&&typeof row==='object')list.push({section,...row});
    if(data.overview){
        const {daily,...overview}=data.overview;
        list.unshift({section:'overview',...overview});
        for(const row of daily||[])list.push({section:'daily',...row});
    }
    const cols=[...new Set(list.flatMap(Object.keys))];
    const cell=v=>{
        let s=v==null?'':typeof v==='object'?JSON.stringify(v):String(v);
        if(typeof v==='string'&&/^[=+@\-\t\r]/.test(s))s="'"+s;
        return '"'+s.replace(/"/g,'""')+'"';
    };
    return [cols.map(cell).join(','),...list.map(row=>cols.map(k=>cell(row[k])).join(','))].join('\r\n')+'\r\n';
}
function mount(r,{store,json=false}){
    const handle=opts=>async(req,res)=>{
        const options={...opts,site:req.params.site,template:req.params.template,agent:req.params.agent,html:!json&&!['csv','json'].includes(req.query.format)};
        if(options.staff){
            res.set('Cache-Control','private, no-store').set('X-Robots-Tag','noindex, nofollow');
            if(!req.user||!staff.can(req.user,'staff.site.view'))return res.status(req.user?403:401).send('Staff sign-in required.');
        }
        try{
            if(!store)throw new Error('unavailable');
            const data=await report(store,req.query,options);
            if(!data)return json?res.status(404).json({error:'traffic.not_found'}):res.status(404).send('No publishable counts.');
            if(!options.staff)res.set('Cache-Control','public, max-age=60');
            if(req.query.format==='csv')return res.set('Content-Disposition','attachment; filename="agent-analytics.csv"').type('text/csv').send(csv(data));
            if(json||req.query.format==='json'){if(!options.staff)res.set('Access-Control-Allow-Origin','*');return res.json(data);}
            return res.type('html').send(view(data,options,req.query));
        }catch{return json?res.status(503).json({error:'traffic.unavailable'}):res.status(503).send('Traffic counts are unavailable.');}
    };
    if(!json){r.get('/agents/staff/services',handle({staff:true}));r.get('/apis/staff',handle({api:true,staff:true}));}
    r.get('/agents',handle({}));r.get('/agents/:agent',handle({}));
    r.get('/apis',handle({api:true}));
    r.get('/apis/:site/:template',handle({api:true}));
}
module.exports={mount};
