// OERU on the dashboard's own close (11 Dec 2026, Jason, LOOP-1796991238287-OERU).
// A close from the page needs why, evidence and assumptions, the one rule the MCP write path holds.
// proof type: test_forced (pure function; the GUI press is the live_natural proof still owed).
const assert = require('node:assert');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const loops = require(path.join(DIST, 'server/src/loops.js'));
let n = 0;
const ok = (name, fn) => { fn(); n += 1; console.log(`ok ${n} ${name}`); };
const open = { Status: 'Open', decision_log: ['2026-12-01 (x): earlier'] };
const closing = { Status: 'Closed' };
const full = { why: 'Fixed in 5a2f7a95 and read back, so the loop is done.', evidence: 'EV-1796990162977-99MP', assumptions: 'none' };

ok('a bare close is refused close_rationale_missing and names all three', () => {
  const r = loops.closeRationaleFields(open, closing, undefined);
  assert.ok(r && r.refusal.startsWith('close_rationale_missing'));
  for (const w of ['Close Why', 'Close Evidence', 'Close Assumptions']) assert.ok(r.refusal.includes(w), w);
});
ok('a close missing only the evidence names only the evidence', () => {
  const r = loops.closeRationaleFields(open, closing, { ...full, evidence: 'it is fine' });
  assert.ok(r.refusal.includes('Close Evidence') && !r.refusal.includes('Close Why') && !r.refusal.includes('Close Assumptions'));
});
ok('a short why is refused', () => {
  const r = loops.closeRationaleFields(open, closing, { ...full, why: 'done' });
  assert.ok(r.refusal.includes('Close Why'));
});
ok('a full close passes, stores the three fields and a decision line', () => {
  const r = loops.closeRationaleFields(open, closing, full);
  assert.ok(!('refusal' in r));
  assert.strictEqual(r.fields['Close Evidence'], 'EV-1796990162977-99MP');
  const line = r.entry('destiny@bhanetwork.org');
  assert.ok(line.includes('Why:') && line.includes('Evidence:') && line.includes('Assumptions:'));
  assert.strictEqual(loops.withDecision(open.decision_log, line).length, 2);
});
ok('not a close: reopening, a title edit, or closing an already closed loop need nothing', () => {
  assert.strictEqual(loops.closeRationaleFields({ Status: 'Closed' }, { Status: 'Open' }), null);
  assert.strictEqual(loops.closeRationaleFields(open, { What: 'new title' }), null);
  assert.strictEqual(loops.closeRationaleFields({ Status: 'Closed' }, { Status: 'Closed' }), null);
});
ok('decision log: text becomes the first item, nothing becomes one item', () => {
  assert.deepStrictEqual(loops.withDecision('old', 'new'), ['old', 'new']);
  assert.deepStrictEqual(loops.withDecision(undefined, 'new'), ['new']);
});
console.log(`dashboard-close: ${n} checks passed`);
