/**
 * BEFG Honest Gate row guard (6 Dec 2026, Destiny; LOOP-1796491309878-70X6). The pure rules, no database.
 * Run with:  npm run test:befg-row-guard
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const g = require(path.join(DIST, 'server/src', 'befgRowGuard.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const base = { gate_id: 'CG-1', kind: 'acceptance_pass', verdict: 'green', rail: 'vfarm_stripe_live', created_at: '2026-12-06T00:00:00Z', loop_id: 'LOOP-1796491309878-70X6', runtime_verification_status: 'runtime_proof', contract_version: 'v0', bharag_id: 'abc', drive_link: 'https://docs.google.com/document/d/x' };

assert.equal(g.judge(base).carries_all, true);
ok('a green pass with all five fields carries all');

assert.deepEqual(g.judge({ ...base, loop_id: null, contract_version: '', bharag_id: null, drive_link: null, runtime_verification_status: null }).missing, ['loop_id', 'runtime_verification_status', 'contract_version', 'bharag_id', 'drive_link']);
ok('the old pass shape (CG-1793247501592-59M7: no loop, runtime, contract or archive) misses all five');

assert.deepEqual(g.judge({ ...base, runtime_verification_status: 'tests_only' }).missing, ['runtime_verification_status']);
ok('a runtime status other than runtime_proof is missing');

assert.deepEqual(g.requiredFor({ kind: 'acceptance_pass', verdict: 'red' }), ['bharag_id', 'drive_link']);
assert.deepEqual(g.requiredFor({ kind: 'offer_approval', verdict: 'approved' }), ['loop_id', 'bharag_id', 'drive_link']);
assert.deepEqual(g.requiredFor({ kind: 'offer_approval', verdict: 'withdrawn' }), ['bharag_id', 'drive_link']);
ok('a red pass and a withdrawn offer need only their history copies; an approved offer its loop too');

assert.equal(g.nnno(0, 0), false);
assert.equal(g.nnno(1, 0), false);
assert.equal(g.nnno(0, 1), false);
assert.equal(g.nnno(1, 1), true);
ok('NNNO passes only with both a logged 200 repeat and a refused 409 conflict');

console.log(`befg-row-guard: ${n} passed`);
