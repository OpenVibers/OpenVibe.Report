'use strict';
(() => {
    // Delegated so a boosted page can mount new controls without a second listener.
    const root = '.rp-chat-numbers';
    function pick(chart, index) {
        const bars=chart.querySelectorAll('[data-day]');
        const i=Math.max(0,Math.min(bars.length-1,index));
        if (!bars[i]) return;
        chart.querySelector('.is-picked')?.classList.remove('is-picked');
        bars[i].classList.add('is-picked');
        chart.setAttribute('aria-valuenow',String(i+1));
        chart.setAttribute('aria-valuetext',bars[i].dataset.read);
        chart.closest('[data-plot]').querySelector('output').textContent=bars[i].dataset.read;
    }
    document.addEventListener('click',e=>{
        const button=e.target.closest(root+' [data-chat-metric]');
        if (!button) return;
        const section=button.closest(root);
        section.querySelectorAll('[data-chat-metric]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
        section.querySelectorAll('[data-plot]').forEach(p=>{ p.hidden=p.dataset.plot!==button.dataset.chatMetric; });
        labels(section);
    });
    function atPointer(e) {
        const chart=e.target.closest(root+' .rp-chat-bars');
        if (!chart) return;
        const bounds=chart.getBoundingClientRect();
        if (bounds.width) pick(chart,Math.floor((e.clientX-bounds.left)/bounds.width*chart.children.length));
    }
    document.addEventListener('pointerdown',atPointer);
    document.addEventListener('pointermove',atPointer);
    document.addEventListener('keydown',e=>{
        const c=e.target.closest(root+' .rp-chat-bars');
        if (!c) return;
        const i=Number(c.getAttribute('aria-valuenow'))-1;
        const target={ArrowLeft:i-1,ArrowDown:i-1,ArrowRight:i+1,ArrowUp:i+1,Home:0,End:c.children.length-1};
        if (Object.hasOwn(target,e.key)) { e.preventDefault(); pick(c,target[e.key]); }
    });
    function labels(section) {
        for (const bars of section.querySelectorAll('[data-plot]:not([hidden]) .rp-chat-bars')) {
            const every=Math.max(2,Math.ceil(bars.children.length*25/Math.max(1,bars.clientWidth)));
            Array.from(bars.children).forEach((bar,i)=>bar.classList.toggle('has-label',i%every===0));
        }
    }
    function resize() { document.querySelectorAll(root).forEach(labels); }
    if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',resize); else resize();
    window.addEventListener('resize',resize,{passive:true});
    document.addEventListener('ov:boost:load',resize);
})();
