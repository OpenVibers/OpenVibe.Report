'use strict';

(() => {
    const list = document.getElementById('rp-live-pages');
    const read = document.getElementById('rp-live-read');
    if (!list || !read) return;
    let revision = 0;
    let pending = null;
    async function refresh() {
        if (document.hidden) return;
        const current = ++revision;
        if (pending) pending.abort();
        pending = new AbortController();
        try {
            const answer = await fetch('/api/v1/analytics/live', { signal: pending.signal, cache: 'no-store' });
            if (!answer.ok) throw new Error('live requests unavailable');
            const data = await answer.json();
            if (current !== revision) return;
            const nodes = (data.pages || []).map((row) => {
                const item = document.createElement('li');
                const name = document.createElement('span');
                const count = document.createElement('b');
                name.textContent = `${row.host}${row.path}`;
                count.textContent = Number(row.requests).toLocaleString();
                item.append(name, count);
                return item;
            });
            if (!nodes.length) {
                const item = document.createElement('li');
                item.textContent = 'No public count yet; small counts stay hidden.';
                nodes.push(item);
            }
            list.replaceChildren(...nodes);
            read.textContent = data.read_at || 'time unknown';
        } catch (err) {
            if (err.name !== 'AbortError' && current === revision) read.textContent = 'Refresh failed; last answer is shown';
        }
    }
    setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
})();
