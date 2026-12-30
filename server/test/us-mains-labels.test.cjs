/*
 * The US mains label guard (30 Dec 2026; Jason, C0ASMPYQLG3 1798572429.282409). No real database: pg is stood in.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const db = { evidence: [], checks: [] };
const query = async (sql) => ({ rows: /FROM engine_evidence/.test(sql) ? db.evidence : /document_claims_checked|FROM engine_events/.test(sql) ? db.checks : [] });
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query, withTransaction: async (fn) => fn({ query }) } };
const { infraGate } = require(path.join(DIST, 'server/src/infraGate.js'));
const build = require(path.join(DIST, 'server/src/buildRecordGates.js'));
const g = require(path.join(DIST, 'server/src/usMainsLabels.js'));
const GATE = 'LOOP-1795457002058-DGQ6';
const PARTS = ['pump', 'light', 'psu_12v', 'pi_supply', 'fan'];

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const LABELS = PARTS.map((p, i) => ({ part_id: p, evidence_id: `EV-${i}`, volts: p === 'psu_12v' || p === 'pi_supply' ? '100-240' : '120', hz: p === 'psu_12v' || p === 'pi_supply' ? '50/60' : '60', ...(p === 'light' ? { mark: 'ETL' } : {}) }));
const PHOTOS = LABELS.map((l) => ({ evidence_id: l.evidence_id, loop_id: GATE, content_type: 'image/jpeg', test: false, replaced: false, passed: [`the label reads ${l.volts} V and ${l.hz} Hz`, 'it carries the ETL mark'] }));
const problems = (labels, photos) => g.judge(labels, photos).problems.join(' | ');

assert.equal(g.judge(LABELS, PHOTOS).ok, true);
ok('five checked label photos pass, ranges such as 100-240 and 50/60 included');

assert.match(problems(undefined, []), /pump: no label photo listed.*fan: no label photo listed/);
assert.match(problems(LABELS.slice(0, 4), PHOTOS), /fan: no label photo listed/);
const set = (part, over) => LABELS.map((l) => (l.part_id === part ? { ...l, ...over } : l));
assert.match(problems(set('pump', { hz: '50' }), PHOTOS), /pump: hz "50" does not include 60/);
assert.match(problems(set('light', { mark: 'CE' }), PHOTOS), /mark must be ETL or UL/);
assert.match(problems(set('fan', { volts: '220' }), PHOTOS), /fan: volts "220" does not cover 120/);
assert.match(problems(set('fan', { evidence_id: 'EV-0' }), PHOTOS), /already used for another part/);
ok('a missing part, 50 Hz only, no ETL or UL mark, 220 V and a reused photo are each refused');

const photo = (over) => PHOTOS.map((p, i) => (i === 0 ? { ...p, ...over } : p));
assert.match(problems(LABELS, PHOTOS.slice(1)), /EV-0 is not in the evidence store/);
assert.match(problems(LABELS, photo({ content_type: 'application/pdf' })), /is not a photo/);
assert.match(problems(LABELS, photo({ test: true })), /test record/);
assert.match(problems(LABELS, photo({ replaced: true })), /replaced/);
assert.match(problems(LABELS, photo({ loop_id: null })), /not filed on/);
assert.match(problems(LABELS, photo({ passed: null })), /has not been checked/);
assert.match(problems(LABELS, photo({ passed: ['a label is visible'] })), /did not pass a statement naming the volts/);
assert.match(problems(LABELS, photo({ passed: ['the label reads 1200 V and 160 Hz'] })), /did not pass a statement naming the hz/);
ok('the photo must be real, filed on the gate and checked for the readings typed');

const line = (who) => `2027-01-08 (${who}): DECISION US_MAINS_GATE: PASSED`;
const parts = PARTS.map((part_id) => ({ part_id, purchaser_country: 'US', receiver_country: 'US', mains_connected: true, farm_country: 'US' }));
const held = { loop_id: GATE, Status: 'In Progress', us_mains_parts: parts, decision_log: ['2026-12-29 (Destiny): DGQ6 stays NOT PASSED until the labels are on it.'] };
assert.equal(g.passing(GATE, held, { Status: 'Closed' }), true);
assert.equal(g.passing(GATE, held, { us_mains_gate: 'PASSED' }), true);
assert.equal(g.passing(GATE, held, { decision_log: [...held.decision_log, line('Destiny')] }), true);
assert.equal(g.passing(GATE, held, { decision_log: [...held.decision_log, line('Jegan')] }), false);
assert.equal(g.passing(GATE, held, { decision_log: [...held.decision_log, '2027-01-02 (Destiny): gate NOT PASSED, pump photo missing'] }), false);
assert.equal(g.passing(GATE, held, { 'Due Date': '2027-01-09' }), false);
assert.equal(g.passing('LOOP-OTHER', {}, { Status: 'Closed' }), false);
ok('closing, us_mains_gate PASSED and a PASSED decision are the gate passing; ordinary edits are not');

(async () => {
  await assert.rejects(infraGate('api:loops', held, { ...held, us_mains_gate: 'PASSED' }, GATE), /us_mains_labels_missing/);
  await assert.rejects(infraGate('ui:loops', held, { ...held, Status: 'Closed' }, GATE), /us_mains_labels_missing/);
  const r = await build.onUpdate('loops', held, { us_mains_gate: 'PASSED' }, GATE, 'U0AEW3TBYH1', { dry_run: true });
  assert.equal(r.ok, false); assert.equal(r.reason, 'us_mains_labels_missing');
  db.evidence = PHOTOS.map(({ passed: _p, ...p }) => p);
  db.checks = [{ detail: { kind: 'media', statements: PHOTOS.flatMap((p) => p.passed.map((s) => ({ file: p.evidence_id, says: s, outcome: 'pass' }))) } }];
  const yes = await build.onUpdate('loops', held, { us_mains_gate: 'PASSED', us_mains_labels: LABELS }, GATE, 'U0AEW3TBYH1', { dry_run: true });
  assert.equal(yes.ok, true);
  ok('the write doors refuse an unlabelled pass and let a checked one through');
  console.log(`${passed} us-mains-labels checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
