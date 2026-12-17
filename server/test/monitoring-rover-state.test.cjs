/**
 * The rover's own state on the Monitoring Twin (INC-BAYS.MONITORING-632, 18 Nov 2026).
 *
 * The rover sleeps between scheduled passes, so presence read it as offline. vFarm now
 * judges it from the pass start and end (backend rover_state.judge, bhavfarm PR #115) and
 * sends one row per rover in history.sections.rover_state. roverVerdict decides what the
 * Monitoring Twin does with that row. Pure: no database, no network.
 *
 * Jason's four cases, as the Twin sees them:
 *   1. a normal pass (in_pass, then resting): no fault at all
 *   2. a start with no end inside the window (stalled): one rover_pass fault
 *   3. a completed pass then rest (resting): no fault, and presence's offline is held back
 *   4. days with no passes (missed_pass): one rover_pass fault
 * And Jegan's: off_rover holds presence back too. A stale or unknown row decides nothing.
 *
 * Run with:  npm run test:monitoring-rover
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const mt = require(path.join(DIST, 'server/src/monitoringTwin.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const NOW = Date.parse('2026-11-18T12:00:00Z');
const at = (minAgo) => new Date(NOW - minAgo * 60_000).toISOString();

let v = mt.roverVerdict({ state: 'in_pass', alarm: false, at: at(1) }, NOW);
assert.deepEqual([v.decides, v.quiet, v.fault], [true, true, null]);
v = mt.roverVerdict({ state: 'resting', alarm: false, at: at(1) }, NOW);
assert.deepEqual([v.decides, v.quiet, v.fault], [true, true, null]);
ok('1. a normal pass, in_pass then resting, raises nothing');

v = mt.roverVerdict({ state: 'stalled', alarm: true, at: at(1), reason: 'pass started 31 min ago and never ended', pass_id: 'p1', overdue_s: 60 }, NOW);
assert.equal(v.decides, true);
assert.equal(v.fault.metric, 'stalled');
assert.match(v.fault.detail, /never ended \(pass p1\)\.$/);
assert.equal(v.fault.value, 60);
ok('2. a start with no end past the deadline is one rover_pass fault, naming the pass');

v = mt.roverVerdict({ state: 'resting', alarm: false, at: at(3) }, NOW);
assert.equal(v.decides && v.quiet, true, 'a resting rover holds back the presence offline fault');
ok('3. a completed pass then rest holds back offline');

v = mt.roverVerdict({ state: 'missed_pass', alarm: true, at: at(1) }, NOW);
assert.equal(v.fault.metric, 'missed_pass');
assert.match(v.fault.detail, /missed pass/);
ok('4. days with no passes is one rover_pass fault');

v = mt.roverVerdict({ state: 'off_rover', alarm: false, at: at(1) }, NOW);
assert.deepEqual([v.decides, v.quiet, v.fault], [true, true, null]);
v = mt.roverVerdict({ state: 'ended_away', alarm: true, at: at(1) }, NOW);
assert.equal(v.fault.metric, 'ended_away');
ok('off_rover is quiet; ended_away is a fault');

v = mt.roverVerdict({ state: 'resting', alarm: false, at: at(mt.ROVER_STATE_FRESH_S / 60 + 1) }, NOW);
assert.deepEqual([v.decides, v.fault], [false, null]);
assert.match(v.why, /stale/);
v = mt.roverVerdict({ state: 'unknown', alarm: false, at: at(1) }, NOW);
assert.equal(v.decides, false);
assert.equal(mt.roverVerdict(null, NOW).decides, false);
assert.equal(mt.roverVerdict({ state: 'resting', alarm: false }, NOW).decides, false, 'no at is never fresh');
ok('a stale, unknown, missing or undated row decides nothing, so presence still watches');

const body = mt.ledgerBody({ incident_id: 'MON-1', farm_id: 'farm-1', device_id: 'vfarm-rover-01', kind: 'rover_pass', metric: 'missed_pass', severity: 'warning', detail: 'Next pass overdue.', stage: null, synthetic: false });
assert.equal(body.payload.error_class, 'ROVER_PASS_FAULT');
assert.match(body.summary, /farm-1 \/ vfarm-rover-01: rover missed pass$/);
ok('the ledger is sent ROVER_PASS_FAULT with the state in words');


// Rover pass failure thresholds (17 Dec 2026, Kavin's 10 Nov spec wired as written).
let day = 0;
const P = (status, manual = false) => ({ id: `p${++day}`, status, started_at: new Date(Date.UTC(2026, 11, 1, 0, day)).toISOString(), needs_manual_check: manual });
const run = (...xs) => { day = 0; return mt.roverPassVerdict(xs.map((x) => (typeof x === 'string' ? P(x) : P(x[0], x[1])))); };
assert.equal(run().state, 'none');
assert.equal(run('complete', 'complete').state, 'none');
let pv = run('complete', 'failed');
assert.equal(pv.state, 'advisory'); assert.equal(pv.fault, null); assert.ok(pv.advisory);
ok('t1. one failed pass is an advisory, never an incident');
pv = run('complete', 'failed', 'failed');
assert.equal(pv.state, 'incident'); assert.equal(pv.fault.metric, 'pass_failures'); assert.match(pv.why, /2 failed passes in a row/);
ok('t2. two failed passes in a row is an incident');
pv = run('failed', 'complete', 'failed', 'complete', 'failed');
assert.equal(pv.state, 'incident'); assert.match(pv.why, /3 failed passes in the last 5/);
pv = run('failed', 'complete', 'failed', 'complete', 'complete', 'complete', 'complete', 'complete', 'complete', 'failed');
assert.notEqual(pv.state, 'incident', 'the first failure fell out of the last 8');
ok('t3. three or more failed of the last 8 is an incident');
pv = run(['complete', true], ['complete', true]);
assert.equal(pv.state, 'incident'); assert.match(pv.why, /needs_manual_check/);
assert.equal(run(['complete', true], 'complete').state, 'none');
ok('t4. needs_manual_check still set at the next pass is an incident');
pv = run('failed', 'failed', 'complete');
assert.equal(pv.state, 'incident', 'one clean pass does not clear it');
pv = run('failed', 'failed', 'complete', 'complete');
assert.equal(pv.state, 'none');
assert.equal(run('failed', 'failed', 'complete', 'failed', 'complete', 'complete').state, 'incident', '3 failed of the last 8 still holds it open');
assert.equal(run('failed', 'failed', 'complete', 'failed').state, 'incident');
ok('t5. it clears only after two clean passes in a row');
assert.equal(mt.roverPassVerdict([{ status: 'running', started_at: new Date().toISOString() }]).state, 'none');
ok('a pass still running is not judged');

console.log(`\n${n} checks passed`);
