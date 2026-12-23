'use strict';
// test/helpers/boot.js's done() decides a test file's exit code. An assertion that fails outside check(...) must make
// it fail too, even when something swallowed the error first: the app reading a stub's assertion as "the source is
// down", or done() called from a finally. Each case runs as its own small test file in a child process, the way the
// runner runs them, and the child's exit code and last line are what is checked.
//   node test/boot-done.test.js
const assert = require('assert');
const { spawnSync } = require('child_process');
const { check, done } = require('./helpers/boot');

const HEAD = `const assert = require('assert');
const { boot, check, done, stubFetch } = require(${JSON.stringify(require.resolve('./helpers/boot'))});`;

/** Runs `body` as a test file: { code, out } with stdout and stderr together. */
function run(body) {
    const r = spawnSync(process.execPath, ['-e', `${HEAD}\n${body}`], { cwd: __dirname, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const last = (out) => out.trim().split('\n').pop();

(async () => {
    await check('a stub assertion the app swallows fails the file, though every check passed', async () => {
        const r = run(`(async () => {
            const source = stubFetch();
            const fetchImpl = async (url, init) => {
                if (String(url).includes('/api/v1/stats')) assert.strictEqual(String(url), 'the address the test expected');
                return source(url, init);
            };
            const t = await boot({ fetchImpl });
            try {
                await check('the stats API answers', async () => {
                    const r = await t.get('/api/v1/stats?days=30');
                    assert.ok(r.status >= 200, 'some answer');
                });
            } finally { await t.close(); }
            done();
        })().catch((e) => { console.error(e); process.exit(1); });`);
        assert.match(r.out, /✓ the stats API answers/, 'the check itself passed: the app swallowed the error');
        assert.match(r.out, /✗ an assertion failed outside check\(\.\.\.\)/, r.out);
        assert.match(r.out, /the address the test expected/, 'with the assertion that failed');
        assert.strictEqual(last(r.out), '1 failed', r.out);
        assert.strictEqual(r.code, 1, r.out);
    });

    await check('an assertion between checks fails the file when done() is called from a finally', async () => {
        const r = run(`(async () => {
            try {
                await check('first', async () => {});
                assert.strictEqual(1, 2, 'the setup between checks');
                await check('never reached', async () => {});
            } finally { done(); }
        })();`);
        assert.doesNotMatch(r.out, /all passed/, r.out);
        assert.match(r.out, /the setup between checks/, r.out);
        assert.strictEqual(r.code, 1, r.out);
    });

    await check('a failure inside a check counts once, and an expected throw inside a check counts not at all', async () => {
        const r = run(`(async () => {
            await check('fails', async () => { assert.strictEqual(1, 2, 'inside the check'); });
            await check('expects a throw', async () => { assert.throws(() => assert.strictEqual(1, 2)); });
            await check('expects a rejection', async () => { await assert.rejects(async () => { await null; assert.ok(false); }); });
            done();
        })();`);
        assert.match(r.out, /✗ fails/, r.out);
        assert.match(r.out, /✓ expects a throw/, r.out);
        assert.match(r.out, /✓ expects a rejection/, r.out);
        assert.doesNotMatch(r.out, /outside check/, r.out);
        assert.strictEqual(last(r.out), '1 failed', r.out);
        assert.strictEqual(r.code, 1, r.out);
    });

    await check('a clean file still says all passed and exits 0', async () => {
        const r = run(`(async () => {
            const t = await boot();
            try {
                await check('the stats API answers', async () => {
                    assert.strictEqual((await t.get('/api/v1/stats?days=30')).status, 200);
                });
            } finally { await t.close(); }
            done();
        })().catch((e) => { console.error(e); process.exit(1); });`);
        assert.strictEqual(last(r.out), 'all passed', r.out);
        assert.strictEqual(r.code, 0, r.out);
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
