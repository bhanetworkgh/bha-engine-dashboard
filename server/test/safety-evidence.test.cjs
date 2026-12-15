// SOP 4925cbc3: a safety loop closes only with its evidence on the record. Pure, no database.
const assert = require('assert');
const se = require('../../server-dist/server/src/safetyEvidence');
const guard = require('../../server-dist/server/src/loopCloseGuard');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// HJG7 as the example: PR merged on commit X, CI run Y, EV Z present.
const hjg7 = {
  loop_id: 'LOOP-1796674439640-HJG7', Status: 'In Progress', 'Assignee Slack User ID': 'UKAVIN',
  sop_ids: ['4925cbc3'], pr_ids: ['PR 12'], ci_run_ids: ['run 9001'],
  evidence_ids: ['EV-1796000000001-AAAA'], primary_evidence_id: 'EV-1796000000001-AAAA', primary_evidence_named_by: 'Jason',
};
const close = { Status: 'Closed' };
// Not eligible before sign-off.
let r = se.check(hjg7, close, 'UKAVIN');
ok(r.applies && !r.eligible && r.missing.some((m) => /sign-off/.test(m)), 'refused before sign-off');
// Sign-off by Jason but closed by someone who is not the builder.
const signed = { ...hjg7, signoff_by: 'Jason', signoff_ref: 'https://bayshorizonnetwork.slack.com/archives/C0BN30RU3UK/p1' };
r = se.check(signed, close, 'USTRANGER');
ok(!r.eligible && r.missing.some((m) => /builder closes/.test(m)), 'refused when not the builder');
// Sign-off plus builder closure: eligible.
r = se.check(signed, close, 'UKAVIN');
ok(r.applies && r.eligible && r.missing.length === 0, 'eligible after sign-off and builder closure');
// Missing SOP, missing primary, borrowed EV, primary also supporting.
ok(!se.check({ ...signed, sop_ids: [] }, close, 'UKAVIN').eligible, 'needs sop_ids');
ok(!se.check({ ...signed, primary_evidence_id: '' }, close, 'UKAVIN').eligible, 'needs primary');
ok(!se.check({ ...signed, primary_evidence_named_by: '' }, close, 'UKAVIN').eligible, 'borrowed EV refused');
ok(!se.check({ ...signed, supporting_evidence_ids: ['EV-1796000000001-AAAA'] }, close, 'UKAVIN').eligible, 'primary not supporting');
ok(!se.check({ ...signed, evidence_ids: [] }, close, 'UKAVIN').eligible, 'primary must be in evidence_ids');
// Comma-string lists are read.
ok(se.list('a, b;c').length === 3, 'string lists');
// Not a safety loop, or not closing: untouched.
ok(!se.check({ Status: 'Open' }, close, 'U1').applies, 'ordinary loop untouched');
ok(!se.check(hjg7, { 'Progress Note': 'x' }, 'UKAVIN').applies, 'non-close untouched');
ok(!se.check({ ...hjg7, Status: 'Closed' }, close, 'UKAVIN').applies, 'already closed untouched');
// Adding the six fields to an old closed loop (migration entry) is not a close and not refused.
ok(se.gap({ Status: 'Closed' }, { sop_ids: ['4925cbc3'] }, 'UJASON') === null, 'migration write allowed');
// Engine door follows the guard mode.
const full = { Status: 'Closed', 'Close Why': 'Closed against SOP 4925cbc3 with check evidence', 'Close Evidence': 'EV-1796000000001-AAAA', 'Close Assumptions': 'none' };
const d = guard.decide('engine:loops', hjg7, full, 'refuse');
ok(d.action === 'refuse' && /safety loop/i.test(d.gap), 'engine door refuses in refuse mode');
console.log(`safety-evidence: ${n} passed`);
