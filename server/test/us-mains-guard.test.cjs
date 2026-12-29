/*
 * The US mains guard (29 Dec 2026; Jason, C0ASMPYQLG3 1798567319.505449). Pure: no database, no network.
 * Prints "N us-mains-guard checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const { infraGate } = require(path.join(DIST, 'server/src/infraGate.js'));
const build = require(path.join(DIST, 'server/src/buildRecordGates.js'));
const g = require(path.join(DIST, 'server/src/usMainsGuard.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const GATE = g.GATE_LOOP;
const us = (part_id, over = {}) => ({ part_id, purchaser_country: 'US', receiver_country: 'US', mains_connected: true, farm_country: 'US', ...over });
const ALL = g.PARTS.map((p) => us(p));
const held = { loop_id: GATE, Status: 'In Progress', decision_log: [] };

let v = g.judge(GATE, held, { us_mains_parts: ALL }, held);
assert.equal(v.ok, true); assert.equal(v.asked, true);
assert.equal(g.judge(GATE, { ...held, us_mains_parts: ALL }, { Status: 'Closed' }, held).ok, true);
ok('all five bought and received in the US passes, and the gate can close');

const india = ALL.map((p) => (p.part_id === 'fan' ? us('fan', { purchaser_country: 'IN' }) : p));
v = g.judge(GATE, held, { us_mains_parts: india }, held);
assert.equal(v.ok, false); assert.equal(v.reason, 'us_mains_non_us'); assert.match(v.message, /fan: purchaser_country is IN, not US/);
assert.equal(g.judge(GATE, held, { us_mains_parts: [us('pump', { receiver_country: 'IN' })] }, held).reason, 'us_mains_non_us');
assert.equal(g.judge('LOOP-OTHER', null, { us_mains_parts: [us('pump', { purchaser_country: 'IN' })] }, held).reason, 'us_mains_non_us');
ok('any non-US purchaser or receiver is refused, on the gate or another loop');

const line = (who) => `2027-01-02 (${who}): DECISION US_MAINS_SPEC_CHANGE: parts ship from the India hub with US certification, successor gate to follow`;
const one = { ...held, decision_log: [line('Jason')] };
assert.equal(g.judge(GATE, one, { us_mains_parts: india }, one).ok, false);
const both = { ...held, decision_log: [line('Jason'), line('Destiny')] };
assert.equal(g.judge(GATE, both, { us_mains_parts: india }, both).ok, true);
assert.equal(g.judge(GATE, held, { us_mains_parts: india, decision_log: both.decision_log }, held).ok, false);
assert.equal(g.specChanged({ decision_log: [line('Jason'), line('Jegan')] }), false);
ok('a non-US part passes only with the spec change already logged by both Jason and Destiny');

assert.equal(g.judge(GATE, held, { Status: 'Closed' }, held).reason, 'us_mains_parts_missing');
v = g.judge(GATE, { ...held, us_mains_parts: ALL.slice(0, 4) }, { Status: 'Closed' }, held);
assert.equal(v.ok, false); assert.match(v.message, /fan is not listed/);
ok('the gate cannot close without all five parts on record');

assert.equal(g.judge(GATE, held, { us_mains_parts: [us('pump', { farm_country: 'IN' })] }, held).reason, 'us_mains_parts_invalid');
assert.equal(g.judge(GATE, held, { us_mains_parts: [us('pump', { mains_connected: false })] }, held).ok, false);
assert.equal(g.judge(GATE, held, { us_mains_parts: [us('heater')] }, held).ok, false);
assert.equal(g.judge(GATE, held, { us_mains_parts: [us('pump', { purchaser_country: 'usa' })] }, held).ok, false);
assert.equal(g.judge('LOOP-IN', null, { us_mains_parts: [us('fan', { farm_country: 'IN', purchaser_country: 'IN', receiver_country: 'IN' })] }, held).ok, true);
ok('the gate takes only US mains parts; an India farm loop is not held to the US rule');

assert.equal(g.judge(GATE, held, { 'Due Date': '2027-01-08' }, held).asked, false);
assert.equal(g.judge('LOOP-OTHER', {}, { Status: 'Closed' }, held).asked, false);
ok('other edits and other loops are untouched');

(async () => {
  const bad = { us_mains_parts: [us('pump', { receiver_country: 'IN' })] };
  await assert.rejects(infraGate('api:loops', held, bad, GATE), /us_mains_non_us/);
  await assert.rejects(infraGate('ui:loops', held, { ...held, Status: 'Closed' }, GATE), /us_mains_parts_missing/);
  const r = await build.onUpdate('loops', held, bad, GATE, 'U0AEW3TBYH1', { dry_run: true });
  assert.equal(r.ok, false); assert.equal(r.gate, 'US_MAINS');
  assert.equal((await build.onUpdate('loops', held, { us_mains_parts: ALL }, GATE, 'U0AEW3TBYH1', { dry_run: true })).ok, true);
  ok('the write doors refuse it too: create/update_record and every closing door');
  console.log(`${passed} us-mains-guard checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
