/**
 * Planned maintenance windows on the Monitoring Twin (4 Dec 2026, Jason in C0ASMPYQLG3 1796409571.836749,
 * LOOP-1796409616586-KZTN). A device going dark inside a window is planned work: never posted, tagged
 * planned_maintenance in the ledger (Logstream and the scorecard count it apart), not downtime.
 * Pure: no database, no network.
 *
 * Run with:  npm run test:monitoring-windows
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const mw = require(path.join(DIST, 'server/src/monitoringWindows.js'));
const mt = require(path.join(DIST, 'server/src/monitoringTwin.js'));
const ls = require(path.join(DIST, 'server/src/logstream.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const FARM = '21dde23e-f7f6-46bc-9b54-e97fabaaafd7';
const W = { window_id: 'MW-1', farm_id: FARM, devices: ['pi_gateway_01', 'RACK1_TANK', 'relay*'], covers_feed: true, starts_at: '2026-12-04T12:13:39Z', ends_at: '2026-12-11T18:30:00Z', loop_id: 'LOOP-1796409616586-KZTN', reason: 'test', set_by: 'U0A9V97949F', ended_at: null };
const IN = Date.parse('2026-12-05T10:00:00Z');

assert.equal(mw.deviceMatches(W.devices, 'rack1_tank'), true);
assert.equal(mw.deviceMatches(W.devices, 'relay_m1_1'), true);
assert.equal(mw.deviceMatches(W.devices, 'relay_module_03'), true);
assert.equal(mw.deviceMatches(W.devices, 'led_light_01'), false);
assert.equal(mw.deviceMatches(W.devices, null), false);
ok('devices match by name, case-blind, and relay* is every relay');

assert.equal(mw.windowFor([W], { farm_id: FARM, device_id: 'RACK1_TANK', kind: 'offline' }, IN)?.window_id, 'MW-1');
assert.equal(mw.windowFor([W], { farm_id: FARM, device_id: null, kind: 'feed_silent' }, IN)?.window_id, 'MW-1');
ok('an offline device and the feed going silent inside the window are planned');

assert.equal(mw.windowFor([W], { farm_id: FARM, device_id: 'RACK1_TANK', kind: 'out_of_range' }, IN), null);
ok('an out-of-range reading is never covered');

assert.equal(mw.windowFor([W], { farm_id: FARM, device_id: 'led_light_01', kind: 'offline' }, IN), null);
assert.equal(mw.windowFor([W], { farm_id: 'other', device_id: 'RACK1_TANK', kind: 'offline' }, IN), null);
ok('a device or farm the window does not name is a normal incident');

assert.equal(mw.windowFor([W], { farm_id: FARM, device_id: 'RACK1_TANK', kind: 'offline' }, Date.parse('2026-12-04T12:00:00Z')), null);
assert.equal(mw.windowFor([W], { farm_id: FARM, device_id: 'RACK1_TANK', kind: 'offline' }, Date.parse('2026-12-11T18:30:00Z')), null);
ok('before the start and from the end, the normal rules hold');

assert.equal(mw.windowFor([{ ...W, ended_at: '2026-12-05T09:00:00Z' }], { farm_id: FARM, device_id: 'RACK1_TANK', kind: 'offline' }, IN), null);
ok('a window ended early covers nothing after it ended');

assert.equal(mw.windowFor([{ ...W, covers_feed: false }], { farm_id: FARM, device_id: null, kind: 'feed_silent' }, IN), null);
ok('feed silence is covered only when the window says so');

const row = { incident_id: 'INC-VFARM.SENSOR-1', farm_id: FARM, device_id: 'RACK1_TANK', kind: 'offline', metric: null, severity: 'warning', detail: 'offline', stage: null, synthetic: false, closed_at: null, close_reason: null, ledger_id: null, ledger_state: 'pending' };
const planned = mt.ledgerBody({ ...row, planned_window_id: 'MW-1' });
assert.ok(planned.payload.impact_tags.includes('planned_maintenance'));
assert.match(planned.payload.error_message, /Planned maintenance \(MW-1\): not an outage/);
assert.ok(!mt.ledgerBody(row).payload.impact_tags.includes('planned_maintenance'));
ok('the ledger is told a planned incident is planned, and only that one');

assert.equal(ls.excludedReason({ workflow: 'Monitoring Twin', node: 'x', tags: planned.payload.impact_tags }), 'planned_maintenance');
assert.equal(ls.excludedReason({ workflow: 'Monitoring Twin', node: 'x', tags: ['vfarm', 'monitoring'] }), null);
ok('Logstream and the scorecard count a planned incident apart');

console.log(`\n${n} checks passed`);
