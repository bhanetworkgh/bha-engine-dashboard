/*
 * Nudges and reminders waiting on Closed loops (21 Dec 2026, TIXM). Pure: no database, no network.
 * Run with:  npm run test:closed-loop-followups
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const m = require(path.join(DIST, 'server/src/mcp/closedLoopFollowups.js'));
let c = 0;
const ok = (s) => { c += 1; console.log('  ok  ' + s); };

const st = new Map([['LOOP-1791111111111-AAAA', 'Closed'], ['LOOP-1792222222222-BBBB', 'Closed'], ['LOOP-1793333333333-CCCC', 'Open']]);
const nudge = (id, loops) => ({ nudge_id: id, recipient_slack_id: 'U0AEW3TBYH1', loop_ids: loops, checklist: 'x', status: 'sent', sent_at: null });
const rem = (id, text) => ({ reminder_id: id, channel_id: 'C0ASMPYQLG3', text, post_at: '2027-01-08T09:00:00Z', slack_scheduled_id: 'Q1', requested_by: 'U0A9V97949F' });

assert.deepEqual(m.loopIdsIn('see loop-1791111111111-aaaa and LOOP-1791111111111-AAAA and LOOP-1792222222222-BBBB'), ['LOOP-1791111111111-AAAA', 'LOOP-1792222222222-BBBB']);
ok('loop ids are read from text once each');

const p = m.plan(
  [nudge('N1', ['LOOP-1791111111111-AAAA']), nudge('N2', ['LOOP-1791111111111-AAAA', 'LOOP-1793333333333-CCCC']), nudge('N3', ['LOOP-1794444444444-ZZZZ']), nudge('N4', [])],
  [rem('R1', 'Check in on LOOP-1792222222222-BBBB please'), rem('R2', 'Rotate on LOOP-1791111111111-AAAA, the 60-day rotation ritual'), rem('R3', 'LOOP-1793333333333-CCCC is open'), rem('R4', 'no loop named')],
  st,
);
assert.deepEqual(p.nudges.map((x) => x.nudge_id), ['N1']);
assert.deepEqual(p.reminders.map((x) => x.reminder_id), ['R1']);
assert.deepEqual(p.held_for_review.map((x) => x.id), ['R2']);
assert.equal(p.not_candidates.nudges_with_an_open_or_unknown_loop, 3);
assert.equal(p.not_candidates.reminders_with_an_open_or_unknown_loop, 1);
assert.equal(p.not_candidates.reminders_naming_no_loop, 1);
ok('only items whose every loop is Closed are candidates; an open, unknown or absent loop is never touched');
ok('a standing or recurring reminder is held for a person, not cleared');
console.log(`${c} checks passed`);
