/**
 * The vFarm incidents lane (30 Nov 2026), against a stand-in for BHARAG that
 * answers like production: incidents are matched on source EXACTLY, and no
 * vFarm incident has source `vfarm` — they come from vfarm-controller, cst,
 * vfarm.alerts … and share engine VFARM.
 *
 * What this pins, each a way the lane reads nothing or writes where it must not:
 *   - the vFarm lane asks by engine=VFARM (open and retrying), never by source;
 *   - the other four lanes still ask by their own source;
 *   - an unkeyed vFarm lane is not read, and says why;
 *   - a resync stores vFarm incidents in engine_incidents under lane vfarm, open;
 *   - the change record lists them as opened under that lane;
 *   - the lane is read only: closing a vFarm row from the page is skipped with a
 *     reason, and open / retrying / close for vfarm never reach the ledger;
 *   - a Bays close still reaches the ledger with the Bays key.
 *
 * Run with:  npm run test:vfarm-lane   (needs a local DATABASE_URL; migrations are applied here)
 */
const assert = require('node:assert/strict');
const http = require('node:http');

const T = Date.now();
const VF = [`INC-VFARM.TEST-${T}-1`, `INC-VFARM.TEST-${T}-2`];
const now = new Date().toISOString();
const ledger = [
  { entity_id: VF[0], source: 'vfarm-controller', engine: 'VFARM', resolution_status: 'open', severity: 'warning', summary: 'cleaner arm stalled', occurred_at: now },
  { entity_id: VF[1], source: 'cst', engine: 'VFARM', resolution_status: 'open', severity: 'high', summary: 'device offline', occurred_at: now },
];
const calls = [];

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), key: req.headers['x-api-key'], body });
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/api/v1/incidents') {
      const q = url.searchParams;
      // Production's rule: exact source match, optional engine match.
      const rows = ledger.filter((i) =>
        (!q.get('status') || i.resolution_status === q.get('status')) &&
        (!q.has('source') || i.source === q.get('source')) &&
        (!q.has('engine') || i.engine === q.get('engine')));
      return res.end(JSON.stringify({ incidents: rows, total: rows.length }));
    }
    if (req.method === 'POST') return res.end(JSON.stringify({ entity_id: decodeURIComponent(url.pathname.split('/')[4] || ''), resolution_status: 'manually_resolved' }));
    res.statusCode = 404;
    res.end('{}');
  });
});

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok  ${name}`); };

(async () => {
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
    console.error('vfarm lane: DATABASE_URL must point at a local database');
    process.exit(1);
  }
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { BHARAG_API_URL: `${base}/api/v1`, BHARAG_VFARM_INCIDENTS: 'vfarm-key', BHARAG_BAYS_INCIDENTS: 'bays-key' });
  for (const v of ['BHARAG_NS_INCIDENTS', 'BHARAG_RT_INCIDENTS', 'BHARAG_GENIE_INCIDENTS']) delete process.env[v];

  const { migrate } = require('../../server-dist/server/src/migrations.js');
  const bharag = require('../../server-dist/server/src/bharag.js');
  const health = require('../../server-dist/server/src/health.js');
  const cr = require('../../server-dist/server/src/changeRecord.js');
  const { query, closePool } = require('../../server-dist/server/src/pg.js');
  await migrate();
  const cleanup = () => query(`DELETE FROM engine_incidents WHERE natural_id = ANY($1)`, [VF]);
  await cleanup();

  try {
    // ---------------------------------------------------------------- reads
    calls.length = 0;
    const live = await bharag.liveIncidents('vfarm', true);
    const reads = calls.filter((c) => c.method === 'GET');
    assert.deepEqual(reads.map((c) => c.query), [{ status: 'open', engine: 'VFARM' }, { status: 'retrying', engine: 'VFARM' }]);
    assert.ok(reads.every((c) => c.key === 'vfarm-key'));
    assert.deepEqual(live.map((i) => i.entity_id).sort(), [...VF].sort());
    ok('the vFarm lane asks by engine=VFARM, open and retrying, with its own key, and finds incidents from any source');

    calls.length = 0;
    await bharag.liveIncidents('bays', true);
    assert.deepEqual(calls.map((c) => c.query), [{ status: 'open', source: 'bays' }, { status: 'retrying', source: 'bays' }]);
    for (const lane of ['bays', 'north_star', 'research_twin', 'genie']) assert.deepEqual(bharag.laneFilter(lane), { source: lane });
    ok('the other four lanes still ask by their own source');

    delete process.env.BHARAG_VFARM_INCIDENTS;
    calls.length = 0;
    await assert.rejects(bharag.openIncidents('vfarm'), /BHARAG_VFARM_INCIDENTS is not set/);
    assert.equal(calls.length, 0);
    process.env.BHARAG_VFARM_INCIDENTS = 'vfarm-key';
    ok('an unkeyed vFarm lane is not read and says which variable is missing');

    // --------------------------------------------- resync into the mirror
    await health.resync('vfarm-lane-test', { ledgerOnly: true });
    const held = await query(`SELECT natural_id, lane_id, open_now FROM engine_incidents WHERE natural_id = ANY($1) ORDER BY natural_id`, [VF]);
    assert.deepEqual(held.rows.map((r) => [r.natural_id, r.lane_id, r.open_now]), VF.map((id) => [id, 'vfarm', true]).sort());
    const lane = (await health.data()).lanes.find((l) => l.lane === 'vfarm');
    assert.equal(lane.read, true);
    assert.ok(lane.open >= 2);
    ok('a resync stores them in engine_incidents under lane vfarm, open, and the lane reads as read');

    const record = await cr.read({ lane: 'vfarm', kind: 'incidents', limit: 500 });
    const opened = record.changes.filter((r) => VF.includes(r.record_id) && r.to_state === 'open');
    assert.equal(opened.length, 2);
    assert.ok(opened.every((r) => r.lane_id === 'vfarm'));
    ok('the change record lists both as opened under lane vfarm');

    // ------------------------------------------------------- read only
    calls.length = 0;
    const closed = await health.closeIncidents([VF[0]], 'tester@example.com');
    assert.equal(closed.results[0].outcome, 'skipped');
    assert.match(closed.results[0].reason, /read only/);
    assert.equal(calls.length, 0);
    const still = await query(`SELECT open_now FROM engine_incidents WHERE natural_id = $1`, [VF[0]]);
    assert.equal(still.rows[0].open_now, true);
    ok('closing a vFarm row from the page is skipped with a reason, sends nothing and changes nothing');

    calls.length = 0;
    await assert.rejects(bharag.closeIncident('vfarm', VF[0], 'x', now), (e) => e.status === 403 && /read only/.test(e.message));
    await assert.rejects(bharag.markRetrying('vfarm', VF[0]), (e) => e.status === 403);
    await assert.rejects(bharag.openIncident('vfarm', { type: 'INC', subsystem: 'X', source: 'x', severity: 'info', summary: 's', payload: {} }), (e) => e.status === 403);
    assert.equal(calls.length, 0);
    ok('open, retrying and close for vfarm are refused before any call to the ledger');

    calls.length = 0;
    await bharag.closeIncident('bays', 'INC-BAYS.TEST-1', 'tester', now);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].key, 'bays-key');
    ok('a Bays close still reaches the ledger with the Bays key');

    console.log(`vfarm lane: ${pass} checks passed`);
  } finally {
    await cleanup();
    await closePool();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
