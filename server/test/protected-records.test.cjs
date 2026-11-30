/**
 * Protected records (30 Nov 2026, Destiny — Jason in the self-improvement lane, C0CMPB01EQN 1795924129.604279:
 * "No more direct edits from agents to these surfaces"). No database and no network. What is pinned:
 *
 *   - the six named loops and KT61 are protected by id, and an unnamed loop is not;
 *   - any card carrying a Pilot field, or a change adding one, is protected;
 *   - a change to a card's pilot_state or lane_state is protected, the same value again is not;
 *   - an ordinary commercial card and an ordinary field are not held;
 *   - the card's change lines show only what an append adds, and a removal says removed;
 *   - the why is read from a thread reply: "approve: <why>", "deny", a mention in front, anything else is no decision;
 *   - an approval needs a why of at least MIN_WHY characters.
 *
 * Run with:  npm run test:protected-records
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));

const stub = { query: async () => ({ rows: [], rowCount: 0 }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }), afterCommit: () => {} };
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: stub };

const pr = require(path.join(DIST, 'server/src/protectedRecords.js'));
const approvals = require(path.join(DIST, 'server/src/approvals.js'));

for (const id of ['LOOP-1791748310785-WFJO', 'LOOP-1790682740121-9YQU', 'LOOP-1791428275782-TU4O', 'LOOP-1794513932124-1YA9', 'LOOP-1792827895094-JD68', 'LOOP-1794326998164-O7CU']) {
  assert.match(pr.protectedReason('loops', id, {}, { Status: 'Closed' }) ?? '', /is protected/);
}
assert.equal(pr.protectedReason('loops', 'LOOP-1790000000000-ABCD', {}, { Status: 'Closed' }), null);
ok('the six named loops are protected and another loop is not');

assert.match(pr.protectedReason('commercial', 'CARD-1791464134711-KT61', {}, { research_gleanings: 'x' }) ?? '', /KT61 is protected/);
ok('KT61 is protected by id');

assert.match(pr.protectedReason('commercial', 'CARD-1', { 'Pilot Contract': 'v1' }, { notes: 'x' }) ?? '', /Pilot offer card/);
assert.match(pr.protectedReason('commercial', 'CARD-1', {}, { 'Pilot Gates': 'G1' }) ?? '', /adds "Pilot Gates"/);
assert.equal(pr.protectedReason('commercial', 'CARD-1', { 'Pilot Lead': '' }, { notes: 'x' }), null);
ok('a card carrying a Pilot field, or a change adding one, is protected; an empty Pilot field is not');

assert.match(pr.protectedReason('commercial', 'CARD-1', { pilot_state: 'not_started' }, { pilot_state: 'pilot_live' }) ?? '', /pilot_state \(not_started to pilot_live\)/);
assert.equal(pr.protectedReason('commercial', 'CARD-1', { lane_state: 'incubate' }, { lane_state: 'incubate' }), null);
assert.equal(pr.protectedReason('commercial', 'CARD-1', {}, { research_gleanings: 'more' }), null);
assert.equal(pr.protectedReason('patterns', 'BP-X', {}, { problem: 'x' }), null);
ok('a pilot or lane state change is held; the same value, an ordinary field and another kind are not');

const lines = pr.diffLines({ notes: 'old', g: 'a', gone: 'v', same: 1 }, { notes: 'old\nnew line', g: 'b', gone: null, same: 1 });
assert.deepEqual(lines, ['notes: adds "new line"', 'g: "a" → "b"', 'gone: "v" → removed']);
assert.deepEqual(pr.diffLines({ log: ['a'] }, { log: ['a', 'b'] }), ['log: adds "b"']);
ok('the change lines show only what an append adds, and a removal says removed');

const s = pr.heldSummary({ verb: 'change', kind: 'commercial', id: 'CARD-1', reason: 'it is protected', diff: ['x: "a" → "b"'], askReason: 'Jason asked' });
assert.match(s, /change the commercial card CARD-1\. Held because it is protected\./);
assert.match(s, /Reason given: Jason asked/);
ok('the held summary names the record, why it waits and the change');

assert.deepEqual(approvals.readDecision('approve: Jason agreed this wording in the thread'), { decision: 'approve', why: 'Jason agreed this wording in the thread' });
assert.deepEqual(approvals.readDecision('<@U0BAYS1234> Approved - matches the signed offer'), { decision: 'approve', why: 'matches the signed offer' });
assert.deepEqual(approvals.readDecision('deny'), { decision: 'deny', why: '' });
assert.equal(approvals.readDecision('can you approve this?'), null);
assert.equal(approvals.readDecision('approvebot'), null);
ok('the why is read from a thread reply, and anything else is no decision');

assert.equal(approvals.MIN_WHY, 10);
for (const tool of ['update_record', 'archive_record', 'write_commercial_card_fields', 'compute_lane_state']) assert.ok(approvals.PROTECTED_GATED_TOOLS.includes(tool), tool + ' runs on approval');
ok('an approval needs a why of at least ten characters, and every held write runs once approved');

console.log(`\n${passed} passed`);
