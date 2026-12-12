/**
 * What a miss on the intent check leads to (1 Dec 2026, INC-BAYS.AGENT-141): the pure decision only.
 * Run with: npm run test:intent-miss
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ic = require(path.join(DIST, 'server/src/intentCheck'));
assert.equal(ic.missOutcome(0, false), 'first'); console.log('  ok  a first miss is refused once for a correction');
assert.equal(ic.missOutcome(1, false), 'raise'); console.log('  ok  a second miss with nothing done raises an incident');
assert.equal(ic.missOutcome(1, true), 'already_done'); assert.equal(ic.missOutcome(0, true), 'already_done');
console.log('  ok  an extra call after the ask was already carried out is refused without an incident');
const a = 'Send a Slack DM as Bays to Kavin (U0BNQGG020Y), with a marked copy to Jason Bays (U0A9V97949F). The message says: "x. refs: IC-1."';
assert.equal(ic.actionTarget('send_nudge', a), 'Send a Slack DM as Bays to Kavin (U0BNQGG020Y), with a marked copy to Jason Bays (U0A9V97949F)');
assert.equal(ic.actionTarget('send_nudge', 'Send a Slack DM as Bays to Destiny Arupi (U0AEW3TBYH1). The message says: "y"'), 'Send a Slack DM as Bays to Destiny Arupi (U0AEW3TBYH1)');
assert.equal(ic.actionTarget('update_record', a), null); assert.equal(ic.actionTarget('send_nudge', 'no marker'), null);
console.log('  ok  a nudge is only "already done" by a pass to the same recipients, never by its wording or another person');
assert.ok(/not a miss on its own/.test(ic.SYSTEM) && /IC-, NUD-/.test(ic.SYSTEM));
console.log('  ok  the check is told a refs line of record ids is metadata and not a miss on its own');
process.exit(0);
