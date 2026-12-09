/**
 * The Monitoring Twin's alert and its action (3 Dec 2026, Destiny — LOOP-1796244662836-V9JB, monitoringNotify.ts).
 * Pure parts only, no database. What is pinned:
 *   - the alert names the reading, the range, the stage, the incident and the owner, and asks for a reply;
 *   - the clear line carries the time and the reason;
 *   - only a person's reply counts as the action: never the alert itself, a bot, or a system message.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'pg') return require.resolve('./_pg-stub.cjs');
  return realResolve.call(this, request, ...rest);
};
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const n = require(path.join(DIST, 'server/src', 'monitoringNotify.js'));
let count = 0;
const ok = (m) => { count++; console.log(`  ok ${m}`); };

{
  const row = { incident_id: 'INC-VFARM.ENVIRONMENT-1', farm_id: 'v-farm', device_id: 'rack2_dht', kind: 'out_of_range', metric: 'temperature', severity: 'warning', detail: 'x', last_value: 28.7, range_min: 18.5, range_max: 27, stage: 'flowering', ledger_id: 'INC-BAYS.MONITORING-1302', opened_at: new Date(Date.now() - 20 * 60_000).toISOString() };
  const t = n.alertText(row, 'U0AF011R821');
  for (const want of ['temperature out of range', 'rack2_dht on v-farm', 'Reading 28.7 against 18.5 to 27, stage flowering.', 'INC-BAYS.MONITORING-1302', '<@U0AF011R821>', 'reply in this thread']) assert.ok(t.includes(want), want);
  assert.ok(/Open 2\d min/.test(t));
  assert.ok(!t.includes('—'), 'no em dash');
  ok('an out-of-range alert names the reading, range, stage, incident and owner, and asks for a reply');
  const off = n.alertText({ ...row, kind: 'offline', metric: null, device_id: 'vfarm-rover-01', detail: 'No report for 900 s.', ledger_id: null }, 'U0AF011R821');
  assert.ok(off.includes('Monitoring Twin: offline') && off.includes('No report for 900 s.') && off.includes('INC-VFARM.ENVIRONMENT-1'));
  ok('an offline alert carries its detail and falls back to the dashboard incident id');
}
{
  assert.equal(n.clearText('2026-12-03T05:10:00Z', 'cleared on the next snapshot'), 'Cleared 2026-12-03 05:10 UTC (cleared on the next snapshot).');
  assert.equal(n.clearText('2026-12-03T05:10:00Z', null), 'Cleared 2026-12-03 05:10 UTC.');
  ok('the clear line carries the time and the reason');
}
{
  const msgs = [
    { ts: '100.1', bot_id: 'B1', text: 'alert' },
    { ts: '100.2', user: 'U0AF011R821', text: 'Opened the vent, temp falling' },
    { ts: '100.3', bot_id: 'B1', text: 'Cleared' },
    { ts: '100.4', user: 'U1', subtype: 'channel_join', text: 'joined' },
    { ts: '100.5', user: 'U2', text: '   ' },
  ];
  const r = n.personReplies(msgs, '100.1');
  assert.deepEqual(r.map((m) => m.ts), ['100.2']);
  ok('only a person\'s reply counts as the action');
  assert.equal(n.isOwnerAction('U0AF011R821', 'U0AF011R821'), true);
  assert.equal(n.isOwnerAction('U0AEW3TBYH1', 'U0AF011R821'), false);
  assert.equal(n.isOwnerAction('U2', null), true);
  assert.equal(n.isOwnerAction(undefined, null), false);
  ok('only the tagged owner\'s reply is the action taken; a nudge from anyone else is not');
}
{
  const mk = (d, farm = 'v-farm') => ({ incident_id: 'I-' + d, farm_id: farm, device_id: d, kind: 'offline', metric: null, severity: 'warning', detail: '', last_value: null, range_min: null, range_max: null, stage: null, ledger_id: null, opened_at: new Date().toISOString() });
  const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((d) => mk(d));
  const g = n.groupDue([...many, mk('z', 'other')]);
  assert.equal(g.farms.length, 1);
  assert.equal(g.farms[0].rows.length, 6);
  assert.deepEqual(g.singles.map((r) => r.device_id), ['z']);
  const t = n.farmText('v-farm', many, 'U0AF011R821');
  assert.ok(t.includes('6 devices offline on v-farm') && t.includes('a, b, c, d, e, f') && t.includes('<@U0AF011R821>'));
  assert.equal(n.groupDue(many.slice(0, 4)).farms.length, 0);
  ok('five or more devices on one farm are one alert, fewer are one each');
}
assert.equal(n.openFor(20 * 60_000), '20 min');
assert.equal(n.openFor(5 * 3_600_000), '5 hours');
assert.equal(n.openFor(18479 * 60_000), '13 days');
assert.ok(n.alertText({ incident_id: 'I', farm_id: '21dd', farm_name: 'v-farm', device_id: 'x', kind: 'offline', metric: null, severity: 'warning', detail: 'd', last_value: null, range_min: null, range_max: null, stage: null, ledger_id: null, opened_at: new Date().toISOString() }, 'U1').includes('x on v-farm'));
ok('time open reads in minutes, hours or days, and the farm by its name');
assert.equal(n.CHANNEL(), 'C0B8JTE51PG');
ok('alerts go to #bha-vfarm-monitoring-twin by default');
{
  const row = { incident_id: 'I', farm_id: '21dd', farm_name: 'v-farm', device_id: 'rack2_dht', kind: 'out_of_range', metric: 'temperature', severity: 'warning', detail: 'x', last_value: 28.3, range_min: 18.5, range_max: 27, stage: 'flowering', ledger_id: 'INC-BAYS.MONITORING-1446', opened_at: new Date(Date.now() - 20 * 60_000).toISOString() };
  const b = n.alertBlocks(row, 'U0AF011R821');
  assert.equal(b[0].type, 'header');
  assert.equal(b[0].text.text, ':large_yellow_circle: Monitoring Twin: Temperature out of range');
  const items = b[1].elements[0];
  assert.equal(items.type, 'rich_text_list');
  const flat = JSON.stringify(b);
  for (const want of ['Where: ', 'rack2_dht on v-farm', '28.3, range 18.5 to 27', 'flowering', 'INC-BAYS.MONITORING-1446', '"user_id":"U0AF011R821"', 'Open Monitoring Twin']) assert.ok(flat.includes(want), want);
  assert.ok(!flat.includes('—'), 'no em dash');
  const fb = n.farmBlocks('v-farm', Array.from({ length: 32 }, (_, i) => ({ ...row, kind: 'offline', device_id: 'd' + i, ledger_id: null })), 'U1');
  assert.equal(fb[0].text.text, ':red_circle: Monitoring Twin: 32 devices offline on v-farm');
  assert.equal(fb[1].elements[1].elements.length, 31);
  assert.ok(JSON.stringify(fb).includes('and 2 more'));
  assert.ok(JSON.stringify(n.clearBlocks('2026-12-03T05:10:00Z', 'cleared on the next snapshot')).includes('2026-12-03 05:10 UTC (cleared on the next snapshot).'));
  ok('the alert, the farm alert and the clear are Block Kit cards with the facts as a list');
}
{
  assert.equal(n.toneOf({ kind: 'offline', severity: 'warning' }), 'red');
  assert.equal(n.toneOf({ kind: 'feed_silent', severity: 'warning' }), 'red');
  assert.equal(n.toneOf({ kind: 'out_of_range', severity: 'warning' }), 'yellow');
  assert.equal(n.toneOf({ kind: 'out_of_range', severity: 'critical' }), 'red');
  const row = { incident_id: 'I', farm_id: 'f', farm_name: 'v-farm', device_id: 'rover', kind: 'offline', metric: null, severity: 'warning', detail: 'd', last_value: null, range_min: null, range_max: null, stage: null, ledger_id: 'INC-1', opened_at: new Date().toISOString() };
  const g = n.alertBlocks(row, 'U1', { at: '2026-12-03T06:00:00Z', reason: 'cleared on the next snapshot' });
  assert.equal(g[0].text.text, ':large_green_circle: Monitoring Twin: Offline (cleared)');
  assert.ok(JSON.stringify(g).includes('Back to normal') && !JSON.stringify(g).includes('please reply'));
  assert.ok(JSON.stringify(n.clearBlocks('2026-12-03T06:00:00Z', null)).includes('large_green_circle'));
  ok('red when down, yellow for a warning, green once it is back');
}
console.log(`monitoring-notify: ${count} passed`);
