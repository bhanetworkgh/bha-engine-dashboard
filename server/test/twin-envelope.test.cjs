/**
 * The twin envelope (LOOP-1789426955094-3FP4, 2026-10-11), pinned in process
 * against a real database. The Monitoring Twin's read must carry, explicitly:
 * farm_id, cabinet_id, config_hash, burn-in state (not_started / burn_in /
 * passed), worker health (healthy / unhealthy) and the retry envelope
 * (self_healed / retrying / open / manually_resolved, the locked Customer Loop words:
 * there is no needs_human state, 29 Nov 2026).
 *
 *   - a farm that sends none of the three identity fields reads null, and says "not sent";
 *   - a farm that sends them reads them; a device falls back to its farm, and its own value wins;
 *   - alert_pipeline.status "ok" is healthy, anything else unhealthy, none sent is null;
 *   - an incident that cleared is self_healed; an open one is retrying; open over an hour,
 *     or one the healer exhausted, open;
 *   - a burn_in_state outside the three is refused with 422 and nothing is written.
 *
 * Run with:  npm run test:twin-envelope   (needs a LOCAL DATABASE_URL)
 */
const assert = require('node:assert/strict');
const path = require('node:path');

if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('test:twin-envelope writes rows, so it only runs against a local DATABASE_URL (localhost or 127.0.0.1).');
  process.exit(1);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const req = (m) => require(path.join(DIST, 'server/src', m));

