'use strict';

// The shared metrics table owns layout and sorting. Add site marks and daily opens after each draw.
document.addEventListener('DOMContentLoaded', () => {
    const data = document.getElementById('rp-site-data');
    const mount = document.getElementById('rp-site-table');
    const search = document.getElementById('rp-site-search');
    if (!data || !mount || !search || !window.OVMetrics) return;
    let sites;
    try { sites = JSON.parse(data.textContent); } catch { return; }
    if (!Array.isArray(sites)) return;
    const metrics = window.OVMetrics;
    const count = (value, partial = false) => value == null ? '—' : (partial ? 'At least ' : '') + Number(value).toLocaleString('en-US');
    // The shared table keeps no link from a row back to its data, and two sites can share a name. The name cell is
    // written once per row in the drawn order, so that order names each row's own site.
    let drawn = [];
    const columns = [
        { key: 'name', label: 'Site', format: (value, site) => { drawn.push(site); return value == null ? '' : String(value); } },
        { key: 'views', label: 'Page views', numeric: true, format: (v,site) => count(v,site.viewsPartial) },
        { key: 'people', label: 'People', numeric: true, format: (v,site) => count(v,site.peoplePartial) },
        ...(sites.some(site=>site.compare!==false) ? [{ key: 'change', label: 'Change', numeric: true, format: v => v==null?'—':`${v>0?'+':''}${v}%` }] : []),
        { key: 'trend', label: sites[0]?.trendLabel || '30-day curve', format: () => '—' },
        ...(sites.some(site=>site.engaged!=null)?[{ key:'engaged',label:'Engaged',numeric:true,format:v=>count(v) }]:[]),
    ];

    function draw() {
        const query = search.value.trim().toLocaleLowerCase();
        const shown = sites.filter((site) => `${site.name} ${site.host || ''}`.toLocaleLowerCase().includes(query));
        const table = metrics.table(shown, columns, { sort: { key: 'views', dir: 'desc' }, caption: `${shown.length} sites` });
        mount.classList.remove('ovm-table-wrap');
        mount.replaceChildren(table);
        decorateRows(table);
        table.querySelectorAll('th button').forEach((button) => button.addEventListener('click', () => {
            // Shared table redraws its rows after the click handler runs.
            queueMicrotask(() => decorateRows(table));
        }));
    }

    function calendarSpark(points, name) {
        const known = points.filter(p => p && p.n != null && Number.isFinite(Number(p.n)));
        if (!known.length) return null;
        const ns='http://www.w3.org/2000/svg', make=(tag,attrs)=>{
            const el=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));return el;
        };
        const w=120,h=28,max=Math.max(1,...known.map(p=>Number(p.n)));
        const svg=make('svg',{class:'ovm-spark',viewBox:`0 0 ${w} ${h}`,preserveAspectRatio:'none',role:'img','aria-label':`${name}: daily opens, missing days are gaps`});
        let run=[];
        const draw=()=>{if(run.length===1)svg.append(make('circle',{cx:run[0][0],cy:run[0][1],r:1.8}));else if(run.length>1)svg.append(make('path',{d:run.map((p,i)=>(i?'L':'M')+p.join(' ')).join(' ')}));run=[];};
        points.forEach((p,i)=>{
            if(!p||p.n==null||!Number.isFinite(Number(p.n))){draw();return;}
            run.push([((i/Math.max(1,points.length-1))*(w-4)+2).toFixed(1),(h-3-Number(p.n)/max*(h-6)).toFixed(1)]);
        });
        draw();return svg;
    }
    function decorateRows(table) {
        const rows = [...table.querySelectorAll('tbody tr')];
        const order = drawn.length >= rows.length ? drawn.slice(drawn.length - rows.length) : [];
        drawn = [];
        rows.forEach((row, index) => {
            const name = row.cells[0];
            const site = order[index];
            if (!site || name.querySelector('a, .rp-site-link')) return;
            const link = document.createElement(site.url ? 'a' : 'span');
            if (site.url) link.href = site.url;
            link.className = 'rp-site-link';
            const icon = document.createElement('img');
            icon.src = site.iconUrl;
            icon.alt = '';
            icon.width = 26;
            icon.height = 26;
            link.append(icon, document.createTextNode(site.name));
            name.replaceChildren(link);
            columns.forEach((column,i)=>{
                if(column.key!=='name'&&column.key!=='trend'&&site[column.key]==null) row.cells[i].title=column.key==='change'&&site.periodGap?'Counting gap on Dec 26; comparison unavailable':column.key==='change'?'No comparable published count':'No published count for this measure and period';
            });
            const trendIndex = columns.findIndex((column) => column.key === 'trend');
            if (trendIndex >= 0) {
                const cell = row.cells[trendIndex];
                const chart=calendarSpark(site.curve||[],site.name);
                if(chart){
                    cell.replaceChildren(chart);
                    if(site.gap){const note=document.createElement('span');note.className='rp-site-gap';note.textContent='Gap Dec 26';cell.append(note);}
                }else cell.title='No published daily series';
            }
        });
    }

    search.addEventListener('input', draw);
    draw();
});
