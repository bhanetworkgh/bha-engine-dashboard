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
for (const id of ['CARD-1794044103109-MMV1', 'CARD-1794000741842-WGOU', 'CARD-1792683281971-KXFR', 'CARD-1794943159067-INWC', 'CARD-1795202631466-5LIM', 'CARD-1791577913121-1FRW', 'CARD-1794158303010-DCQT', 'CARD-1795463745323-MZDR', 'CARD-1795459447611-O7C4']) {
  assert.match(pr.protectedReason('commercial', id, {}, { research_gleanings: 'x' }) ?? '', /is protected/, id);
}
assert.equal(pr.protectedReason('commercial', 'CARD-1789481608916-GNFA', {}, { research_gleanings: 'x' }), null);
ok('the nine Pilot cards Jason named on 30 Nov are protected by id, and GNFA is not');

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

(async () => {
  const gap = require(path.join(DIST, 'server/src/genieApprovals.js'));
  assert.equal(gap.canon({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: 'x' } }), gap.canon({ a: { c: 'x', d: [1, { x: 1, y: 2 }] }, b: 1 }));
  const args = { kind: 'commercial', natural_id: 'CARD-1791464134711-KT61', append: { notes: 'line' }, requester_user_id: 'U0AEW3TBYH1' };
  const base = { id: 'GAP-1-ABCD', server: 'dashboard', tool: 'update_record', status: 'approved', requires_why: true, decision_why: 'Jason agreed this change', decided_by: 'U0AEW3TBYH1', decided_at: new Date().toISOString(), consumed_at: null, args: { requester_user_id: 'U0AEW3TBYH1', append: { notes: 'line' }, natural_id: 'CARD-1791464134711-KT61', kind: 'commercial' } };
  const run = async (row, call) => {
    let claimed = false;
    stub.query = async (sql) => {
      if (/^UPDATE engine_genie_approvals SET consumed_at/.test(sql.trim())) { claimed = true; return { rows: [{ id: row.id }] }; }
      return { rows: row ? [row] : [] };
    };
    const r = await gap.consumeForProtected('GAP-1-ABCD', 'update_record', { ...call, genie_approval_id: 'GAP-1-ABCD' });
    return { r, claimed };
  };
  let t = await run(base, args);
  assert.equal(t.r.ok, true); assert.equal(t.claimed, true);
  t = await run({ ...base, args: { ...base.args, ask: { channel_id: 'C0ATTFED35E', thread_ts: '1.2' } } }, args);
  assert.equal(t.r.ok, true, 'the ask the intent check took off does not make it a different call');
  t = await run(base, { ...args, append: { notes: 'a different line' } });
  assert.equal(t.r.ok, false); assert.equal(t.claimed, false);
  t = await run({ ...base, decision_why: 'short' }, args);
  assert.equal(t.r.ok, false);
  t = await run({ ...base, decided_by: 'U0BNQGG020Y' }, args);
  assert.equal(t.r.ok, false);
  t = await run({ ...base, consumed_at: new Date().toISOString() }, args);
  assert.equal(t.r.ok, false);
  t = await run({ ...base, status: 'pending' }, args);
  assert.equal(t.r.ok, false);
  t = await run({ ...base, decided_at: new Date(Date.now() - 2 * 3600_000).toISOString() }, args);
  assert.equal(t.r.ok, false);
  ok("Genie's approval lets one call through: same call, approved by Destiny or Jason with a why, within the hour, once");
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
