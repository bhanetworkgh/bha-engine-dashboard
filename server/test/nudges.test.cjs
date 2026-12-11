/*
 * The Nudge store's rules (11 Dec 2026, Destiny; SOP 38e146fc, build gate BG-1796991194187-P1SP).
 * Pure: no database, no network. openFor is run against a fake database handle.
 *
 * Run with:  npm run test:nudges
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const n = require(path.join(DIST, 'server/src/nudges.js'));
let c = 0;
const ok = (m) => { c += 1; console.log('  ok  ' + m); };

assert.equal(n.dedupeKey('U1AAAAAAA', ['LOOP-2-BBBB', 'LOOP-1-AAAA'], 'Close-out items'), 'U1AAAAAAA:LOOP-1-AAAA+LOOP-2-BBBB:close-out-items');
assert.equal(n.dedupeKey('U1AAAAAAA', ['LOOP-1-AAAA', 'LOOP-2-BBBB', 'LOOP-1-AAAA'], ' close-out  items'), n.dedupeKey('U1AAAAAAA', ['LOOP-2-BBBB', 'LOOP-1-AAAA'], 'Close-out items'));
ok('the dedupe key is recipient:loops:checklist, and the same set of loops is the same key');

assert.deepEqual(n.trackedFrom({}), { tracked: null, error: null });
assert.ok(n.trackedFrom({ loop_ids: ['LOOP-1-AAAA'] }).error, 'loops without a checklist are refused');
assert.ok(n.trackedFrom({ checklist: 'x' }).error, 'a checklist without loops is refused');
assert.match(n.trackedFrom({ loop_ids: ['not-a-loop'], checklist: 'x' }).error, /Not loop ids/);
assert.match(n.trackedFrom({ loop_ids: ['LOOP-1-AAAA'], checklist: 'x', due_date: 'someday' }).error, /not a date/);
const t = n.trackedFrom({ loop_ids: 'LOOP-1796928392188-BD8Y, LOOP-1796928375588-RXRS', checklist: 'Nudge store', due_date: '2026-12-12', owner: 'destiny' }).tracked;
assert.equal(t.loop_ids.length, 2);
assert.deepEqual(n.trackedFrom({ loop_ids: '["LOOP-1796928392188-BD8Y"]', checklist: 'x' }).tracked.loop_ids, ['LOOP-1796928392188-BD8Y']);
assert.equal(t.escalation_target, 'U0A9V97949F');
assert.equal(t.escalation_after_hours, 168);
assert.equal(t.due_date, '2026-12-12T00:00:00.000Z');
ok('a tracked nudge names its loops and checklist; bad ids and dates are refused with the reason; escalation defaults to Jason at 168 hours');

const base = { nudge_id: 'N', recipient_slack_id: 'U0AEW3TBYH1', owner: null, loop_ids: ['LOOP-1-AAAA'], checklist: 'x', due_date: '2026-12-01T00:00:00Z', status: 'sent', reminders_sent: 0, escalated_at: null, snoozed_until: null, escalation_after_hours: 168 };
const at = (h) => new Date(Date.parse(base.due_date) + h * 3_600_000);
assert.equal(n.cadenceStep(base, at(23)), null);
assert.equal(n.cadenceStep(base, at(24)), 'reminder_1');
assert.equal(n.cadenceStep({ ...base, reminders_sent: 1 }, at(30)), null);
assert.equal(n.cadenceStep({ ...base, reminders_sent: 1 }, at(72)), 'reminder_2');
assert.equal(n.cadenceStep({ ...base, reminders_sent: 2 }, at(100)), null);
assert.equal(n.cadenceStep({ ...base, reminders_sent: 2 }, at(168)), 'escalate');
assert.equal(n.cadenceStep({ ...base, reminders_sent: 2, escalated_at: '2026-12-08T00:00:00Z' }, at(400)), null);
ok('reminder 1 at 24 hours, reminder 2 at 72, escalation at 168, each once');

assert.equal(n.cadenceStep(base, at(24 * 8)), 'escalate');
ok('a nudge found 8 days late is escalated, not sent two reminders first');

assert.equal(n.cadenceStep({ ...base, status: 'closed' }, at(500)), null);
assert.equal(n.cadenceStep({ ...base, due_date: null }, at(500)), null);
assert.equal(n.cadenceStep({ ...base, snoozed_until: new Date(at(500).getTime() + 1000).toISOString() }, at(500)), null);
assert.equal(n.cadenceStep({ ...base, recipient_slack_id: 'U0BKT6MAW2Y' }, at(500)), null);
ok('closed, no due date, snoozed and a builder who left BHA get nothing');

assert.deepEqual(n.closeCheck('U0AEW3TBYH1', 'https://dashboard.bhanetwork.org/open-loops/LOOP-1-AAAA', null), { ok: true });
assert.equal(n.closeCheck('UBUILDER1', null, 'I replied in Slack').ok, false);
assert.equal(n.closeCheck('U0A9V97949F', null, 'ok').ok, false);
assert.equal(n.closeCheck('U0A9V97949F', null, 'Jason closed it: no longer needed').ok, true);
assert.equal(n.closeCheck('UBUILDER1', 'not a link', 'a long enough reason').ok, false);
ok('a nudge closes on a proof link, or Destiny or Jason with a reason; a Slack reply alone never closes it');

(async () => {
  const seen = [];
  const db = { query: async (sql, vals) => { seen.push([sql, vals]); return { rows: [{ nudge_id: 'NUD-1', recipient_slack_id: 'U0AEW3TBYH1', status: 'sent', loop_ids: ['LOOP-1796928392188-BD8Y'] }], rowCount: 1 }; } };
  const open = await n.openFor(['U0AEW3TBYH1', 'U0A9V97949F'], t, db);
  assert.equal(open.size, 1);
  assert.equal(open.get('U0AEW3TBYH1').nudge_id, 'NUD-1');
  assert.match(seen[0][0], /status = ANY/);
  assert.match(seen[0][0], /loop_ids && /);
  assert.deepEqual(seen[0][1][2], ['pending', 'sent', 'acked']);
  assert.equal((await n.openFor([], t, db)).size, 0);
  ok('the open-nudge lookup matches recipient, checklist, open states and any shared loop');
  console.log(`\n${c} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
