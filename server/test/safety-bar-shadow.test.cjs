/*
 * The P1 safety bar shadow check (24 Dec 2026, SOP 39b75a8f). The rules run anywhere, on the real rows of 10, 11 and
 * 23 Dec; the passes need a local _test database. Slack is stood in, nothing is sent.
 * Run with:  npm run test:safety-bar-shadow
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
D('paySync.js');
const m = D('safetyBarShadow.js');
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };

const SOIL = '129d8d8d-e8c6-4d87-9206-89bc874df443';
const DRAIN = 'f9cb541f-5be1-4319-b503-fda7da3a372a';
const WHZ = 'LOOP-1793770506544-5WHZ';
const F3KE = 'LOOP-1792687430294-F3KE';
const UW6 = 'LOOP-1797954811443-7UW6';
const [JEGAN, DESTINY] = ['U0AF011R821', 'U0AEW3TBYH1'];
const LIST = [
  'Single source of P1 safety rules in scope for SOP 6dca6a73.',
  `${WHZ} | Tray A soil probe and high limit | Jegan (VFARM_HARDWARE) | yes, #vfarm-alerts (C0BSD4FFMEC) | rules: low limit = ${SOIL}; high limit = none yet | proof counts from 2026-12-23`,
  `${F3KE} | Drain-cycle close handler | Jegan (VFARM_HARDWARE) | yes, #vfarm-alerts (C0BSD4FFMEC) | rules: drain cycle failed = ${DRAIN} | proof counts from 2026-12-10`,
  `Not in scope: ${UW6} (closed under prior bar).`,
];

const list = m.parseList(LIST.join('\n'));
assert.equal(list.ok, true, list.why);
assert.deepEqual(list.entries.map((e) => e.loop_id), [WHZ, F3KE]);
assert.deepEqual(list.entries[0].rules, [{ label: 'low limit', rule_id: SOIL }, { label: 'high limit', rule_id: null }]);
assert.equal(list.entries[1].from, '2026-12-10');
assert.deepEqual(m.parseList(LIST.join(' ')).entries.map((e) => e.loop_id), [WHZ, F3KE], 'a flattened record still reads');
assert.equal(m.parseList(`${WHZ} | a | b | no, a stopwatch task`).entries[0].alert, false);
for (const bad of ['', 'no entries here', LIST[1].replace(SOIL, '129d8d8d'), LIST[1].replace(' (C0BSD4FFMEC)', ''), LIST[1].replace('| proof counts from 2026-12-23', ''), `${WHZ} | a | b`, `${LIST[1]}\n${LIST[1]}`, `${LIST[2]}\n${WHZ} | a | b | maybe`]) assert.equal(m.parseList(bad).ok, false, bad);
ok('the list reads its pipe entries only, and one entry it cannot read refuses the whole list');

assert.deepEqual([undefined, '', 'off', 'yes', 'true', 'dry', ' ON '].map(m.modeOf), ['off', 'off', 'off', 'off', 'off', 'dry', 'on']);
ok('the switch is off unless it plainly says dry or on');

const row = (o) => ({ kind: 'single', rule_id: DRAIN, rule_name: 'Drain cycle failed', device_id: 'drain_pump_01', farm_id: 'real', farm: 'v-farm', place_path: 'Zone A › Location A › Sub Location A', cleared_at: null, cleared_reason: null, ...o });
const F1 = '2a467eea-1039-489e-a0d9-f305e3959458';
const F2 = '93bcb4b9-b7c5-4433-93dc-8ab41674fe79';
const F3 = '8c839636-0000-4000-8000-000000000001';
const S1 = 'd1f1af25-dd64-45ba-89a7-00224a3c4896';
const SC = '74478816-b28d-4f63-bcf6-9d01013bba5e';
const drain = [
  row({ event_id: '8743eead', kind: 'clear', fired_at: '2026-12-10T06:53:01.530Z', cleared_at: '2026-12-10T06:55:42.164190+00:00', cleared_reason: 'recovered' }),
  row({ event_id: F1, fired_at: '2026-12-10T06:53:01.571Z' }),
  row({ event_id: 'ec0aa522', kind: 'clear', fired_at: '2026-12-10T07:01:00.914Z', cleared_at: '2026-12-10T07:03:32.120697+00:00', cleared_reason: 'recovered' }),
  row({ event_id: F2, fired_at: '2026-12-10T07:01:00.949Z' }),
  row({ event_id: 'e981bdb8', kind: 'clear', fired_at: '2026-12-11T07:14:01.100Z', cleared_at: '2026-12-11T07:29:05.000000+00:00', cleared_reason: 'device_silent' }),
  row({ event_id: F3, fired_at: '2026-12-11T07:14:01.150Z' }),
];
const soil = [
  row({ event_id: SC, kind: 'clear', rule_id: SOIL, rule_name: 'Soil Alerts', device_id: 'rack1_soil', fired_at: '2026-12-23T10:05:11.535Z', cleared_at: '2026-12-23T11:13:23.634257+00:00', cleared_reason: 'recovered' }),
  row({ event_id: S1, rule_id: SOIL, rule_name: 'Soil Alerts', device_id: 'rack1_soil', fired_at: '2026-12-23T10:05:11.561Z' }),
  row({ event_id: 'c86ce5f5', rule_id: SOIL, rule_name: 'Soil Alerts', device_id: 'rack1_soil', fired_at: '2026-12-23T10:10:17.722Z' }),
];
assert.equal(m.clearOf(drain[1], drain).event_id, '8743eead');
assert.equal(m.clearOf(drain[3], drain).event_id, 'ec0aa522');
assert.equal(m.clearOf(drain[1], drain.slice(1)), null, 'a later firing\'s clear never closes an earlier one');
assert.equal(m.clearOf({ ...drain[1], device_id: 'other' }, drain), null);
ok('a clear is matched on cleared_at, the same rule and device, and only to its own firing');

const post = (iso, text, o = {}) => ({ ts: String(Date.parse(iso) / 1000 + 0.12), bot_id: 'B0C11EZ9D45', text, ...o });
const DP = ':large_orange_circle: *Sub Location A* — drain_cycle.failed 1, at or above 1\nZone A &gt; Rule: Drain cycle failed · warning';
assert.ok(m.routeOf(drain[1], [post('2026-12-10T06:53:01.571Z', DP)]));
for (const [t, o, at] of [[DP, { bot_id: 'B0OTHER' }], [DP.replace('Drain cycle failed', 'Soil Alerts')], [DP.replace('Sub Location A', 'Tray B')], [':white_check_mark: Cleared: Drain cycle failed — Sub Location A (recovered)'], [DP, {}, '2026-12-10T06:55:10Z'], [DP, {}, '2026-12-10T06:52:00Z']]) assert.equal(m.routeOf(drain[1], [post(at ?? '2026-12-10T06:53:01.571Z', t, o)]), null, t);
ok('only the alerts app\'s own post, naming the rule and the place within two minutes, counts as routed');

const chan = [post('2026-12-10T06:53:01.571Z', DP), post('2026-12-10T07:01:00.949Z', DP), post('2026-12-11T07:14:01.150Z', DP), post('2026-12-23T10:05:11.561Z', DP.replace('Drain cycle failed', 'Soil Alerts'))];
let slackOk = true;
let evs = [{ id: 'EV-1798066834397-ZBVR', proof_type: 'test_forced', text: `Fired: alert ${F1}. Fired: ${F2}` }, { id: 'EV-1798039871070-CRD3', proof_type: 'test_forced', text: `first alert (event ${S1})` }];
const dms = [];
const incidents = [];
let clock = '2027-01-08T09:00:00Z';
const out = {
  now: () => new Date(clock),
  alerts: async (rule, from) => [...drain, ...soil].filter((r) => r.rule_id === rule && Date.parse(r.fired_at) >= Date.parse(from) - 86400000),
  channel: async (_c, a, b) => (slackOk ? chan.filter((x) => Number(x.ts) * 1000 >= +a && Number(x.ts) * 1000 <= +b) : null),
  evidence: async () => evs,
  dm: async (to, text) => { dms.push({ to, text }); return { ok: true }; },
  incident: async (l) => { incidents.push(l); return 'INC-TEST-1'; },
};

(async () => {
  const [whz, f3] = list.entries;
  const J = (e, rule_id, event_id) => m.judge(e, {}, out, { rule_id, event_id });
  let v = await J(whz, SOIL, S1);
  assert.equal(v.result, 'meets bar');
  assert.equal(v.parts[0].cleared, SC);
  ok('(a) the soil alert of 23 Dec reads fired, routed and cleared');
  v = await J(f3, DRAIN, F1);
  assert.equal(v.result, 'meets bar');
  assert.equal(v.parts[0].cleared, '8743eead');
  ok('(b) the drain alert of 10 Dec 06:53 reads fired, routed and cleared');
  v = await J(f3, DRAIN, F3);
  assert.equal(v.result, 'configured, not proven');
  assert.ok(v.parts[0].routed && !v.parts[0].cleared);
  assert.match(m.logLine(v, 'x', 'r', '2026-12-24'), /Cleared: not proven \(it ended as device_silent, not recovered\)/);
  ok('(c) the drain alert of 11 Dec, which ended because the sensor went quiet, is not proven as cleared');
  slackOk = false;
  v = await m.judge(f3, {}, out);
  assert.equal(v.result, 'not checked');
  assert.match(m.logLine(v, 'x', 'r', '2026-12-24'), /not checked, because the alerts channel in Slack could not be read/);
  slackOk = true;
  ok('(f) Slack unreadable gives "not checked", never a result');

  v = await m.judge(whz, {}, out);
  assert.equal(v.result, 'configured, not proven');
  assert.deepEqual(v.parts.map((p) => p.missing.length), [0, 1]);
  assert.equal((await m.judge(f3, {}, out)).result, 'meets bar', 'an older full firing counts when the newest one is partial');
  evs = [{ ...evs[0], proof_type: null }];
  assert.deepEqual((await m.judge(f3, {}, out)).parts[0].proof, null);
  evs = [{ id: 'EV-1798066834397-ZBVR', proof_type: 'test_forced', text: F1 }, { id: 'EV-1798039871070-CRD3', proof_type: 'test_forced', text: S1 }];
  ok('a rule that does not exist yet and an unstated proof type both read as not proven');
  const line = m.logLine(await m.judge(whz, {}, out), 'the loop was closed', 'change 1', '2027-01-08');
  assert.match(line, /^2027-01-08 \(engine, SOP 6dca6a73, shadow\): configured, not proven\. /);
  assert.doesNotMatch(line, /\bDECISION\b/);
  assert.deepEqual(D('decisionClose.js').decisionsOf({ decision_log: [line] }), []);
  ok('the log line follows the approved wording and is never read as a decision');

  if (!hasDb) { console.log(`safety-bar-shadow: ${n} checks passed; database half skipped`); process.exit(0); }

  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const engineWrite = D('engineWrite.js');
  const ctx = () => ({ endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() });
  const ALL = [WHZ, F3KE, UW6];
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'p1_safety_bar%'`);
  await query('DELETE FROM engine_mcp_writes WHERE natural_id = ANY($1)', [ALL]);
  await query('DELETE FROM engine_genie_approvals');
  await query('DELETE FROM engine_loops WHERE natural_id = ANY($1)', [ALL]);
  await query('DELETE FROM engine_record_history WHERE natural_id = ANY($1)', [ALL]).catch(() => undefined);
  for (const id of ALL) await engineWrite.postRecord('loops', { builder_id: 'jegan', fields: { loop_id: id, What: `safety ${id}`, Status: 'In Progress', lane_tag: 'VFARM_HARDWARE', 'Assignee Slack User ID': JEGAN, 'Date Raised': '2026-12-01', decision_log: ['2026-12-23 (Jason): held to 6dca6a73'] } }, ctx());
  const L = async (id) => (await query('SELECT id, fields FROM engine_loops WHERE natural_id = $1', [id])).rows[0];
  const set = async (id, fields) => engineWrite.patchRecord('loops', String((await L(id)).id), fields, ctx());
  const mine = async (id) => (await L(id)).fields.decision_log.filter((x) => x.includes('shadow)'));
  const readList = async () => list;
  const pass = (mode) => m.pass(mode, out, readList);

  assert.deepEqual((await pass('on')).done, []);
  ok('an open listed loop with no closure event is never looked at');

  const close = { Status: 'Closed', 'Close Why': 'the low side rule is proven on the rack', 'Close Evidence': 'EV-1798039871070-CRD3', 'Close Assumptions': 'none' };
  await set(UW6, close);
  await set(WHZ, close);
  assert.deepEqual((await pass('off')).done, []);
  let r = await pass('dry');
  assert.deepEqual(r.done.map((d) => [d.loop_id, d.result, d.logged]), [[WHZ, 'configured, not proven', false]]);
  assert.deepEqual([await mine(WHZ), await mine(UW6), dms], [[], [], []]);
  assert.equal((await query(`SELECT outcome FROM engine_mcp_writes WHERE tool = 'p1_safety_bar_shadow' AND natural_id = $1`, [WHZ])).rows[0].outcome, 'dry_run');
  assert.equal((await query(`SELECT count(*)::int AS c FROM engine_events WHERE event_type LIKE 'p1_safety_bar%' AND subject_id = $1`, [UW6])).rows[0].c, 0);
  ok('(d, e) a close of a loop not on the list is ignored, and dry writes the audit line only');

  r = await pass('on');
  assert.equal(r.done.length, 1, JSON.stringify(r));
  assert.deepEqual(r.failed, []);
  assert.equal((await mine(WHZ)).length, 1);
  assert.equal((await L(WHZ)).fields.decision_log[0], '2026-12-23 (Jason): held to 6dca6a73');
  assert.equal((await L(WHZ)).fields.Status, 'Closed');
  assert.equal(dms.length, 1);
  assert.equal(dms[0].to, JEGAN);
  assert.match(dms[0].text, /high limit: no alert rule exists yet\. To prove it: create the rule/);
  assert.deepEqual((await pass('on')).done, []);
  assert.equal((await mine(WHZ)).length, 1);
  assert.deepEqual((await L(UW6)).fields.decision_log.filter((x) => !x.includes('(engine, downstream scan at close)')).length, 1);
  assert.equal((await mine(UW6)).length, 0);
  ok('on writes one line on that loop, sends one DM, leaves the status alone, and never logs the event twice');

  const ask = async (id) => m.review(id, DESTINY, 'on', out, readList);
  assert.equal((await ask(UW6)).ignored, true);
  assert.equal((await m.review(WHZ, DESTINY, 'off', out, readList)).reason, 'switched_off');
  clock = '2027-01-08T10:00:00Z';
  let a = await ask(WHZ);
  assert.equal(a.logged, false, JSON.stringify(a));
  assert.match(a.dm, /one went in the last 24 hours/);
  clock = '2027-01-09T10:00:00Z';
  a = await ask(WHZ);
  assert.equal(a.logged, true);
  assert.equal((await mine(WHZ)).length, 2);
  assert.equal(dms.length, 2);
  ok('a repeated review with the same result is logged once a day, and the owner hears at most once in 24 hours');

  a = await ask(F3KE);
  assert.equal(a.result, 'meets bar');
  assert.equal(a.dm, null);
  assert.equal((await L(F3KE)).fields.Status, 'In Progress');
  ok('"meets bar" is logged and sends no DM');

  slackOk = false;
  await query(`INSERT INTO engine_genie_approvals (channel_id, id, server, tool, args, summary, requester, digest, status, expires_at) VALUES ('C0TEST0001', 'GAP-1-TEST', 'dashboard', 'update_record', $1, 'x', $2, 'psb-test', 'pending', now() + interval '1 day')`, [JSON.stringify({ kind: 'loops', natural_id: F3KE, fields: { Status: 'Closed' } }), DESTINY]);
  const before = (await mine(F3KE)).length;
  for (const want of [0, 0, 1, 1]) {
    r = await pass('on');
    assert.deepEqual(r.done.map((d) => d.result), ['not checked']);
    assert.equal(incidents.length, want);
    assert.equal((await mine(F3KE)).length, before + want);
  }
  slackOk = true;
  r = await pass('on');
  assert.deepEqual(r.done.map((d) => [d.ref, d.result]), [['card GAP-1-TEST', 'meets bar']]);
  assert.deepEqual((await pass('on')).done, []);
  ok('an approval card that would close it is a review; an unread source is retried, raised once after three failures, then answered');

  const w = await query(`INSERT INTO engine_mcp_writes (tool, arguments, digest, access, kind, dry_run, outcome, natural_id) VALUES ('update_record', $1, 'x', 'write', 'loops', false, 'refused', $2) RETURNING id`, [JSON.stringify({ fields: { Status: 'Closed' } }), F3KE]);
  await query(`INSERT INTO engine_mcp_writes (tool, arguments, digest, access, kind, dry_run, outcome, natural_id) VALUES ('update_record', $1, 'x', 'write', 'loops', false, 'refused', $2)`, [JSON.stringify({ fields: { Status: 'Open' } }), F3KE]);
  assert.deepEqual((await pass('dry')).done.map((d) => d.ref).filter((x) => x.startsWith('audit')), [`audit ${w.rows[0].id}`]);
  ok('a close refused by another rule is a review; any other refused write is not');

  const broken = async () => ({ ok: false, why: 'the record is not there' });
  dms.length = 0;
  await m.pass('on', out, broken); await m.pass('on', out, broken);
  assert.equal(dms.length, 1);
  assert.equal(dms[0].to, DESTINY);
  assert.equal((await m.review(WHZ, DESTINY, 'on', out, broken)).reason, 'list_unread');
  ok('an unreadable list stops the check for every loop and tells Destiny once a day');

  const h = (await query(`SELECT id::text FROM engine_record_history WHERE natural_id = $1 AND 'Status' = ANY(changed_keys)`, [UW6])).rows[0].id;
  assert.equal((await m.wouldTake(h, readList)).ignored, true);
  const quiet = D('changeAnnounce.js').QUIET_VIA;
  assert.ok(quiet.includes('timer:p1 safety bar'));
  ok('a past close can be tested without writing, and the check\'s own notes are not announced');

  // The live reads, on real rows in this database.
  await query(`DELETE FROM engine_vfarm_alert_events WHERE event_id LIKE 'psb-%'`);
  await query(`INSERT INTO engine_vfarm_farms (farm_id, fields, snapshot_at) VALUES ('psb-real', '{}', now()), ('psb-sim', '{"synthetic": true}', now()) ON CONFLICT (farm_id) DO UPDATE SET fields = EXCLUDED.fields`);
  for (const farm of ['psb-real', 'psb-sim']) await query(`INSERT INTO engine_vfarm_alert_events (event_id, kind, rule_id, farm_id, fired_at, payload) VALUES ($1, 'single', $2, $3, '2026-12-24T00:00:00Z', '{}')`, [`psb-${farm}`, DRAIN, farm]);
  assert.deepEqual((await m.live.alerts(DRAIN, '2026-12-24')).map((x) => x.event_id), ['psb-psb-real']);
  await assert.doesNotReject(m.live.evidence(F3KE, { a: 'EV-1798066834397-ZBVR' }));
  assert.equal(await m.live.channel('C0BSD4FFMEC', new Date(), new Date()), null, 'no token is unreadable, never empty');
  ok('a simulated farm is never read, and no Slack token reads as unreadable');

  console.log(`safety-bar-shadow: all ${n} checks passed`);
  await getPool().end();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
