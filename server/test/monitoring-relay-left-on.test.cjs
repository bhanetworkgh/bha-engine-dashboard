/**
 * A relay left on reaches a person (27 Dec 2026). The fault it must catch is the real one:
 * five channels of the v-farm rack ON from 26 Dec 01:30 UTC to 27 Dec 08:25:36 UTC with no
 * schedule and no command.
 *
 *   1. relayLeftOn, pure: the real episode, a repeated ON, an OFF, vFarm saying off, and a
 *      normal 30 minute supply run.
 *   2. Against a local database with Genie stood in: the judging pass opens one critical
 *      incident for the stuck channel and none for the light or a normal run; the notify pass
 *      tells a person once; when the board reports OFF the incident closes and is said so.
 *
 * Part 2 needs a LOCAL DATABASE_URL whose name ends in _test; without one it is skipped.
 *
 * Run with:  npm run test:monitoring-relay
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const DB = process.env.DATABASE_URL || '';
const hasDb = /@(localhost|127\.0\.0\.1)[:/].*_test$/.test(DB);
if (!hasDb) require('node:module')._resolveFilename = ((real) => function (request, ...rest) {
  return request === 'pg' ? require.resolve('./_pg-stub.cjs') : real.call(this, request, ...rest);
})(require('node:module')._resolveFilename);
const req = (m) => require(path.join(DIST, 'server/src', m));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  const twin = req('monitoringTwin.js');
  const ev = (at, state) => ({ at, state });
  const real = [ev('2026-12-26T01:30:00Z', 'on'), ev('2026-12-26T19:17:00Z', 'on')];
  const hit = twin.relayLeftOn(real, 'on', Date.parse('2026-12-26T02:06:00Z'));
  assert.deepEqual(hit, { on_since: '2026-12-26T01:30:00.000Z', on_s: 2160 });
  assert.equal(twin.relayLeftOn(real, 'on', Date.parse('2026-12-26T02:05:00Z')), null, '35 min exactly is not over');
  assert.equal(twin.relayLeftOn(real, 'on', Date.parse('2026-12-27T08:00:00Z')).on_since, '2026-12-26T01:30:00.000Z', 'a repeated ON after a board restart never restarts the clock');
  ok('the real episode is caught from 36 minutes in, dated by its first ON');
  assert.equal(twin.relayLeftOn([...real, ev('2026-12-27T08:25:36Z', 'off')], null, Date.parse('2026-12-27T10:00:00Z')), null);
  assert.equal(twin.relayLeftOn(real, 'off', Date.parse('2026-12-27T08:00:00Z')), null);
  assert.equal(twin.relayLeftOn([ev('2026-12-26T01:30:00Z', 'on'), ev('2026-12-26T02:00:00Z', 'off')], null, Date.parse('2026-12-27T00:00:00Z')), null);
  assert.equal(twin.relayLeftOn([], 'on', Date.now()), null, 'on with no event held has no start, so nothing is claimed');
  ok('an OFF, vFarm saying off, a 30 minute supply run and no events raise nothing');
  assert.ok(!twin.RELAY_LEFT_ON.devices.includes('relay_m2_3'), 'the light runs 12 h by design');
  assert.match(twin.ledgerBody({ incident_id: 'I', farm_id: 'f', device_id: 'relay_m1_2', kind: 'relay_left_on', metric: null, severity: 'critical', detail: 'd', synthetic: false }).summary, /relay left on/);

  if (!hasDb) { console.log('  skip  the database half: no local _test DATABASE_URL'); console.log(`\n${n} checks passed`); return; }

  const posted = [];
  const genie = http.createServer((q, res) => {
    let b = '';
    q.on('data', (c) => (b += c));
    q.on('end', () => {
      const body = JSON.parse(b || '{}');
      res.setHeader('content-type', 'application/json');
      if (q.url.endsWith('/post-card')) { posted.push(body); return res.end(JSON.stringify({ ok: true, ts: `100.${posted.length}`, channel: body.channel })); }
      res.end(JSON.stringify({ ok: true, messages: [] }));
    });
  });
  await new Promise((r) => genie.listen(0, r));
  process.env.GENIE_URL = `http://127.0.0.1:${genie.address().port}`;
  process.env.DASHBOARD_INBOUND_KEY = 'test-key';
  const { migrate } = req('migrations.js');
  const { query, closePool } = req('pg.js');
  const notify = req('monitoringNotify.js');
  await migrate();
  const F = twin.RELAY_LEFT_ON.farm_id;
  for (const t of ['engine_monitoring_incidents', 'engine_monitoring_device_state', 'engine_vfarm_devices', 'engine_vfarm_farms', 'engine_vfarm_history']) await query(`DELETE FROM ${t} WHERE farm_id = $1`, [F]);
  await query(`INSERT INTO engine_vfarm_farms (farm_id, name, snapshot_at, fields) VALUES ($1, 'v-farm', now(), '{"synthetic": false}')`, [F]);
  const device = (id, state) => query(
    `INSERT INTO engine_vfarm_devices (device_id, farm_id, device_type, status, last_seen_at, fields, snapshot_at) VALUES ($1,$2,'relay_controller','online', now(), $3, now())`,
    [id, F, JSON.stringify({ relay: { state } })]);
  const event = (id, state, minAgo) => query(
    `INSERT INTO engine_vfarm_history (section, source_id, farm_id, device_id, at, row) VALUES ('relay_events', $1, $2, $3, now() - make_interval(mins => $4), $5)`,
    [`${id}-${state}-${minAgo}`, F, id, minAgo, JSON.stringify({ device_id: id, state })]);
  await device('relay_m1_2', 'on'); await event('relay_m1_2', 'on', 90);
  await device('relay_m2_3', 'on'); await event('relay_m2_3', 'on', 600);
  await device('relay_m3_1', 'on'); await event('relay_m3_1', 'on', 4);

  await twin.evaluate('manual');
  await twin.evaluate('manual');
  const open = async () => (await query(`SELECT incident_id, device_id, severity, closed_at FROM engine_monitoring_incidents WHERE farm_id = $1 AND kind = 'relay_left_on'`, [F])).rows;
  let rows = await open();
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].device_id, 'relay_m1_2');
  assert.equal(rows[0].severity, 'critical');
  assert.match(rows[0].incident_id, /^INC-VFARM\.RELAY-/);
  ok('the judging pass opens one critical incident for the stuck channel, none for the light or a normal run');

  await query(`UPDATE engine_monitoring_incidents SET opened_at = now() - interval '16 minutes' WHERE farm_id = $1`, [F]);
  await notify.pass();
  await notify.pass();
  const alerts = posted.filter((p) => JSON.stringify(p).includes('relay_m1_2'));
  assert.equal(alerts.length, 1, JSON.stringify(posted));
  assert.equal(alerts[0].channel, notify.CHANNEL());
  assert.ok(JSON.stringify(alerts[0]).toLowerCase().includes('relay left on'));
  assert.ok(JSON.stringify(alerts[0]).includes('"user_id"'), 'a person is tagged');
  ok('after 15 minutes open a person is told once, tagged, in the monitoring channel');

  await query(`UPDATE engine_vfarm_devices SET fields = '{"relay": {"state": "off"}}' WHERE farm_id = $1 AND device_id = 'relay_m1_2'`, [F]);
  await event('relay_m1_2', 'off', 0);
  await twin.evaluate('manual');
  rows = await open();
  assert.ok(rows.every((r) => r.closed_at), 'closed once the board reports off');
  const before = posted.length;
  await notify.pass();
  assert.ok(posted.length > before, 'the clear is said');
  ok('when the channel goes off the incident closes and the thread is told');

  console.log(`\n${n} checks passed`);
  genie.close();
  await closePool();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
