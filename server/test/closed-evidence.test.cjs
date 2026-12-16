/**
 * Closed-without-evidence contract (16 Dec 2026, Destiny — LOOP-1797426903240-THKU, the HYQL class): pure parts.
 * Run with: npm run test:closed-evidence
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const c = require(path.join(DIST, 'server/src/closedEvidence'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const EV1 = 'EV-1797500000000-AAAA', EV2 = 'EV-1797500000001-BBBB';
const good = { 'Close Why': 'Built and merged, verified live on the production path.', 'Close Evidence': `PR https://github.com/bhanetworkgh/genie/pull/106 ${EV1}`, 'Close Assumptions': 'none' };
const held = { [EV1]: { held: true, test: false }, [EV2]: { held: true, test: false } };

assert.deepEqual(c.assess(good, held), []); ok('a close with why, a resolving reference, assumptions and a held EV has no gap');
assert.ok(c.assess({ ...good, 'Close Evidence': '' }, held).includes('close_evidence_missing')); ok('an empty Close Evidence is a gap');
assert.ok(c.assess({ ...good, 'Close Evidence': 'done, trust me' }, held).includes('close_evidence_missing')); ok('prose with no reference is a gap');
assert.ok(c.assess({ ...good, 'Close Why': 'ok' }, held).includes('close_why_missing')); ok('a short Close Why is a gap');
assert.ok(c.assess({ ...good, 'Close Assumptions': '' }, held).includes('close_assumptions_missing')); ok('missing assumptions is a gap');
assert.ok(c.assess(good, {}).includes('ev_not_held')); ok('an EV id the store does not hold is a gap');
assert.ok(c.assess(good, { [EV1]: { held: true, test: true } }).includes('ev_test_only')); ok('a test EV alone is a gap');
const kavin = { ...good, 'Assignee Slack User ID': 'U0BNQGG020Y' };
assert.ok(c.assess(kavin, held).includes('proof_type_missing')); ok('a watched builder needs a proof type');
assert.ok(!c.assess({ ...kavin, 'Close Why': good['Close Why'] + ' Proof type: live_natural.' }, held).includes('proof_type_missing')); ok('naming the proof type clears it');

const bare = { 'Close Why': good['Close Why'], 'Close Evidence': 'finished', 'Close Assumptions': 'none', decision_log: [`2026-12-16 (Destiny): see ${EV1}`] };
assert.equal(c.deterministicLink(bare, [], held), EV1); ok('exactly one held EV on the loop links');
assert.equal(c.deterministicLink({ ...bare, decision_log: [`${EV1} ${EV2}`] }, [], held), null); ok('two EVs are not linked: a person decides');
assert.equal(c.deterministicLink(bare, [], { [EV1]: { held: true, test: true } }), null); ok('a test EV is never linked');
assert.equal(c.deterministicLink({ ...bare, decision_log: [] }, [], held), null); ok('no EV, no link');
assert.equal(c.deterministicLink(bare, [EV2], held), null); ok('a saved-against EV plus a named one is ambiguous');
assert.equal(c.deterministicLink({ ...bare, decision_log: [] }, [EV2], held), EV2); ok('one EV saved against the loop links');
assert.equal(c.deterministicLink(good, [], held), null); ok('a close that already resolves is left alone');
console.log(`${n} checks passed`);
