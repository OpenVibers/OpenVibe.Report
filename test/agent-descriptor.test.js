'use strict';
// Task AP: Report's agent descriptor names the network MCP server its mcp.json card advertises.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    const t = await boot();
    try {
        await check('agent.json mcp field matches mcp.json and the network server', async () => {
            const ar = await t.get('/.well-known/agent.json');
            assert.strictEqual(ar.status, 200);
            const manifest = ar.json();
            assert.strictEqual(manifest.id, 'report');
            assert.deepStrictEqual(manifest.mcp, { transport: 'streamable-http', url: 'https://openvibe.services/mcp' });
            const mr = await t.get('/.well-known/mcp.json');
            assert.strictEqual(mr.status, 200);
            const card = mr.json();
            assert.strictEqual(card.site, 'openvibe.report');
            assert.ok(card.servers.some((s) => s.url === 'https://openvibe.services/mcp' && s.transport === 'streamable-http'));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
