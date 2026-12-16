'use strict';
// The design health page says when its measure is old (12-16, Codex's UI note #1323: on 12-15 it ranked sites by a
// 1 November measure, 44 days old, with nothing saying that later fixes were not counted).
const assert = require('assert');
const { staleNote } = require('../server/views/design');
const day = 86400000;
const now = Date.parse('2026-12-15T12:00:00Z');
assert.strictEqual(staleNote('2026-11-01T10:00:00Z', now), ' That was 44 days ago: what changed since is not counted yet.');
assert.strictEqual(staleNote(new Date(now - 3 * day).toISOString(), now), '', 'a fresh measure says nothing more');
assert.strictEqual(staleNote(new Date(now - 14 * day).toISOString(), now), '', 'two weeks is still fresh');
assert.strictEqual(staleNote('not a date', now), '', 'no date, no claim');
console.log('design-health-age: an old measure says how old, and that later changes are not counted');
