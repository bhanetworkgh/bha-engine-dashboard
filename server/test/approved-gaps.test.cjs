/**
 * What an early approval left missing is still asked for (7 Dec 2026, approvedGaps.ts). Pure; no database and no network.
 * Run with:  npm run test:approved-gaps
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'pg') return require.resolve('./_pg-stub.cjs');
  return realResolve.call(this, request, ...rest);
};
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const g = require(path.join(DIST, 'server/src', 'approvedGaps.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

assert.deepEqual(g.parseMissing('proof_type, relog'), ['proof_type', 'relog']);
assert.deepEqual(g.parseMissing('["proof_type","relog"]'), ['proof_type', 'relog']);
assert.deepEqual(g.parseMissing('Error / blocker + fix'), ['error_fix']);
assert.deepEqual(g.parseMissing(''), []);
ok('the missing list is read as it is written on the row, in both shapes and as a label');

assert.deepEqual(g.stillMissing({ 'Missing At Approval': 'proof_type, relog', 'Proof Type Answer': 'live_natural, run 42' }), ['relog']);
assert.deepEqual(g.stillMissing({ 'Missing At Approval': 'proof_type' }), ['proof_type']);
ok('a proof type already answered another way is not asked for again');

assert.equal(g.proofTypeIn('live_natural: the firmware ran on the rack, readings 474'), 'live_natural');
assert.equal(g.proofTypeIn('it was a forced test I ran'), 'test_forced');
assert.equal(g.proofTypeIn('test_forced for the relays, live_natural for the probe'), null);
assert.equal(g.proofTypeIn('new work, nothing repeated'), null);
ok('a reply names a proof type only when it names one and not both');

const text = g.askText({ 'Builder User ID': 'U0BNQGG020Y', 'Session Description': 'Rack firmware closeout' }, ['proof_type', 'relog'], 'https://dashboard.bhanetwork.org/codex/X');
assert.match(text, /^<@U0BNQGG020Y> /);
assert.match(text, /test_forced/);
assert.match(text, /RELOG_OLD_WORK/);
assert.match(text, /approval and your pay stay as they are/);
ok('the ask tags the builder, asks only the missing parts and says the approval and pay stand');

console.log(`approved-gaps: ${n} checks passed`);
