'use strict';
// The removed streaming platform is gone: no file here names it, and
// the other streaming platforms keep working. The past lines in CHANGELOG.md
// stay, so that one file is outside the scan. The name is built in pieces so
// this test does not name it either.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sourceOf } = require('../server/traffic/sources');
const { dimension } = require('../server/traffic/agent-routes');

const gone = 'robot' + 'streamer';
const goneSpaced = 'robot' + ' streamer';
const goneId = 'r' + 's';
const gonePattern = new RegExp(gone + '|' + goneSpaced, 'i');

// The other platforms still work as referral sources.
assert.strictEqual(sourceOf('https://www.twitch.tv/somechannel', 'openvibe.live'), 'Twitch');
assert.strictEqual(sourceOf('https://kick.com/somechannel', 'openvibe.live'), 'Kick');
assert.strictEqual(sourceOf('https://www.youtube.com/watch?v=abc', 'openvibe.live'), 'YouTube');

// The other Live routes still keep their names.
assert.strictEqual(dimension('openvibe.live', 'GET', '/api/restream/destinations').template, '/api/restream/destinations');
assert.strictEqual(dimension('openvibe.live', 'GET', '/api/streams/my-robots').template, '/api/streams/:id');

// A value from an older service is accepted and left unnamed, never an error:
// the route is still counted, with only the generic template.
for (const tail of ['integration', 'integration/login', 'integration/validate']) {
    const row = dimension('openvibe.live', 'GET', `/api/${gone}/${tail}`);
    assert.ok(row, 'an older route is still counted');
    assert.strictEqual(row.documented, false);
    assert.ok(!JSON.stringify(row).includes(gone), 'an older route is left unnamed');
}
const byId = dimension('openvibe.live', 'GET', `/api/${goneId}/integration`);
assert.ok(byId && !byId.template.split('/').includes(goneId) && byId.template.startsWith('/api/:value'), 'the old platform id is left unnamed');

// Nothing in the repository names it.
const root = path.join(__dirname, '..');
const textExts = new Set(['.js', '.json', '.md', '.css', '.sql', '.yml', '.yaml', '.txt', '.html', '.xml', '.conf', '.example', '.cff']);
const skipDirs = new Set(['node_modules', '.git']);
const offenders = [];
(function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (!skipDirs.has(entry.name)) walk(path.join(dir, entry.name));
        } else if (entry.isFile() && textExts.has(path.extname(entry.name))) {
            const file = path.join(dir, entry.name);
            if (path.relative(root, file) === 'CHANGELOG.md') continue;
            let text;
            try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
            if (gonePattern.test(text)) offenders.push(path.relative(root, file));
        }
    }
})(root);
assert.deepStrictEqual(offenders, [], 'no file names the removed platform');
console.log('removed platform stays removed; Twitch, Kick and YouTube still work');
