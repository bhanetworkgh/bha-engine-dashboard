/**
 * SELF_IMPROVEMENT feedback and planning-run refinements (8 Dec 2026, Destiny; Jason's v1 contract in
 * C0CMPB01EQN 1796687221.467579). The pure rules: a gate's lane and proposal_ref, the outcome feedback fields, the
 * feedback summary, paging with a total and next offset, the income board's parts, SOP short ids, and run state.
 * No network, no database.  Run with:  npm run test:self-improvement-feedback
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const bg = require(path.join(DIST, 'server/src', 'buildGate.js'));
const sops = require(path.join(DIST, 'server/src', 'sops.js'));
const rs = require(path.join(DIST, 'server/src', 'runState.js'));
const ib = require(path.join(DIST, 'server/src/mcp', 'incomeBoardTools.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

// 1. lane and proposal_ref
let t = bg.proposalTags(null, 'SIT-SELF-003:LOOP-1796547660588-094C');
assert.deepEqual([t.ok, t.lane, t.loop_id], [true, 'SELF_IMPROVEMENT', 'LOOP-1796547660588-094C']);
assert.equal(bg.proposalTags('genie', 'SIT-SELF-003:LOOP-1796547660588-094C').reason, 'lane_mismatch');
assert.equal(bg.proposalTags(null, 'SIT-SELF-003').reason, 'bad_proposal_ref');
assert.equal(bg.proposalTags('not a lane', null).reason, 'bad_lane');
assert.deepEqual(bg.proposalTags('self improvement', null), { ok: true, lane: 'SELF_IMPROVEMENT', proposal_ref: null, loop_id: null });
ok('a SIT-SELF proposal_ref sets lane SELF_IMPROVEMENT, names its loop, and a wrong lane or shape is refused');

// 2. outcome feedback fields
assert.deepEqual(bg.outcomeFields({ used: false, not_used_category: 'trust', builder_decision: 'rejected', usefulness_rating: 2 }), { ok: true, not_used_category: 'trust', builder_decision: 'rejected', usefulness_rating: 2 });
assert.equal(bg.outcomeFields({ used: true, not_used_category: 'trust' }).reason, 'category_on_used');
assert.equal(bg.outcomeFields({ used: true, usefulness_rating: 6 }).reason, 'bad_usefulness_rating');
assert.equal(bg.outcomeFields({ used: true, builder_decision: 'maybe' }).reason, 'bad_builder_decision');
ok('not_used_category, builder_decision and usefulness_rating are checked, and a category goes only with not used');

// 3. feedback summary
const rows = [
  { gate_id: 'BG-1', outcome: 'used', choice: 'new', builder_decision: 'accepted', usefulness_rating: 5, outcome_reason: 'shipped as planned' },
  { gate_id: 'BG-2', outcome: 'not_used', choice: 'extend', not_used_category: 'trust', builder_decision: 'rejected', usefulness_rating: 2, outcome_reason: 'plan named the wrong loop' },
  { gate_id: 'BG-3', outcome: null, choice: 'new' },
];
const f = bg.feedbackSummary(rows);
assert.deepEqual([f.gates, f.used, f.not_used, f.awaiting_answer], [3, 1, 1, 1]);
assert.deepEqual(f.not_used_category, { trust: 1 });
assert.deepEqual(f.choice, { new: 2, extend: 1 });
assert.equal(f.usefulness.average, 3.5);
assert.equal(f.reasons.length, 2);
assert.match(f.line, /^SELF_IMPROVEMENT feedback rows: 3 \(1 used, 1 not used, 1 not answered yet\)\.$/);
assert.equal(bg.feedbackSummary([]).line, 'SELF_IMPROVEMENT feedback rows: 0 (no gate carries this lane or proposal_ref yet).');
ok('the feedback summary counts used and not used, categories, choices, reasons and ratings, and says 0 plainly');

// 4. paging
const list = Array.from({ length: 53 }, (_, i) => i);
let p = bg.pageList(list, 0, 25, 25, 100);
assert.deepEqual([p.total, p.offset, p.returned, p.next_offset], [53, 0, 25, 25]);
p = bg.pageList(list, 50, 25, 25, 100);
assert.deepEqual([p.returned, p.next_offset, p.rows[0]], [3, null, 50]);
assert.equal(bg.pageList(list, 0, 999, 25, 100).returned, 53);
assert.deepEqual([bg.pageList(list, '25', '2', 25, 100).offset, bg.pageList(list, '25', '2', 25, 100).returned], [25, 2]);
ok('a page carries its total, offset and next_offset, and the last page says null');

// 5. income board parts
const idx = ib.partsIndex({ blocking: [1, 2], fields: { a: 1 }, blocked_loops: { rows: [1, 2, 3] }, knowledge_capture: { rows: [] } });
assert.deepEqual(idx.find((x) => x.part === 'blocked_loops'), { part: 'blocked_loops', rows: 3, chars: 7 });
assert.equal(idx.find((x) => x.part === 'fields').rows, null);
assert.equal(idx.length, ib.PARTS.length);
ok('the income board names every part with its size, so a reader asks for one at a time');

// 6. SOP short ids
const sopList = [{ id: '0e0128ce-1111-2222-3333-444455556666', title: 'SOP -- Genie Builder gate' }, { id: 'abc12345-0000-0000-0000-000000000000', title: 'SOP -- A' }, { id: 'abc12399-0000-0000-0000-000000000000', title: 'SOP -- B' }];
assert.deepEqual(sops.matchShortId('0e0128ce', sopList), { ok: true, id: '0e0128ce-1111-2222-3333-444455556666' });
assert.equal(sops.matchShortId('abc123', sopList).status, 409);
assert.equal(sops.matchShortId('abc123', sopList).matches.length, 2);
assert.equal(sops.matchShortId('ffffff', sopList).status, 404);
assert.equal(sops.matchShortId('0e01', sopList).status, 400);
ok('a short SOP id reads the one SOP it starts, names both when two share it, and refuses under 6 characters');

// 7. run state
assert.deepEqual(rs.items(['LOOP-1', ' LOOP-1 ', 'LOOP-2', '']), ['LOOP-1', 'LOOP-2']);
assert.deepEqual(rs.items('a, b\nc'), ['a', 'b', 'c']);
assert.equal(rs.items(undefined), null);
const m = rs.merge({ done: ['a'], left: ['b', 'c', 'd'] }, { done: ['b'], left: null });
assert.deepEqual(m, { done: ['a', 'b'], left: ['c', 'd'] });
assert.deepEqual(rs.merge(m, { done: ['c'], left: ['d', 'e'] }), { done: ['a', 'b', 'c'], left: ['d', 'e'] });
ok('run state adds what is done once, replaces what is left, and a done item comes off left');

console.log(`\n${n} checks passed`);
