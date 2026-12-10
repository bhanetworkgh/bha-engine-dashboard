/**
 * SIT-SELF-004 (LOOP-1796547670000-SG2N): the uncut P1 stall counter.
 * Done test: the count equals the hand-counted stalled ids for the same loops, with truncated false;
 * a cut read is refused, never counted. Static fixtures, no network, no database.  Run with:  npm run test:sit-self-004
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const c = require(path.join(DIST, 'server/src', 'sitStallCounter.js'));
const fx = require('./fixtures/sit-self-004.json');
const now = new Date(fx.now);
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const r = c.countStalled({ loops: fx.loops, truncated: false }, now, fx.ids);
assert.equal(r.ok, true);
assert.equal(r.truncated, false);
assert.equal(r.checked, fx.ids.length);
assert.deepEqual(r.stalled.map((s) => s.loop_id), fx.expect_stalled);
assert.equal(r.count, fx.expect_stalled.length);
ok('count equals the hand-counted stalled ids, with truncated false');

assert.equal(r.stalled.find((s) => s.loop_id === 'LOOP-E').days_quiet, 7);
ok('exactly 7 days quiet counts as stalled');

assert.ok(!r.stalled.some((s) => s.loop_id === 'LOOP-C'), 'a dated decision_log entry counts as an update');
assert.ok(!r.stalled.some((s) => s.loop_id === 'LOOP-D'), 'a Closed loop is never stalled');
ok('a dated decision_log entry counts as an update, and a Closed loop is never stalled');

const cut = c.countStalled({ loops: fx.loops, truncated: true }, now, fx.ids);
assert.equal(cut.ok, false);
assert.equal(cut.refused, 'read_truncated');
assert.equal(cut.count, 0);
ok('a truncated read is refused, never counted');

const short = c.countStalled({ loops: fx.loops.slice(0, 3), truncated: false }, now, fx.ids);
assert.equal(short.ok, false);
assert.equal(short.refused, 'loop_not_in_read');
ok('a read missing a named loop is refused, never counted');

assert.equal(c.P1_STALL_IDS.length, 5);
assert.ok(c.P1_STALL_IDS.includes('LOOP-1796491309878-70X6'));
ok('the five named P1 ids are the default');

assert.equal(c.countStalled({ loops: [{ loop_id: 'LOOP-A', Status: 'Open' }], truncated: false }, now, ['LOOP-A']).count, 1);
ok('a loop with no date at all is stalled');

console.log(`SIT-SELF-004: ${n} checks passed`);
