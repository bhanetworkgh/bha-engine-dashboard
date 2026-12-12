// A loop closes itself once every decision in "Decisions Needed" is on record (12 Dec 2026, Jason on APA3). Pure.
const assert = require('assert');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const d = require(path.join(DIST, 'server/src/decisionClose.js'));
const g = require(path.join(DIST, 'server/src/writeGuards.js'));
let n = 0; const ok = (m) => { n += 1; console.log(`ok ${n} ${m}`); };
const TODAY = '2026-12-12';

const apa3 = {
  loop_id: 'LOOP-1796227558529-APA3',
  Status: 'Open',
  lane_tag: 'CST',
  'Assignee Slack User ID': 'U0AC6RFNP3P',
  decision_log: [
    '2026-12-04 (Destiny): EV-1796369637522-9HZ8 saved (live_natural).',
    '2026-12-11 (Ahad, test_forced): APA3 Fix 1, Checklist A. Rollback: revert commit eb4fe21.',
  ],
};

// 1. Nothing listed, nothing touched.
let s = d.stateOf(apa3, TODAY);
assert.deepStrictEqual(s.needed, []); assert.strictEqual(s.ready, false); assert.strictEqual(s.close, null);
ok('a loop with no Decisions Needed is never closed');

// 2. The list reads a list or a ";" string, numbered or bulleted, each name once.
assert.deepStrictEqual(d.neededOf({ 'Decisions Needed': '1. Fix 1; 2) Fix 2\n- Admin routes; fix 1' }), ['Fix 1', 'Fix 2', 'Admin routes']);
assert.deepStrictEqual(d.neededOf({ 'Decisions Needed': ['Fix 1', 'Scope'] }), ['Fix 1', 'Scope']);
ok('Decisions Needed reads as a list or a string');

const needed = { ...apa3, 'Decisions Needed': ['Fix 1', 'Fix 2', 'Admin routes', 'Scope'] };

// 3. Part-decided: names what is missing, does not close.
let f = { ...needed, decision_log: [...needed.decision_log, '2026-12-12 (Jason): DECISION Fix 1: approved; merge to main after CI, rollback eb4fe21.'] };
s = d.stateOf(f, TODAY);
assert.strictEqual(s.ready, false); assert.deepStrictEqual(s.missing, ['Fix 2', 'Admin routes', 'Scope']);
ok('a part-decided loop stays open and names the decisions still missing');

// 4. Only Jason or Destiny decide. A builder's DECISION line does not count.
f = { ...needed, decision_log: [...needed.decision_log, '2026-12-12 (Ahad): DECISION Fix 2: approved.'] };
assert.deepStrictEqual(d.stateOf(f, TODAY).missing, ['Fix 1', 'Fix 2', 'Admin routes', 'Scope']);
ok("a builder's own DECISION line is not a decision");

// 5. Genie writing for Jason counts; the newest entry for a name stands.
f = { ...needed, decision_log: [...needed.decision_log, '2026-12-12 (Genie, per Jason): DECISION Fix 2: rejected.', '2026-12-12 (Jason): DECISION fix 2: approved after all, PR #140.'] };
s = d.stateOf(f, TODAY);
assert.deepStrictEqual(s.missing, ['Fix 1', 'Admin routes', 'Scope']);
assert.strictEqual(s.decided[0].text, 'approved after all, PR #140.');
ok('"Genie, per Jason" counts, names match ignoring case, and the newest decision stands');