(async () => {
  const { migrate } = req('migrations.js');
  const { query } = req('pg.js');
  const twin = req('monitoringTwin.js');
  const feeds = req('systemFeeds.js');
  await migrate();
  let passed = 0;
  const ok = (name) => {
    passed++;
    console.log(`  ok  ${name}`);
  };

  // Pure rules first.
  assert.equal(twin.burnInState('Burn-In'), 'burn_in');
  assert.equal(twin.burnInState('done'), null);
  assert.equal(twin.workerHealth({ status: 'ok' }).state, 'healthy');
  assert.equal(twin.workerHealth({ status: 'lagging' }).state, 'unhealthy');
  assert.equal(twin.workerHealth(null).state, null);
  const t = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  assert.equal(twin.retryEnvelope({ opened_at: iso(t - 60e3), closed_at: iso(t), close_reason: 'cleared on the next snapshot' }).state, 'self_healed');
  assert.equal(twin.retryEnvelope({ opened_at: iso(t - 60e3), closed_at: null, close_reason: null }, {}, t).state, 'retrying');
  assert.equal(twin.retryEnvelope({ opened_at: iso(t - 2 * 3600e3), closed_at: null, close_reason: null }, {}, t).state, 'open');
  assert.equal(twin.retryEnvelope({ opened_at: iso(t - 60e3), closed_at: null, close_reason: null }, { retry_status: 'Exhausted' }, t).state, 'open');
  assert.equal(twin.retryEnvelope({ opened_at: iso(t - 60e3), closed_at: null, close_reason: null }, { recovery_status: 'failed_again' }, t).state, 'open');
  assert.equal(twin.retryEnvelope({ opened_at: iso(t - 60e3), closed_at: iso(t), close_reason: 'closed by a person (close_incidents)' }).state, 'manually_resolved');
  ok('the three small rules: burn-in words, worker health, the retry envelope');

  const BARE = `TEST-ENV-BARE-${t}`;
  const FULL = `TEST-ENV-FULL-${t}`;
  // Simulated farms, so the test never orders against a real snapshot. Far in the future so it is the newest simulated one.
  const takenAt = iso(t + 365 * 86400e3);
  const snapshot = (extra = {}) => ({
    schema: 'vfarm.snapshot.v1',
    taken_at: takenAt,
    farms: [
      { id: BARE, name: 'Envelope test, bare', synthetic: true },
      { id: FULL, name: 'Envelope test, full', synthetic: true, cabinet_id: 'CAB-P1-001', config_hash: 'sha256:abc123', cad_revision: 'cad-v2', burn_in_state: 'burn_in', ...extra },
    ],
    devices: [
      { id: `${BARE}-d1`, farm_id: BARE, last_reading_at: takenAt },
      { id: `${FULL}-d1`, farm_id: FULL, last_reading_at: takenAt },
      { id: `${FULL}-d2`, farm_id: FULL, last_reading_at: takenAt, cabinet_id: 'CAB-P1-002', burn_in_state: 'passed' },
      { id: `${FULL}-d3`, farm_id: FULL, last_reading_at: takenAt, cabinet_id: 'CAB-P1-003', config_hash: 'sha256:other' },
    ],
    open_alerts: [],
    alert_pipeline: { status: 'ok', lag: 0, last_processed_age_s: 5 },
  });

  await assert.rejects(() => feeds.storeVfarmSnapshot(snapshot({ burn_in_state: 'almost' })), (e) => e.status === 422 && /burn_in_state "almost"/.test(e.message));
  assert.equal((await query(`SELECT 1 FROM engine_vfarm_farms WHERE farm_id = ANY($1)`, [[BARE, FULL]])).rowCount, 0);
  ok('a fourth burn-in state is refused with 422 and nothing is written');

  try {
    await feeds.storeVfarmSnapshot(snapshot());
    await query(
      `INSERT INTO engine_monitoring_incidents (incident_id, farm_id, device_id, kind, severity, detail, synthetic, opened_at, last_seen_at, closed_at, close_reason)
       VALUES ($1,$2,$3,'offline','warning','test, cleared',true, now() - interval '3 hours', now(), now() - interval '2 hours', 'cleared on the next snapshot'),
              ($4,$2,$3,'offline','warning','test, just opened',true, now() - interval '2 minutes', now(), NULL, NULL),
              ($5,$2,$3,'out_of_range','warning','test, open two hours',true, now() - interval '2 hours', now(), NULL, NULL)`,
      [`INC-TEST-ENV-${t}-1`, FULL, `${FULL}-d1`, `INC-TEST-ENV-${t}-2`, `INC-TEST-ENV-${t}-3`],
    );
    const out = await twin.monitoringData();
    const bare = out.farms.find((f) => f.farm_id === BARE);
    const full = out.farms.find((f) => f.farm_id === FULL);

    assert.deepEqual(out.envelope.fields, ['farm_id', 'cabinet_id', 'config_hash', 'cad_revision', 'burn_in_state', 'worker_health', 'retry_envelope']);
    for (const k of out.envelope.fields) assert.ok(k in bare.envelope, `bare farm carries ${k}`);
    assert.equal(bare.envelope.cabinet_id, null);
    assert.equal(bare.envelope.config_hash, null);
    assert.equal(bare.envelope.cad_revision, null);
    assert.equal(bare.envelope.burn_in_state, null);
    assert.match(bare.envelope.sources.cabinet_id, /not sent/);
    ok('a farm that sends no identity carries all seven fields, four of them null and saying "not sent"');

    assert.equal(full.envelope.cabinet_id, 'CAB-P1-001');
    assert.equal(full.envelope.config_hash, 'sha256:abc123');
    assert.equal(full.envelope.cad_revision, 'cad-v2');
    assert.equal(full.envelope.burn_in_state, 'burn_in');
    assert.equal(full.envelope.worker_health.state, 'healthy');
    ok('a farm that sends them reads them, and the alert worker reads healthy');

    const d1 = full.devices.find((d) => d.device_id === `${FULL}-d1`);
    const d2 = full.devices.find((d) => d.device_id === `${FULL}-d2`);
    assert.equal(d1.cabinet_id, 'CAB-P1-001');
    assert.equal(d1.identity_sources.cabinet_id, 'snapshot (farm)');
    assert.equal(d2.cabinet_id, 'CAB-P1-002');
    assert.equal(d2.burn_in_state, 'passed');
    assert.equal(d2.config_hash, 'sha256:abc123');
    assert.equal(d2.identity_sources.cabinet_id, 'snapshot (device)');
    assert.equal(d1.cad_revision, 'cad-v2');
    ok('a device falls back to its farm, and its own value wins');

    const d3 = full.devices.find((d) => d.device_id === `${FULL}-d3`);
    assert.equal(d3.config_hash, 'sha256:other');
    assert.equal(d3.cad_revision, null);
    assert.match(d3.identity_sources.cad_revision, /not sent/);
    ok("a device on another config never takes its farm's CAD version");

    const state = (id) => [...full.open_incidents, ...full.recent_incidents].find((i) => i.incident_id === id).retry_envelope.state;
    assert.equal(state(`INC-TEST-ENV-${t}-1`), 'self_healed');
    assert.equal(state(`INC-TEST-ENV-${t}-2`), 'retrying');
    assert.equal(state(`INC-TEST-ENV-${t}-3`), 'open');
    assert.deepEqual(
      { s: full.envelope.retry_envelope.self_healed, r: full.envelope.retry_envelope.retrying, n: full.envelope.retry_envelope.open },
      { s: 1, r: 1, n: 1 },
    );
    assert.equal(full.envelope.retry_envelope.needs_human, undefined);
    assert.equal(full.envelope.retry_envelope.closed_by_person, undefined);
    ok('each incident carries its retry state in the locked words, never needs_human, and the farm counts them');

    // The cycle boundary and the evidence rules (IMFX).
    const PROFILE = `test-env-profile-${t}`;
    const stage = (name, from, to) => ({ stage: name, from_day: from, to_day: to, targets: { temperature: { min: 18, max: 27, unit: 'C', source: 'test' } } });
    const profile = (extra) => ({ profile_id: PROFILE, version: 1, crop: 'tomato', reason: 'test', stages: [stage('flowering', 0, 9), stage('fruit_set', 10, 44)], ...extra });
    await assert.rejects(() => twin.storeProfile(profile({ day0: 'sowing' })), (e) => e.status === 422 && /day0 "sowing"/.test(e.message));
    await assert.rejects(
      () => twin.storeProfile(profile({ reference_only_stages: [{ stage: 'flowering', where: 'supplier' }] })),
      (e) => e.status === 422 && /never both/.test(e.message),
    );
    await twin.storeProfile(profile({ day0: 'first_flower_entry', reference_only_stages: [{ stage: 'nursery', where: 'supplier' }, { stage: 'vegetative', where: 'supplier' }] }));
    await twin.storeCycle({ farm_id: FULL, profile_id: PROFILE, transplanted_at: iso(t - 3 * 86400e3), synthetic: true });
    const again = await twin.monitoringData();
    const cyc = again.farms.find((f) => f.farm_id === FULL).cycle;
    assert.equal(cyc.day0, 'first_flower_entry');
    assert.match(cyc.day0_means, /at the supplier, not in the cabinet/);
    assert.deepEqual(cyc.reference_only_stages.map((r) => r.stage), ['nursery', 'vegetative']);
    assert.equal(cyc.stage.stage, 'flowering');
    ok('a cycle says where day 0 is and which stages the cabinet never runs; a stage cannot be both');

    assert.equal(again.farms.find((f) => f.farm_id === FULL).evidence_class, 'simulated');
    assert.equal(again.profiles.find((p) => p.profile_id === PROFILE).evidence_class, 'agronomy_reference');
    const ids = again.evidence.rules.map((r) => r.id);
    for (const id of ['COIMBATORE_REFERENCE_ONLY', 'CABINET_CYCLE_STARTS_AT_FIRST_FLOWER', 'SIMULATED_IS_NOT_THE_RACK', 'UPTIME_FROM_INCIDENTS_ONLY']) assert.ok(ids.includes(id), id);
    const doctrine = await feeds.doctrineClaims();
    assert.deepEqual(doctrine.evidence.rules.map((r) => r.id), ids);
    assert.match(doctrine.evidence.rules[0].rule, /never cabinet proof/);
    ok('the evidence rules are on both reads, the same list, and Coimbatore is reference only');
    await query(`DELETE FROM engine_monitoring_cycles WHERE farm_id = $1`, [FULL]);
    await query(`DELETE FROM engine_monitoring_profiles WHERE profile_id = $1`, [PROFILE]);
  } finally {
    await query(`DELETE FROM engine_monitoring_incidents WHERE incident_id LIKE $1`, [`INC-TEST-ENV-${t}-%`]);
    await query(`DELETE FROM engine_monitoring_device_state WHERE device_id LIKE $1 OR device_id LIKE $2`, [`${BARE}-%`, `${FULL}-%`]);
    await query(`DELETE FROM engine_vfarm_devices WHERE farm_id = ANY($1)`, [[BARE, FULL]]);
    await query(`DELETE FROM engine_vfarm_farms WHERE farm_id = ANY($1)`, [[BARE, FULL]]);
    await query(`DELETE FROM engine_monitoring_watch WHERE farm_id = ANY($1)`, [[BARE, FULL]]);
    await query(`DELETE FROM engine_vfarm_snapshots WHERE taken_at = $1 AND synthetic`, [takenAt]);
  }
  console.log(`\n${passed} checks passed.`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
