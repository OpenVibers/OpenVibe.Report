'use strict';
// Report asks OpenVibe.Events for what it counts. Its finished streams (channel analytics, the daily open dataset) had a
// working intake that nobody ever delivered to: no subscription named them (2026-12-26). The AI meter was the same
// (2026-12-30): so a topic the intake takes is either asked for here or named below with who else brings it.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { subscriptionsOf } = require('../server/index');
const { ALLOWED_TOPICS } = require('../server/analytics/ingest');
const { TOPICS } = require('openvibe-sdk/account-data');

(async () => {
    const config = {
        port: 5080, networkInternalUrl: 'http://127.0.0.1:4000', oauth: { clientId: 'report', clientSecret: 'c' },
        events: { url: 'http://127.0.0.1:4500', secrets: ['s'.repeat(32), 'old'] },
    };
    const subs = subscriptionsOf(config);

    await check('Report subscribes to the account topics, every finished stream and every AI call, each at the address that takes it', () => {
        assert.deepStrictEqual(subs.map((s) => [s.endpoint, s.topics || TOPICS]), [
            ['http://127.0.0.1:5080/internal/account-events', TOPICS],
            ['http://127.0.0.1:5080/internal/events', ['live.stream.ended', 'ai.call.recorded']],
        ]);
        assert.ok(subs.every((s) => s.secret === 's'.repeat(32)), 'signed with the current secret');
        assert.ok(subs[1].topics.every((topic) => ALLOWED_TOPICS.has(topic)), 'topics the intake counts');
    });

    await check('no topic the intake counts waits for an event nobody asked for', () => {
        const NOT_ASKED = {
            'live.stream.started': 'the finished stream carries all of it',
            'network.frame.hit': 'nobody sends it: the frame counts come with the stats Report reads from Network', 'network.frame.day': 'the same', 'frame.hit': 'the same',
            'billing.credit.settled': 'only with REPORT_AI_EXCHANGE=1',
        };
        const asked = new Set(subs.flatMap((s) => s.topics || []));
        const waiting = [...ALLOWED_TOPICS].filter((topic) => !asked.has(topic) && !NOT_ASKED[topic]);
        assert.deepStrictEqual(waiting, [], 'ask for it in subscriptionsOf, or say here who brings it');
    });

    const t = await boot({ db: true, env: { REPORT_EVENTS_SECRET: 's'.repeat(32) } });
    try {
        await check('both addresses are there: an unsigned delivery is refused, not lost on a missing page', async () => {
            const statuses = await Promise.all(subs.map(async (s) => (await t.get(new URL(s.endpoint).pathname, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
            })).status));
            assert.deepStrictEqual(statuses, [401, 401]);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
