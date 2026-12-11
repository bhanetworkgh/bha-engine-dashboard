// OERU: a loop closes with its why, evidence and assumptions. Pure checks, no database.
const assert = require('assert');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const g = require(path.join(DIST, 'server/src/writeGuards.js'));
let n = 0; const ok = (m) => { n += 1; console.log(`ok ${n} ${m}`); };
const open = { Status: 'In Progress' };
const full = { Status: 'Closed', 'Close Why': 'Both conditions met on the evidence, closed by Jegan.', 'Close Evidence': 'EV-1796990162977-99MP, PR #74', 'Close Assumptions': 'f9cb541f is the only drain rule; wet_loop disabled' };

assert.strictEqual(g.closeRationaleCheck(open, { Status: 'In Progress' }), null); ok('a non-closing write is not asked');
assert.strictEqual(g.closeRationaleCheck({ Status: 'Closed' }, { Status: 'Closed' }), null); ok('a loop already closed is not asked again');
assert.strictEqual(g.closeRationaleCheck(open, full), null); ok('a full rationale passes');
let m = g.closeRationaleCheck(open, { Status: 'Closed' });
assert(m && /Close Why/.test(m) && /Close Evidence/.test(m) && /Close Assumptions/.test(m)); ok('a bare close names all three missing');
m = g.closeRationaleCheck(open, { ...full, 'Close Why': 'done' });
assert(m && /Close Why/.test(m) && !/Close Evidence/.test(m)); ok('a short why is refused');
m = g.closeRationaleCheck(open, { ...full, 'Close Evidence': 'it works now' });
assert(m && /Close Evidence/.test(m)); ok('evidence with nothing to open is refused');
m = g.closeRationaleCheck(open, { ...full, 'Close Assumptions': '' });
assert(m && /Close Assumptions/.test(m)); ok('assumptions may not be left out');
assert.strictEqual(g.closeRationaleCheck(open, { ...full, 'Close Assumptions': 'none' }), null); ok('"none" is an answer');
for (const ev of ['audit 12850', 'execution 148402', 'INC-GENIE.FRONTDOOR-101', 'LOOP-1796146396953-36AL', 'https://github.com/bhanetworkgh/genie/pull/72', 'commit 845245c55e96', 'PR #79']) {
  assert.strictEqual(g.closeRationaleCheck(open, { ...full, 'Close Evidence': ev }), null, ev);
}
ok('every reference shape counts');
assert.strictEqual(g.closeRationaleCheck(open, { Status: 'closed', 'Close Why': full['Close Why'], 'Close Evidence': full['Close Evidence'], 'Close Assumptions': 'none' }), null); ok('lower-case closed is the same');
(async () => {
  const row = { id: '7', natural_id: 'LOOP-1-ABCD', fields: { Status: 'In Progress', 'Assignee Slack User ID': 'U0AEW3TBYH1' }, builder_id: 'destiny', table_id: null };
  const refused = await g.planUpdate('loops', row, { Status: 'Closed' }, 'U0AEW3TBYH1', {});
  assert.strictEqual(refused.ok, false); assert.strictEqual(refused.reason, 'close_rationale_missing'); ok('planUpdate refuses a bare close, for a person too');
  const passed = await g.planUpdate('loops', row, { Status: 'Closed', ...{ 'Close Why': full['Close Why'], 'Close Evidence': full['Close Evidence'], 'Close Assumptions': full['Close Assumptions'] } }, 'U0AEW3TBYH1', {});
  assert.strictEqual(passed.ok, true); assert(passed.checks.some((c) => c.guard === 'close_rationale' && c.result === 'pass')); ok('planUpdate lets a full rationale through and records the check');
  const note = await g.planUpdate('loops', row, { What: 'new words for the loop' }, 'U0AEW3TBYH1', {});
  assert.strictEqual(note.ok, true); ok('an ordinary edit is not asked for a rationale');
  console.log(`close-rationale: ${n} checks passed`);
})();
console.log(`close-rationale: ${n} checks passed`);
