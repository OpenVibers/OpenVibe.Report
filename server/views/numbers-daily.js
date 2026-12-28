'use strict';
// Small daily-series helpers for Numbers. The other screens keep their own
// chart layout and share the same UTC pace rules. Missing is not zero.
const { esc } = require('openvibe-shared/kit');
const pace = require('./chart-pace');
const DAY = 86400000;
const count = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const exact = (v) => count(v) == null ? '—' : v.toLocaleString('en-US');
const dateKey = (value) => {
    if (typeof value !== 'string') return null;
    // PostgreSQL JSON can carry a date or a UTC-midnight ISO timestamp.
    const key = /^(\d{4}-\d\d-\d\d)(?:T00:00:00(?:\.0+)?Z)?$/.exec(value)?.[1];
    return key && Number.isFinite(pace.bucketStart(key, 'day')) ? key : null;
};
const dayLabel = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const short = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const range = (first, last) => `${short(first)} to ${first.slice(0, 7) === last.slice(0, 7) ? Number(last.slice(8)) : short(last)}`;
function rows(input, fields) {
    const days = new Map();
    for (const r of Array.isArray(input) ? input : []) {
        const day = dateKey(r?.day);
        if (!day) continue;
        // A malformed source duplicate must not be invented as an extra day.
        days.set(day, { day, ...Object.fromEntries(fields.map((field) => [field, count(r[field])])) });
    }
    return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}
function points(daily, field) {
    const out = [];
    for (const r of daily) {
        const prev = out.at(-1)?.day;
        const gap = prev ? (pace.bucketStart(r.day, 'day') - pace.bucketStart(prev, 'day')) / DAY : 1;
        // Sparklines share the actual-day positions, breaking across unanswered
        // days rather than joining their neighbours. Query windows are at most 90 days.
        for (let i = 1; i < Math.min(gap, 90); i++) out.push({ day: new Date(pace.bucketStart(prev, 'day') + i * DAY).toISOString().slice(0, 10), n: null });
        out.push({ day: r.day, n: r[field] });
    }
    return out;
}

/** Every individual dated value stays actual, including today's. Only a run
 * of expressly all-zero, consecutive, completed days is folded. */
function table(daily, columns, label, chartNow) {
    if (!daily.length) return '';
    const knownQuiet = (row) => pace.bucket(row.day, { chartNow }).state === 'complete' && columns.every(([key]) => row[key] === 0);
    const groups = [];
    for (const row of daily.slice().reverse()) {
        const previous = groups.at(-1);
        const quiet = knownQuiet(row);
        if (quiet && previous?.quiet && pace.bucketStart(previous.rows.at(-1).day, 'day') - pace.bucketStart(row.day, 'day') === DAY) previous.rows.push(row);
        else groups.push({ quiet, rows: [row] });
    }
    const body = groups.map((group) => {
        const r = group.rows[0];
        if (group.quiet && group.rows.length > 1) return `<div class="rp-tr rp-quiet-days" role="row"><span role="cell" aria-colspan="${columns.length + 1}">${group.rows.length} quiet days, ${esc(range(group.rows.at(-1).day, r.day))}</span></div>`;
        return `<div class="rp-tr" role="row"><span role="cell"><time datetime="${r.day}">${esc(dayLabel(r.day))}</time></span>${columns.map(([key, title]) => `<span role="cell" data-l="${esc(title)}">${exact(r[key])}</span>`).join('')}</div>`;
    }).join('');
    return `<details class="rp-number-details"><summary>Show as a table</summary><div class="rp-table is-${columns.length + 1}" role="table" aria-label="${esc(label)}"><div class="rp-tr rp-th" role="row"><span role="columnheader">Day (UTC)</span>${columns.map(([, title]) => `<span role="columnheader">${esc(title)}</span>`).join('')}</div>${body}</div></details>`;
}

