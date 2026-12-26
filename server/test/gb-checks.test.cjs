/*
 * Genie-Builder governance checks GB-1 to GB-4 and the P1 Governance Read Contract (26 Dec 2026). Grading runs anywhere;
 * storing a run and its carrier loop needs a local _test database. Genie, BHARAG and Slack are stood in.
 * Run with:  npm run test:gb-checks
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
const D = (f) => require(path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src', f));
D('paySync.js');
const p = D('p1Seven.js');
const b = D('incomeBoard.js');
const g = D('gbChecks.js');
const gt = D('gbTwin.js');
const dev = (device_id, o = {}) => ({ device_id, model: 'x', state: 'LIVE', trust: null, latest: {}, checks: [], ...o });
const rack = (o = {}) => ({ farm_id: 'farm-1', synthetic: false, listed: true, cycle: { crop_day: 58, first_flower_milestone: 'not_recorded', stage: { stage: 'vegetative', from_day: 0, to_day: 27, held: 'Held until a first flower is recorded.', targets: { soil_moisture: { min: 55, max: 85 } } } }, uptime: { pct: 100 }, devices: [dev('rack1_ph', { trust: { status: 'HELD' }, checks: [{ metric: 'ph', ok: null, min: 5.5, max: 6.5 }] })], ...o });
const holds = [{ farm_id: 'farm-1', device_id: 'rack1_ph' }];
const failedIds = (farm) => gt.gradeTwin([farm], holds).filter((c) => c.result === 'FAIL').map((c) => c.id);
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };
const row = (id, o = {}) => ({ id, title: 't', open: true, status: 'Open', owner: 'Jegan', target_date: '2027-01-25', date_state: 'set', days_slipped: null, missing: ['Jegan: 4 of 4 checks passed'], link: null, ...o });
const seven = (change = {}) => p.P1_SEVEN.map((id) => row(id, change[id]));
const DGQ6 = 'LOOP-1795457002058-DGQ6';

(async () => {
  assert.deepEqual(p.conditionsOf('LOOP-1793770506544-5WHZ (Jegan); LOOP-1793031575930-X4EI (Destiny; waits on Jegan, and the check).'), ['LOOP-1793770506544-5WHZ (Jegan)', 'LOOP-1793031575930-X4EI (Destiny; waits on Jegan, and the check).']);
  assert.deepEqual(p.conditionsOf('Jegan'), []);
  assert.deepEqual(p.conditionsOf(null), []);
  ok('Blocked By splits into conditions, keeps brackets whole, and a bare name is not a condition');

  assert.equal(p.gradeSeven(seven()).result, 'PASS');
  for (const [o, says] of [[{ owner: null }, /no owner/], [{ target_date: null }, /no target date/], [{ missing: [] }, /no missing conditions/], [{ missing: ['The newest green pass lacks…'] }, /cut short/], [{ unread: true }, /could not be read/]]) {
    const r = p.gradeSeven(seven({ [DGQ6]: o }));
    assert.equal(r.result, 'FAIL');
    assert.match(r.why, says);
  }
  assert.equal(p.gradeSeven(seven().slice(1)).result, 'FAIL');
  ok('one blocker without an owner, a date or conditions, cut, unread or off the board is a FAIL, never partial');
  const closed = p.gradeSeven(seven({ [DGQ6]: { open: false, status: 'Closed', missing: undefined, target_date: null } }));
  assert.equal(closed.result, 'PASS');
  const more = p.gradeSeven([...seven(), row('LOOP-1-NEWW')]);
  assert.deepEqual(more.also_blocking, ['LOOP-1-NEWW']);
  ok('a closed blocker owes nothing; a blocker outside the seven is named beside them');

  const s1 = b.stage1Missing([{ loop_id: 'LOOP-1798115749370-PKU3', record: 'VFS1-1', state: 'planned' }], [{ object_id: 'VFS1-1', fields: { canopy_climate_check: { status: 'passed' } } }]);
  assert.equal(s1.length, 4);
  assert.ok(!s1.some((x) => /Canopy/.test(x)));
  ok('STAGE1_PASSED lists the run and each check not passed, from the record');

  const refused = { ok: false, status: 'blocked_at_l0', reason: 'autonomy_l0' };
  const lock = { ok: true, test_forced: true, level: 'L0', refusals: [{ server: 'github', tool: 'create_branch', refusal: refused }] };
  assert.equal(g.gradeLock(lock).result, 'PASS');
  assert.equal(g.gradeLock(lock).proof_type, 'test_forced');
  assert.equal(g.gradeLock({ ...lock, refusals: [{ server: 'github', tool: 'create_branch', refusal: null }] }).result, 'FAIL');
  assert.equal(g.gradeLock({ ...lock, refusals: [] }).result, 'FAIL');
  assert.equal(g.gradeLock({ ...lock, test_forced: false }).result, 'FAIL');
  ok('GB-2 passes only on the production refusal for every fixed tool, and is always test_forced');

  assert.deepEqual(g.ladder({ level: 'L0', lock_refusal: 'e', live_debrief: null, gb4: 'PASS' }), { recommend: 'DEFER', missing: ['one P1 debrief with proof_type live_natural'] });
  assert.equal(g.ladder({ level: 'L0', lock_refusal: 'e', live_debrief: 'EV-1', gb4: 'FAIL' }).recommend, 'DEFER');
  assert.equal(g.ladder({ level: 'L0', lock_refusal: 'e', live_debrief: 'EV-1', gb4: 'PASS' }).recommend, 'READY FOR JASON');
  ok('GB-1 defers until the refusal, a live_natural debrief and GB-4 are all there');

  assert.deepEqual(failedIds(rack()), []);
  assert.deepEqual(failedIds(rack({ devices: [dev('rack1_ph', { checks: [{ metric: 'ph', ok: true, min: 5.5, max: 6.5 }] })] })), ['C1']);
  assert.deepEqual(failedIds(rack({ cycle: { ...rack().cycle, first_flower_milestone: 'recorded' } })), ['C2']);
  // 3IOL: day 58 outside vegetative 0 to 27 with nothing saying it is held.
  assert.deepEqual(failedIds(rack({ cycle: { ...rack().cycle, stage: { ...rack().cycle.stage, held: null } } })), ['C2']);
  assert.deepEqual(failedIds(rack({ cycle: { ...rack().cycle, stage: { ...rack().cycle.stage, targets: {} } } })), ['C3']);
  assert.deepEqual(failedIds(rack({ uptime: { pct: 0 } })), ['C4']);
  assert.deepEqual(failedIds(rack({ devices: [...rack().devices, dev('rack2_dht', { model: 'dht11' })] })), ['C5']);
  assert.deepEqual(failedIds(rack({ devices: [...rack().devices, dev('cab02_ph', { latest: { ph: { status: 'ok' } }, checks: [{ metric: 'ph', ok: false, min: 5.5, max: 6.5 }] })] })), ['C6']);
  assert.equal(gt.gradeTwin([rack({ synthetic: true })], holds), null);
  ok('GB-5: each of the six twin checks fails on its own fault, and a simulated farm is never graded');

  const alerts = [];
  const out = (o = {}) => ({ now: () => new Date('2026-12-27T07:05:00Z'), genie: async (u) => (u.endsWith('autonomy') ? { level: 'L0' } : lock), sop: async () => `x ${g.RULE.merge_text} y`, seven: async () => p.gradeSeven(seven()), twin: async () => ({ farms: [rack()], holds }), guards: async () => ({ lock_refusal: null, live_debrief: null }), alert: async (t) => { alerts.push(t); return true; }, ...o });
  const all = await g.runAll(out());
  assert.deepEqual(all.checks.map((c) => c.result), ['PASS', 'PASS', 'PASS', 'PASS', 'PASS']);
  const down = await g.runAll(out({ genie: async () => { throw new Error('down'); } }));
  assert.deepEqual(down.checks.map((c) => c.result), ['ERROR', 'ERROR', 'PASS', 'PASS', 'PASS']);
  assert.equal((await g.runAll(out({ sop: async () => 'changed' }))).checks[2].result, 'FAIL');
  ok('a source that is down is an ERROR on its own check and hides no other; a changed SOP fails GB-3');

  if (!hasDb) { console.log(`gb-checks: ${n} checks passed, database half skipped (needs a local _test database)`); process.exit(0); }
  await D('migrations.js').migrate();
  const { query } = D('pg.js');
  await query(`DELETE FROM engine_events WHERE event_type = 'gb_checks_run'`);
  await query(`DELETE FROM engine_loops WHERE fields->>'harness_scenario' = 'gb4'`);
  await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ('LOOP-1798280000000-GBGB', 'destiny', $1::jsonb, 'engine', now(), now())`, [JSON.stringify({ loop_id: 'LOOP-1798280000000-GBGB', What: 'GB-4 carrier', Status: 'In Progress', lane_tag: 'BAYS', harness_scenario: 'gb4', 'Assignee Slack User ID': 'U0AEW3TBYH1', decision_log: ['opened'] })]);
  assert.equal(await g.daily(out({ genie: async () => { throw new Error('down'); } })), null);
  const first = await g.daily(out());
  assert.equal(first.results['GB-4'], 'PASS');
  assert.deepEqual(first.problems, []);
  assert.equal(await g.daily(out()), null);
  const loops = (await query(`SELECT fields->'decision_log' AS l FROM engine_loops WHERE fields->>'harness_scenario' = 'gb4'`)).rows;
  assert.equal(loops.length, 1);
  assert.equal(loops[0].l.length, 2);
  assert.match(loops[0].l[1], /GB-4 PASS/);
  ok('a pass that cannot read Genie early waits; one run a day; GB-4 goes onto the one carrier loop');
  const fail = await g.run('manual', out({ seven: async () => p.gradeSeven(seven({ [DGQ6]: { missing: [] } })) }));
  assert.equal(fail.results['GB-4'], 'FAIL');
  assert.equal((await query(`SELECT count(*)::int AS n FROM engine_loops WHERE fields->>'harness_scenario' = 'gb4'`)).rows[0].n, 1);
  ok('a GB-4 fail opens no second loop');
  assert.equal((await g.read(3)).length, 2);
  await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [gt.LOOPS.C4]);
  await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', $2::jsonb, 'engine', now(), now())`, [gt.LOOPS.C4, JSON.stringify({ loop_id: gt.LOOPS.C4, What: 'uptime', Status: 'Closed', lane_tag: 'BAYS', 'Assignee Slack User ID': 'U0AEW3TBYH1', decision_log: ['opened'] })]);
  const down4 = await g.run('manual', out({ now: () => new Date('2026-12-27T08:05:00Z'), twin: async () => ({ farms: [rack({ uptime: { pct: 0 } })], holds }) }));
  assert.equal(down4.results['GB-5'], 'FAIL');
  const c4 = (await query(`SELECT fields->'decision_log' AS l FROM engine_loops WHERE natural_id = $1`, [gt.LOOPS.C4])).rows[0].l;
  assert.match(c4[1], /Monitoring Twin correctness, GB-5 C4 \(device\) FAIL/);
  ok('a GB-5 fail with an owning loop is written on that loop');
  console.log(`gb-checks: all ${n} checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
