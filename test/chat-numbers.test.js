'use strict';
const assert = require('node:assert/strict');
const { boot } = require('./helpers/boot');
const { fixture, clock } = require('./helpers/chat-numbers');
function section(html, id) {
    const start = html.indexOf(`aria-labelledby="${id}"`);
    assert.ok(start >= 0, `${id} section`);
    return html.slice(start, html.indexOf('</section>', start));
}
(async () => {
    const t = await boot(fixture());
    try {
        const r = await t.get('/stats?days=30');
        assert.equal(r.status, 200);
        const chat = section(r.text, 'rp-chat-h');
        assert.match(chat, /Sat, Dec 26/, 'the actual aggregate daily field supplies the day rather than the undated scope rows');
        assert.doesNotMatch(chat, /fixture-scope-group/);
        assert.match(chat, /10 quiet days, Dec 14 to 23/);
        const table = chat.slice(chat.indexOf('aria-label="Chat by day"'));
        assert.ok(table.indexOf('Sat, Dec 26') < table.indexOf('Fri, Dec 25') && table.indexOf('Fri, Dec 25') < table.indexOf('10 quiet days'), 'the table is newest first');
        assert.match(chat, /Show as a table/);
        assert.match(chat, /How this is counted/);
        assert.match(chat, /12 so far; on pace for 24/);
        assert.match(chat, /3 so far; on pace for 6/);
        assert.match(chat, /data-date="2026-12-26"[^>]*class="rp-chart-pace"/);
        assert.match(chat, /rp-daily-people[^"\n]*rp-chart-pace/);
        assert.match(chat, /Sun, Dec 13[^<]*<\/time><\/span><span[^>]*>0<\/span><span[^>]*>—<\/span><span[^>]*>0<\/span>/, 'unknown people is not a quiet zero');
        for (const [label, value] of [['Room opens',32],['People',7],['Chatters',3],['Lurkers',4]]) {
            assert.match(chat, new RegExp(`class="rp-tile-l">${label}<\\/span><b class="rp-tile-v">${value}<\\/b>`));
        }
        const email = section(r.text, 'rp-mail-h');
        assert.match(email, /class="rp-tile-l">Sent<\/span><b class="rp-tile-v">30<\/b>/);
        assert.match(email, /Show as a table/);
        assert.match(email, /Account check/);
    } finally { await t.close(); }
    const unknown = await boot(fixture({failed:true}));
    try {
        const chat = section((await unknown.get('/stats')).text, 'rp-chat-h');
        assert.match(chat,/class="rp-tile-l">People<\/span><b class="rp-tile-v">7<\/b>/);
        assert.doesNotMatch(chat,/Chat by day|quiet days|rp-daily-chart/);
    } finally { await unknown.close(); }
    const undated = await boot(fixture({dayRows:[{day:'2026-02-30',opens:1},{day:'2026-12-24',views:10}]}));
    try {
        const chat = section((await undated.get('/stats')).text,'rp-chat-h');
        assert.doesNotMatch(chat,/Chat by day|quiet days|rp-daily-chart/,'invalid dates and wholly absent chat counts are not an answer');
    } finally { await undated.close(); }
    const early = await boot(fixture({computedAt: clock - 7 * 3600000}));
    try {
        const chat = section((await early.get('/stats')).text, 'rp-chat-h');
        assert.doesNotMatch(chat,/data-date="2026-12-26"[^>]*class="rp-chart-pace"/);
        assert.match(chat,/Sat, Dec 26/,'the dated table still gives actual counts before the pace threshold');
        assert.match(chat,/Current UTC day appears once its first quarter has passed/);
    } finally { await early.close(); }
    const daily = require('../server/views/numbers-daily');
    const sparse = daily.rows([{ day:'2026-12-13T00:00:00.000Z', opens:0 }, {day:'2026-12-15',opens:0}, {day:'2026-12-16',opens:0}], ['opens']);
    assert.deepEqual(daily.points(sparse,'opens'),[{day:'2026-12-13',n:0},{day:'2026-12-14',n:null},{day:'2026-12-15',n:0},{day:'2026-12-16',n:0}]);
    const sparseTable = daily.table(sparse,[['opens','Opens']],'Sparse days',clock);
    assert.match(sparseTable,/2 quiet days, Dec 15 to 16/);
    assert.match(sparseTable,/Sun, Dec 13/,'missing Dec 14 must not turn two separate runs into three quiet days');
    assert.doesNotMatch(sparseTable,/3 quiet days|Dec 14<\/time>/);
    console.log('chat-numbers: aggregate daily, zero fold, unknown, actual/pace, tiles, email and missing/early answers');
})().catch(e => { console.error(e); process.exitCode = 1; });
