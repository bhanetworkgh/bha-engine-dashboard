/*
 * The Milestone model's rules (12 Dec 2026, Destiny; Jason on RXRS, C0ASMPYQLG3 1797033067.209039). Pure: no database.
 * The store functions run against a small fake database handle.
 *
 * Run with:  npm run test:milestones
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const m = require(path.join(DIST, 'server/src/milestones.js'));
let c = 0;
const ok = (x) => { c += 1; console.log('  ok  ' + x); };

assert.deepEqual([...m.STATUSES], ['planned', 'at_risk', 'met', 'missed', 'dropped']);
ok('exactly the five stored statuses; on_pace and overdue are not among them');

const base = { name: 'RXRS milestone model live', type: 'runway_deliverable', owner: 'U0AEW3TBYH1', target_date: '2026-12-17', linked_loops: ['LOOP-1796928375588-RXRS'], proof_condition: 'RXRS Closed with an EV record of a real production run' };
const good = m.checkCreate(base);
assert.equal(good.ok, true);
assert.equal(good.value.proposed_ns, true, 'a new date is a proposal until a person confirms it');
assert.equal(m.checkCreate({ ...base, proposed_ns: false }).value.proposed_ns, false);
assert.equal(m.checkCreate({ ...base, target_date: undefined }).reason, 'target_required');
assert.equal(m.checkCreate({ ...base, owner: '' }).reason, 'owner_required');
assert.equal(m.checkCreate({ ...base, target_date: '2026-02-30' }).reason, 'bad_target');
assert.equal(m.checkCreate({ ...base, type: 'wish' }).reason, 'bad_type');
assert.equal(m.checkCreate({ ...base, window_start: '2026-12-01', window_end: '2026-12-02' }).reason, 'bad_target');
assert.equal(m.checkCreate({ ...base, target_date: undefined, window_start: '2026-12-09', window_end: '2026-12-01' }).reason, 'bad_target');
assert.equal(m.checkCreate({ ...base, target_date: undefined, window_start: '2026-12-01', window_end: '2026-12-09' }).value.target.kind, 'window');
assert.equal(m.checkCreate({ ...base, linked_loops: ['nope'] }).reason, 'bad_links');
assert.equal(m.checkCreate({ ...base, gate_id: 'OTHER' }).reason, 'bad_gate');
assert.equal(m.checkCreate({ ...base, proof_condition: undefined }).reason, 'proof_condition_required');
assert.equal(m.checkCreate({ ...base, proof_condition: 'done' }).reason, 'proof_condition_required');
assert.equal(m.checkCreate({ ...base, type: 'pilot_gate', target_date: undefined, window_start: '2026-12-01', window_end: '2026-12-09' }).reason, 'one_date_required');
ok('a milestone needs a name, type, owner, a real target and a proof condition; a pilot gate takes one date; links and gate ids are checked');

assert.equal(m.mayChange('U0AEW3TBYH1', 'UOWNER0001'), true);
assert.equal(m.mayChange('U0A9V97949F', 'UOWNER0001'), true);
assert.equal(m.mayChange('UOWNER0001', 'UOWNER0001'), true);
assert.equal(m.mayChange('UOTHER0001', 'UOWNER0001'), false);
ok('Destiny, Jason and the owner may change a milestone; nobody else');

const closed = { loop_id: 'LOOP-1-AAAA', status: 'Closed', updated_at: '2026-12-10', has_proof: true };
assert.equal(m.proofCheck(['LOOP-1-AAAA'], [closed]).ok, true);
assert.equal(m.proofCheck([], []).ok, false, 'no linked loop is no proof');
assert.match(m.proofCheck(['LOOP-1-AAAA'], [{ ...closed, status: 'In Progress' }]).missing[0], /In Progress/);
assert.match(m.proofCheck(['LOOP-1-AAAA'], [{ ...closed, has_proof: false }]).missing[0], /no evidence with a proof_type/);
assert.match(m.proofCheck(['LOOP-9-ZZZZ'], [closed]).missing[0], /not found/);
ok('met needs every linked loop Closed with evidence carrying a proof_type');

const okProof = { ok: true, missing: [] };
const badProof = { ok: false, missing: ['LOOP-1-AAAA is Open'] };
assert.equal(m.checkStatus('planned', 'met', null, badProof).reason, 'proof_required');
assert.equal(m.checkStatus('planned', 'met', null, okProof).ok, true);
assert.equal(m.checkStatus('planned', 'at_risk', 'short', null).reason, 'reason_required');
assert.equal(m.checkStatus('planned', 'at_risk', 'the linked loop has been quiet for ten days', null).ok, true);
assert.equal(m.checkStatus('planned', 'dropped', '', null).reason, 'reason_required');
assert.equal(m.checkStatus('planned', 'missed', '', null).reason, 'reason_required');
assert.equal(m.checkStatus('planned', 'on_pace', 'x', null).reason, 'bad_status', 'on_pace is derived, never stored');
assert.equal(m.checkStatus('planned', 'overdue', 'x', null).reason, 'bad_status');
assert.equal(m.checkStatus('planned', 'planned', null, null).reason, 'no_change');
assert.equal(m.checkStatus('dropped', 'planned', null, null).reason, 'dropped_is_final');
ok('status rules: met needs proof, at_risk/missed/dropped need a reason, on_pace and overdue are refused as stored values, dropped is final');

const ms = { status: 'planned', target_kind: 'date', target_date: '2026-12-17', window_end: null, status_reason: null };
const fresh = { loop_id: 'L', status: 'In Progress', updated_at: '2026-12-11T10:00:00Z', has_proof: false };
const stale = { loop_id: 'L2', status: 'Open', updated_at: '2026-12-01T10:00:00Z', has_proof: false };
assert.equal(m.derive(ms, [fresh], '2026-12-12').position, 'on_pace');
const d = m.derive(ms, [fresh, stale], '2026-12-12');
assert.equal(d.position, 'at_risk');
assert.deepEqual(d.stalled_loops, ['L2']);
assert.equal(m.derive(ms, [fresh], '2026-12-18').position, 'overdue');
assert.equal(m.derive({ ...ms, status: 'met' }, [], '2026-12-30').position, 'done');
assert.equal(m.derive({ ...ms, status: 'missed', status_reason: 'it passed without proof' }, [], '2026-12-30').position, 'ended');
assert.equal(m.derive({ ...ms, status: 'at_risk', status_reason: 'owner judges the date unlikely' }, [fresh], '2026-12-12').position, 'at_risk');
assert.equal(m.derive({ ...ms, target_kind: 'window', target_date: null, window_end: '2026-12-20' }, [fresh], '2026-12-14').position, 'on_pace');
assert.equal(m.derive(ms, [fresh], '2026-12-12').days_to_target, 5);
ok('on_pace, at_risk (stalled loop 7+ days) and overdue are derived at read, never stored; a window ends on its last day');

const row = (o) => ({ milestone_id: 'MS-1-AAAA', name: 'x gate', type: 'pilot_gate', gate_id: null, owner_slack_id: 'U0AEW3TBYH1', linked_loops: ['LOOP-1-AAAA'], status: 'planned', proof_condition: 'a real record that shows it passed', ...o });
const g = m.gaps([row({ gate_id: 'STAGE1_PASSED' })]);
assert.deepEqual(g.map((x) => `${x.kind}:${x.ref}`), ['gate_without_milestone:CHARGE_GATE_OPEN']);
const g2 = m.gaps([row({ gate_id: 'STAGE1_PASSED' }), row({ milestone_id: 'MS-2-BBBB', gate_id: 'CHARGE_GATE_OPEN', linked_loops: [] }), row({ milestone_id: 'MS-3-CCCC', type: 'runway_deliverable', linked_loops: [] })]);
assert.deepEqual(g2.map((x) => `${x.kind}:${x.ref}`), ['no_linked_loop:MS-2-BBBB']);
assert.equal(m.gaps([row({ gate_id: 'STAGE1_PASSED', status: 'dropped' })]).length, 2, 'a dropped milestone no longer stands for its gate');
assert.deepEqual(m.gaps([row({ gate_id: 'STAGE1_PASSED', proof_condition: null }), row({ gate_id: 'CHARGE_GATE_OPEN' })]).map((x) => x.kind), ['no_proof_condition']);
ok('the gap list names each Income Board gate with no milestone, and each pilot gate or commitment with no owner or no linked loop');

/* ---- the store, against a fake database handle ---- */
function fakeDb() {
  const state = { ms: new Map(), hist: [] };
  const mk = (r) => ({ ...r });
  return {
    state,
    async query(sql, vals = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT milestone_id, status FROM engine_milestones WHERE lower(name)')) {
        const r = [...state.ms.values()].find((x) => x.name.toLowerCase() === vals[0].toLowerCase());
        return { rows: r ? [{ milestone_id: r.milestone_id, status: r.status }] : [], rowCount: r ? 1 : 0 };
      }
      if (s.startsWith('SELECT milestone_id FROM engine_milestones WHERE gate_id')) {
        const r = [...state.ms.values()].find((x) => x.gate_id === vals[0] && x.status !== 'dropped');
        return { rows: r ? [{ milestone_id: r.milestone_id }] : [], rowCount: r ? 1 : 0 };
      }
      if (s.startsWith('SELECT DISTINCT natural_id AS n FROM engine_loops')) return { rows: vals[0].filter((l) => l !== 'LOOP-0-GONE').map((n) => ({ n })), rowCount: 1 };
      if (s.startsWith('INSERT INTO engine_milestones ')) {
        const [id, name, type, gate_id, target_kind, target_date, window_start, window_end, owner, loops, watches, proposed_ns, by, proof_condition] = vals;
        state.ms.set(id, { milestone_id: id, name, type, gate_id, target_kind, target_date, window_start, window_end, owner_slack_id: owner, linked_loops: loops, linked_watches: watches, status: 'planned', status_reason: null, proposed_ns, created_by: by, proof_condition });
        return { rows: [], rowCount: 1 };
      }
      if (s.startsWith('INSERT INTO engine_milestone_history')) { state.hist.push({ id: vals[0], by: vals[1], change: vals[2], from: JSON.parse(vals[3]), to: JSON.parse(vals[4]), reason: vals[5] }); return { rows: [], rowCount: 1 }; }
      if (s.includes('FROM engine_milestones WHERE milestone_id = $1')) { const r = state.ms.get(vals[0]); return { rows: r ? [mk(r)] : [], rowCount: r ? 1 : 0 }; }
      if (s.startsWith('SELECT l.natural_id AS loop_id')) return { rows: state.loops || [], rowCount: (state.loops || []).length };
      if (s.startsWith('UPDATE engine_milestones SET') && s.includes('array_append')) { const r = state.ms.get(vals[0]); r.linked_loops = [...r.linked_loops, vals[1]]; return { rows: [], rowCount: 1 }; }
      if (s.startsWith('UPDATE engine_milestones SET') && s.includes('array_remove')) { const r = state.ms.get(vals[0]); r.linked_loops = r.linked_loops.filter((x) => x !== vals[1]); return { rows: [], rowCount: 1 }; }
      if (s.startsWith('UPDATE engine_milestones SET')) {
        const r = state.ms.get(vals[0]);
        const cols = [...s.matchAll(/(\w+) = \$(\d+)/g)];
        for (const [, col, n] of cols) r[col] = vals[Number(n) - 1];
        return { rows: [], rowCount: 1 };
      }
      throw new Error('fake db: unhandled ' + s.slice(0, 80));
    },
  };
}

