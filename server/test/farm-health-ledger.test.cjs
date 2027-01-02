// F1V5: when a farm health reading becomes a ledger entry, and the write itself against a
// throwaway database whose name ends in _test. Without one, only the pure half runs.
const assert = require('node:assert');
const path = require('node:path');
const DIST = path.resolve(__dirname, '..', '..', 'server-dist');
const url = process.env.DATABASE_URL || '';
const db = /_test(\?|$)/.test(url);
if (!db) process.env.DATABASE_URL = 'postgresql://unused/unused_test';
const ledger = require(path.join(DIST, 'server/src/farmHealthLedger.js'));
const { changeOf, COUNTS_GAP_MS } = ledger;

const at = Date.parse('2027-01-02T09:00:00Z');
const now = { status: 'critical', device_count: 30, online_count: 15, offline_count: 15, unhealthy_count: 7 };
const prev = { ...now, at: new Date(at - 60_000).toISOString() };

assert.strictEqual(changeOf(null, now, at), 'first');
assert.strictEqual(changeOf({ ...prev, status: 'warning' }, now, at), 'status');
assert.strictEqual(changeOf(prev, now, at), null);
assert.strictEqual(changeOf({ ...prev, offline_count: 14 }, now, at), null, 'a count flapping inside the hour is not a new entry');
assert.strictEqual(changeOf({ ...prev, offline_count: 14, at: new Date(at - COUNTS_GAP_MS).toISOString() }, now, at), 'counts');
assert.strictEqual(changeOf({ ...prev, at: new Date(at - 10 * COUNTS_GAP_MS).toISOString() }, now, at), null, 'nothing changed writes nothing');
console.log('farm-health: pure checks passed');

async function database() {
  const { migrate } = require(path.join(DIST, 'server/src/migrations.js'));
  const { query, getPool } = require(path.join(DIST, 'server/src/pg.js'));
  await migrate();
  await query(`DELETE FROM engine_vfarm_farms WHERE farm_id LIKE 'fh-%'`);
  await query(`DELETE FROM engine_events WHERE subject_id LIKE 'fh-%'`).catch(() => undefined);
  const farm = (id, status, offline, synthetic, snapshot) =>
    query(
      `INSERT INTO engine_vfarm_farms (farm_id, code, name, status, device_count, online_count, offline_count, unhealthy_count, fields, snapshot_at, updated_at)
       VALUES ($1,$1,$1,$2,10,$3,$4,0,$5::jsonb,$6,now())
       ON CONFLICT (farm_id) DO UPDATE SET status = EXCLUDED.status, offline_count = EXCLUDED.offline_count, snapshot_at = EXCLUDED.snapshot_at`,
      [id, status, 10 - offline, offline, JSON.stringify(synthetic ? { synthetic: true } : {}), snapshot],
    );
  await farm('fh-real', 'healthy', 0, false, '2027-01-02T09:00:00Z');
  await farm('fh-sim', 'critical', 5, true, '2027-01-02T09:00:00Z');
  await ledger.write();
  let seen = await ledger.latest();
  assert.strictEqual(seen.get('fh-real').status, 'healthy');
  assert.ok(!seen.has('fh-sim'), 'a simulated farm is never written');
  await farm('fh-real', 'healthy', 0, false, '2027-01-02T09:05:00Z');
  await ledger.write();
  const count = async () => Number((await query(`SELECT count(*) AS n FROM engine_events WHERE subject_id = 'fh-real'`)).rows[0].n);
  assert.strictEqual(await count(), 1, 'the same reading is not written twice');
  await farm('fh-real', 'critical', 3, false, '2027-01-02T09:10:00Z');
  await ledger.write();
  seen = await ledger.latest();
  assert.strictEqual(seen.get('fh-real').status, 'critical');
  assert.strictEqual(seen.get('fh-real').previous_status, 'healthy');
  assert.strictEqual(await count(), 2);
  await getPool().end();
  console.log('farm-health: all checks passed, database included');
}

if (db) database().catch((e) => { console.error(e); process.exit(1); });
