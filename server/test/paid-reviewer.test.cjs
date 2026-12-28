/**
 * Only Jason or Destiny confirm payment (Q7 on LOOP-1798383285135-0RIG). Pure: the one rule every write door uses.
 *
 * Run with:  npm run test:paid-reviewer
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { paidConfirmGap } = require(path.join(DIST, 'server/src', 'writeGuards.js'));

const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';
const BUILDER = 'U0AC6RFNP3P';
const unpaid = { Paid: 'No' };
const paid = { Paid: 'Yes', 'Paid By Slack ID': JASON };

assert.match(paidConfirmGap(unpaid, { Paid: 'Yes' }), /^paid_needs_reviewer/, 'no payer named');
assert.match(paidConfirmGap(unpaid, { Paid: 'Yes', 'Paid By Slack ID': BUILDER }), /^paid_needs_reviewer/, 'a builder');
assert.match(paidConfirmGap(null, { Paid: 'Yes' }), /^paid_needs_reviewer/, 'a new row already paid');
assert.equal(paidConfirmGap(unpaid, { Paid: 'Yes', 'Paid By Slack ID': DESTINY }), null, 'Destiny');
assert.equal(paidConfirmGap(unpaid, { Paid: 'Yes', 'Paid By Slack ID': JASON }), null, 'Jason');
assert.equal(paidConfirmGap(paid, { Paid: 'Yes' }), null, 'a repeat of a paid log, as the replay writes it');
assert.equal(paidConfirmGap(paid, { ...paid }), null, 'the same whole record again');
assert.match(paidConfirmGap(paid, { 'Paid By Slack ID': BUILDER }), /^paid_needs_reviewer/, 'renaming the payer');
assert.equal(paidConfirmGap(unpaid, { Paid: 'No' }), null, 'unpaid stays writable');
assert.equal(paidConfirmGap(paid, { Summary: 'x' }), null, 'an unrelated edit');
console.log('paid-reviewer: 10 checks passed');
