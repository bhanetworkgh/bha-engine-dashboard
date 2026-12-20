/**
 * P1 nudge auto-attach (Jason, 20 Dec 2026, #bha-coordination nudge tests). Pure, no database.
 *   1. a P1 nudge with no loop id: the one clear best open P1 loop is attached, by topic and by who it goes to
 *   2. a bogus id in a non-P1 nudge is found by unknownLoopIds (the gate logs a friction event and sends)
 *   3. a P1 nudge with an invalid id is found unknown, and the valid open P1 loops are offered, never guessed
 * Run with: npm run test:p1-nudge-rank
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const r = require(path.join(DIST, 'server/src', 'p1NudgeRank.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const DESTINY = 'U0AEW3TBYH1', JASON = 'U0A9V97949F';
const loops = [
  { loop_id: 'LOOP-1797699462715-Z4VC', what: 'Pilot 1 weekend vFarm posts kept in sync with the monitoring checks', assignee: DESTINY },
  { loop_id: 'LOOP-1797699462716-AAAA', what: 'Pilot 1 Stripe checkout live payment proof', assignee: JASON },
  { loop_id: 'LOOP-1797699462717-BBBB', what: 'Pilot 1 rover pass schedule', assignee: JASON },
];

// 1. no loop id: the best match is attached
{
  const ranked = r.rankP1Loops(loops, 'Nudge Destiny to keep the weekend vFarm posts in sync with the monitoring checks', [DESTINY]);
  const { pick, why } = r.pickP1Loop(ranked);
  assert.equal(why, 'clear'); assert.equal(pick.loop_id, 'LOOP-1797699462715-Z4VC');
  ok('1a: topic words plus the recipient pick the one open P1 loop');
  assert.equal(r.pickP1Loop(r.rankP1Loops(loops, 'hello there', [DESTINY])).why, 'none');
  ok('1b: no topic overlap attaches nothing');
  const two = [{ loop_id: 'LOOP-1-AAAA', what: 'rover pass schedule review' }, { loop_id: 'LOOP-2-BBBB', what: 'rover pass schedule audit' }];
  assert.equal(r.pickP1Loop(r.rankP1Loops(two, 'rover pass schedule', [])).why, 'ambiguous');
  ok('1c: two equal matches are never guessed');
  assert.deepEqual(r.slackIdsIn([DESTINY, 'x']), [DESTINY]); assert.deepEqual(r.slackIdsIn(`${DESTINY} ${JASON}`), [DESTINY, JASON]);
  ok('1d: recipients are read from an array or text');
}
// 2 and 3. unknown ids
{
  const held = new Set(loops.map((l) => l.loop_id));
  assert.deepEqual(r.unknownLoopIds(['LOOP-1700000000000-ZZZZ'], held), ['LOOP-1700000000000-ZZZZ']);
  ok('2/3a: LOOP-1700000000000-ZZZZ is not a held loop');
  assert.deepEqual(r.unknownLoopIds(['LOOP-1797699462715-Z4VC'], held), []);
  ok('2/3b: a held id is not reported');
  const offer = r.rankP1Loops(loops, 'Pilot 1 weekend vFarm posts monitoring', [DESTINY]);
  assert.ok(offer.length >= 1 && offer[0].loop_id === 'LOOP-1797699462715-Z4VC');
  ok('3c: the valid loops that fit are available to offer');
}
console.log(`\n${n} checks passed`);
