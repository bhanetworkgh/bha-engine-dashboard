/**
 * vFarm Assist's farm status on the call line (3 Dec 2026, D5, 9YQU). Pure, no database: which key opens
 * which mode; a live call is never mapped until the customer database exists (SOP 64a268b0); a test line is
 * mapped only through CST_FARM_STATUS_TEST_CALLERS; what is said follows the evidence rules and never
 * invents a reading, a location or a completed cycle.
 * Run with:  npm run test:cst-farm-status   (after the server build)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const c = require(path.join(DIST, 'server/src', 'cstFarmStatus.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const env = {
  CST_FARM_STATUS_KEY: 'live-key-1234567890',
  CST_FARM_STATUS_PREVIEW_KEY: 'preview-key-0987654321',
  CST_FARM_STATUS_TEST_CALLERS: '+15555550199=Vfarm_01, nonsense, +1 (555) 555-0123=sim-farm, +442071234567=missing-farm',
};
assert.deepEqual(c.modeFor('live-key-1234567890', env), { ok: true, mode: 'live' });
assert.deepEqual(c.modeFor('preview-key-0987654321', env), { ok: true, mode: 'preview' });
assert.equal(c.modeFor('wrong', env).status, 401);
assert.equal(c.modeFor(undefined, env).status, 401);
assert.equal(c.modeFor('x', {}).status, 503);
ok('the live key opens live, the preview key opens preview, anything else is 401, neither set is 503');

const map = c.testCallers(env);
assert.equal(map.size, 3);
assert.equal(map.get('+15555550123'), 'sim-farm');
ok('test callers parse to E.164, a malformed entry is skipped');

const now = new Date().toISOString();
const dev = (id, state) => ({ device_id: id, state });
const farm = (over) => ({
  farm_id: '21dde23e-0000', name: 'Vfarm_01', code: 'VF01', synthetic: false, listed: true,
  feed: { last_snapshot_at: now, age_s: 30, silent: false },
  devices: [dev('dht', 'LIVE'), dev('ph', 'LIVE')],
  open_incidents: [],
  envelope: { cabinet_id: null },
  ...over,
});
const farms = [farm({}), farm({ farm_id: 'sim-1', name: 'sim-farm', code: 'SIM', synthetic: true })];

// Live: nobody is mapped, whatever number calls, and nothing about any farm is said.
for (const caller of ['+15555550199', '+2348000000000', undefined, 'not a number']) {
  const a = c.answer('live', caller, farms, env);
  assert.equal(a.caller_mapped, false);
  assert.equal(a.rack, null);
  assert.ok(!/Vfarm|device|reporting/i.test(a.say));
}
assert.equal(c.answer('live', '+15555550199', farms, env).reason, 'customer_database_not_live');
ok('a live call is never mapped until the customer database exists, and hears no farm detail');

// Preview: an unknown number is refused like live.
const stranger = c.answer('preview', '+2348000000000', farms, env);
assert.equal(stranger.caller_mapped, false);
assert.equal(stranger.reason, 'not_a_team_test_line');
assert.match(stranger.instruction, /^TEST MODE/);
ok('preview maps only the team test lines');

// Preview, test line, live farm.
const live = c.answer('preview', '+15555550199', farms, env);
assert.equal(live.caller_mapped, true);
assert.equal(live.rack.health.state, 'live');
assert.equal(live.rack.rack_id.value, 'Vfarm_01');
assert.equal(live.rack.rack_id.cabinet_id, null);
assert.equal(live.rack.rack_id.cabinet_id_note, 'not sent by vFarm yet');
assert.equal(live.rack.location_timezone.value, null);
assert.equal(live.rack.last_completed_cycle.value, null);
assert.match(live.say, /all 2 of its devices/);
ok('a test line on a live farm gets the rack profile, with the fields not held said to be not held');

// Degraded farm: the evidence fallback, never "normally", and open incidents counted, ids never spoken.
const degraded = [farm({ devices: [dev('dht', 'LIVE'), dev('ph', 'OFFLINE')], open_incidents: [{ canonical_id: 'INC-BAYS.MONITORING-1301' }] })];
const d = c.answer('preview', '+15555550199', degraded, env);
assert.equal(d.rack.health.state, 'degraded');
assert.ok(!/normally/.test(d.say));
assert.match(d.say, /^Your farm is reporting, but 1 of its 2 devices are not/);
assert.match(d.say, /1 open issue/);
assert.ok(!/INC-/.test(d.say));
assert.equal(d.rack.open_incidents.count, 1);
ok('a degraded farm says only what is reporting, counts open issues and names no incident id');

// Silent feed.
const silent = c.answer('preview', '+15555550199', [farm({ feed: { last_snapshot_at: now, age_s: 5000, silent: true } })], env);
assert.equal(silent.rack.health.state, 'degraded');
assert.match(silent.say, /feed has been silent/);
ok('a silent feed is said to be silent, never healthy');

// Simulated farm.
const sim = c.answer('preview', '+15555550123', farms, env);
assert.equal(sim.rack.health.state, 'simulated');
assert.match(sim.say, /test simulation, not a real rack/);
ok('a simulated farm is never described as a rack');

// Mapped farm not held, and a read that failed.
assert.equal(c.answer('preview', '+442071234567', farms, env).reason, 'farm_not_found');
const failed = c.answer('preview', '+15555550199', null, env);
assert.equal(failed.reason, 'monitoring_read_failed');
assert.equal(failed.rack, null);
assert.ok(!/normally/.test(failed.say));
ok('a farm not held, or a read that failed, reports nothing and offers a person');

console.log(`cst-farm-status: ${n} checks passed`);

// The read: an answer is reused, a slow read answers null within the wait and fills the cache for the next ask,
// and a failed read is never cached.
(async () => {
  c._resetFarmsCache();
  let reads = 0;
  let t = 1000;
  const fast = async () => { reads += 1; return { farms: ['a'] }; };
  assert.deepEqual(await c.farmsFor(fast, () => t, 50), ['a']);
  assert.deepEqual(await c.farmsFor(fast, () => t + 1000, 50), ['a']);
  assert.equal(reads, 1);
  t += c.READ.reuse_ms + 1;
  await c.farmsFor(fast, () => t, 50);
  assert.equal(reads, 2);
  c._resetFarmsCache();
  let release;
  const slow = () => new Promise((r) => { release = () => r({ farms: ['b'] }); });
  assert.equal(await c.farmsFor(slow, () => t, 20), null);
  release();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await c.farmsFor(async () => { throw new Error('not read again'); }, () => t, 20), ['b']);
  c._resetFarmsCache();
  assert.equal(await c.farmsFor(async () => { throw new Error('db down'); }, () => t, 20), null);
  assert.deepEqual(await c.farmsFor(async () => ({ farms: ['c'] }), () => t, 20), ['c']);
  assert.equal(c.mappingFor('live', '+15555550199', env).farm_ref, null);
  assert.equal(c.mappingFor('preview', '+15555550199', env).farm_ref, 'Vfarm_01');
  console.log('  ok  the read is reused for a minute, a slow read answers null in time and fills the cache, a failure is not kept');
  console.log('cst-farm-status: read checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
