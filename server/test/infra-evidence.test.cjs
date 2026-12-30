// SOP 56c788ee: an infrastructure loop closes only on evidence the engine can read. Pure half always; the lookup half
// needs a local Postgres whose database name ends in _test.
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const realUrl = process.env.DATABASE_URL || '';
process.env.DATABASE_URL = realUrl || 'postgres://unused@127.0.0.1:1/unused';
const x = require(path.join(DIST, 'server/src/infraEvidence'));
let n = 0; const ok = (m) => { n += 1; console.log(`  ok  ${m}`); };
const NOW = new Date('2026-12-28T12:00:00Z');
const held = async (r) => (r.id === '72' || r.id === '354' ? { ...r, farm_id: 'v-farm', at: '2026-12-15T09:53:16Z' } : null);
const open = { Status: 'In Progress', lane_tag: 'VFARM_HARDWARE', working_builder: 'UKAVIN', decision_log: ['2026-12-18 (Genie): hw_events row 72 not readable'] };
const close = (e, why = 'The wet loop ran by itself and the drain closed.') => ({ Status: 'Closed', 'Close Why': why, 'Close Evidence': e });
const never = async () => null;
const j = (b, f, m = 'refuse', l = held, r = never) => x.judge(b, f, l, m, NOW, r);
(async () => {
  assert.equal(x.mode({}, new Date('2026-12-25T23:59:59Z')), 'warn');
  assert.equal(x.mode({}, new Date('2026-12-26T00:00:00Z')), 'refuse'); ok('warns to 25 Dec, refuses from 26 Dec UTC');
  assert.equal(x.mode({ INFRA_CLOSE_GUARD: 'warn' }, NOW), 'warn');
  assert.equal(x.mode({ INFRA_CLOSE_GUARD: 'refuse' }, new Date('2026-12-20')), 'refuse'); ok('the env overrides the date (rollback)');

  let v = await j(open, close('EV-1797417204785-ZL7B, PR #90 live_natural'));
  assert(v.applies && !v.ok && /does not mean vFarm has no readings: read_vfarm_history/.test(v.message) && /no engine-readable row/.test(v.message) && /UKAVIN/.test(v.message) && /Nothing was written/.test(v.message)); ok('an EV and a PR alone are refused, owner named');
  v = await j(open, close('hw_events row 72, proof type live_natural'));
  assert(v.ok && /hw_events 72 \(farm v-farm, at 2026-12-15T09:53:16Z\)/.test(v.line)); ok('a readable row passes and is logged with farm and time');
  v = await j(open, close('hw_events rows 72, 999 live_natural'));
  assert(!v.ok && v.missing.join() === 'hw_events 999 not readable'); ok('one unreadable row among several is refused by id');
  v = await j(open, close('hw_events row 72, test_forced'));
  assert(!v.ok && /live_natural/.test(v.message)); ok('proof type must be live_natural');
  v = await j(open, close('hw_events row 72, the proof is not live_natural'));
  assert(!v.ok && v.missing.join() === 'the proof type live_natural'); ok('"not live_natural" is a denial, never a claim');
  v = await j(open, { ...close('hw_events row 72, live_natural'), 'Proof Type': 'test_forced' });
  assert(!v.ok && v.missing.join() === 'the proof type live_natural'); ok('the Proof Type field wins over the words');
  v = await j(open, { ...close('hw_events row 72. The bench run was not live_natural; this one is.'), 'Proof Type': 'live_natural' });
  assert(v.ok); ok('Proof Type live_natural passes whatever the words describe');
  v = await j(open, close('screenshot, live_natural'));
  assert(!v.ok); ok('an older decision_log line naming row 72 is not this close’s evidence');
  v = await j(open, { ...close('see log, live_natural'), decision_log: [...open.decision_log, '2026-12-28 (Genie): read log_excerpts id 354'] });
  assert(v.ok); ok('a row named in a decision_log line this write adds counts');
  v = await j(open, close('vfarm_device_status v-farm read 2026-12-28 11:50 UTC, live_natural'));
  assert(v.ok && /not re-read/.test(v.line)); ok('a dated live state read passes and says it was not re-read');
  v = await j(open, close('hw_events row 72 live_natural'), 'refuse', async () => { throw new Error('db down'); });
  assert(!v.ok && /could not be checked/.test(v.message)); ok('a lookup that fails never reads as a pass');

  v = await j(open, close('PR #90'), 'warn');
  assert(!v.ok && /allowed because/.test(v.message) && /warning/.test(v.line));
  assert.equal(x.withLine(open, close('PR #90'), v.line).decision_log.length, 2); ok('warn mode lets it land and adds the warning after the lines already there');

  const free = (f, b = open) => j(b, f).then((r) => r.applies);
  assert.equal(await free(close('PR 1', 'Vendor quote for the board is in writing.')), false);
  assert.equal(await free(close('PR 1', 'Vendor quote for the board is in writing.'), { ...open, p1: true }), true); ok('VFARM_HARDWARE is in scope by tag only when marked P1');
  assert.equal(await free(close('PR 1', 'Doc-only loop: the drain plan is merged.')), false); ok('a doc-only close is out of scope');
  assert.equal(await free(close('PR 1', 'Helped the buyer fill in the form.'), { Status: 'Open', lane_tag: 'CST' }), false); ok('"fill in" is not a tank fill');
  for (const w of ['pump timing fixed', 'valve closed on time', 'air cooler runs', 'racks live in production', 'hw_events flow', 'sensor reads']) assert.equal(await free(close('PR 1', w)), true, w);
  ok('each of Jason’s named triggers is in scope');
  assert.equal(await free({ 'Close Why': 'drain' }), false);
  assert.equal((await j({ Status: 'Closed' }, close('PR 1'))).applies, false); ok('only a write that closes an open loop is asked');

  const ex = '2026-12-28 (Jason): this loop is exempt from SOP 56c788ee because the rack has no telemetry by design.';
  assert((await j({ ...open, decision_log: [ex] }, close('PR 1'))).ok); ok('Jason’s logged exemption passes');
  assert(!(await j({ ...open, decision_log: [ex.replace('Jason', 'Kavin')] }, close('PR 1'))).ok); ok('nobody else’s exemption does');

  const was = async (id) => (id === 'LOOP-1-AAAA' ? '2026-12-28T09:00:00Z' : null);
  const deferred = { ...open, loop_id: 'LOOP-1-AAAA' };
  const doc = close('PR 1', 'Doc-only: a decision was taken.');
  assert.equal((await j(deferred, doc)).applies, false);
  v = await j(deferred, doc, 'refuse', held, was);
  assert(v.applies && !v.ok && v.refused_at === '2026-12-28T09:00:00Z'); ok('after a refusal a reworded or doc-only close is still judged');
  v = await j(deferred, close('hw_events row 72, live_natural'), 'refuse', held, was);
  assert(v.ok && /Not a clean first pass: a close of this loop was refused under this SOP on 2026-12-28/.test(v.line)); ok('a later pass says it was not a clean first pass');
  assert(/HUMAN OVERRIDE\. Closed by Destiny through the page after this rule refused a close on 2026-12-28\. Not a clean SOP pass\./.test(x.overrideLine('Destiny', 'the page', v.refused_at, NOW))); ok('a person’s close after a refusal is named a human override');
  assert.equal(x.addedExemption(open, { decision_log: [...open.decision_log, ex] }), ex);
  assert.equal(x.addedExemption({ ...open, decision_log: [ex] }, { decision_log: [ex, 'note'] }), null); ok('an exemption a write adds is seen, one already held is not');

  const W = '2026-12-28 (Genie, per Jason): measurement_only_waiver: LOOP-1-AAAA is measurement-only, no-code.';
  const meas = { ...open, loop_id: 'LOOP-1-AAAA', proof_id: 'EV-1-AAAA', decision_log: [W] };
  const yes = async () => true;
  const w = (b, f, ev = yes) => x.judge(b, f, held, 'refuse', NOW, never, ev);
  v = await w(meas, close('EV-1-AAAA'));
  assert(v.ok && /measurement-only waiver, proof EV-1-AAAA\. No vFarm row is named/.test(v.line)); ok('Jason’s waiver plus a live EV passes with no row and no PR');
  assert(!(await w(meas, close('EV-1-AAAA'), async () => false)).ok); ok('an EV that is not held and live does not');
  assert(!(await w({ ...meas, proof_id: '' }, close('EV-1-AAAA'))).ok); ok('nor a loop with no proof_id');
  assert(!(await w({ ...meas, decision_log: [W.replace('Jason', 'Kavin')] }, close('EV-1-AAAA'))).ok); ok('nobody else’s waiver counts');
  assert(!(await w({ ...meas, decision_log: [W.replace('LOOP-1-AAAA', 'LOOP-2-BBBB')] }, close('EV-1-AAAA'))).ok); ok('nor one naming another loop');
  assert(!(await w(meas, close('hw_events row 999'))).ok); ok('a named row that cannot be read still refuses');
  assert.equal(x.addedWaiver({ ...meas, decision_log: [] }, { decision_log: [W] }), W);
  assert.equal(x.addedWaiver(meas, { decision_log: [W, 'note'] }), null); ok('a waiver a write adds is seen, one already held is not');

  assert.deepEqual(x.rowRefs('hw_events 72 and log_excerpts request_id c693ee05; hw_events d272cd45-d3fe-4ab6-9193-97343cbe2cd3').map((r) => `${r.section}:${r.id}`),
    ['hw_events:72', 'log_excerpts:c693ee05', 'hw_events:d272cd45-d3fe-4ab6-9193-97343cbe2cd3']); ok('ids are read by integer, short id and uuid');

  if (!/@(127\.0\.0\.1|localhost)(:\d+)?\/\w+_test$/.test(realUrl)) { console.log(`\n${n} checks passed (lookup half skipped: no local _test database)`); return; }
  const { query } = require(path.join(DIST, 'server/src/pg'));
  await query(`CREATE TABLE IF NOT EXISTS engine_vfarm_history (section text, source_id text, farm_id text, device_id text, at timestamptz, row jsonb, synthetic boolean)`);
  await query(`DELETE FROM engine_vfarm_history WHERE farm_id = 'infra-test'`);
  const U = 'd272cd45-d3fe-4ab6-9193-97343cbe2cd3';
  const ins = `INSERT INTO engine_vfarm_history (section, source_id, farm_id, at, row, synthetic) VALUES ($1, $2, 'infra-test', '2026-12-15T09:53:16Z', $3::jsonb, $4)`;
  await query(ins, ['hw_events', U, JSON.stringify({ row_id: 990072 }), false]);
  await query(ins, ['log_excerpts', '990354', JSON.stringify({ request_id: 'b1645bb6-7e04-4a40-8c1d-4c9a0ce4d3ff' }), false]);
  await query(ins, ['hw_events', 'sim-1', JSON.stringify({ row_id: 990073 }), true]);
  for (const [section, id, want] of [['hw_events', U, 1], ['hw_events', '990072', 1], ['hw_events', 'd272cd45', 1], ['log_excerpts', '990354', 1], ['log_excerpts', 'b1645bb6', 1], ['log_excerpts', '990072', 0], ['hw_events', '990073', 0]])
    assert.equal(!!(await x.heldRow({ section, id })), !!want, `${section} ${id}`);
  await query(`DELETE FROM engine_vfarm_history WHERE farm_id = 'infra-test'`);
  ok('real lookup: by uuid, row_id, short id and request id; wrong section and simulated rows are not evidence');
  await query(`CREATE TABLE IF NOT EXISTS engine_mcp_writes (at timestamptz DEFAULT now(), natural_id text, outcome text, dry_run boolean, detail text)`);
  await query(`CREATE TABLE IF NOT EXISTS engine_events (at timestamptz DEFAULT now(), subject_id text, event_type text)`);
  for (const t of ['engine_mcp_writes', 'engine_events']) await query(`DELETE FROM ${t} WHERE ${t === 'engine_events' ? 'subject_id' : 'natural_id'} LIKE 'LOOP-INFRA-TEST%'`);
  const seed = (id, dry) => query(`INSERT INTO engine_mcp_writes (at, tool, arguments, digest, natural_id, outcome, dry_run, detail) VALUES ('2026-12-28T09:00:00Z', 'update_record', '{}', 'infra-test', $1, 'refused', $2, 'infra_evidence_missing: x')`, [id, dry])
    .catch(() => query(`INSERT INTO engine_mcp_writes (at, natural_id, outcome, dry_run, detail) VALUES ('2026-12-28T09:00:00Z', $1, 'refused', $2, 'infra_evidence_missing: x')`, [id, dry]));
  await seed('LOOP-INFRA-TEST-REAL', false);
  await seed('LOOP-INFRA-TEST-DRY', true);
  assert.equal(await x.refusedBefore('LOOP-INFRA-TEST-REAL'), '2026-12-28T09:00:00Z');
  assert.equal(await x.refusedBefore('LOOP-INFRA-TEST-DRY'), null);
  await query(`DELETE FROM engine_mcp_writes WHERE natural_id LIKE 'LOOP-INFRA-TEST%'`);
  ok('a refused real write is remembered, a dry run is not');
  console.log(`\n${n} checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
