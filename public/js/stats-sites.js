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
    const count = (value) => value == null ? 'We do not count this yet' : Number(value).toLocaleString('en-US');
    // The shared table keeps no link from a row back to its data, and two sites can share a name. The name cell is
    // written once per row in the drawn order, so that order names each row's own site.
    let drawn = [];
    const columns = [
        { key: 'name', label: 'Site', format: (value, site) => { drawn.push(site); return value == null ? '' : String(value); } },
        { key: 'people', label: 'People', numeric: true, format: count },
        { key: 'views', label: 'Page views', numeric: true, format: count },
        { key: 'change', label: 'Change', numeric: true, format: (value) => value == null ? 'We do not count this yet' : `${value > 0 ? '+' : ''}${value}%` },
        { key: 'trend', label: 'Daily opens', format: () => '' },
        { key: 'engaged', label: 'Engaged', numeric: true, format: count },
    ].filter((column) => column.key === 'name' || sites.some((site) => column.key === 'trend' ? site.trend.length > 1 || site.trendAfter.length > 1 : site[column.key] != null));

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
            const trendIndex = columns.findIndex((column) => column.key === 'trend');
            if (trendIndex >= 0) {
                const cell = row.cells[trendIndex];
                if (site.trend.length > 1) cell.append(metrics.spark(site.trend, { label: `${site.name}: daily opens${site.gap ? ' before the counting gap' : ''}` }));
                if (site.gap) {
                    const note = document.createElement('span');
                    note.className = 'rp-site-gap';
                    note.textContent = 'Gap Dec 26';
                    cell.append(note);
                }
                if (site.trendAfter.length > 1) cell.append(metrics.spark(site.trendAfter, { label: `${site.name}: daily opens after the counting gap` }));
            }
        });
    }

    search.addEventListener('input', draw);
    draw();
});
