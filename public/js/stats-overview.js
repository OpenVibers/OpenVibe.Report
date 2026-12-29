'use strict';
document.addEventListener('DOMContentLoaded', () => {
    const root = document.querySelector('.rp-analytics');
    if (!root) return;
    const tabs = [...root.querySelectorAll('[data-rp-metric]')];
    const charts = [...root.querySelectorAll('[data-rp-chart]')];
    const show = id => {
        if (!charts.some(chart => chart.dataset.rpChart === id)) return;
        charts.forEach(chart => { chart.hidden = chart.dataset.rpChart !== id; });
        tabs.forEach(tab => {
            if (tab.dataset.rpMetric === id) tab.setAttribute('aria-current', 'true');
            else tab.removeAttribute('aria-current');
        });
    };
    tabs.forEach(tab => tab.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        try { history.replaceState(null,'','#'+tab.dataset.rpMetric); } catch {}
        show(tab.dataset.rpMetric);
    }));
    if (location.hash) show(location.hash.slice(1));
    const form = root.querySelector('[data-rp-dates]');
    if (form) form.addEventListener('change', () => {
        const from = form.elements.from, to = form.elements.to;
        if (from.value && to.value && from.value <= to.value && form.checkValidity()) form.requestSubmit();
    });
});
