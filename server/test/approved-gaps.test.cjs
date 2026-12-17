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
assert.match(text, /`new`.*`relog`/);
assert.match(text, /session date not recorded|session \d{4}-/);
assert.match(text, /approval and your pay stay as they are/);
ok('the ask tags the builder, asks only the missing parts and says the approval and pay stand');


const logs = [{ id: '490', f: { 'Submission ID': 'U1_1', Timestamp: '2026-11-20T10:00:00Z', 'Session Description': 'relay retest' }, missing: ['proof_type'] },
  { id: '583', f: { 'Submission ID': 'U1_2', 'Codex Entry ID': 'CODEX-20261201-kavin-x', Timestamp: '2026-12-01T10:00:00Z' }, missing: ['proof_type', 'relog'] }];
const t = g.backlogText('U1', logs);
assert.match(t, /^<@U1> 2 of your approved logs/);
assert.match(t, /Log 490 \(2026-11-20\)/);
assert.match(t, /Log 583 \(2026-12-01\)/);
assert.match(t, /Earlier work/);
ok('one ask per builder names every log by number and date, with only its missing parts');

assert.deepEqual(g.logsNamed('490: live_natural, run 1234', logs), ['490']);
assert.deepEqual(g.logsNamed('583 and 490 were both real use', logs), ['490', '583']);
assert.deepEqual(g.logsNamed('CODEX-20261201-kavin-x was fresh_build', logs), ['583']);
assert.deepEqual(g.logsNamed('run 14900 was live', logs), []);
assert.deepEqual(g.logsNamed('live_natural', logs), []);
ok('a reply is saved on the logs it names, by number or id, and a number inside a longer one names nothing');
assert.match(g.GAPS_FILTER, /Missing At Approval/);
ok('the tracking filter is written down');
console.log(`approved-gaps: ${n} checks passed`);
