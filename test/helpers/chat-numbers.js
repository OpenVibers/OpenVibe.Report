'use strict';
// The Media aggregate shape: rows are grouped by requested scope, daily is
// the separate dated series (Media server/views/unified.js:1037–1052).
const clock = Date.parse('2026-12-26T12:00:00Z');
const daily = Array.from({ length: 10 }, (_, i) => ({ day: `2026-12-${14 + i}`, opens: 0, people: 0, chats: 0 }));
daily.splice(4, 1); // Dec 18 missing, not a measured zero.
daily.unshift({ day:'2026-12-11', opens:1, people:1, chats:1 }, { day: '2026-12-13', opens: 0, people: null, chats: 0 });
daily.push({ day: '2026-12-24', opens: 16, people: 4, chats: 2 },
    { day: '2026-12-25', opens: 4, people: 2, chats: 0 },
    { day: '2026-12-26', opens: 12, people: 3, chats: 1 });
const totals = { opens: 32 };
const people = { total: 7, chat: { chatters: 3, lurkers: 4 } };
function fixture({ now = clock, dayRows = daily, failed = false, computedAt = now } = {}) {
    return { now: () => now, analytics: { stats: async () => ({ window_days: 30, generated_at: new Date(now).toISOString(), totals: { pageviews: 42 }, sites: [],
        email: { sent: 30, failed: 2, daily: [{ day: '2026-12-24', sent: 18, failed: 2 }, { day: '2026-12-25', sent: 0, failed: 0 }, { day: '2026-12-26', sent: 12, failed: 0 }], by_kind: [{ kind: 'Account check', sent: 30, failed: 2 }] },
    }) }, viewsData: { top: async () => null, aggregate: async (query) => query.by_day
        ? (failed ? null : { real: true, rows: [{ id: 'fixture-scope-group', opens: 0, people: 0, chats: 0 }], daily: dayRows, computed_at: new Date(computedAt).toISOString() })
        : { real: true, rows: [], totals, people, computed_at: new Date(computedAt).toISOString() } } };
}
module.exports = { fixture, daily, clock };