(async () => {
  const db = fakeDb();
  const D = 'U0AEW3TBYH1';
  const made = await m.create({ checked: good.value, by: D, auditId: 7 }, db);
  assert.equal(made.ok, true);
  const id = made.milestone.milestone_id;
  assert.match(id, /^MS-\d+-[A-Z0-9]{4}$/);
  assert.equal(made.milestone.status, 'planned');
  assert.equal(db.state.hist[0].change, 'created');
  assert.equal((await m.create({ checked: good.value, by: D, auditId: 8 }, db)).reason, 'possible_duplicate');
  assert.equal((await m.create({ checked: { ...good.value, name: 'Someone elses milestone' }, by: 'UOTHER0001', auditId: 9 }, db)).reason, 'not_permitted');
  assert.equal((await m.create({ checked: { ...good.value, name: 'Gone loop milestone', loops: ['LOOP-0-GONE'] }, by: D, auditId: 9 }, db)).reason, 'loop_not_found');
  ok('create writes the row and one history line, refuses a duplicate name, a stranger and a loop that does not exist');

  const slip = await m.update({ milestone_id: id, by: D, auditId: 10, target_date: '2026-12-19' }, db);
  assert.equal(slip.reason, 'reason_required', 'a slip needs its reason');
  const slipped = await m.update({ milestone_id: id, by: D, auditId: 11, target_date: '2026-12-19', reason: 'UMP6 burn-in took the days we planned for this' }, db);
  assert.equal(slipped.ok, true);
  assert.match(slipped.changes[0], /2026-12-17 -> 2026-12-19 \(a slip\)/);
  const h = db.state.hist.find((x) => x.change === 'target');
  assert.deepEqual(h.from, { kind: 'date', date: '2026-12-17' });
  assert.deepEqual(h.to, { kind: 'date', date: '2026-12-19' });
  ok('a changed target is a slip: it needs a reason and lands in date history with from and to');

  db.state.loops = [{ loop_id: 'LOOP-1796928375588-RXRS', status: 'In Progress', updated_at: '2026-12-11', has_proof: false }];
  assert.equal((await m.update({ milestone_id: id, by: D, auditId: 12, status: 'met' }, db)).reason, 'proof_required');
  assert.equal(db.state.ms.get(id).status, 'planned', 'a refused met writes nothing');
  assert.equal((await m.update({ milestone_id: id, by: D, auditId: 13, status: 'at_risk' }, db)).reason, 'reason_required');
  assert.equal((await m.update({ milestone_id: id, by: 'UOTHER0001', auditId: 13, status: 'at_risk', reason: 'stranger judging the date' }, db)).reason, 'not_permitted');
  db.state.loops = [{ loop_id: 'LOOP-1796928375588-RXRS', status: 'Closed', updated_at: '2026-12-16', has_proof: true }];
  const met = await m.update({ milestone_id: id, by: D, auditId: 14, status: 'met' }, db);
  assert.equal(met.ok, true);
  assert.equal(db.state.ms.get(id).status, 'met');
  ok('met is refused until the linked loop is Closed with a proof_type, then accepted; a stranger cannot change it');

  const bare = (await m.create({ checked: { ...good.value, name: 'Made before proof conditions' }, by: D, auditId: 14 }, db)).milestone.milestone_id;
  db.state.ms.get(bare).proof_condition = null;
  assert.equal((await m.update({ milestone_id: bare, by: D, auditId: 14, target_date: '2026-12-24', reason: 'moved with the RXRS plan of 22 Dec' }, db)).reason, 'proof_condition_required');
  assert.equal((await m.update({ milestone_id: bare, by: D, auditId: 14, target_date: '2026-12-24', reason: 'moved with the RXRS plan of 22 Dec', proof_condition: 'RXRS Closed with an EV record' }, db)).ok, true);
  ok('an older milestone with no proof condition cannot be changed until one is written');

  const risk = await m.create({ checked: { ...good.value, name: 'Second milestone for risk' }, by: D, auditId: 15 }, db);
  const rid = risk.milestone.milestone_id;
  const dropped = await m.update({ milestone_id: rid, by: D, auditId: 16, status: 'dropped', reason: 'Jason ruled this no longer applies on 12 Dec' }, db);
  assert.equal(dropped.ok, true);
  assert.equal((await m.update({ milestone_id: rid, by: D, auditId: 17, status: 'planned' }, db)).reason, 'dropped_is_final');
  ok('dropped needs a reason and is final');

  const third = await m.create({ checked: { ...good.value, name: 'Third milestone to link', loops: [] }, by: D, auditId: 18 }, db);
  const tid = third.milestone.milestone_id;
  const added = await m.link({ milestone_id: tid, id: 'LOOP-1796547670000-SG2N', action: 'add', by: D, auditId: 19 }, db);
  assert.equal(added.ok, true);
  assert.deepEqual(added.milestone.linked_loops, ['LOOP-1796547670000-SG2N']);
  assert.equal((await m.link({ milestone_id: tid, id: 'LOOP-1796547670000-SG2N', action: 'add', by: D, auditId: 20 }, db)).reason, 'no_change');
  assert.equal((await m.link({ milestone_id: tid, id: 'LOOP-1796547670000-SG2N', action: 'remove', by: D, auditId: 21 }, db)).reason, 'reason_required');
  assert.equal((await m.link({ milestone_id: tid, id: 'LOOP-0-GONE', action: 'add', by: D, auditId: 22 }, db)).reason, 'loop_not_found');
  assert.equal((await m.link({ milestone_id: tid, id: 'not-an-id', action: 'add', by: D, auditId: 22 }, db)).reason, 'bad_links');
  ok('link adds an existing id once, refuses a bad or repeated id, and a removal needs a reason');

  console.log(`\n${c} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
