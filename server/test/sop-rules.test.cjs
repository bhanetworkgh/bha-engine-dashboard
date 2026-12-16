/*
 * NV64: the first compiled SOP rule, SOP-8800e110.NO_LOOP_CHANGE_WITHOUT_DECISION (14 Dec 2026).
 * Pure: no database, no network. Prints "N sop-rules checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const sop = require(path.join(DIST, 'server/src/sopRules.js'));
const guards = require(path.join(DIST, 'server/src/writeGuards.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const LINK = 'https://bayshorizonnetwork.slack.com/archives/C0BN30RU3UK/p1797216449719669';
const loop = { loop_id: 'LOOP-1-AAAA', Status: 'Open', 'Due Date': '2026-12-20', lane_tag: 'GENIE', 'Assignee Slack User ID': 'U0AEW3TBYH1', What: 'x', 'Raised By': 'Jason Bays' };

assert.equal(sop.SOP_RULE_ID, 'SOP-8800e110.NO_LOOP_CHANGE_WITHOUT_DECISION');
assert.deepEqual(sop.SOP_IDS, ['8800e110-a541-41e8-ad3c-83bb071bf085']);
ok('the rule carries its name and its SOP id');

let v = sop.checkLoopMutation('genie', loop, { 'Due Date': '2026-12-27' });
assert.equal(v.applies, true); assert.equal(v.allowed, false); assert.deepEqual(v.changed, ['Due Date']);
assert.match(v.message, /decision_ref/);
ok('an agent moving a due date with no decision is refused, naming the rule');

v = sop.checkLoopMutation('genie', loop, { 'Due Date': '2026-12-27', decision_ref: LINK });
assert.equal(v.allowed, true); assert.equal(v.applies, true); assert.equal(v.decision_ref, LINK);
ok('the same change with a Slack link to the decision is allowed');

v = sop.checkLoopMutation('genie', loop, { lane_tag: 'BAYS', decision_ref: 'DECISION lane move: GENIE to BAYS (Jason)' });
assert.equal(v.allowed, true);
ok('a DECISION line signed by Jason is accepted');

v = sop.checkLoopMutation('genie', loop, { lane_tag: 'BAYS', decision_ref: 'DECISION lane move (Genie)' });
assert.equal(v.allowed, false);
v = sop.checkLoopMutation('genie', loop, { lane_tag: 'BAYS', decision_ref: 'because I said so' });
assert.equal(v.allowed, false);
ok('a decision not signed by Jason or Destiny, or free text, is not a decision');

v = sop.checkLoopMutation(null, loop, { 'Due Date': '2026-12-27' });
assert.equal(v.applies, false); assert.equal(v.allowed, true);
ok('a person on the connector is not asked');

v = sop.checkLoopMutation('genie', loop, { 'Progress Note': 'hello', Status: 'In Progress' });
assert.equal(v.applies, false); assert.equal(v.allowed, true);
v = sop.checkLoopMutation('genie', loop, { 'Due Date': '2026-12-20' });
assert.equal(v.applies, false);
ok('notes, status moves and a write that changes nothing governed are never asked');

(async () => {
  const row = { id: 7, natural_id: 'LOOP-1-AAAA', fields: loop };
  let plan = await guards.planUpdate('loops', row, { 'Due Date': '2026-12-27' }, 'U0AEW3TBYH1', { agent: 'genie' });
  assert.equal(plan.ok, false); assert.equal(plan.reason, 'sop_rule_refused'); assert.equal(plan.detail.sop_rule.rule, sop.SOP_RULE_ID);
  ok('planUpdate refuses with reason sop_rule_refused and the verdict on the refusal');

  plan = await guards.planUpdate('loops', row, { 'Due Date': '2026-12-27', decision_ref: LINK }, 'U0AEW3TBYH1', { agent: 'genie' });
  assert.equal(plan.ok, true); assert.equal(plan.sop_rule.allowed, true);
  assert.equal(plan.fields['Last Decision Ref'], LINK); assert.equal('decision_ref' in plan.fields, false);
  assert.ok(plan.checks.some((c) => c.guard === sop.SOP_RULE_ID && c.result === 'pass'));
  ok('planUpdate allows it, stores the decision as Last Decision Ref and passes the check');

  plan = await guards.planUpdate('loops', row, { 'Due Date': '2026-12-27' }, 'U0AEW3TBYH1', { agent: null });
  assert.equal(plan.ok, true); assert.equal(plan.sop_rule, undefined);
  ok('planUpdate leaves a person alone');


  // --- 16 Dec 2026: WFJO relay rule and LK9C Builder Access rule ---
  const DIR = 'Please close out LOOP-1797197147091-NV64 and send me the proof.';
  let rv = sop.checkDirectiveRelay('genie', DIR, DIR);
  assert.equal(rv.applies, true); assert.equal(rv.allowed, true); assert.equal(rv.rule, 'SOP-WFJO-PR68.SHORT_DIRECTIVE_RELAY_AS_WRITTEN');
  ok('WFJO: a directive relayed as written is allowed, naming the rule');

  rv = sop.checkDirectiveRelay('genie', DIR, DIR + ' I will remind you on Friday.');
  assert.equal(rv.allowed, false); assert.ok(rv.added.includes('a reminder')); assert.match(rv.message, /relayed as written/);
  rv = sop.checkDirectiveRelay('bays', DIR, DIR + ' Due by Friday.');
  assert.equal(rv.allowed, false); assert.ok(rv.added.includes('a deadline'));
  ok('WFJO: a relay that adds a reminder or a deadline is refused');

  rv = sop.checkDirectiveRelay('genie', 'Chase this (due Friday) and remind Jegan.', 'Chase this (due Friday) and remind Jegan.');
  assert.equal(rv.allowed, true);
  ok('WFJO: a deadline or reminder the directive itself carries is not an addition');

  rv = sop.checkDirectiveRelay('genie', DIR, 'Please close it out and send me the proof.');
  assert.equal(rv.allowed, false); assert.deepEqual(rv.dropped_ids, ['LOOP-1797197147091-NV64']);
  rv = sop.checkDirectiveRelay('genie', DIR, '  ');
  assert.equal(rv.allowed, false);
  ok('WFJO: a relay that drops a named id, or is empty, is refused');

  rv = sop.checkDirectiveRelay(null, DIR, DIR + ' remind me by Friday');
  assert.equal(rv.applies, false); assert.equal(rv.allowed, true);
  rv = sop.checkDirectiveRelay('genie', '', 'anything');
  assert.equal(rv.applies, false);
  ok('WFJO: a person is never asked, and no directive means the rule does not apply');

  let av = sop.checkBuilderAccess('Jegan@BHANetwork.org', 'bhanetwork.org');
  assert.equal(av.allowed, true); assert.equal(av.rule, 'SOP-LK9C.BUILDER_ACCESS_ORG_ADDRESS_ONLY');
  for (const bad of ['jegan@gmail.com', 'x@sub.bhanetwork.org', 'x@evil-bhanetwork.org', 'a@b@bhanetwork.org', 'nobody', '']) {
    av = sop.checkBuilderAccess(bad, 'bhanetwork.org');
    assert.equal(av.allowed, false, bad); assert.match(av.message, /LK9C/);
  }
  ok('LK9C: only an address at exactly the organisation domain is allowed; personal, look-alike and sub-domain addresses are refused');

  console.log(`${passed} sop-rules checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
