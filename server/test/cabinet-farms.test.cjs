/**
 * The lean cabinet read for vFarm Assist's rack check (14 Dec 2026, L2KX, SOP 64a268b0). No database: a
 * fake one answers the single query. The answer must carry the same field names and values the whole
 * twin read gives for the same row, and must make exactly one query.
 * Run with:  npm run test:cabinet-farms
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused:unused@127.0.0.1:1/unused';
const twin = require(path.join(DIST, 'server/src', 'monitoringTwin.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString().replace(/\.\d{3}Z$/, 'Z');
const rows = [
  { farm_id: 'farm-real', name: 'Vfarm_01', code: 'v-farm', snapshot_at: iso(120_000), synthetic: false, fields: { cabinet_id: 'VFARM-CAB-001', synthetic: false }, unlisted_at: null },
  { farm_id: 'farm-empty', name: 'Test 001', code: 'test-001', snapshot_at: iso(120_000), synthetic: false, fields: {}, unlisted_at: null },
  { farm_id: 'farm-sim', name: null, code: 'sim-tomato-01', snapshot_at: iso(60_000), synthetic: true, fields: { cabinet_id: 'SIM-CAB-9', synthetic: true }, unlisted_at: null },
  { farm_id: 'farm-gone', name: 'Old', code: 'old', snapshot_at: iso(86_400_000), synthetic: false, fields: { cabinet_id: 'VFARM-CAB-000' }, unlisted_at: iso(3_600_000) },
  { farm_id: 'farm-quiet', name: 'Quiet', code: 'quiet', snapshot_at: iso(3_600_000), synthetic: false, fields: { cabinet_id: '   ' }, unlisted_at: null },
];
const calls = [];
const deviceRows = [
  { farm_id: 'farm-empty', cabinet_id: 'VFARM-CAB-001', device_id: 'rack1_ph' },
  { farm_id: 'farm-empty', cabinet_id: 'VFARM-CAB-002', device_id: 'cab02_ph' },
  { farm_id: 'farm-empty', cabinet_id: 'VFARM-CAB-002', device_id: 'cab02_temp' },
];
const db = { query: async (text, values) => { calls.push({ text, values }); const r = /FROM engine_vfarm_devices/.test(text) ? deviceRows : rows; return { rows: r, rowCount: r.length }; } };

(async () => {
  const r = await twin.cabinetFarms(db);
  assert.equal(calls.length, 2);
  assert.match(calls[0].text, /FROM engine_vfarm_farms/);
  assert.match(calls[1].text, /FROM engine_vfarm_devices WHERE gone_at IS NULL/);
  for (const c of calls) assert.doesNotMatch(c.text, /engine_vfarm_readings|engine_vfarm_history|engine_monitoring_incidents/);
  ok('two small queries, the farms and their devices, and no heavy read');

  assert.equal(r.schema, 'monitoring.cabinet-farms.v1');
  assert.ok(!Number.isNaN(Date.parse(r.as_of)));
  assert.equal(r.farms.length, 5);
  ok('the answer says its schema and when it was read');

  const by = Object.fromEntries(r.farms.map((f) => [f.farm_id, f]));
  assert.equal(by['farm-real'].evidence_class, 'cabinet_telemetry');
  assert.equal(by['farm-real'].listed, true);
  assert.equal(by['farm-real'].envelope.cabinet_id, 'VFARM-CAB-001');
  assert.equal(by['farm-real'].envelope.sources.cabinet_id, 'snapshot (farm)');
  assert.equal(by['farm-real'].feed.last_snapshot_at, rows[0].snapshot_at);
  assert.equal(by['farm-real'].feed.silent, false);
  ok('a real, listed farm carries its cabinet id and where it came from');

  assert.equal(by['farm-empty'].envelope.cabinet_id, null);
  assert.notEqual(by['farm-empty'].envelope.sources.cabinet_id, 'snapshot (farm)');
  ok('a farm whose snapshot sends no cabinet id answers null, never a guess');

  assert.equal(by['farm-sim'].evidence_class, 'simulated');
  assert.equal(by['farm-sim'].synthetic, true);
  ok('a simulated farm is classed simulated, so a reader can refuse it');

  assert.equal(by['farm-gone'].listed, false);
  assert.equal(by['farm-gone'].unlisted_since, rows[3].unlisted_at);
  assert.equal(by['farm-gone'].feed.silent, false);
  ok('a farm vFarm stopped listing says so, and is not called silent');

  assert.equal(by['farm-quiet'].feed.silent, true);
  ok('a listed farm with no snapshot for an hour is silent');

  // The same row through the whole twin's own identity reader gives the same cabinet id and source.
  for (const row of rows) {
    const id = twin.identityOf(row.fields);
    assert.equal(by[row.farm_id].envelope.cabinet_id, id.cabinet_id);
    assert.equal(by[row.farm_id].envelope.sources.cabinet_id, id.sources.cabinet_id);
  }
  ok('cabinet id and source match identityOf, the reader monitoringData uses');

  const two = r.farms.find((f) => f.farm_id === 'farm-empty');
  assert.deepEqual(two.cabinets, [
    { cabinet_id: 'VFARM-CAB-001', device_ids: ['rack1_ph'] },
    { cabinet_id: 'VFARM-CAB-002', device_ids: ['cab02_ph', 'cab02_temp'] },
  ]);
  assert.equal(two.envelope.cabinet_id, null);
  assert.deepEqual(r.farms.find((f) => f.farm_id === 'farm-real').cabinets, []);
  ok('a farm with two cabinets names both, with the devices on each');

  console.log(`\ncabinet-farms: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
