/**
 * The X6W2 template for rover and Monitoring Twin evidence (6 Dec 2026, Jason in C0ASMPYQLG3
 * 1794986400.960859). Pure: no database, no network.
 * Run with:  npm run test:monitoring-evidence   (after the server build)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const m = require(path.join(DIST, 'server/src', 'monitoringEvidence.js'));
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };

const FULL = [
  'Evidence: EV-1796565930289-X6W2',
  'Edge/firmware: first real passes on the new Pi, edge 0.7.0',
  'Passes:',
  '- pass 60cc0658: 07:34:37 to 07:35:02 UTC, complete 3/3, home',
  'INC-BAYS.MONITORING-1503: behaviour confirmed correct',
].join('\n');

// Which records it covers.
assert.equal(m.isMonitoringEvidence({ gate: 'monitoring' }), true);
assert.equal(m.isMonitoringEvidence({ gate: 'Rover' }), true);
assert.equal(m.isMonitoringEvidence({ name: 'monitoring-twin-rover-status' }), true);
assert.equal(m.isMonitoringEvidence({ name: 'land-rover-pass-log', gate: 'cst' }), true);
assert.equal(m.isMonitoringEvidence({ name: 'stripe-acceptance-bundle', gate: 'stripe' }), false);
ok('the template covers gate monitoring or rover, or a name with rover or monitoring-twin, and nothing else');

const other = m.checkMonitoringEvidence({ name: 'stripe-acceptance-bundle', gate: 'stripe', text: 'no fields at all' });
assert.equal(other.applies, false); assert.equal(other.ok, true);
ok('a record outside the template is never refused by it');

const full = m.checkMonitoringEvidence({ name: 'monitoring-twin-rover-status', gate: 'monitoring', text: FULL });
assert.equal(full.ok, true); assert.deepEqual(full.missing, []);
ok('a record carrying all three fields passes');

const fresh = m.checkMonitoringEvidence({ gate: 'rover', text: 'Evidence: this record\nEdge/firmware: edge 0.7.0\npass f5985d2b failed 1/3' });
assert.equal(fresh.ok, true);
ok('a new pack may say "Evidence: this record", and a pass id alone is enough');

const incOnly = m.checkMonitoringEvidence({ gate: 'monitoring', text: '- **Evidence:** EV-1796565930289-X6W2\n- **Edge/firmware:** edge 0.7.0\nINC-BAYS.MONITORING-1540 open' });
assert.equal(incOnly.ok, true);
ok('bulleted and bold labels are read, and an incident id alone is enough');

const empty = m.checkMonitoringEvidence({ gate: 'monitoring', text: 'The rover ran four passes and the camera is offline.' });
assert.equal(empty.ok, false); assert.equal(empty.missing.length, 3);
assert.match(empty.why, /Evidence: line/); assert.match(empty.why, /Edge\/firmware/); assert.match(empty.why, /incident id/);
ok('a summary with none of the fields is refused naming all three');

const noEdge = m.checkMonitoringEvidence({ gate: 'rover', text: 'Evidence: EV-1796565930289-X6W2\npass 60cc0658 home' });
assert.deepEqual(noEdge.missing.length, 1); assert.match(noEdge.missing[0], /Edge\/firmware/);
ok('a missing edge label is named on its own');

const badEv = m.checkMonitoringEvidence({ gate: 'rover', text: 'Evidence: see Slack\nEdge/firmware: 0.7.0\npass 60cc0658' });
assert.equal(badEv.ok, false); assert.match(badEv.missing[0], /EV id/);
ok('an Evidence line with no EV id and not "this record" is refused');

const emptyEdge = m.checkMonitoringEvidence({ gate: 'rover', text: 'Evidence: this record\nEdge/firmware:\npass 60cc0658' });
assert.equal(emptyEdge.ok, false);
ok('an empty Edge/firmware line does not count');

console.log(`\n${n} passed`);
