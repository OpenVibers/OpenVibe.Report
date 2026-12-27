'use strict';
const assert = require('node:assert/strict');
const { dimension } = require('../server/traffic/agent-routes');
const h = 'openvibe.report';
const values = ['@somebody', 'name@example.invalid', 'a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4', '9876543'];
for (const part of values) {
    const row = dimension(h, 'GET', '/api/v1/rundown/t/' + part + '?secret=ignored');
    assert.ok(row, 'a recognized route is counted for any opaque value');
    assert.ok(!JSON.stringify(row).includes(part));
    assert.ok(!JSON.stringify(row).includes('secret'));
}
const unknown = dimension(h, 'POST', '/api/v1/unmapped-fixture/@somebody/name@example.invalid?ignored=yes');
assert.ok(unknown && !unknown.documented && !unknown.staffOnly, 'undocumented ordinary API is counted without publishing values');
assert.ok(!JSON.stringify(unknown).includes('unmapped-fixture'));
assert.ok(!JSON.stringify(unknown).includes('@somebody'));
assert.ok(!JSON.stringify(unknown).includes('name@example.invalid'));
assert.ok(!JSON.stringify(unknown).includes('ignored'));
assert.ok(dimension(h,'GET','/api/admin/opaque').staffOnly);
assert.ok(dimension(h,'GET','/internal/opaque').staffOnly);
assert.equal(dimension('not-listed.invalid','GET','/api/v1/stats'), null);
assert.equal(dimension(h,'GET','/someone'), null);
console.log('all API metadata templates preserve privacy');
// The view keeps a normal GET form; the shipped enhancer immediately submits
// picker/chip changes and hides only the submit fallback when JS is present.
const vm=require('node:vm'),fs=require('node:fs');
const button={hidden:false},events={};let submitted=0,timer;
const form={querySelector:s=>s==='button[type=submit]'?button:null,addEventListener:(name,fn)=>{events[name]=fn;},requestSubmit:()=>{submitted++;}};
vm.runInNewContext(fs.readFileSync(require.resolve('../public/js/agent-report.js'),'utf8'),{document:{querySelector:()=>form},
    clearTimeout:()=>{timer=null;},setTimeout:fn=>{timer=fn;return 1;}});
assert.equal(button.hidden,true);
events.change({target:{matches:()=>true}});
assert.equal(submitted,1);
events.input({target:{name:'q'}});assert.equal(submitted,1);timer();assert.equal(submitted,2);
console.log('picker and chip changes submit the same GET form; search debounced');
