/**
 * Approval writes Missing At Approval from Layer0 Missing (18 Dec 2026, missingAtApproval.ts). Pure; no database.
 * Run with:  npm run test:missing-at-approval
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
const m = require(path.join(DIST, 'server/src', 'missingAtApproval.js'));
const g = require(path.join(DIST, 'server/src', 'approvedGaps.js'));
let n = 0;
const ok = (t) => { n += 1; console.log('  ok  ' + t); };

// Jegan's row 638 shape: approved, gaps listed at submission, nothing written to the chase field.
const row = { 'Jason Status': 'Approved', 'Layer0 Missing': '["proof_type","relog"]' };
const out = m.fill(row);
assert.equal(out['Missing At Approval'], '["proof_type","relog"]');
assert.deepEqual(g.stillMissing(out), ['proof_type', 'relog']);
ok('an approved log with Layer0 Missing gets Missing At Approval, and the sweep reads it');

assert.equal(row['Missing At Approval'], undefined, 'the input is not mutated');
ok('the input object is not mutated');

assert.equal(m.fill({ ...row, 'Jason Status': 'Input Added' })['Missing At Approval'], '["proof_type","relog"]');
ok('Input Added counts as approved');

assert.equal(m.fill({ ...row, 'Jason Status': 'Pending' })['Missing At Approval'], undefined);
ok('a Pending log is not filled');

assert.equal(m.fill({ ...row, 'Missing At Approval': '["error_fix"]' })['Missing At Approval'], '["error_fix"]');
ok('an existing Missing At Approval is never overwritten');

assert.equal(m.fill({ 'Jason Status': 'Approved', 'Layer0 Missing': '[]' })['Missing At Approval'], undefined);
assert.equal(m.fill({ 'Jason Status': 'Approved' })['Missing At Approval'], undefined);
ok('nothing listed, nothing written');

assert.deepEqual(m.listOf('proof_type, relog'), ['proof_type', 'relog']);
assert.deepEqual(m.listOf(['relog']), ['relog']);
ok('Layer0 Missing reads as JSON, a list or a comma string');

console.log(`\n${n} checks passed.`);
