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

// A device that must stay off (CAB-02 fuse doctrine, 29 Dec 2026).
const ph = require(path.join(DIST, 'server/src/powerHold.js'));
const H = { ...W, window_id: 'MW-2', devices: ['cab02*'], must_stay_off: true, starts_at: '2026-12-29T16:44:00Z', ends_at: '2027-01-27T18:30:00Z', loop_id: 'LOOP-1798138947922-QA64', flagged_at: null, power_seen_at: null };
const at = (iso) => ({ device_id: 'cab02_dht', read_at: iso });
const NOW = Date.parse('2026-12-30T04:00:00Z');
assert.equal(ph.judge(H, [at('2026-12-29T16:44:10Z')], NOW), null);
assert.equal(ph.judge(H, [{ device_id: 'rack1_ph', read_at: '2026-12-30T03:00:00Z' }], NOW), null);
ok('the last readings at power-off and other devices are not flagged');
const first = ph.judge(H, [at('2026-12-30T03:00:00Z'), at('2026-12-30T03:03:00Z')], NOW);
assert.deepEqual([first.flag, first.newest, first.devices], [true, '2026-12-30T03:03:00Z', ['cab02_dht']]);
const seen = { ...H, flagged_at: '2026-12-30T03:04:00Z', power_seen_at: '2026-12-30T03:03:00Z' };
assert.equal(ph.judge(seen, [at('2026-12-30T03:06:00Z')], NOW).flag, false);
assert.equal(ph.judge(seen, [at('2026-12-30T03:30:00Z')], NOW).flag, true);
assert.equal(ph.judge(seen, [at('2026-12-30T03:06:00Z')], Date.parse('2026-12-30T10:00:00Z')).flag, true);
assert.equal(ph.judge(seen, [at('2026-12-30T03:03:00Z')], NOW), null);
ok('a power-on is flagged once, again after a gap or six hours');
assert.match(ph.flagText(H, ['cab02_dht'], '2026-12-30T03:03:00Z'), /^SAFETY VIOLATION \(fuse_doctrine_violation\) on LOOP-1798138947922-QA64.*30 Dec.*08:33 IST: cab02_dht/);
assert.deepEqual(ph.threadOf('https://bayshorizonnetwork.slack.com/archives/C0BN30RU3UK/p1798138948183249'), { channel: 'C0BN30RU3UK', ts: '1798138948.183249' });
ok('the flag names the loop, the time and the device, and goes to the loop thread');

console.log(`\n${n} checks passed`);
