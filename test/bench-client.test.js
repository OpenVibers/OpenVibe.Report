'use strict';

const assert = require('assert');
const { createBenchClient } = require('../server/data/bench');
const { check, done, jsonResponse } = require('./helpers/boot');

(async () => {
    let time = Date.parse('2026-10-28T12:00:00Z');
    let down = false;
    let calls = 0;
    const fetchImpl = async () => {
        calls++;
        if (down) throw new Error('Bench offline');
        return jsonResponse({ count: 1, kinds: [{ id: 'design.page', room: 'design' }] });
    };
    const logs = [];
    const bench = createBenchClient({ config: { benchUrl: 'http://bench.test' }, fetchImpl, now: () => time, log: { warn: (line) => logs.push(line) } });

    await check('Bench reads stay fresh for 60 seconds and keep their source time', async () => {
        const first = await bench.kinds();
        time += 59_999;
        const second = await bench.kinds();
        assert.deepStrictEqual(second, first);
        assert.strictEqual(calls, 1);
        assert.strictEqual(first.at, '2026-10-28T12:00:00.000Z');
    });

    await check('a failed refresh serves the last good copy with its time', async () => {
        down = true;
        time++;
        const stale = await bench.kinds();
        assert.strictEqual(stale.stale, true);
        assert.strictEqual(stale.at, '2026-10-28T12:00:00.000Z');
        assert.strictEqual(stale.data.kinds[0].id, 'design.page');
        assert.strictEqual(calls, 2);
        assert.strictEqual(logs.length, 1);
        time += 30_000;
        assert.strictEqual((await bench.kinds()).stale, true);
        assert.strictEqual(calls, 2, 'the failed refresh also has a 60-second retry pause');
    });

    await check('invalid parameters never reach Bench', async () => {
        assert.strictEqual(await bench.board('../bad'), null);
        assert.strictEqual(await bench.board('design.page', 'wrong'), null);
        assert.strictEqual(await bench.modelSummary('bad?name'), null);
        assert.strictEqual(await bench.benchmark('../bad'), null);
        assert.strictEqual(await bench.rankings('not-a-benchmark'), null);
        assert.strictEqual(await bench.runs({ benchmark: '../bad' }), null);
        assert.strictEqual(await bench.modelDetail('bad?name'), null);
        assert.strictEqual(calls, 2);
        assert.strictEqual(bench.isModelName('openai/gpt-4o'), true);
        assert.strictEqual(bench.isBenchmarkId('bmk_01M65KA3H4Y4ZENBYYZQA8SRNN'), true);
        assert.strictEqual(bench.normaliseLimit(0), 1);
        assert.strictEqual(bench.normaliseLimit(1000), 100);
    });

    await check('rating boards use the anonymous SDK read and withhold sparse scores', async () => {
        const requests = [];
        const shared = createBenchClient({ config: { benchUrl: 'http://bench.test' }, fetchImpl: async (url, init) => {
            requests.push(String(url));
            assert.strictEqual(new Headers(init.headers).has('authorization'), false);
            return jsonResponse({ board: { minimum_samples: 20, rows: [{ subject: 'sparse', games: 19, elo: 1500 }, { subject: 'rated', games: 20, elo: 1100, ci_lower: 1050, ci_upper: 1150 }] } });
        } });
        const board = await shared.board('design.page');
        assert.strictEqual(requests[0], 'http://bench.test/api/v1/ratings/design.page');
        assert.deepStrictEqual(board.data.board.rows, [{ subject: 'rated', games: 20, elo: 1100, ci_lower: 1050, ci_upper: 1150 }]);
        assert.strictEqual((await shared.board('design.page')).data.board.rows[0].elo, 1100);
        assert.strictEqual(requests.length, 1);
    });

    await check('a read that never succeeded is asked once a minute, not on every page (11-28: chat.willing Elo, 31 times in 6 h)', async () => {
        down = true;
        const before = calls; const logged = logs.length;
        assert.strictEqual(await bench.modelSummary('never-there'), null);
        assert.strictEqual(await bench.modelSummary('never-there'), null);
        assert.strictEqual(calls - before, 1, 'asked once');
        assert.strictEqual(logs.length - logged, 1, 'logged once');
        time += 60_001;
        assert.strictEqual(await bench.modelSummary('never-there'), null);
        assert.strictEqual(calls - before, 2, 'asked again after the minute');
        down = false;
    });

    // A fake RFC 9457 answer goes through the same SDK error mapping as Bench.
    function ratingFixture() {
        let at = 0, status = 404, code = 'bench.kind_not_found';
        const logs = [], requests = [];
        const body = { board: { minimum_samples: 20, rows: [{ subject: 'rated', games: 20, elo: 1100 }] } };
        const client = createBenchClient({ config: { benchUrl: 'http://bench.test' }, now: () => at,
            log: { warn: (line) => logs.push(line) }, fetchImpl: async (url) => {
                requests.push(String(url));
                if (status === 200) return jsonResponse(body);
                return new Response(JSON.stringify({ type: 'about:blank', title: code, status, code, detail: 'Synthetic Bench response' }),
                    { status, headers: { 'content-type': 'application/problem+json' } });
            } });
        return { client, logs, requests, body, advance: (ms) => { at += ms; }, answer: (s, c = 'bench.kind_not_found') => { status = s; code = c; } };
    }
    const sixHours = 6 * 60 * 60_000;

    await check('unpublished Elo board is asked once per six hours and appears when published', async () => {
        const f = ratingFixture();
        assert.strictEqual(await f.client.board('chat.willing'), null);
        f.advance(60_000);
        assert.strictEqual(await f.client.board('chat.willing'), null);
        assert.strictEqual(f.requests.length, 1, 'no retry at the usual minute');
        f.answer(200);
        f.advance(sixHours - 60_001);
        assert.strictEqual(await f.client.board('chat.willing'), null);
        assert.strictEqual(f.requests.length, 1);
        assert.strictEqual(f.logs.length, 1);
        assert.match(f.logs[0], /not published/);
        assert.doesNotMatch(f.logs[0], /unavailable/);
        f.advance(1);
        const appeared = await f.client.board('chat.willing');
        assert.deepStrictEqual(appeared.data, f.body);
        assert.strictEqual(appeared.stale, false);
        assert.strictEqual(f.requests.length, 2);
        assert.strictEqual(f.logs.length, 1);
    });

    await check('concurrent visitors share one unpublished rating read and one log', async () => {
        const f = ratingFixture();
        assert.deepStrictEqual(await Promise.all([f.client.board('chat.willing'), f.client.board('chat.willing'), f.client.board('chat.willing')]), [null, null, null]);
        assert.strictEqual(f.requests.length, 1);
        assert.strictEqual(f.logs.length, 1);
        f.answer(200);
        // Absence is keyed by kind and board type, not applied to other boards.
        assert.deepStrictEqual((await f.client.board('design.page')).data, f.body);
        assert.deepStrictEqual((await f.client.board('chat.willing', 'cost')).data, f.body);
        assert.strictEqual(f.requests.length, 3);
        assert.strictEqual(await f.client.board('chat.willing'), null);
        assert.strictEqual(f.requests.length, 3);
    });

    await check('503 and other 404 rating failures keep last good board and retry in one minute', async () => {
        const f = ratingFixture();
        f.answer(200);
        const good = await f.client.board('chat.willing');
        f.advance(60_000);
        // Code alone must not classify a transient response as an unpublished board.
        f.answer(503);
        const stale = await f.client.board('chat.willing');
        assert.deepStrictEqual(stale, { ...good, stale: true });
        assert.strictEqual(f.logs.length, 1);
        assert.match(f.logs[0], /unavailable/);
        f.advance(59_999);
        assert.deepStrictEqual(await f.client.board('chat.willing'), stale);
        assert.strictEqual(f.requests.length, 2);
        f.advance(1);
        f.answer(404, 'bench.other_not_found');
        assert.deepStrictEqual(await f.client.board('chat.willing'), stale);
        assert.strictEqual(f.requests.length, 3);
        assert.strictEqual(f.logs.length, 2);
        f.advance(60_000);
        f.answer(200);
        assert.strictEqual((await f.client.board('chat.willing')).stale, false);
        assert.strictEqual(f.requests.length, 4);
    });

    await check('explicit removal of a previously published rating hides old rows until next check', async () => {
        const f = ratingFixture();
        f.answer(200);
        assert.ok(await f.client.board('chat.willing'));
        f.advance(60_000);
        f.answer(404);
        assert.strictEqual(await f.client.board('chat.willing'), null);
        f.advance(sixHours - 1);
        assert.strictEqual(await f.client.board('chat.willing'), null);
        assert.strictEqual(f.requests.length, 2);
        f.advance(1);
        f.answer(200);
        assert.ok(await f.client.board('chat.willing'));
        assert.strictEqual(f.requests.length, 3);
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
