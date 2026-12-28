/*
 * RE-3 (28 Dec 2026, LOOP-1798464092199-8CVV, for LOOP-1798309080887-OQEJ): the two lock refusals are found by one
 * name and by loop, a forced row is never counted as live, and no user id or argument comes back. The database half
 * needs a local _test database.  Run with:  npm run test:lock-refusals
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
let c = 0;
const ok = (s) => { c += 1; console.log('  ok  ' + s); };

(async () => {
  const lr = D('lockRefusals.js');
  const ev = (event_type, detail = {}, actor = null, subject_id = 's') => ({ id: 1, event_type, at: '2026-12-28T00:00:00Z', subject_id, actor, detail });
  const l0 = lr.refusalOf(ev('genie_l0_blocked', { server: 'github', tool: 'create_branch' }, 'U0AEW3TBYH1'));
  assert.equal(l0.lock_type, 'autonomy_l0'); assert.equal(l0.tool, 'create_branch');
  assert.equal(l0.origin, 'not_recorded'); assert.equal(l0.proof_type, 'not_recorded');
  assert.ok(l0.loop_ids.includes(lr.SH1_LOOP) && l0.loop_ids.includes(lr.L0_LOOP));
  assert.match(l0.requester_ref, /^[0-9a-f]{12}$/); assert.ok(!JSON.stringify(l0).includes('U0AEW3TBYH1'));
  ok('an L0 refusal is labelled for both loops, with no user id and nothing guessed');
  const h = lr.refusalOf(ev('intent_write_held', { agent: 'genie', tool: 'update_record', check_id: 'IC-1' }, 'intent-check', 'WR-1'));
  assert.equal(h.proof_type, 'live_natural'); assert.equal(h.origin, 'natural'); assert.equal(h.retry_id, 'WR-1'); assert.equal(h.check_id, 'IC-1'); assert.deepEqual(h.loop_ids, [lr.SH1_LOOP]);
  ok('a held write is a natural refusal on OQEJ with its retry and check ids');
  const f = lr.refusalOf(ev('genie_l0_blocked', { test_forced: true, tool: 't' }));
  assert.equal(f.proof_type, 'test_forced'); assert.equal(f.origin, 'forced_test');
  ok('a forced row is never live');

  if (!hasDb) { console.log(`lock-refusals: ${c} checks passed; database half skipped`); process.exit(0); }

  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const events = D('engineEvents.js');
  const { readEngineEvents } = D('mcp/logstreamTools.js');
  await query(`DELETE FROM engine_events WHERE event_type = 'genie_l0_blocked' OR event_type LIKE 'intent_write_%'`);
  await query('DELETE FROM engine_write_retries');
  await query(`INSERT INTO engine_write_retries (retry_id, agent, tool, args, digest, check_id, action, error, status, attempts, incident_id)
    VALUES ('WR-9', 'genie', 'update_record', '{"secret":"never-shown"}', 'd9', 'IC-9', 'a', 'e', 'replayed', 1, 'INC-BAYS.AGENT-999')`);
  await events.record({ event_type: 'intent_write_held', subject_id: 'WR-9', lane: 'BAYS', actor: 'intent-check', detail: { agent: 'genie', tool: 'update_record' } });
  await events.record({ event_type: 'genie_l0_blocked', subject_id: 'github:create_branch', lane: 'GENIE', actor: 'U0AEW3TBYH1', detail: { tool: 'create_branch' } });
  await events.record({ event_type: 'genie_l0_blocked', subject_id: 'x:y', lane: 'GENIE', actor: 'genie', detail: { tool: 'y', test_forced: true } });
  const ask = (args) => readEngineEvents.handler(args, { access: 'read' });
  const all = await ask({ event_type: 'lock_refusal', loop_id: lr.SH1_LOOP });
  assert.equal(all.total, 3); assert.equal(all.live_natural, 1);
  const held = all.refusals.find((r) => r.retry_id === 'WR-9');
  assert.equal(held.incident_id, 'INC-BAYS.AGENT-999'); assert.equal(held.check_id, 'IC-9'); assert.equal(held.status, 'replayed');
  assert.ok(!JSON.stringify(all).includes('never-shown') && !JSON.stringify(all).includes('U0AEW3TBYH1'));
  ok('one call by OQEJ returns both kinds with their ids, and no argument or user id');
  assert.equal((await ask({ event_type: 'lock_refusal', loop_id: lr.L0_LOOP })).total, 2);
  assert.equal((await ask({ event_type: 'lock_refusal', loop_id: 'LOOP-0000000000000-NONE' })).total, 0);
  ok('the loop narrows the answer');
  const raw = await ask({ event_type: 'genie_l0_blocked' });
  assert.equal(raw.shape, 'engine.event.v1'); assert.equal(raw.total_in_window, 2);
  ok('the stored event types read as before');
  console.log(`lock-refusals: all ${c} checks passed`);
  await getPool().end(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
