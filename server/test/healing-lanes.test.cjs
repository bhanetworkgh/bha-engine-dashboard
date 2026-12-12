/*
 * The self-healing lanes block on read_self_healing (12 Dec 2026, Destiny; Jason on VR1E). Pure: Genie's /health is a stub.
 * Run with:  npm run test:healing-lanes
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const pg = require(path.join(DIST, 'server/src/pg.js'));
pg.query = async () => ({ rows: [], rowCount: 0 });
const hl = require(path.join(DIST, 'server/src/healingLanes.js'));
let c = 0;
const ok = (m) => { c += 1; console.log('  ok  ' + m); };
const reply = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });

(async () => {
  // enabled flag and allowlist come through exactly as Genie states them
  let r = await hl.read(reply({ ok: true, commit: 'abc', lanes: { tool_retry: { enabled: true, tries: 3, scope: 's' }, incident_scanner: { enabled: true, configured: true, allowlist: ['web_fetch'], scan_interval_ms: 3600000, run_on_startup: true } } }));
  assert.equal(r.B.state, 'enabled'); assert.equal(r.C.state, 'enabled'); assert.deepEqual(r.C.allowlist, ['web_fetch']); assert.equal(r.genie.reachable, true);
  ok('lanes B and C read enabled with the allowlist from Genie');
  // disabled is said as disabled
  r = await hl.read(reply({ ok: true, lanes: { tool_retry: { enabled: true }, incident_scanner: { enabled: false, configured: false, allowlist: [] } } }));
  assert.equal(r.C.state, 'disabled'); ok('a scanner that is off reads disabled, not unknown');
  // on but not configured is flagged
  r = await hl.read(reply({ ok: true, lanes: { tool_retry: { enabled: true }, incident_scanner: { enabled: true, configured: false, allowlist: [] } } }));
  assert.match(r.C.note, /not configured/); ok('switched on but unconfigured is named');
  // an old Genie build, an error and an unreachable Genie are unknown, never enabled
  r = await hl.read(reply({ ok: true, commit: 'old' }));
  assert.equal(r.B.state, 'unknown'); assert.equal(r.C.state, 'unknown'); assert.match(r.genie.error, /no lanes block/); ok('an older Genie build is unknown, never enabled');
  r = await hl.read(reply({}, 502));
  assert.equal(r.C.state, 'unknown'); assert.equal(r.genie.reachable, false); ok('a Genie answering 502 is unknown');
  r = await hl.read(async () => { throw new Error('ECONNREFUSED'); });
  assert.equal(r.C.state, 'unknown'); assert.match(r.genie.error, /ECONNREFUSED/); ok('an unreachable Genie is unknown with the reason');
  // lane A is the dashboard's own, bounded scope
  assert.equal(r.A.state, 'enabled'); assert.deepEqual(r.A.allowlist, ['send_nudge']); assert.match(r.A.scope, /at most 2 replays/); ok('lane A states its scope from the code');
  assert.deepEqual(hl.MAP.jason_gated, ['D', 'E']); ok('D and E stay Jason-gated');
  console.log(`healing lanes: ${c} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
