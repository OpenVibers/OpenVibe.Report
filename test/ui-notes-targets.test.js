'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const js = fs.readFileSync(path.join(__dirname, '..', 'server', 'views', 'traffic.js'), 'utf8');
assert.ok(js.includes('Show top ${rows.length} of ${total}'), 'a capped bot subset names its total');
assert.ok(js.includes('12, t.sites'), 'the bot site table passes its full total');
assert.ok(js.includes('Show all ${rows.length}'), 'uncapped folds still say Show all');
console.log('ui-notes-targets: pass');
