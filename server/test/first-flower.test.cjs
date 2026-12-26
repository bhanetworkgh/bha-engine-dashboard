/**
 * The first-flower milestone (13 Dec 2026, Destiny; LOOP-1796714600427-E2BV, Jason's 7 Dec lock).
 *   1. stageAt, pure, on tomato-dwarf-determinate v1's own stages: rack day 40 with no milestone holds
 *      vegetative (not fruit_set); the milestone moves it to flowering, then fruit_set, then harvest from
 *      that date; crop_day never restarts; a v2 profile (day0 first_flower_entry) is unchanged.
 *   2. recordFirstFlower against a local database: refuses no cycle, a future time and a time before
 *      transplant; records, leaves transplanted_at alone, clears with null, one event each time.
 * Run with:  npm run test:first-flower   (needs a LOCAL DATABASE_URL)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('test:first-flower writes rows, so it only runs against a local DATABASE_URL (localhost or 127.0.0.1).');
  process.exit(1);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const req = (m) => require(path.join(DIST, 'server/src', m));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const DAY = 86_400_000;

(async () => {
  const { migrate } = req('migrations.js');
  const { query, closePool } = req('pg.js');
  const twin = req('monitoringTwin.js');
  await migrate();

  const mk = (stage, from_day, to_day) => ({ stage, from_day, to_day, targets: {} });
  const v1 = [mk('vegetative', 0, 27), mk('flowering', 28, 37), mk('fruit_set', 38, 69), mk('harvest', 70, 112)];
  const t0 = Date.parse('2026-10-29T00:00:00Z');
  const at = (d) => t0 + d * DAY;
  const iso = (ms) => new Date(ms).toISOString();

  // 1. pure
  let r = twin.stageAt(v1, iso(t0), 1, at(40), null, null);
  assert.equal(r.stage.stage, 'vegetative', 'rack day 40 with no first flower holds vegetative');
  assert.equal(r.crop_day, 40);
  assert.equal(r.first_flower, 'not_recorded');
  ok('rack day 40, no first flower: vegetative (was fruit_set)');
  assert.match(r.held, /Held at vegetative until a first flower is recorded/);
  assert.equal(r.counted_from, 'day0');
  ok('past the vegetative range the answer says it is held (3IOL)');
  r = twin.stageAt(v1, iso(t0), 1, at(10), null, null);
  assert.equal(r.stage.stage, 'vegetative');
  ok('rack day 10 is still vegetative');
  assert.equal(r.held, null);
  ok('inside its own range nothing is held');
  const ff = iso(at(44));
  r = twin.stageAt(v1, iso(t0), 1, at(45), ff, null);
  assert.equal(r.stage.stage, 'flowering');
  assert.equal(r.crop_day, 45, 'day 0 is not restarted');
  assert.equal(r.first_flower, 'recorded');
  ok('one day after first flower: flowering, crop_day still counts from transplant');
  assert.equal(r.held, null);
  assert.equal(r.counted_from, 'first_flower');
  ok('after first flower: not held, counted from the flower');
  assert.equal(twin.stageAt(v1, iso(t0), 1, at(44 + 10), ff, null).stage.stage, 'fruit_set');
  ok('10 days after first flower: fruit_set');
  assert.equal(twin.stageAt(v1, iso(t0), 1, at(44 + 42), ff, null).stage.stage, 'harvest');
  ok('42 days after first flower: harvest');
  r = twin.stageAt(v1, iso(t0), 1, at(30), iso(at(40)), null);
  assert.equal(r.stage.stage, 'vegetative', 'a first flower dated after now is not yet in effect');
  ok('a first flower dated in the future is ignored until its day');
  const v2 = [mk('flowering', 0, 9), mk('fruit_set', 10, 44), mk('harvest', 45, 85)];
  r = twin.stageAt(v2, iso(t0), 1, at(12), null, 'first_flower_entry');
  assert.equal(r.stage.stage, 'fruit_set');
  assert.equal(r.first_flower, null);
  ok('a first_flower_entry profile is unchanged');

  // 2. database
  const farm = 'FF-TEST-' + Date.now();
  await assert.rejects(() => twin.recordFirstFlower({ farm_id: farm, first_flower_at: iso(at(1)), by: 'U0TEST' }), /No crop cycle/);
  ok('no cycle: refused');
  await query(`INSERT INTO engine_monitoring_profiles (profile_id, version, crop, reason, content) VALUES ('ff-test', 1, 'tomato', 'test', $1::jsonb) ON CONFLICT DO NOTHING`, [JSON.stringify({ crop: 'tomato', stages: v1 })]);
  await query(`INSERT INTO engine_monitoring_cycles (farm_id, profile_id, profile_version, transplanted_at, synthetic) VALUES ($1,'ff-test',1,$2,true)`, [farm, iso(Date.now() - 40 * DAY)]);
  await assert.rejects(() => twin.recordFirstFlower({ farm_id: farm, first_flower_at: iso(Date.now() + 5 * DAY), by: 'U0TEST' }), /future/);
  ok('a future first flower is refused');
  await assert.rejects(() => twin.recordFirstFlower({ farm_id: farm, first_flower_at: iso(Date.now() - 60 * DAY), by: 'U0TEST' }), /before transplant/);
  ok('a first flower before transplant is refused');
  const when = iso(Date.now() - 2 * DAY);
  const rec = await twin.recordFirstFlower({ farm_id: farm, first_flower_at: when, by: 'U0AF011R821', note: 'growth log' });
  assert.equal(rec.first_flower_at, when);
  let row = (await query(`SELECT to_char(first_flower_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ff, first_flower_by, transplanted_at FROM engine_monitoring_cycles WHERE farm_id=$1`, [farm])).rows[0];
  assert.equal(row.ff, when);
  assert.equal(row.first_flower_by, 'U0AF011R821');
  ok('recorded, with who recorded it');
  const t = (await query(`SELECT transplanted_at FROM engine_monitoring_cycles WHERE farm_id=$1`, [farm])).rows[0].transplanted_at;
  assert.equal(Date.parse(t) > Date.now() - 41 * DAY && Date.parse(t) < Date.now() - 39 * DAY, true);
  ok('transplanted_at untouched');
  await twin.recordFirstFlower({ farm_id: farm, first_flower_at: null, by: 'U0TEST' });
  row = (await query(`SELECT first_flower_at FROM engine_monitoring_cycles WHERE farm_id=$1`, [farm])).rows[0];
  assert.equal(row.first_flower_at, null);
  ok('cleared with null');
  const ev = (await query(`SELECT count(*)::int c FROM engine_events WHERE event_type='monitoring_first_flower_recorded' AND subject_id=$1`, [farm])).rows[0].c;
  assert.equal(ev, 2);
  ok('one event per change');
  await query(`DELETE FROM engine_monitoring_cycles WHERE farm_id=$1`, [farm]);
  await query(`DELETE FROM engine_monitoring_profiles WHERE profile_id='ff-test'`);
  await closePool();
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
