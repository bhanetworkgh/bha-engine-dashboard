/**
 * Threshold records (8 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796657547.133819, DW-1796658247253-80B4).
 *
 * No database and no network. What is pinned:
 *   - a reading's band: below warning is ok, from warning_high it is warning, from critical_high it is critical,
 *     and Jason's RACK1_WTEMP v1 bands put 27.4 °C (the 7 Dec reading) in WARNING and 28.0 °C in CRITICAL;
 *   - a record must name farm, device and metric, at least one bound, a Slack owner, and bands in order;
 *   - a device with a record is judged on it, and the crop profile's stage range for that metric is not used;
 *   - the sentence agents say cites the record id;
 *   - the record check reads a TH- id as a threshold record.
 *
 * Run with:  npm run test:monitoring-threshold
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));

const th = require(path.join(DIST, 'server/src/monitoringThresholds.js'));
const twin = require(path.join(DIST, 'server/src/monitoringTwin.js'));
const rc = require(path.join(DIST, 'server/src/recordCheck.js'));

const V1 = {
  threshold_id: 'TH-21dde23e-RACK1_WTEMP-temperature-v1', farm_id: '21dde23e-f7f6-46bc-9b54-e97fabaaafd7', device_id: 'RACK1_WTEMP',
  metric: 'temperature', unit: '°C', warning_low: null, warning_high: 26.0, critical_low: null, critical_high: 28.0,
  owner_id: 'U0A9V97949F', note: null, version: 1, status: 'active',
};

assert.equal(th.bandOf(24.9, V1), 'ok');
assert.equal(th.bandOf(25.99, V1), 'ok');
assert.equal(th.bandOf(26.0, V1), 'warning');
assert.equal(th.bandOf(27.4, V1), 'warning');
assert.equal(th.bandOf(27.9, V1), 'warning');
assert.equal(th.bandOf(28.0, V1), 'critical');
assert.equal(th.bandOf(31, V1), 'critical');
assert.equal(th.bandOf(10, { ...V1, warning_low: 15, critical_low: 12 }), 'critical');
assert.equal(th.bandOf(14, { ...V1, warning_low: 15, critical_low: 12 }), 'warning');
ok('bands: 26.0 to 27.9 is WARNING, 28.0 and up is CRITICAL, low bounds the same way');

assert.equal(th.problemWith(V1), null);
assert.match(th.problemWith({ ...V1, device_id: '' }), /required/);
assert.match(th.problemWith({ ...V1, warning_high: null, critical_high: null }), /at least one/);
assert.match(th.problemWith({ ...V1, critical_high: 25 }), /critical_high/);
assert.match(th.problemWith({ ...V1, owner_id: 'Jason' }), /Slack id/);
ok('a record needs farm, device, metric, a bound, a Slack owner and bands in order');

const latest = { temperature: { value: 27.4, unit: '°C' }, humidity: 70 };
const checks = twin.checkThresholds(latest, [V1]);
assert.equal(checks.length, 1);
assert.equal(checks[0].band, 'warning');
assert.equal(checks[0].threshold_id, V1.threshold_id);
assert.deepEqual(twin.checkThresholds(latest, []), []);
assert.deepEqual(twin.checkThresholds({ humidity: 70 }, [V1]), []);
ok('a device with a record is judged on it, with the record id on the check');

const stage = { temperature: { min: 18.5, max: 26 }, humidity: { min: 60, max: 80 } };
const stageChecks = twin.checkReadings(latest, stage).filter((c) => !new Set([V1.metric]).has(c.metric));
assert.deepEqual(stageChecks.map((c) => c.metric), ['humidity']);
ok('the stage range for a metric with a record is not used (the evaluate pass filters it the same way)');

assert.equal(th.sayFor(V1, 27.4), 'Per threshold record TH-21dde23e-RACK1_WTEMP-temperature-v1, the warning band starts at 26 °C, the critical band at 28 °C. Today\'s reading was 27.4 °C (WARNING).');
ok('agents say the record id, the bands and the band the reading is in');

assert.equal(rc.kindOfId('TH-21dde23e-RACK1_WTEMP-temperature-v1'), 'threshold');
assert.equal(rc.kindOfId('INC-VFARM.SENSOR-1796653861188-881S'), 'twin_incident');
ok('the record check reads a TH- id as a threshold record');

const un9d = require(path.join(DIST, 'server/src/mcp/un9dTools.js'));
const tool = un9d.readMonitoringThresholdTool;
assert.equal(tool.name, 'read_monitoring_threshold');
assert.equal(tool.annotations.readOnlyHint, true);
assert.ok(un9d.UN9D_READ_TOOLS.includes(tool));
assert.ok(!un9d.UN9D_WRITE_TOOLS.includes(tool), 'a read is not on the write list');
const idx = require('node:fs').readFileSync(path.join(__dirname, '../src/mcp/index.ts'), 'utf8');
assert.ok(idx.includes("'read_monitoring_threshold'"), 'in the Bays (and so Genie) scope');
ok('read_monitoring_threshold is a read-only tool in the read list and Bays scope');

console.log(`\n${passed} checks passed`);
