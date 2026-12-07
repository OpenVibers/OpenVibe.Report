'use strict';
// Report's own client for Network's lookups (server/data/network-json.js), without a stand-in for the client itself: it reads Report's config,
// gets a service token and sends it. It asked for ./config beside it (the file is server/config.js), sharing.js caught the error, and
// sharing a report with a person by name could never find them (2026-12-06).
const assert = require('assert');
const http = require('http');

(async () => {
    const seen = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, body });
            res.setHeader('content-type', 'application/json');
            // As Network does: a scope that is no capability gets no token.
            if (req.url === '/oauth/token' && !String(new URLSearchParams(body).get('scope') || (body.startsWith('{') ? JSON.parse(body).scope : '')).split(' ').every((c) => require('openvibe-contracts').capabilities.get(c))) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_scope' })); }
            if (req.url === '/oauth/token') return res.end(JSON.stringify({ access_token: 'test-service-token', token_type: 'Bearer', expires_in: 300 }));
            if (req.url.startsWith('/missing')) { res.statusCode = 404; return res.end('{}'); }
            return res.end(JSON.stringify({ ok: true }));
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    Object.assign(process.env, { OV_NETWORK_INTERNAL_URL: base, OV_NETWORK_OAUTH_TOKEN_URL: `${base}/oauth/token`, OV_OAUTH_CLIENT_ID: 'report', OV_OAUTH_CLIENT_SECRET: 'test-secret' });
    try {
        const network = require('../server/data/network-json').client();
        assert.deepStrictEqual(await network.json({ path: '/internal/people', query: { name: 'ann' } }), { ok: true });
        const call = seen.find((x) => x.url === '/internal/people?name=ann');
        assert.ok(call, 'Network was asked');
        assert.strictEqual(call.auth, 'Bearer test-service-token', 'with Report\'s service token');
        await network.json({ path: '/internal/resolve', method: 'POST', json: { names: ['ann'] } });
        assert.strictEqual(seen.at(-1).body, '{"names":["ann"]}');
        assert.ok(seen.find((x) => x.url === '/oauth/token').body.includes('identity.subject.resolve'), 'the capability Network\'s lookup asks for');
        await assert.rejects(network.json({ path: '/missing' }), (err) => err.status === 404);
        console.log('network json: Report\'s config, its service token and Network\'s answer');
    } finally { server.close(); }
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
