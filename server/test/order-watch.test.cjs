/**
 * Order-to-watch (1 Jan 2027, gate BG-1798752631764-PSNS). The replay of the real QA64 and 0P1N order of
 * 31 Dec (C0ASMPYQLG3 1798741115.494149), and what must stay silent or get a question. Run: npm run test:order-watch
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const o = require(path.join(DIST, 'server/src/orderWatch.js'));
const cp = require(path.join(DIST, 'server/src/watchCheckpoints.js'));

const ME = 'U0AEW3TBYH1';
const KAVIN = 'U0BNQGG020Y';
const GENIE = 'U0ADAEB9JTH';
const known = new Set(['QA64', '0P1N', '940Q', 'PKU3']);
const read = (text, at = '2026-12-31T18:18:35Z') => o.parseOrders(text, ME, new Date(at), known);
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };

const real = `<@${GENIE}> here is CAB-02 for the current-state ask on QA64. cc <@U0A9V97949F> <@${KAVIN}>
My call: CAB-02 stays off and unplugged on the rack until F2 and F3 are fitted on Sun 17 Jan and logged on QA64.
Orders
• <@${KAVIN}> by Fri 1 Jan, 12:00 PM IST, post the line below on QA64, only if it is true. If anything has changed, say what.
&gt; CAB-02 as of [time] IST on 1 Jan: 12 V unplugged.
• <@${KAVIN}> you are away until Mon 4 Jan, so the 0P1N bench redo cannot run by Sat 2 Jan. New date: Wed 6 Jan, 6:00 PM IST, same conditions.
• <@${GENIE}> once Kavin's line is on QA64, mark this ask closed under the fuse rule.`;

ok('the real order reads as two: QA64 on 1 Jan 12:00 IST and 0P1N on 6 Jan 18:00 IST, both Kavin', () => {
  const got = read(real);
  assert.deepEqual(got.map((x) => [x.refs, x.owners, x.due_at, x.missing]), [
    [['QA64'], [KAVIN], '2027-01-01T06:30:00.000Z', []],
    [['0P1N'], [KAVIN], '2027-01-06T12:30:00.000Z', []],
  ]);
});
ok('two loops with their own dates in one line are two orders', () => {
  const got = read(`<@${KAVIN}> your two dates: QA64 proof by Mon 4 Jan 6:00 PM IST, 0P1N CO2 redo by Fri 8 Jan 12:00 PM IST.`, '2027-01-01T16:08:00Z');
  assert.deepEqual(got.map((x) => [x.refs[0], x.due_at]), [['QA64', '2027-01-04T12:30:00.000Z'], ['0P1N', '2027-01-08T06:30:00.000Z']]);
});
ok('no timezone is a question and no watch', async () => {
  const [x] = read(`DECISION: <@${KAVIN}> by Mon 4 Jan 6:00 PM post the photo on QA64.`);
  assert.deepEqual(x.missing, ['the timezone']);
});
ok('a DECISION with no owner or no loop says which is missing', () => {
  assert.deepEqual(read('DECISION: by Mon 4 Jan 6:00 PM IST post the photo.')[0].missing, ['one tagged owner', 'the loop id']);
});
ok('status posts, quotes and builders without a tag are not orders', () => {
  for (const t of [
    `<@${GENIE}> State stands: QA64 stays open with DW-1798746280738-XWUH on Kavin, due Fri 1 Jan 12:00 PM IST.`,
    `– If any item is blocked, name it before 11:00 AM IST on 4 Jan. Jegan, please.`,
    `&gt; <@${KAVIN}> by Fri 1 Jan, 12:00 PM IST, post the line on QA64`,
    `Thanks <@${KAVIN}>, I will read QA64 by Fri 1 Jan 12:00 PM IST.`,
  ]) assert.deepEqual(read(t), [], t);
});
ok('an order checkpoint is added to the normal reminders, not in place of them', () => {
  const p = cp.parse([{ key: 'o0104-1230', label: 'post the photo on QA64', due_at: '2027-01-04T12:30:00Z', check: 'manual', miss_code: 'order_due_missed', keeps_reminders: true }], null);
  assert.ok(p.ok && p.checkpoints[0].keeps_reminders);
  assert.equal(cp.replacesReminders(p.checkpoints), false);
  assert.equal(cp.replacesReminders([{ ...p.checkpoints[0], keeps_reminders: undefined }]), true);
});
const sc = require(path.join(DIST, 'server/src/statusCorrection.js'));
ok('a line naming two loops takes the one in the sentence with the date', () => {
  const got = read(`<@${KAVIN}> your meter is now due _Sat 2 Jan, 6:00 PM IST_. The PKU3 line is not yours. For CAB-02, answer the question on LOOP-1798138947922-QA64 by Sat 2 Jan, 12:00 PM IST.`, '2027-01-01T19:41:00Z');
  const q = got.find((x) => x.due_at === '2027-01-02T06:30:00.000Z');
  assert.deepEqual([q.refs, q.owners, q.missing], [['QA64'], [KAVIN], []]);
});
ok('a correction keeps the underscores inside a name', () => {
  assert.deepEqual(sc.parse('_One correction:_ STAGE1_PASSED and *CHARGE_GATE_OPEN* stay false.'), ['STAGE1_PASSED and CHARGE_GATE_OPEN stay false.']);
});
ok('a correction is a line that starts with Correction, or the bullets under one', () => {
  assert.deepEqual(sc.parse('*One correction:* F2 and F3 are not fitted yet. This is on QA64.'), ['F2 and F3 are not fitted yet. This is on QA64.']);
  assert.equal(sc.parse('Two corrections to the state above:\n• XWUH is now due Mon 4 Jan.\n• No huddle is needed.\n\nThanks').length, 2);
  for (const t of ['&gt; Correction: quoted', 'A correction with no proof is refused.', 'Refused: a correction with no proof.']) assert.deepEqual(sc.parse(t), [], t);
  assert.deepEqual(sc.loopCodes('see https://x.co/QA64 and 0P1N', known), ['0P1N']);
  assert.deepEqual(sc.proofIn('per EV-1798721158653-X2LS and https://github.com/a/b/pull/1'), ['EV-1798721158653-X2LS', 'https://github.com/a/b/pull/1']);
});
console.log(`${n} of ${n} passed`);
