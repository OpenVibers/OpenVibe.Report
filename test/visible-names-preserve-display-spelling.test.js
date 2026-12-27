'use strict';
const assert = require('node:assert/strict');
const { recap } = require('../server/views');
const page = recap({ recap: { stream: { title: 'Show' }, streamer: { username: 'alex', display_name: 'Alex' } } });
assert.match(page, /href="https:\/\/openvibe.live\/@alex"[^>]*>@Alex<\/a>/);
assert.doesNotMatch(page, />@alex<\/a>/);
console.log('Visible names preserve display spelling and lowercase addresses');
