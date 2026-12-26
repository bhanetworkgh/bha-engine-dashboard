/**
 * BP-INFRA-002 on the twins' vFarm read (LOOP-8AQG, 21 Oct 2026). Pure: no database, no network.
 * Run with:  npm run test:vfarm-evidence   (after the server build)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ev = require(path.join(DIST, 'server/src', 'vfarmEvidence.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const farm = (o = {}) => ({ farm_id: 'F1', name: 'v-farm', synthetic: false, feed: { last_snapshot_at: '2026-10-21T16:00:00Z', age_s: 30, silent: false }, devices: [{ device_id: 'a', state: 'LIVE' }, { device_id: 'b', state: 'LIVE' }], open_incidents: [], ...o });

let s = ev.evidenceStatus(farm());
assert.equal(s.state, 'live'); assert.equal(s.reportable, true); assert.deepEqual(s.reportable_devices, ['a', 'b']);
ok('every device LIVE is live and reportable');

s = ev.evidenceStatus(farm({ devices: [{ device_id: 'a', state: 'LIVE' }, { device_id: 'b', state: 'OFFLINE' }], open_incidents: [{ incident_id: 'INC-VFARM.X', ledger_id: 'INC-BAYS.MONITORING-1' }] }));
assert.equal(s.state, 'degraded'); assert.equal(s.degraded, true); assert.deepEqual(s.reportable_devices, ['a']);
assert.deepEqual(s.not_reportable_devices, [{ device_id: 'b', state: 'OFFLINE' }]); assert.deepEqual(s.incidents, ['INC-BAYS.MONITORING-1']);
assert.match(s.instruction, /never quote its last value as current/);
ok('a device not LIVE degrades the farm, names the device and the open incident, and only LIVE devices are reportable');

s = ev.evidenceStatus(farm({ feed: { last_snapshot_at: '2026-10-21T15:00:00Z', age_s: 3600, silent: true } }));
assert.equal(s.state, 'degraded'); assert.equal(s.reportable, false); assert.deepEqual(s.reportable_devices, []);
assert.match(s.instruction, /could not look/); assert.match(s.fallback, /silent since/);
ok('a silent feed is degraded, nothing reportable, "could not look" not "nothing there"');

s = ev.evidenceStatus(farm({ feed: { last_snapshot_at: null, age_s: null, silent: true } }));
assert.equal(s.state, 'absent'); assert.equal(s.reportable, false);
ok('no snapshot ever is absent');

s = ev.evidenceStatus(farm({ synthetic: true }));
assert.equal(s.state, 'simulated'); assert.equal(s.reportable, false); assert.match(s.instruction, /Never report/);
ok('a simulated farm is never reportable as the rack');

s = ev.evidenceStatus(farm({ devices: [{ device_id: 'a', state: 'OFFLINE' }, { device_id: 'b', state: 'NOT_WIRED' }] }));
assert.equal(s.state, 'degraded'); assert.equal(s.reportable, false); assert.match(s.fallback, /none of its 2 devices is reporting/);
ok('a feed arriving with every device down is degraded and says no current readings');

s = ev.evidenceStatus(farm({ devices: [] }));
assert.equal(s.state, 'absent'); assert.equal(s.reportable, false); assert.deepEqual(s.reportable_devices, []);
assert.match(s.fallback, /lists no devices/); assert.doesNotMatch(s.fallback, /reporting on all/);
ok('a feed arriving with no devices on the farm is absent, never live (an empty farm never looks green)');

// 23 Dec 2026 (G3VH): the pH probe reports and is LIVE, but its readings are on hold.
const FARM = '21dde23e-f7f6-46bc-9b54-e97fabaaafd7';
s = ev.evidenceStatus(farm({ farm_id: FARM, devices: [{ device_id: 'rack1_soil', state: 'LIVE' }, { device_id: 'rack1_ph', state: 'LIVE' }] }));
assert.equal(s.state, 'degraded'); assert.deepEqual(s.reportable_devices, ['rack1_soil']);
assert.equal(s.not_reportable_devices[0].device_id, 'rack1_ph'); assert.match(s.not_reportable_devices[0].hold, /it was the probe/);
assert.match(s.instruction, /never quote its value, raw or corrected/); assert.match(s.fallback, /can't rely on 1 of its 2 devices/);
assert.doesNotMatch(s.fallback, /reporting on all|rack1_ph/);
s = ev.evidenceStatus(farm({ farm_id: FARM, devices: [{ device_id: 'rack1_soil', state: 'LIVE' }, { device_id: 'rack1_ph', state: 'OFFLINE' }] }));
assert.deepEqual(s.not_reportable_devices, [{ device_id: 'rack1_ph', state: 'OFFLINE' }]);
ok('a LIVE device whose readings are on hold is never reportable, says why, and an offline one still reads offline');

// 29 Nov 2026 (Jason's Rule-1 checklist ask on the 28 Nov log): a partly wired farm is never smoothed over.
s = ev.evidenceStatus(farm({ devices: [{ device_id: 'a', state: 'LIVE' }, { device_id: 'b', state: 'NOT_WIRED' }, { device_id: 'c', state: null }] }));
assert.equal(s.state, 'degraded'); assert.equal(s.degraded, true); assert.equal(s.reportable, true);
assert.deepEqual(s.reportable_devices, ['a']);
assert.deepEqual(s.not_reportable_devices, [{ device_id: 'b', state: 'NOT_WIRED' }, { device_id: 'c', state: null }]);
assert.match(s.fallback, /2 of its 3 devices are not, so I can only speak for 1/); assert.doesNotMatch(s.fallback, /reporting on all/);
ok('a partly wired farm (one device LIVE, others never reported or not judged) is degraded, never live, and only the LIVE device is reportable');

{
  const tw = require(path.join(DIST, 'server/src', 'monitoringTwin.js'));
  const H = 3_600_000;
  let u = tw.uptimeOf(24 * H, 0, ['LIVE', 'LIVE']);
  assert.equal(u.pct, 100); assert.equal(u.partial, false); assert.match(u.covers, /all 2 listed devices/);
  u = tw.uptimeOf(24 * H, 0, []);
  assert.equal(u.pct, null); assert.match(u.covers, /no devices/);
  u = tw.uptimeOf(24 * H, 0, ['NOT_WIRED', 'NOT_WIRED', null]);
  assert.equal(u.pct, null); assert.equal(u.covered, 0); assert.match(u.covers, /None of the 3 listed device\(s\) has ever reported/);
  u = tw.uptimeOf(24 * H, 0, ['LIVE', 'NOT_WIRED', 'NOT_WIRED']);
  assert.equal(u.pct, 100); assert.equal(u.partial, true); assert.equal(u.covered, 1); assert.equal(u.never_reported, 2);
  assert.match(u.covers, /Covers 1 of 3 listed devices: 2 have never reported/); assert.match(u.covers, /not the whole farm's uptime/);
  u = tw.uptimeOf(24 * H, 6 * H, ['LIVE', 'OFFLINE', 'STALE']);
  assert.equal(u.pct, 75); assert.equal(u.partial, false);
  ok('uptime: null with no devices or none that ever reported; with some never reported it says it covers only the others, never the whole farm');
}

{
  // 26 Dec 2026 (Jason, C0ASMPYQLG3 1798243192.132949): 0% uptime while most devices were LIVE.
  const tw = require(path.join(DIST, 'server/src', 'monitoringTwin.js'));
  const H = 3_600_000;
  const dev = (device_id, state, device_type = 'sensor') => ({ device_id, state, device_type });
  const devs = [dev('a', 'LIVE'), dev('b', 'LIVE'), dev('c', 'LIVE'), dev('d', 'OFFLINE'), dev('VFARM-LANDROVER-01', 'OFFLINE', 'rover'), dev('old', 'GONE')];
  const down = [{ device_id: 'd', from: 0, to: 24 * H }, { device_id: 'VFARM-LANDROVER-01', from: 0, to: 24 * H }, { device_id: 'old', from: 0, to: 24 * H }];
  const u = tw.fleetUptime(devs, down, 24 * H, 0, 24 * H);
  assert.equal(u.figure.pct, 75); assert.equal(u.figure.devices, 4);
  assert.deepEqual(u.excluded, { rovers: [{ device_id: 'VFARM-LANDROVER-01', state: 'OFFLINE' }], gone: ['old'] });
  assert.match(u.figure.covers, /Not counted: 1 rover\(s\) and 1 no longer listed/);
  ok('uptime is each counted device averaged: one dead device is not 0%, and rovers and gone devices are named, not counted');

  const latest = { ph: { value: 7.15, status: 'ok' }, temperature: { value: 26, status: 'ok' }, humidity: { value: 53, status: 'low_confidence' } };
  const l = tw.latestWithChecks(latest, [{ metric: 'ph', ok: false }, { metric: 'temperature', ok: true }, { metric: 'humidity', ok: false }]);
  assert.equal(l.ph.status, 'out_of_range'); assert.equal(l.temperature.status, 'ok'); assert.equal(l.humidity.status, 'low_confidence');
  ok('a reading that fails its check never says ok');

  const targets = { soil_moisture: { min: null, max: null, note: 'OWNER_THRESHOLD_REQUIRED' }, ph: { min: 5.5, max: 6.5 } };
  const rec = (device_id, lo, hi) => ({ threshold_id: `TH-${device_id}`, device_id, metric: 'soil_moisture', warning_low: lo, warning_high: hi });
  let t = tw.targetsWithRecords(targets, [rec('rack1_soil', 55, 85)]);
  assert.equal(t.soil_moisture.min, 55); assert.equal(t.soil_moisture.max, 85); assert.equal(t.soil_moisture.source, 'TH-rack1_soil'); assert.match(t.soil_moisture.note, /rack1_soil/);
  assert.equal(t.ph.min, 5.5);
  t = tw.targetsWithRecords(targets, [rec('a', 55, 85), rec('b', 40, 60)]);
  assert.equal(t.soil_moisture.min, null);
  ok('a band the profile leaves empty comes from the threshold record; two differing records leave it empty');
}

s = ev.noRealFarm();
assert.equal(s.state, 'absent'); assert.equal(s.degraded, true);
ok('no real farm held is absent, never "no problems"');
// D6, 24 Oct 2026: a farm asked for by name, as Genie asked for "vFarm_01".
const held = [
  { farm_id: '21dde23e-f7f6-46bc-9b54-e97fabaaafd7', code: 'v-farm', name: 'v-farm', synthetic: false, listed: true },
  { farm_id: '9598b09c-c10c-403b-b4c2-7c5405b54987', code: 'vfarm-01', name: 'Vfarm_01', synthetic: false, listed: false },
  { farm_id: 'SIM-TOMATO-01', code: 'sim-tomato-01', name: 'Simulated tomato test rack', synthetic: true },
];
let m = ev.matchFarms(held, 'vFarm_01');
assert.deepEqual(m.farms.map((f) => f.farm_id), ['9598b09c-c10c-403b-b4c2-7c5405b54987']); assert.equal(m.matched_by, 'code_or_name');
m = ev.matchFarms(held, 'V-FARM');
assert.deepEqual(m.farms.map((f) => f.farm_id), ['21dde23e-f7f6-46bc-9b54-e97fabaaafd7']);
m = ev.matchFarms(held, 'SIM-TOMATO-01');
assert.equal(m.matched_by, 'farm_id');
assert.equal(ev.farmKey('vFarm_01'), ev.farmKey('vfarm-01'));
assert.notEqual(ev.farmKey('vfarm'), ev.farmKey('vfarm-01'));
ok('matchFarms: by id exactly, else by code or name without case or punctuation; v-farm and Vfarm_01 stay two farms');
assert.deepEqual(ev.matchFarms(held, 'rack-9').farms, []);
s = ev.unknownFarm('rack-9', held);
assert.equal(s.state, 'absent'); assert.match(s.fallback, /don't hold a farm called "rack-9"/); assert.match(s.fallback, /Vfarm_01 \(9598b09c.*no longer listed/); assert.doesNotMatch(s.fallback, /no real vFarm farm/);
ok('a name nothing answers to says so and lists the farms held, never "no real farm"');
console.log(`\n${n} checks passed`);
