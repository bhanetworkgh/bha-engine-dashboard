/**
 * update_records (30 Nov 2026, SOP 29477df9 "Genie Multi-Loop Writes", Jason in C0ASMPYQLG3 1795594306.198129):
 * preflight every loop, write only after a clean preflight, one line per loop, partial runs name the retries.
 * The pure parts, no database. Run with: npm run test:multi-loop-write
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const m = require(path.join(DIST, 'server/src/mcp/multiLoopTools'));
const { CHECKED, describe } = require(path.join(DIST, 'server/src/intentCheck'));
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };
const A = 'LOOP-1795565776402-MKBZ', B = 'LOOP-1792681313173-0SNO', C = 'LOOP-1795565649606-T3GE';
assert.deepEqual(m.targetsOf([A, ` ${B} `, C]), [A, B, C]); ok('targets are trimmed and kept in order');
assert.deepEqual(m.targetsOf(`${A}, ${B}`), [A, B]); ok('a comma or space separated string is read too');
assert.throws(() => m.targetsOf([A, A]), /Named more than once/); ok('a loop named twice is refused, never written twice');
assert.throws(() => m.targetsOf([A, 'DW-1795565776402-MKBZ']), /Not loop ids/); ok('a non-loop id is refused by name');
assert.throws(() => m.targetsOf([]), /required/); ok('an empty list is refused');
assert.throws(() => m.targetsOf(Array.from({ length: 26 }, (_, i) => `LOOP-17955657764${String(i).padStart(2, '0')}-MKBZ`)), /At most 25/); ok('more than 25 loops is refused');
assert.match(m.statusRefusal({ Status: 'Closed' }, {}), /Closed/); ok('a Closed loop fails the preflight');
assert.equal(m.statusRefusal({ Status: 'Closed' }, { Status: 'Open' }), null); ok('a change that sets Status (a reopen) passes');
assert.equal(m.statusRefusal({ Status: 'In Progress' }, { decision_log: ['x'] }), null); ok('an open loop passes');
const passed = (id, extra = {}) => ({ natural_id: id, preflight: 'passed', outcome: 'updated', audit_id: 1, ...extra });
assert.equal(m.runState([passed(A), passed(B)]), 'complete'); ok('every write landed is complete');
assert.equal(m.runState([passed(A), passed(B, { outcome: 'failed', reason: 'rejected_by_store', message: 'x' })]), 'partial'); ok('one failed write after a clean preflight is partial');
assert.equal(m.runState([passed(A, { outcome: 'not_written' }), { natural_id: B, preflight: 'failed', outcome: 'not_written', reason: 'not_permitted', message: 'no' }]), 'refused_preflight'); ok('one failed preflight refuses the whole run');
assert.equal(m.runState([passed(A, { outcome: 'not_written' })]), 'dry_run'); ok('checked and nothing written is a dry run');
const lines = m.reportLines([passed(A, { audit_id: 9001 }), passed(B, { outcome: 'failed', reason: 'rejected_by_store', message: 'boom' })]);
assert.equal(lines.length, 2); assert.match(lines[0], /audit 9001/); assert.match(lines[1], /write failed \(rejected_by_store\): boom/); ok('one line per loop: audit id on success, the error on failure');
assert.ok(CHECKED.includes('update_records')); ok("an agent's multi-loop write is intent-checked like update_record");
// 29 Dec 2026, INC-BAYS.AGENT-391: Genie sent natural_ids as JSON text. The check read it as no loops and refused
// Jason's CAB-02 safety rule twice, and the writer would have refused it too.
const asText = JSON.stringify([A, B, C]);
assert.deepEqual(m.targetsOf(asText), [A, B, C]); ok('a list sent as JSON text is read by the writer');
assert.throws(() => m.targetsOf('["LOOP-1795565776402-MKBZ",'), /Not loop ids/); ok('JSON text that does not parse is still refused');
const { targetsAtRisk } = require(path.join(DIST, 'server/src/writeReplay'));
assert.deepEqual(targetsAtRisk('update_records', { natural_ids: asText, fields: { Status: 'Open' } }), [A, B, C]); ok('a held overwrite sent as JSON text still names its records');
(async () => {
  // loopRow needs a database; without one the check's line names each loop as not found, which is enough here.
  const db = require(path.join(DIST, 'server/src/pg'));
  db.query = async () => ({ rows: [] });
  const line = await describe('update_records', { natural_ids: asText, append: { decision_log: 'x' } });
  assert.match(line, /^Make the same change on 3 loops: /);
  for (const id of [A, B, C]) assert.ok(line.includes(id), id);
  ok('the intent check is shown every loop of a list sent as JSON text');
  assert.equal(await describe('update_records', { natural_ids: '[broken', append: { decision_log: 'x' } }), null);
  ok('a list nobody can read is left to the writer to refuse, not judged as "0 loops"');
  console.log(`multi-loop-write: ${n} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
