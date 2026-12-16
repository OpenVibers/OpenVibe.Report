'use strict';
// 12-16, the owner: names wear their inventory items everywhere. Report's rendered names carry data-ov-subject when
// a valid Network subject is known, else data-ov-user; AI, anonymous and invalid names stay unmarked.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { nameAttr } = require('../server/views/name-mark');
const views = require('../server/views/index');
const S = 'usr_01JZ0000000000000000000AAA';

assert.strictEqual(nameAttr({ subject: S, username: 'alice' }), ` data-ov-subject="${S}"`);
assert.strictEqual(nameAttr({ subject_id: S, username: 'alice' }), ` data-ov-subject="${S}"`);
assert.strictEqual(nameAttr({ username: 'alice' }), ' data-ov-user="alice"');
assert.strictEqual(nameAttr({ subject: 'usr_bad', username: 'alice' }), ' data-ov-user="alice"');
assert.strictEqual(nameAttr({ username: 'not a name' }), '');
assert.strictEqual(nameAttr({ subject: S, username: 'alice', is_ai: true }), '');
assert.strictEqual(nameAttr({ subject: S, username: 'alice', origin: 'ai' }), '');
assert.strictEqual(nameAttr({ username: 'alice', is_anon: true }), '');
assert.strictEqual(nameAttr(null), '');

const bodyOf = (page) => String(page && page.body ? page.body : page);
const speakerPage = bodyOf(views.speaker({ speaker: { user: { username: 'alice', display_name: 'Alice', subject: S }, topics: [] }, username: 'alice' }));
assert.ok(speakerPage.includes(`<h1 data-ov-subject="${S}">Alice</h1>`), 'speaker page heading marked');
const speakerByName = bodyOf(views.speaker({ speaker: { user: { username: 'alice', display_name: 'Alice' }, topics: [] }, username: 'alice' }));
assert.ok(speakerByName.includes('<h1 data-ov-user="alice">Alice</h1>'), 'username fallback');
const channelPage = bodyOf(views.channel({ username: 'alice', recaps: { recaps: [] } }));
assert.ok(channelPage.includes('<h1 data-ov-user="alice">alice</h1>'), 'channel heading marked');
const recapPage = bodyOf(views.recap({ recap: { stream: { id: 1, title: 'S' }, streamer: { username: 'alice', display_name: 'Alice', subject: S }, write: {}, takes: [] } }));
assert.ok(recapPage.includes(`<a href="https://openvibe.live/@alice" data-ov-subject="${S}">@alice</a>`), 'after-show byline marked');
assert.ok(!recapPage.includes('data-ov-subject="usr_bad"'));
const publicPage = bodyOf(views.publicStats({ doc: { person: { username: 'alice', display_name: 'Alice' }, sections: {}, published: {} } }));
assert.ok(publicPage.includes('<span data-ov-user="alice">Alice</span>’s OpenVibe'), 'public stats heading marked');
const privatePage = bodyOf(views.publicStatsPrivate({ doc: { person: { username: 'alice', display_name: 'Alice' } } }));
assert.ok(privatePage.includes('<span data-ov-user="alice">Alice</span> keeps their numbers private'), 'private stats heading marked');

const src = fs.readFileSync(path.join(__dirname, '..', 'server/views/index.js'), 'utf8');
assert.ok(src.includes('nameAttr(tu)') && src.includes('nameAttr(v.user)') && src.includes('nameAttr(lead.user)'), 'rundown names marked');
assert.ok(src.includes('nameAttr(x)') && src.includes('nameAttr(u)') && src.includes('nameAttr({ username })'), 'after-show and chat names marked');
assert.ok(src.includes('nameAttr(user)') && src.includes('nameAttr({ subject: user && (user.subject || user.subject_id), username: user && user.username })'), 'me/you names marked');
console.log('name-mark passed');
