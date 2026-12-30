/*
 * Proof type tracking (5 Dec 2026, Destiny; Jason in D0AF0DG8ZPY 1796405808.603679). Pure: no database, no network.
 * Prints "N proof-watch checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const rule = require(path.join(DIST, 'server/src/proofRule.js'));
const pw = require(path.join(DIST, 'server/src/proofWatch.js'));
const guards = require(path.join(DIST, 'server/src/writeGuards.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const KAVIN = 'U0BNQGG020Y';
const AHAD = 'U0AC6RFNP3P';

(async () => {
  // The loop rule.
  const open = { loop_id: 'LOOP-1-ABCD', Status: 'Open', 'Assignee Slack User ID': KAVIN, What: 'Wire the kiosk' };
  assert.match(rule.loopCloseGap(open, { Status: 'Closed' }), /proof type .*and the proof/);
  assert.match(rule.loopCloseGap(open, { Status: 'Closed', decision_log: 'live_natural' }), /Missing: the proof \(/);
  assert.equal(rule.loopCloseGap(open, { Status: 'Closed', decision_log: 'live_natural, execution https://x.test/run/5' }), null);
  assert.equal(rule.loopCloseGap(open, { Status: 'Closed' }, 'test_forced EV-1795000000000-ABCD'), null);
  ok('a Kavin loop closes only with a proof type and a proof in the write');
  assert.equal(rule.loopCloseGap({ ...open, 'Assignee Slack User ID': AHAD }, { Status: 'Closed' }), null);
  assert.equal(rule.loopCloseGap({ ...open, Status: 'Closed' }, { Status: 'Closed' }), null);
  assert.equal(rule.loopCloseGap(open, { What: 'reworded' }), null);
  ok('another builder, an already closed loop, or a non-close is not held');
  assert.match(rule.loopCloseGap({ ...open, 'Assignee Slack User ID': AHAD, working_builder: 'U0AF011R821' }, { Status: 'Closed' }), /Jegan/);
  ok('the working builder decides whose loop it is');

  // The watch rule.
  assert.match(rule.watchCloseGap(KAVIN, 'https://x.test/p1', 'done'), /test_forced or live_natural/);
  assert.equal(rule.watchCloseGap(KAVIN, 'https://x.test/p1', 'done, live_natural'), null);
  assert.equal(rule.watchCloseGap(AHAD, 'https://x.test/p1', 'done'), null);
  ok('a Kavin watch closes only with the proof type named');

  // The guard: refused on an agent token and on the shared connector (30 Dec 2026), lifted only by an overrule.
  const row = { id: '7', natural_id: 'LOOP-1-ABCD', fields: open, builder_id: 'kavin', table_id: null };
  const why = { 'Close Why': 'Closed on the evidence attached to the loop.', 'Close Evidence': 'audit 12850', 'Close Assumptions': 'none' };
  const agent = await guards.planUpdate('loops', row, { Status: 'Closed', ...why }, 'U0AEW3TBYH1', { agent: 'genie' });
  assert.equal(agent.ok, false);
  assert.equal(agent.reason, 'proof_required');
  const shared = await guards.planUpdate('loops', row, { Status: 'Closed', ...why }, 'U0AEW3TBYH1', {});
  assert.equal(shared.reason, 'proof_required');
  const told = await guards.planUpdate('loops', row, { Status: 'Closed', ...why }, 'U0AEW3TBYH1', { overrule: 'close it without a proof type' });
  assert.equal(told.ok, true);
  assert.ok(told.checks.some((c) => c.guard === 'proof_type' && /overruled by/.test(c.note)));
  ok('planUpdate refuses an agent and the shared connector, and records an overrule');

  // Codex proof type.
  assert.equal(rule.codexProofType({}), null);
  assert.equal(rule.codexProofType({ 'Proof Type Answer': 'live_natural, run 131528' }), 'live_natural, run 131528');
  assert.equal(rule.codexProofType({ proof_type: 'maybe' }), null);
  ok('a Codex row carries a proof type only when it names one');

  // The card.
  const card = [{ type: 'section', text: { type: 'mrkdwn', text: 'review' } }, { type: 'actions', elements: [] }];
  const marked = pw.markCard(card, '585', null);
  assert.equal(marked.length, 4);
  assert.equal(pw.cardState(marked), 'missing');
  assert.equal(marked[3].elements[0].value, 'PTN-585');
  assert.equal(marked[3].elements[0].action_id, 'engine_approval_approve');
  assert.equal(marked[1].type, 'actions', 'the review buttons stay the first actions block');
  const again = pw.markCard(marked, '585', null, { by: 'U0A9V97949F', at: '2026-12-05T10:00:00.000Z' });
  assert.equal(again.length, 4);
  assert.match(again[2].text.text, /Nudged by Jason Bays/);
  const cleared = pw.markCard(again, '585', 'live_natural');
  assert.equal(cleared.length, 3);
  assert.equal(pw.cardState(cleared), 'on_record');
  ok('the card is marked once, redrawn after a nudge, and cleared when the proof type lands');
  assert.ok(pw.isNudgeId('PTN-585') && !pw.isNudgeId('HPR-5') && !pw.isNudgeId('PTN-x'));
  ok('PTN- ids are told apart');

  // The builder's answer.
  assert.equal(pw.answerOf('proof type: live_natural, execution 131528'), 'live_natural, execution 131528');
  assert.equal(pw.answerOf('<@U0AEW3TBYH1> it was test_forced on staging'), 'it was test_forced on staging');
  assert.equal(pw.answerOf('will do tomorrow'), null);
  ok('a reply naming the proof type is an answer; a promise is not');

  // The weekly judgement.
  const w = (missing) => ({ week: 'x', logs: 2, logs_missing: missing ? ['C-1'] : [], loops_closed: 0, loops_without_proof: [], watches_escalated: [], watches_stale: [] });
  assert.deepEqual(pw.judge([w(false), w(false), w(true), w(false)]), { clean_streak: 2, misses: 1, lane_health: false });
  assert.deepEqual(pw.judge([w(true), w(false), w(true), w(false)]), { clean_streak: 0, misses: 2, lane_health: true });
  ok('clean streak, misses and the lane-health flag');
  assert.equal(pw.loopHasProof({ loop_id: 'LOOP-1-ABCD', What: 'x' }), false, 'its own id is not its proof');
  assert.equal(pw.loopHasProof({ loop_id: 'LOOP-1-ABCD', decision_log: ['live_natural EV-1795000000000-ABCD'] }), true);
  ok('a closed loop is judged on its own record, never its own id');
  assert.equal(pw.mondayOf(new Date('2026-12-06T23:00:00Z')).toISOString().slice(0, 10), '2026-11-30');
  assert.equal(pw.mondayOf(new Date('2026-12-07T00:00:00Z')).toISOString().slice(0, 10), '2026-12-07');
  ok('weeks run Monday to Sunday, UTC');
  const text = pw.weeklyText({ week_of: '2026-11-30', builders: [{ user_id: KAVIN, name: 'Kavin', weeks: [w(false), w(false), w(false), w(false)], clean_streak: 4, misses: 0, lane_health: false }, { user_id: 'U0AF011R821', name: 'Jegan', weeks: [w(true), w(true), w(false), w(false)], clean_streak: 0, misses: 2, lane_health: true }] });
  assert.match(text, /4-week mark is reached/);
  assert.match(text, /lane-health matter for Jegan/);
  assert.ok(!text.includes('—'), 'no em dashes');
  ok('the Monday DM names the mark reached and the lane-health flag');

  console.log(`${passed} proof-watch checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
