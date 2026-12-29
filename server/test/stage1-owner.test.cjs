/*
 * Stage 1's start owner is Kavin, held by the engine (29 Dec 2026, stage1Owner.ts). The rule runs anywhere; the loop
 * write doors and the gate record need a local _test database.
 * Run with:  npm run test:stage1-owner
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
D('paySync.js');
const r = D('stage1Owner.js');
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };

const [JEGAN, KAVIN, DESTINY] = ['U0AF011R821', 'U0BNQGG020Y', 'U0AEW3TBYH1'];
const [PKU3, L4WA] = ['LOOP-1798115749370-PKU3', 'LOOP-1791587880697-L4WA'];
const A = 'Assignee Slack User ID';
const change = (who, id) => `2027-01-05 (${who}): DECISION Stage 1 start owner: ${id} Kavin is away for the run.`;

(async () => {
  assert.equal(r.startOwner(null), KAVIN);
  assert.equal(r.startOwner({ decision_log: [change('Jason', JEGAN)] }), JEGAN);
  assert.equal(r.startOwner({ decision_log: [change('Genie, per Jason', JEGAN), change('Destiny', KAVIN)] }), KAVIN);
  assert.equal(r.startOwner({ decision_log: [change('Jeganathan', JEGAN), change('Genie', JEGAN), `Jason said DECISION Stage 1 start owner: ${JEGAN}`] }), KAVIN);
  ok("the owner is Kavin until a spec-change entry by Jason or Destiny names another");

  const pku3 = { [A]: KAVIN };
  assert.match(r.loopRefusal(PKU3, pku3, { [A]: JEGAN }, null), /stage1_start_owner/);
  assert.ok(r.loopRefusal(PKU3, pku3, {}, null));
  assert.ok(r.loopRefusal(PKU3, pku3, { [A]: KAVIN, working_builder: DESTINY }, null));
  assert.equal(r.loopRefusal(PKU3, pku3, { [A]: KAVIN, Status: 'Closed' }, null), null);
  assert.equal(r.loopRefusal(PKU3, pku3, { [A]: JEGAN, decision_log: [change('Jason', JEGAN)] }, null), null);
  assert.equal(r.loopRefusal('LOOP-1700000000000-ZZZZ', pku3, { [A]: JEGAN }, null), null);
  // L4WA keeps its lane owner as assignee: a value already held is never refused.
  const l4wa = { [A]: JEGAN, 'Blocked By': 'Kavin: start the 28-day unattended Stage 1 run on PKU3; Jegan: a way to measure airflow' };
  assert.equal(r.loopRefusal(L4WA, l4wa, { ...l4wa, 'Due Date': '2027-02-01' }, pku3), null);
  assert.equal(r.loopRefusal(L4WA, l4wa, { ...l4wa, [A]: KAVIN }, pku3), null);
  assert.ok(r.loopRefusal(L4WA, l4wa, { ...l4wa, [A]: DESTINY }, pku3));
  assert.match(r.loopRefusal(L4WA, l4wa, { ...l4wa, 'Blocked By': 'Jegan: start the 28-day unattended Stage 1 run on PKU3' }, pku3), /gives the start of the run/);
  ok('a change of who starts the run is refused on PKU3 and L4WA, and nothing else on them is');

  const rec = { loop_ref: PKU3, owner_slack_id: KAVIN };
  assert.match(r.gateRefusal(rec, { ...rec, owner_slack_id: JEGAN }, pku3), /cannot name/);
  assert.ok(r.gateRefusal(rec, { loop_ref: PKU3 }, pku3));
  assert.ok(r.gateRefusal(null, { loop_ref: 'PKU3', owner_slack_id: JEGAN }, pku3));
  assert.equal(r.gateRefusal(null, { loop_ref: PKU3 }, pku3), null);
  assert.equal(r.gateRefusal(rec, { ...rec, target_date: '2027-02-01' }, pku3), null);
  assert.equal(r.gateRefusal(rec, { ...rec, owner_slack_id: JEGAN }, { decision_log: [change('Jason', JEGAN)] }), null);
  assert.equal(r.gateRefusal(null, { loop_ref: L4WA, owner_slack_id: JEGAN }, pku3), null);
  ok('the Stage 1 record on PKU3 names nobody else without one');

  if (!hasDb) { console.log(`stage1-owner: ${n} checks passed; database half skipped`); process.exit(0); }
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const mirror = D('mirror.js');
  const clear = () => query('DELETE FROM engine_loops WHERE natural_id = ANY($1)', [[PKU3, L4WA]]);
  await clear();
  const fields = (id, a) => ({ loop_id: id, What: 'Stage 1 test', Status: 'In Progress', lane_tag: 'VFARM_HARDWARE', [A]: a });
  const put = (f) => mirror.upsert('loops', { fields: f, builder_id: 'jegan', table_id: 'tblqMepD3XGZY4tZz' }, 'engine');
  const held = async (id) => (await query('SELECT fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC, id DESC LIMIT 1', [id])).rows[0].fields;
  const row = await put(fields(PKU3, KAVIN));
  await put(fields(L4WA, JEGAN));
  await assert.rejects(put(fields(PKU3, JEGAN)), (e) => e.status === 409 && /stage1_start_owner/.test(e.message));
  await assert.rejects(mirror.patchFields('loops', String(row.id), { [A]: JEGAN }), /stage1_start_owner/);
  await assert.rejects(mirror.patchFields('loops', String(row.id), { [A]: null }), /stage1_start_owner/);
  assert.equal((await held(PKU3))[A], KAVIN);
  await put({ ...fields(L4WA, JEGAN), 'Due Date': '2027-02-01' });
  await mirror.patchFields('loops', String(row.id), { [A]: JEGAN, decision_log: [change('Jason', JEGAN)] });
  assert.equal((await held(PKU3))[A], JEGAN);
  ok('both loop write doors refuse it and write nothing, and take it with a spec-change entry');

  await clear();
  console.log(`stage1-owner: all ${n} checks passed`);
  await getPool().end?.();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