// 6. All decided: the close is ready and passes the one close-rationale rule.
const all = [
  '2026-12-12 (Jason): DECISION Fix 1: approved, merge to main, rollback eb4fe21.',
  '2026-12-12 (Jason): DECISION Fix 2: approved, PR #141 after Fix 1.',
  '2026-12-12 (Jason): DECISION Admin routes: option b, retire the two write routes.',
  '12 Dec 2026 (Destiny): DECISION Scope: in scope for APA3; nothing else carried.',
];
f = { ...needed, decision_log: [...needed.decision_log, ...all] };
s = d.stateOf(f, TODAY);
assert.strictEqual(s.ready, true); assert.deepStrictEqual(s.missing, []);
assert.strictEqual(s.close.Status, 'Closed');
assert.strictEqual(g.closeRationaleCheck(f, s.close), null);
assert(/eb4fe21/.test(s.close['Close Evidence']) && /#141/.test(s.close['Close Evidence']));
assert(/Fix 1 \(Jason, 2026-12-12\)/.test(s.close['Close Why']));
assert.strictEqual(s.close.decision_log.length, f.decision_log.length + 1);
assert(/\(engine, closed on decisions\)/.test(s.close.decision_log.at(-1)));
ok('every decision in: the close carries why, evidence and assumptions, and one dated engine entry');

// 7. No evidence in the decisions: the loop log's references are used; none anywhere blocks the close.
f = { ...needed, decision_log: ['2026-12-12 (Jason): DECISION Fix 1: yes.', '2026-12-12 (Jason): DECISION Fix 2: yes.', '2026-12-12 (Jason): DECISION Admin routes: leave.', '2026-12-12 (Jason): DECISION Scope: in.'] };
s = d.stateOf(f, TODAY);
assert.strictEqual(s.ready, false); assert(/Close Evidence/.test(s.blocked));
s = d.stateOf({ ...f, decision_log: ['2026-12-04 (Destiny): proof EV-1796369637522-9HZ8.', ...f.decision_log] }, TODAY);
assert.strictEqual(s.ready, true); assert(/EV-1796369637522-9HZ8/.test(s.close['Close Evidence']));
ok('no reference anywhere blocks the close; references on the log are used when the decisions name none');

// 8. A Closure Bar needs its own decision, met or changed.
const barred = { ...needed, 'Closure Bar': 'Both gaps fixed or ruled out, then Jason decides.', decision_log: [...needed.decision_log, ...all] };
s = d.stateOf(barred, TODAY);
assert.strictEqual(s.ready, false); assert.deepStrictEqual(s.missing, ['Closure Bar']);
s = d.stateOf({ ...barred, decision_log: [...barred.decision_log, '2026-12-12 (Jason): DECISION Closure Bar: met'] }, TODAY);
assert.strictEqual(s.ready, true); assert.strictEqual(s.close['Closure Bar Outcome'], 'met');
assert.strictEqual(g.closureBarCheck(barred, s.close), null);
s = d.stateOf({ ...barred, decision_log: [...barred.decision_log, '2026-12-12 (Jason): DECISION Closure Bar: the admin routes are out of scope, so the bar is the two fixes only.'] }, TODAY);
assert.strictEqual(s.close['Closure Bar Outcome'], 'changed'); assert.strictEqual(g.closureBarCheck(barred, s.close), null);
ok('a Closure Bar is answered by its own decision, met or changed');

// 9. A watched builder's loop needs the proof type, as every close of theirs does.
const kavin = { ...needed, 'Assignee Slack User ID': 'U0BNQGG020Y', decision_log: [...all] };
s = d.stateOf(kavin, TODAY);
assert.strictEqual(s.ready, false); assert(/proof type/.test(s.blocked));
s = d.stateOf({ ...kavin, decision_log: [...all, '2026-12-12 (Kavin): proof live_natural, EV-1796000000000-ABCD.'] }, TODAY);
assert.strictEqual(s.ready, true);
ok("a watched builder's loop closes only with the proof type on record");

// 10. Already closed: nothing to do.
s = d.stateOf({ ...f, Status: 'Closed', decision_log: [...needed.decision_log, ...all] }, TODAY);
assert.strictEqual(s.ready, false); assert.strictEqual(s.close, null);
ok('a closed loop is left alone');

// 11. The summary a write answers with.
const sum = d.summary(d.stateOf({ ...needed, decision_log: [...needed.decision_log, all[0]] }, TODAY));
assert.deepStrictEqual(sum, { needed: ['Fix 1', 'Fix 2', 'Admin routes', 'Scope'], decided: ['Fix 1 (Jason, 2026-12-12)'], missing: ['Fix 2', 'Admin routes', 'Scope'], closed: false });
ok('the answer says what is decided and what is missing');

// 12. Only a write that adds a decision or changes the list can close a loop.
assert.strictEqual(d.triggers({ Status: 'Open' }), false);
assert.strictEqual(d.triggers({ decision_log: ['2026-12-12 (Ahad): note.'] }), false);
assert.strictEqual(d.triggers({ decision_log: ['x', all[0]] }), true);
assert.strictEqual(d.triggers({ 'Decisions Needed': ['Fix 1'] }), true);
ok('a reopen or an ordinary note never triggers a close; a decision or a changed list does');

console.log(`\n${n} checks passed`);
