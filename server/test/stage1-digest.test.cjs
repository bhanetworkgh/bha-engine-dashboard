/*
 * The daily Stage 1 evidence digest (2 Jan 2027, FOE6). The rules are pure; the sweep half runs only against a local
 * database whose name ends in _test and removes what it writes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const d = require(path.join(DIST, 'server/src/stage1Digest.js'));

let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

assert.equal(d.rackDate('2027-01-19T18:29:00Z'), '2027-01-19');
assert.equal(d.rackDate('2027-01-19T18:31:00Z'), '2027-01-20');
assert.deepEqual(d.dayWindow('2027-01-19'), { from: '2027-01-18T18:30:00.000Z', to: '2027-01-19T18:30:00.000Z' });
assert.equal(d.dueDate(new Date('2027-01-20T00:29:00Z')), '2027-01-18');
assert.equal(d.dueDate(new Date('2027-01-20T00:31:00Z')), '2027-01-19');
ok('a day is the India day, reported from 6 AM the next morning');

assert.equal(d.canopyVerdict([25, 26.9], [60, 80]), 'within');
assert.equal(d.canopyVerdict([25, 27], [70]), 'outside');
assert.equal(d.canopyVerdict([25], [59]), 'outside');
assert.equal(d.canopyVerdict([], [70]), 'no readings');
assert.equal(d.soilVerdict([...Array(9).fill(70), 50]), 'within');
assert.equal(d.soilVerdict([...Array(8).fill(70), 50, 50]), 'outside');
assert.equal(d.soilVerdict([...Array(99).fill(70), 44]), 'outside');
assert.equal(d.soilVerdict([]), 'no readings');
ok('canopy and root-zone limits are the ones Jason set');

assert.equal(d.owed('planned', null, '2027-01-19').owed, false);
assert.equal(d.owed('in_progress', null, '2027-01-19').owed, false);
assert.equal(d.owed('in_progress', '2027-01-19', '2027-01-18').owed, false);
assert.equal(d.owed('in_progress', '2027-01-19', '2027-01-19').why, 'day 0 of 28');
assert.equal(d.owed('in_progress', '2027-01-19', '2027-02-16').owed, true);
assert.equal(d.owed('in_progress', '2027-01-19', '2027-02-17').owed, false);
assert.equal(d.owed('passed', '2027-01-19', '2027-01-20').owed, false);
ok('a digest is owed only while the run is in progress, day 0 to 28');

const base = { record_id: 'VFS1-X', loop_ref: 'L', status: 'in_progress', day0: '2027-01-19', date: '2027-01-21', temps: [25], humidity: [70], soil: [70], checks: {}, disease_alerts: 0 };
const text = d.build(base).join('\n');
assert.match(text, /day 2 of 28/);
assert.match(text, /\*passed\* for the day/);
assert.match(text, /no person has recorded it; no meter photo/);
assert.match(text, /CO2: NOT MEASURED/);
assert.match(text, /Blind: ledger writes, relay state, DHT bias, rack1_ph/);
assert.match(d.build({ ...base, temps: [] }).join('\n'), /no readings from rack2_dht, so not passed/);
assert.match(d.build({ ...base, checks: { airflow_velocity_check: { status: 'passed', value: 0.4, checked_by: 'U1', checked_at: '2027-01-21T05:00:00Z', evidence_ref: 'EV-1' } } }).join('\n'), /passed, value 0\.4, by <@U1> 2027-01-21; photo EV-1/);
ok('the words say what is measured, what a person checked and what is blind');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1)[:/].*_test(\?|$)/.test(url)) {
  console.log(`${n} checks passed (database half skipped: no local _test DATABASE_URL).`);
  process.exit(0);
}

(async () => {
  const req = (m) => require(path.join(DIST, 'server/src', m));
  const { migrate } = req('migrations.js');
  const { query } = req('pg.js');
  await migrate();
  const ID = 'VFS1-1700000000000-DGST';
  const FARM = 'digest-test-farm';
  const clean = async () => {
    await query(`DELETE FROM engine_vfarm_gates WHERE object_id = $1`, [ID]);
    await query(`DELETE FROM engine_vfarm_readings WHERE farm_id = $1`, [FARM]);
    await query(`DELETE FROM engine_events WHERE subject_id = $1`, [ID]).catch(() => {});
  };
  await clean();
  await query(`INSERT INTO engine_vfarm_gates (object_id, kind, status, fields, is_fixture) VALUES ($1, 'stage1', 'in_progress', $2, false)`, [ID, JSON.stringify({ loop_ref: 'LOOP-1798115749370-PKU3', monitoring_farm_id: FARM })]);
  await query(`INSERT INTO engine_events (event_type, at, subject_id, lane, actor, detail, dedupe_key) VALUES ('VFARM_STAGE1_STATE_CHANGED', '2027-01-19T03:00:00Z', $1, 'VFARM_HARDWARE', 'test', '{"new_status":"in_progress"}', $2)`, [ID, `digest-test:${ID}`]);
  for (const [device, metric, value] of [['rack2_dht', 'temperature', 25], ['rack2_dht', 'humidity', 70], ['rack1_soil', 'soil_moisture', 70]]) {
    await query(`INSERT INTO engine_vfarm_readings (farm_id, device_id, metric, value, read_at) VALUES ($1, $2, $3, $4, '2027-01-19T06:00:00Z')`, [FARM, device, metric, value]);
  }
  const posts = [];
  let refuse = true;
  const post = async (channel, t) => { if (refuse) return { ok: false, error: 'not_in_channel' }; posts.push([channel, t]); return { ok: true, ts: '1.1' }; };
  const now = new Date('2027-01-20T01:00:00Z');
  assert.equal((await d.sweep(now, post)).ok, false);
  refuse = false;
  assert.equal((await d.sweep(now, post)).posted, 1);
  assert.equal((await d.sweep(now, post)).posted, 0);
  assert.equal(posts.length, 1);
  assert.match(posts[0][1], /day 0 of 28/);
  ok('a refused post is tried again, and a day is posted once');
  await clean();
  console.log(`${n} checks passed.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
