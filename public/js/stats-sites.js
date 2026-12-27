'use strict';

// The shared metrics table owns layout and sorting. Each cell is built from the row the table passes to its formatter,
// so two sites with the same display name still keep their own link, mark and curve after a filter or a sort.
document.addEventListener('DOMContentLoaded', () => {
    const data = document.getElementById('rp-site-data');
    const mount = document.getElementById('rp-site-table');
    const search = document.getElementById('rp-site-search');
    if (!data || !mount || !search || !window.OVMetrics) return;
    let sites;
    try { sites = JSON.parse(data.textContent); } catch { return; }
    if (!Array.isArray(sites)) return;
    const metrics = window.OVMetrics;
    const unknown = 'We do not count this yet';
    const count = (value) => value == null ? unknown : Number(value).toLocaleString('en-US');
    const percent = (value) => value == null ? unknown : `${Number(value).toLocaleString('en-US')}%`;

    function siteCell(name, site) {
        if (!site) return name;
        const link = document.createElement(site.url ? 'a' : 'span');
        if (site.url) link.href = site.url;
        link.className = 'rp-site-link';
        const icon = document.createElement('img');
        icon.src = site.iconUrl;
        icon.alt = '';
        icon.width = 26;
        icon.height = 26;
        link.append(icon, document.createTextNode(site.name));
        return link;
    }

    function trendCell(site) {
        const cell = document.createDocumentFragment();
        if (!site) return cell;
        if (site.trend.length > 1) cell.append(metrics.spark(site.trend, { label: `${site.name}: daily opens${site.gap ? ' before the counting gap' : ''}` }));
        if (site.gap) {
            const note = document.createElement('span');
            note.className = 'rp-site-gap';
            note.textContent = 'Gap Dec 26';
            cell.append(note);
        }
        if (site.trendAfter.length > 1) cell.append(metrics.spark(site.trendAfter, { label: `${site.name}: daily opens after the counting gap` }));
        return cell;
    }

    const columns = [
        { key: 'name', label: 'Site', format: siteCell },
        { key: 'people', label: 'People', numeric: true, format: count },
        { key: 'views', label: 'Page views', numeric: true, format: count },
        { key: 'change', label: 'Change', numeric: true, format: (value) => value == null ? unknown : `${value > 0 ? '+' : ''}${value}%` },
        { key: 'trend', label: 'Daily opens', format: (value, site) => trendCell(site) },
        { key: 'mediaViews', label: 'Media views', numeric: true, format: count },
        { key: 'engaged', label: 'Engaged', numeric: true, format: count },
        { key: 'previewShare', label: 'From previews', numeric: true, format: percent },
        { key: 'peak', label: 'Peak live', numeric: true, format: count },
    ].filter((column) => column.key === 'name' || sites.some((site) => column.key === 'trend' ? site.trend.length > 1 || site.trendAfter.length > 1 : site[column.key] != null));

    function draw() {
        const query = search.value.trim().toLocaleLowerCase();
        const shown = sites.filter((site) => `${site.name} ${site.host || ''}`.toLocaleLowerCase().includes(query));
        const table = metrics.table(shown, columns, { sort: { key: columns.some((column) => column.key === 'views') ? 'views' : 'mediaViews', dir: 'desc' }, caption: `${shown.length} sites` });
        mount.classList.remove('ovm-table-wrap');
        mount.replaceChildren(table);
    }

    search.addEventListener('input', draw);
    draw();
});
