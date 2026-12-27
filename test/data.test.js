'use strict';

/**
 * The two source clients: a cache hit is one fetch, an expiry is another, a failure is null with one short log
 * line, and a path parameter that cannot exist is refused before any fetch. The clock is injected; no test waits.
 */
const assert = require('assert');
const { createNetworkClient } = require('../server/data/network');
const { createLiveClient } = require('../server/data/live');
const { isSlug, isStreamId, isUsername, normaliseDays } = require('../server/data/source');
const { jsonResponse, recapResponse, check, done } = require('./helpers/boot');

const quiet = () => ({ warn() {}, error() {} });

(async () => {
    await check('network stats: the same window twice is one fetch, and the entry expires after five minutes', async () => {
        let now = 1_000_000;
        let calls = 0;
        const client = createNetworkClient({
            config: { networkUrl: 'http://network' },
            fetchImpl: async () => { calls++; return jsonResponse({ window_days: 7, totals: { pageviews: 1 } }); },
            now: () => now,
            log: quiet(),
        });
        const first = await client.stats(7);
        const second = await client.stats(7);
        assert.deepStrictEqual(first, { window_days: 7, totals: { pageviews: 1 } });
        assert.strictEqual(first, second);
        assert.strictEqual(calls, 1, 'a cache hit must not fetch');
        now += 5 * 60_000 + 1;
        await client.stats(7);
        assert.strictEqual(calls, 2, 'an expired entry must fetch again');
    });

    await check('network stats: an expired answer is served at once while one refresh runs; the next call has the new one', async () => {
        let now = 1_000_000, n = 0, release;
        const gate = () => new Promise((r) => { release = r; });
        let wait = null;
        const client = createNetworkClient({
            config: { networkUrl: 'http://network' },
            fetchImpl: async () => { n++; if (wait) await wait; return jsonResponse({ window_days: 7, totals: { pageviews: n } }); },
            now: () => now, log: quiet(),
        });
        const first = await client.stats(7);
        now += 5 * 60_000 + 1;
        wait = gate();
        const t0 = Date.now();
        const stale = await client.stats(7);
        await client.stats(7);
        assert.strictEqual(stale, first, 'the last numbers, at once');
        assert.ok(Date.now() - t0 < 200);
        assert.strictEqual(n, 2, 'one refresh, however many readers');
        release(); wait = null;
        await new Promise((r) => setTimeout(r, 10));
        assert.deepStrictEqual((await client.stats(7)).totals, { pageviews: 2 }, 'then the refreshed numbers');
    });

    await check('network stats: a copy made before UTC midnight is served once and refreshed at once, not at expiry', async () => {
        let now = Date.parse('2026-12-26T23:59:00Z'), n = 0;
        const client = createNetworkClient({
            config: { networkUrl: 'http://network' },
            fetchImpl: async () => { n++; return jsonResponse({ window_days: 7, generated_at: new Date(now).toISOString(), totals: { pageviews: n } }); },
            now: () => now, log: quiet(),
        });
        const first = await client.stats(7);
        await client.stats(7);
        assert.strictEqual(n, 1, 'control: the same day inside five minutes is one fetch');
        now = Date.parse('2026-12-27T00:01:00Z');
        const late = await client.stats(7);
        assert.strictEqual(late, first, 'the last good copy is still served at once');
        assert.strictEqual(n, 2, 'and one refresh starts at once');
        await client.stats(7);
        assert.strictEqual(n, 2, 'one refresh, however many readers');
        await new Promise((r) => setImmediate(r));
        assert.strictEqual((await client.stats(7)).generated_at, '2026-12-27T00:01:00.000Z', 'then the copy of the new day');
        assert.strictEqual(n, 2);
    });

    await check('network stats: days other than 7, 30 or 90 become 30, in the request and in the cache key', async () => {
        const urls = [];
        const client = createNetworkClient({
            config: { networkUrl: 'http://network' },
            fetchImpl: async (url) => { urls.push(String(url)); return jsonResponse({ window_days: 30 }); },
            now: () => 0,
            log: quiet(),
        });
        await client.stats('90');
        await client.stats(31);
        await client.stats('nonsense');
        assert.deepStrictEqual(urls, ['http://network/api/v1/stats?days=90', 'http://network/api/v1/stats?days=30']);
        assert.strictEqual(normaliseDays('7'), 7);
        assert.strictEqual(normaliseDays(30), 30);
        assert.strictEqual(normaliseDays('31'), 30);
    });

    await check('a source failure is null, never a throw, with one short log line', async () => {
        const lines = [];
        const client = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async () => new Response('down', { status: 503 }),
            log: { warn: (line) => lines.push(String(line)), error: (line) => lines.push(String(line)) },
        });
        assert.strictEqual(await client.rundown(), null);
        assert.strictEqual(lines.length, 1);
        assert.match(lines[0], /\[OpenVibe\.Report\] live rundown failed: HTTP 503/);

        const thrown = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); },
            log: { warn: (line) => lines.push(String(line)) },
        });
        assert.strictEqual(await thrown.recap(12), null);
        assert.strictEqual(lines.length, 2);
        assert.match(lines[1], /live recap failed: connect ECONNREFUSED/);
    });

    await check('live: a slug, stream id or username that cannot exist is refused before any fetch', async () => {
        let calls = 0;
        const client = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async () => { calls++; return jsonResponse({}); },
            log: quiet(),
        });
        assert.strictEqual(await client.topic('UPPER'), null);
        assert.strictEqual(await client.topic(''), null);
        assert.strictEqual(await client.topic('a/b'), null);
        assert.strictEqual(await client.topic('a'.repeat(81)), null);
        assert.strictEqual(await client.episode(0), null);
        assert.strictEqual(await client.episode(-1), null);
        assert.strictEqual(await client.episode('1.5'), null);
        assert.strictEqual(await client.episode('abc'), null);
        assert.strictEqual(await client.episode(null), null);
        assert.strictEqual(await client.speaker('bad name'), null);
        assert.strictEqual(await client.speaker('a'.repeat(33)), null);
        assert.strictEqual(await client.speaker('émile'), null);
        assert.strictEqual(await client.recap(0), null);
        assert.strictEqual(await client.recap('x'), null);
        assert.strictEqual(await client.channelRecaps('bad!'), null);
        assert.strictEqual(calls, 0, 'a bad parameter must never reach the source');
        assert.strictEqual(isSlug('a-valid-slug'), true);
        assert.strictEqual(isStreamId('42'), true);
        assert.strictEqual(isStreamId('0'), false);
        assert.strictEqual(isUsername('goosely'), true);
    });

    await check('live: Rundown reads are checked every time; public after-show reports keep their own TTL', async () => {
        let now = 0;
        const urls = [];
        const client = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async (url) => { urls.push(String(url)); return recapResponse({ n: urls.length }); },
            now: () => now,
            log: quiet(),
        });
        await client.rundown();
        now += 2 * 60_000 + 1;
        await client.rundown();
        assert.strictEqual(urls.filter((u) => u.endsWith('/api/rundown/')).length, 2, 'the Rundown home is read on every request, never a cached copy');

        await client.recap(7);
        now += 59_000;
        await client.recap(7);
        assert.strictEqual(urls.filter((u) => u.endsWith('/api/recap/7')).length, 1, 'a public recap is held for a minute');
        now += 2_000;
        await client.recap(7);
        assert.strictEqual(urls.filter((u) => u.endsWith('/api/recap/7')).length, 2);

        await client.topic('seattle');
        await client.episode('007');
        await client.speaker('Goosely');
        await client.channelRecaps('goosely');
        assert.ok(urls.includes('http://live/api/rundown/t/seattle'));
        assert.ok(urls.includes('http://live/api/rundown/e/7'), 'a stream id is normalised to a positive integer');
        assert.ok(urls.includes('http://live/api/rundown/s/Goosely'));
        assert.ok(urls.includes('http://live/api/recap/channel/goosely'));

        const before = urls.filter((u) => u.includes('/api/rundown/s/')).length;
        await client.speaker('goosely');
        assert.strictEqual(urls.filter((u) => u.includes('/api/rundown/s/')).length, before + 1, 'speaker reads also check Live every time');
        const topicsBefore = urls.filter((u) => u.endsWith('/api/rundown/topics')).length;
        await client.topics();
        await client.topics();
        assert.strictEqual(urls.filter((u) => u.endsWith('/api/rundown/topics')).length, topicsBefore + 2, 'topics are not cached across reads');
    });

    await check('live: an expired speed answer is served at once and refreshed behind the page, one refresh for three readers', async () => {
        let now = 0;
        let n = 0;
        const client = createLiveClient({ config: { liveUrl: 'http://live' }, fetchImpl: async () => jsonResponse({ n: ++n }), now: () => now, log: quiet() });
        assert.strictEqual((await client.speed()).n, 1);
        now += 5 * 60_000 + 1;
        const three = await Promise.all([client.speed(), client.speed(), client.speed()]);
        assert.deepStrictEqual(three.map((x) => x.n), [1, 1, 1], 'the last answer at once');
        await client.settled();
        assert.strictEqual(n, 2, 'one refresh behind the page');
        assert.strictEqual((await client.speed()).n, 2, 'the refreshed answer on the next read');
        now += 60 * 60_000;
        assert.strictEqual((await client.speed()).n, 3, 'too old to serve: fetched while the visitor waits');
    });

    await check('rundown episode: every read asks Live and a 404 never leaves a public copy behind', async () => {
        let calls = 0;
        let answer = () => new Response(JSON.stringify({ episode: { stream_id: 7, audience: 'public' } }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
        const client = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async () => { calls++; return answer(); },
            now: () => 0,
            log: quiet(),
        });
        assert.strictEqual((await client.episode(7)).episode.stream_id, 7);
        await client.episode(7);
        assert.strictEqual(calls, 2, 'Live\'s no-store episode is read every time, never cached');
        answer = () => jsonResponse({ error: 'No Such episode' }, 404);
        assert.strictEqual(await client.episode(7), null);
        assert.strictEqual(await client.episode(7), null);
        assert.strictEqual(calls, 4, 'a 404 is asked again and no old copy is served');
    });

    await check('after-show: an answer Live did not mark public is not held, and a 404 is a miss that is asked again', async () => {
        let now = 0;
        let calls = 0;
        let answer = () => recapResponse({ recap: { stream_id: 7 } });
        const client = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async () => { calls++; return answer(); },
            now: () => now,
            log: quiet(),
        });

        // Live's own header decides: a private or no-store answer goes to this reader and is never kept.
        answer = () => recapResponse({ recap: { stream_id: 7 } }, 'private, max-age=0');
        await client.recap(7);
        await client.recap(7);
        assert.strictEqual(calls, 2, 'a non-public answer must not be cached');
        answer = () => recapResponse({ recap: { stream_id: 7 } }, 'no-store');
        await client.recap(7);
        await client.recap(7);
        assert.strictEqual(calls, 4, 'a no-store answer must not be cached');
        answer = () => new Response(JSON.stringify({ recap: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
        await client.recap(7);
        await client.recap(7);
        assert.strictEqual(calls, 6, 'an answer with no Cache-Control at all must not be cached');

        // public: held for a minute.
        answer = () => recapResponse({ recap: { stream_id: 7 } });
        await client.recap(7);
        await client.recap(7);
        assert.strictEqual(calls, 7, 'a public answer is held');

        // The streamer made it private: once the minute is up Live answers 404, and the copy is dropped - not kept as
        // a stale answer to serve while a refresh runs.
        now += 61_000;
        answer = () => jsonResponse({ error: 'No report for this stream' }, 404);
        assert.strictEqual(await client.recap(7), null);
        assert.strictEqual(calls, 8);
        answer = () => jsonResponse({ error: 'No report for this stream' }, 404);
        assert.strictEqual(await client.recap(7), null, 'a 404 is asked again, never answered from the old copy');
        assert.strictEqual(calls, 9);
        answer = () => recapResponse({ recap: { stream_id: 7, again: true } });
        assert.strictEqual((await client.recap(7)).recap.again, true, 'the read after a 404 asks Live again');
        assert.strictEqual(calls, 10);

        // No stale copy is ever served for an after-show report: a failure is null, and the next read asks again.
        answer = () => { throw new Error('connect ECONNREFUSED'); };
        now += 61_000;
        assert.strictEqual(await client.recap(7), null, 'an expired copy is not served while Live is down');
        assert.strictEqual(calls, 11);
        answer = () => recapResponse({ recap: { stream_id: 7, back: true } });
        assert.strictEqual((await client.recap(7)).recap.back, true);
        assert.strictEqual(calls, 12);

        // A channel's list follows the same rule.
        let channelCalls = 0;
        const channel = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async () => { channelCalls++; return recapResponse({ recaps: [] }, 'private'); },
            now: () => 0,
            log: quiet(),
        });
        await channel.channelRecaps('goosely');
        await channel.channelRecaps('goosely');
        assert.strictEqual(channelCalls, 2, 'a channel list Live marked private is not held');
    });

    await check('the cache keeps 1000 entries and drops the oldest first', async () => {
        let calls = 0;
        const client = createLiveClient({
            config: { liveUrl: 'http://live' },
            fetchImpl: async () => { calls++; return recapResponse({ recap: { stream_id: calls } }); },
            now: () => 0,
            log: quiet(),
            cacheMax: 2,
        });
        await client.recap(1);
        await client.recap(2);
        await client.recap(3);
        assert.strictEqual(client.cache.size, 2);
        assert.strictEqual(client.cache.get('recap:1'), undefined);
        assert.notStrictEqual(client.cache.get('recap:2'), undefined);
        assert.notStrictEqual(client.cache.get('recap:3'), undefined);
        assert.strictEqual(calls, 3);
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
