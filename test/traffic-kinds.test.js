'use strict';
// What counts as a page (12-01): openvibe.network logged 34,672 "pages opened by people" in a week beside 109 a browser
// ran, because sign-in plumbing every site calls (/sso/check, /fedcm/accounts) and avatar pictures at addresses with no
// extension (/avatar/<name>) were counted as pages. They are API calls and pictures; real pages stay pages.
const assert = require('assert');
const { kindOf } = require('../server/traffic/paths');

const kind = (u, m = 'GET') => kindOf(m, u).kind;
for (const u of ['/sso/check', '/sso/check?next=x', '/fedcm/accounts', '/fedcm/token', '/oauth/authorize', '/beacon', '/healthz', '/ready']) assert.strictEqual(kind(u), 'api', u);
for (const u of ['/avatar/alex', '/avatar/Maticus', '/avatars/usr_1.webp']) assert.strictEqual(kind(u), 'asset', u);
for (const u of ['/', '/@alex', '/c/abc', '/my', '/docs/whip', '/traffic']) assert.strictEqual(kind(u), 'page', u);
console.log('traffic-kinds: sign-in plumbing is API, avatars are pictures, pages are pages');
