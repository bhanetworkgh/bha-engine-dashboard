/*
 * The loop closure bar and the CST evidence rule (2 Dec 2026, Jason on 1YA9, C0AD3PM603T 1794933225.061989).
 * Pure: no database, no network. Prints "N closure-bar checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const guards = require(path.join(DIST, 'server/src/writeGuards.js'));
const gate = require(path.join(DIST, 'server/src/buildGate.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const BAR = 'Three production events on different days plus a five-point failure guard';

assert.equal(guards.closureBarCheck({ Status: 'Open' }, { Status: 'Closed' }), null);
ok('a loop with no bar closes as before');

assert.match(guards.closureBarCheck({ Status: 'Open', 'Closure Bar': BAR }, { Status: 'Closed' }), /records a bar for closing/);
ok('a loop with a bar is refused when the close does not say whether the bar was met');

assert.equal(guards.closureBarCheck({ Status: 'Open', 'Closure Bar': BAR }, { Status: 'Closed', 'Closure Bar Outcome': 'Met' }), null);
ok('"met" closes it');

assert.match(guards.closureBarCheck({ Status: 'Open', 'Closure Bar': BAR }, { Status: 'Closed', 'Closure Bar Outcome': 'changed' }), /new bar and why/);
assert.equal(guards.closureBarCheck({ Status: 'Open', 'Closure Bar': BAR }, { Status: 'Closed', 'Closure Bar Outcome': 'changed', 'Closure Bar Change': 'One forced trace as correlation proof; the three-event bar moves to the trusted-product gate.' }), null);
ok('"changed" needs the new bar and why, then closes it');

assert.match(guards.closureBarCheck({ Status: 'Open', 'Closure Bar': BAR }, { Status: 'Closed', 'Closure Bar Outcome': 'waived' }), /must be "met" or "changed"/);
ok('any other answer is refused');

assert.equal(guards.closureBarCheck({ Status: 'Open', 'Closure Bar': BAR }, { 'Progress Note': 'x' }), null);
assert.equal(guards.closureBarCheck({ Status: 'Closed', 'Closure Bar': BAR }, { Status: 'Closed' }), null);
ok('edits that do not close, and a loop already closed, are not asked');

assert.match(guards.closureBarCheck({ Status: 'Open' }, { Status: 'Closed', 'Closure Bar': BAR }), /records a bar/);
ok('a bar set in the same write as the close is asked too');

assert.equal(gate.cstEvidenceBlocker(['BAYS'], null, null), null);
ok('a build off the CST lane needs no evidence record');

assert.match(gate.cstEvidenceBlocker(['CST'], null, null), /evidence record at trace level/);
assert.match(gate.cstEvidenceBlocker(['CST'], 'EV-12', null), /not an EV- id/);
assert.match(gate.cstEvidenceBlocker(['CST'], 'EV-1796225079935-2E7Q', null), /not in the evidence store/);
assert.match(gate.cstEvidenceBlocker(['CST'], 'EV-1796225079935-2E7Q', { test: true }), /test record/);
assert.equal(gate.cstEvidenceBlocker(['CST', 'GENIE'], 'EV-1796225079935-2E7Q', { test: false }), null);
ok('a CST build is production-ready only with a held, non-test EV');

assert.deepEqual(gate.lanesFor('vFarm Assist chat bubble on the site', []), ['CST']);
ok('vFarm Assist words read as the CST lane');

console.log(`${passed} closure-bar checks passed.`);
