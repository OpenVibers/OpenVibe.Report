'use strict';
const {report}=require('../traffic/agent-report');
const {view}=require('../views/agent-report');
const {staff}=require('openvibe-contracts');
function mount(r,{store,json=false}){
    const handle=opts=>async(req,res)=>{
        const options={...opts,site:req.params.site,template:req.params.template,agent:req.params.agent};
        if(options.staff){
            res.set('Cache-Control','private, no-store').set('X-Robots-Tag','noindex, nofollow');
            if(!req.user||!staff.can(req.user,'staff.site.view'))return res.status(req.user?403:401).send('Staff sign-in required.');
        }
        try{
            if(!store)throw new Error('unavailable');
            const data=await report(store,req.query,options);
            if(!data)return json?res.status(404).json({error:'traffic.not_found'}):res.status(404).send('No publishable counts.');
            if(!options.staff)res.set('Cache-Control','public, max-age=60');
            if(json)return res.set('Access-Control-Allow-Origin','*').json(data);
            return res.type('html').send(view(data,options,req.query));
        }catch{return json?res.status(503).json({error:'traffic.unavailable'}):res.status(503).send('Traffic counts are unavailable.');}
    };
    if(!json)r.get('/agents/staff/services',handle({staff:true}));
    r.get('/agents',handle({}));r.get('/agents/:agent',handle({}));
    r.get('/apis',handle({api:true}));
    if(!json)r.get('/apis/:site/:template',handle({api:true}));
}
module.exports={mount};
