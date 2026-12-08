/**
 * SIT-SELF-001 (LOOP-1796547620895-DLT7): the Self-Improvement Twin's compliance guard.
 * Done test: every seeded bad draft is refused with its reason, and the six 5 Dec triage drafts all pass.
 * Static fixtures, no network, no database.  Run with:  npm run test:sit-self-001
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const g = require(path.join(DIST, 'server/src', 'sitCompliance.js'));
const fx = require('./fixtures/sit-self-001.json');
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

for (const d of fx.good) {
  const r = g.checkDraft(d, fx.active);
  assert.equal(r.ok, true, `${d.proposal_id} should pass: ${JSON.stringify(r.refusals)}`);
}
ok(`all ${fx.good.length} 5 Dec triage drafts pass`);

for (const d of fx.bad) {
  const r = g.checkDraft(d, fx.active);
  assert.equal(r.ok, false, `${d.proposal_id} should be refused`);
  assert.ok(r.refusals.some((x) => x.rule === d.expect), `${d.proposal_id} refused for ${d.expect}, got ${JSON.stringify(r.refusals)}`);
  assert.ok(r.refusals.every((x) => typeof x.reason === 'string' && x.reason.length > 10), `${d.proposal_id} each refusal carries its reason`);
}
ok(`all ${fx.bad.length} seeded bad drafts refused, each with its rule and reason`);

assert.equal(g.checkDraft({ ...fx.good[0], executor: 'U0AEW3TBYH1' }, fx.active).ok, true);
assert.equal(g.checkDraft({ ...fx.good[0], executor: '' }, fx.active).refusals[0].rule, 'executor_not_active');
ok('an executor is matched by Slack id or name, and a missing one is refused');

assert.equal(g.checkDraft({ ...fx.good[0], proposed_change: 'Add a payment page test to the trigger.' }, fx.active).ok, true);
ok('"payment" is not pay');

console.log(`sit-self-001: ${n} passed`);