/** One shared-scale daily chart: bars for opens, line for the daily people
 * measure. Missing days break the line; a projected bucket stays dashed and
 * the tooltip (including its keyboard name) says the exact observed counts. */
function combined(daily, { chartNow, observedAt } = {}) {
    if (!daily.length) return '';
    const all = daily.map((r) => ({ ...r, time: pace.bucketStart(r.day, 'day'), bucket: pace.bucket(r.day, { chartNow, observedAt }) }));
    const shown = all.filter((r) => pace.visible(r.bucket));
    const max = Math.max(1, ...shown.flatMap((r) => [r.opens, r.people].filter((v) => v != null).map((v) => pace.plotted(v, r.bucket))));
    const W = 600, H = 150, origin = all[0].time, step = W / ((all.at(-1).time - origin) / DAY + 1);
    const x = (r) => ((r.time - origin) / DAY + .5) * step;
    const y = (v, r) => H - 4 - pace.plotted(v, r.bucket) / max * (H - 12);
    const f = (v) => v.toFixed(2);
    const measured = (v, r, estimate = true) => v == null ? 'unknown' : `${exact(v)}${r.bucket.state === 'pace' ? ` so far${estimate ? `; on pace for ${exact(pace.estimate(v, r.bucket))}` : ''}` : ''}`;
    const detail = (r) => `${dayLabel(r.day)}: opens ${measured(r.opens, r)}; new people ${measured(r.people, r)}; chatters ${measured(r.chats, r, false)}`;
    const bars = shown.map((r) => {
        if (r.opens == null) return '';
        const height = Math.max(1.5, H - 4 - y(r.opens, r));
        return `<rect data-date="${r.day}"${r.bucket.state === 'pace' ? ' class="rp-chart-pace" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"' : ''} x="${f(x(r) - step * .34)}" y="${f(H - 4 - height)}" width="${f(step * .68)}" height="${f(height)}" rx="2"><title>${esc(detail(r))}</title></rect>`;
    }).join('');
    let previous = null;
    const line = [], dots = [];
    for (const r of all) {
        if (!pace.visible(r.bucket) || r.people == null) { previous = null; continue; }
        const projected = r.bucket.state === 'pace';
        const dash = projected ? ' rp-chart-pace' : '';
        if (previous && r.time - previous.time === DAY) line.push(`<path class="rp-daily-people${dash}" ${projected ? 'stroke-dasharray="4 3" ' : ''}d="M${f(x(previous))} ${f(y(previous.people, previous))} L${f(x(r))} ${f(y(r.people, r))}"/>`);
        dots.push(`<circle class="rp-daily-people-dot${dash}" cx="${f(x(r))}" cy="${f(y(r.people, r))}" r="2.5"${projected ? ' stroke-dasharray="2 2"' : ''}/>`);
        previous = r;
    }
    // A transparent column makes the whole day's exact tooltip targetable,
    // even on a quiet day, without inventing a data mark for missing counts.
    const targets = shown.map((r) => `<g class="rp-daily-target" tabindex="0" role="group" aria-label="${esc(detail(r))}"><title>${esc(detail(r))}</title><rect class="rp-daily-hit" x="${f(x(r) - step / 2)}" y="0" width="${f(step)}" height="${H}"/></g>`).join('');
    const note = pace.todayNote(all.map((r) => r.bucket));
    return `<figure class="rp-bars rp-daily-chart"><div class="rp-daily-legend"><span><i class="rp-daily-bar-key"></i>Room opens</span><span><i class="rp-daily-line-key"></i>New people</span></div><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="group" aria-label="Chat by day: opens as bars, new people as a line">${bars}${line.join('')}${dots.join('')}${targets}</svg><figcaption><span>${esc(short(all[0].day))}</span><span>${esc(short(all.at(-1).day))}</span></figcaption>${note ? `<p class="rp-pace-note">${esc(note)}</p>` : ''}</figure>`;
}
module.exports = { count, rows, points, table, combined };
