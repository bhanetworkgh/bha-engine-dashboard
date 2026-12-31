/** No P1 re-scope without a spec-change record and, where the claim moves, a successor loop (31 Dec 2026, p1Claim.ts). */
const assert = require('node:assert/strict');
const path = require('node:path');
const { refusal, rescoped } = require(path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src/p1Claim.js'));

const ID = 'LOOP-1790000000000-AAAA';
const NEXT = 'LOOP-1790000000001-BBBB';
const now = new Date('2026-12-31T12:00:00Z');
const before = { What: 'P1 rack reads pH', Status: 'In Progress' };
const held = async (id) => id === NEXT || id === ID;
const ask = (change, was = before) => refusal(ID, was, { ...was, ...change }, held, now);
const log = (line) => ({ What: 'P1 rack reads EC', decision_log: [line] });

(async () => {
  assert.match(await ask({ What: 'P1 rack reads EC' }), /changes its What[\s\S]*p1_claim_change/);
  assert.match(await ask({ 'Closure Bar Change': 'one reading is enough' }), /Closure Bar Change/);
  assert.match(await ask({ Priority: 'P2' }, { What: 'rack', Priority: 'P1' }), /P1 mark/);
  assert.equal(await ask({ 'Progress Note': 'moved' }), null);
  assert.equal(await ask({ What: 'P1  rack reads pH ' }), null);
  assert.equal(await ask({ What: 'rack reads EC' }, { What: 'a P2 rack', Status: 'Open' }), null);
  assert.deepEqual(rescoped({ ...before, Status: 'Closed' }, { What: 'x', Status: 'Closed' }), []);

  assert.equal(await ask(log('2026-12-31 (Jason): SPEC CHANGE: EC replaces pH as the reading | claim unchanged')), null);
  assert.equal(await ask(log(`2026-12-30 (Genie, per Destiny): SPEC CHANGE: the claim moves to probe trust | successor: ${NEXT}`)), null);
  assert.match(await ask(log('2026-12-31 (Kavin): SPEC CHANGE: EC replaces pH as the reading | claim unchanged')), /spec-change record/);
  assert.match(await ask(log('2026-12-28 (Jason): SPEC CHANGE: EC replaces pH as the reading | claim unchanged')), /spec-change record/);
  assert.match(await ask(log('2026-12-31 (Jason): SPEC CHANGE: EC replaces pH as the reading')), /spec-change record/);
  assert.match(await ask(log(`2026-12-31 (Jason): SPEC CHANGE: the claim moves elsewhere | successor: ${ID}`)), /this loop/);
  assert.match(await ask(log('2026-12-31 (Jason): SPEC CHANGE: the claim moves elsewhere | successor: LOOP-1790000000002-CCCC')), /not a loop on record/);
  console.log('p1-claim: all 14 checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
