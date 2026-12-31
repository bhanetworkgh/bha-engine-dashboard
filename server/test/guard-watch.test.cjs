/**
 * The guard-change watcher (31 Dec 2026, guardWatch.ts). Pure: which files make a guard change, what names a pull
 * request, and what is owed. No database, no network.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'pg' ? require('./_pg-stub.cjs') : load.call(this, request, ...rest);
};
const ROOT = path.join(__dirname, '../..');
const g = require(path.join(process.env.SERVER_DIST || path.join(ROOT, 'server-dist'), 'server/src/guardWatch.js'));
let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`  ok  ${name}`);
};
const D = 'bha-engine-dashboard';

assert.deepEqual(g.guardFiles(D, [{ filename: 'server/src/p1Claim.ts' }, { filename: 'server/src/cab02Guard.ts' }, { filename: 'server/src/loopClosure.ts' }, { filename: 'server/src/google.ts' }, { filename: 'server/test/p1-guards.test.cjs' }]), ['server/src/p1Claim.ts', 'server/src/cab02Guard.ts', 'server/src/loopClosure.ts']);
ok('dedicated guard and close-check files count, tests and other files do not');

assert.deepEqual(g.guardFiles(D, [{ filename: 'server/src/intentCheck.ts', patch: "@@\n+      return { ok: false, reason: 'outcome_mismatch' };" }]), ['server/src/intentCheck.ts']);
assert.deepEqual(g.guardFiles(D, [{ filename: 'server/src/decisionWatch.ts', patch: '@@\n+  const dated = checkpoints.length;' }]), []);
ok('a shared file counts only when a refusal line changed');

assert.deepEqual(g.guardFiles('genie', [{ filename: 'src/context/l0Lock.ts' }, { filename: 'src/context/genieRules.ts' }, { filename: 'src/context/l0Lock.test.ts' }]), ['src/context/l0Lock.ts']);
ok('genie guard files by name');

assert.equal(g.namesPr('Recorded PR 242 (Destiny)', D, 242), true);
assert.equal(g.namesPr('https://github.com/bhanetworkgh/bha-engine-dashboard/pull/242', D, 242), true);
assert.equal(g.namesPr('PR 2421', D, 242), false);
assert.equal(g.namesPr('genie PR 212', D, 212), false);
assert.equal(g.namesPr('genie PR 212', 'genie', 212), true);
assert.equal(g.namesPr('PR 212', 'genie', 212), false);
ok('a pull request is named exactly, and genie and dashboard numbers are not mixed');

const at = (h) => new Date(`2027-01-01T${h}:00:00Z`);
const merged = '2027-01-01T12:00:00Z';
const none = { sop: null, memory: null, loop: null, proof: null, loop_id: null };
assert.deepEqual(g.judge({ ...none, sop: at('10'), memory: at('10'), loop: at('11') }, merged), { first: true, missing: [] });
assert.equal(g.judge(none, merged).missing.length, 4);
assert.deepEqual(g.judge({ ...none, sop: at('13'), memory: at('13'), loop: at('13') }, merged), { first: false, missing: ['proof-pack EV record'] });
assert.deepEqual(g.judge({ ...none, sop: at('10'), memory: at('13') }, merged).missing, ['Genie loop entry', 'proof-pack EV record']);
ok('through Genie first needs all three before the merge; after it, the proof too');

assert.match(g.flagText({ repo: D, number: 9, title: 'T', merged_at: merged, created_at: merged }, ['a.ts'], ['Genie SOP entry']), /PR 9.*\n.*\nOwed: Genie SOP entry/s);
ok('the flag says what is owed');

console.log(`\n${passed} checks passed`);
