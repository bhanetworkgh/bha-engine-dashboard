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
// 12 Dec 2026 (Jason, C0ASMPYQLG3 1797035591.331469): a valid nudge is never refused over a missing checklist.
// The 6I43 nudge of 11 Dec (audit 13391) named its loop and no checklist and sent nothing; it now goes, tracked.
const k = n.trackedFrom({ loop_ids: '["LOOP-1796989712991-6I43"]', text: '6I43 (422 ingest) is now on your table with scope set. Classify the 422s, propose fix+tests, and log an EV showing Twin and dashboard agree again.' });
assert.equal(k.error, null);
assert.equal(k.tracked.checklist, '6I43 (422 ingest) is now on your table with scope set');
assert.equal(k.tracked.checklist_from_text, true);
assert.deepEqual(k.tracked.loop_ids, ['LOOP-1796989712991-6I43']);
assert.equal(n.trackedFrom({ loop_ids: ['LOOP-1-AAAA'], checklist: 'x' }).tracked.checklist_from_text, undefined, 'a named checklist is never replaced');
assert.equal(n.checklistFromText('<@U0BNQGG020Y>, please *close* the loop. Then reply.'), 'please close the loop');
assert.equal(n.checklistFromText('', ['LOOP-1-AAAA']), 'Nudge on LOOP-1-AAAA');
assert.ok(n.checklistFromText('word '.repeat(60)).length <= 100);
const c1 = n.trackedFrom({ checklist: 'Close-out', text: 'Kavin, on LOOP-1796989712991-6I43 please set a date.' });
assert.deepEqual(c1.tracked.loop_ids, ['LOOP-1796989712991-6I43'], 'a checklist without loop_ids takes the loop the text names');
const c2 = n.trackedFrom({ checklist: 'x', text: 'no loop here' });
assert.equal(c2.error, null);
assert.equal(c2.tracked, null);
assert.match(c2.note, /Sent untracked/, 'a checklist with no loop anywhere is sent untracked, and the answer says so');
ok('a missing checklist is read from the text, a missing loop from the text, and neither stops a valid nudge');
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
  const db = { query: async (sql, vals) => { seen.push([sql, vals]); return { rows: [{ nudge_id: 'NUD-1', recipient_slack_id: 'U0AEW3TBYH1', status: 'sent', loop_ids: ['LOOP-1796928392188-BD8Y'], checklist: 'Nudge store', due_date: null, same: true }], rowCount: 1 }; } };
  const open = await n.openFor(['U0AEW3TBYH1', 'U0A9V97949F'], t, db);
  assert.equal(open.size, 1);
  assert.equal(open.get('U0AEW3TBYH1').nudge_id, 'NUD-1');
  assert.match(seen[0][0], /status = ANY/);
  assert.match(seen[0][0], /loop_ids && /);
  assert.deepEqual(seen[0][1][2], ['pending', 'sent', 'acked']);
  assert.equal((await n.openFor([], t, db)).size, 0);
  ok('the open-nudge lookup matches recipient, checklist, open states and any shared loop');

  // --- used / not used, and why (11 Dec 2026) ---
  const SL = 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1796994204210539';
  assert.equal(n.checkOutcome({ outcome: 'acted', source_link: 'not a link', proof: 'https://github.com/x/y/pull/1', debrief: { done: 'merged the PR for X', next: 'none', open_concerns: 'none' } }).reason, 'source_link_required');
  assert.equal(n.checkOutcome({ outcome: 'maybe', source_link: SL }).reason, 'bad_outcome');
  assert.equal(n.checkOutcome({ outcome: 'acted', source_link: SL, proof: 'done', debrief: { done: 'merged the PR for X', next: 'none', open_concerns: 'none' } }).reason, 'proof_required');
  assert.equal(n.checkOutcome({ outcome: 'acted', source_link: SL, proof: 'LOOP-1796928392188-BD8Y', debrief: { done: 'short', next: 'none', open_concerns: 'none' } }).reason, 'debrief_incomplete');
  assert.equal(n.checkOutcome({ outcome: 'acted', source_link: SL, proof: 'LOOP-1796928392188-BD8Y', debrief: { done: 'merged the PR for the nudge store', open_concerns: 'none' } }).reason, 'debrief_incomplete');
  const acted = n.checkOutcome({ outcome: 'acted', source_link: SL, proof: 'https://github.com/x/y/pull/1', debrief: { done: 'merged the PR for the nudge store', next: 'Destiny to review LOOP-1796928392188-BD8Y', open_concerns: 'none' } });
  assert.equal(acted.ok, true);
  assert.equal(acted.outcome, 'acted');
  assert.equal(n.checkOutcome({ outcome: 'not_acted', source_link: SL, why: 'no time', category: 'no_time' }).reason, 'why_required');
  assert.equal(n.checkOutcome({ outcome: 'not_acted', source_link: SL, why: 'I did not understand what was being asked of me', category: 'because' }).reason, 'category_required');
  const notActed = n.checkOutcome({ outcome: 'not_acted', source_link: SL, why: 'I did not understand what was being asked of me', category: 'unclear_ask' });
  assert.equal(notActed.ok, true);
  assert.equal(notActed.category, 'unclear_ask');
  ok('an outcome is the person\'s own stated words with a Slack link: acted needs proof and a full debrief, not_acted needs a reason and a category');

  assert.equal(n.mayState('U0AAAAAAA', 'U0AAAAAAA'), true);
  assert.equal(n.mayState('U0AEW3TBYH1', 'U0AAAAAAA'), true);
  assert.equal(n.mayState('U0BBBBBBB', 'U0AAAAAAA'), false);
  const calls = [];
  const odb = (status, recipient) => ({ query: async (sql, vals) => { calls.push([sql, vals]); return /SELECT status/.test(sql) ? { rows: status ? [{ status, recipient_slack_id: recipient, outcome: null }] : [], rowCount: status ? 1 : 0 } : { rows: [], rowCount: 1 }; } });
  assert.equal((await n.recordOutcome({ nudge_id: 'NUD-9', by: 'U0AAAAAAA', checked: acted }, odb(null, 'U0AAAAAAA'))).reason, 'not_found');
  assert.equal((await n.recordOutcome({ nudge_id: 'NUD-1', by: 'U0AAAAAAA', checked: acted }, odb('closed', 'U0AAAAAAA'))).reason, 'already_closed');
  assert.equal((await n.recordOutcome({ nudge_id: 'NUD-1', by: 'U0BBBBBBB', checked: acted }, odb('sent', 'U0AAAAAAA'))).reason, 'not_permitted');
  const rec = await n.recordOutcome({ nudge_id: 'NUD-1', by: 'U0AAAAAAA', checked: acted }, odb('sent', 'U0AAAAAAA'));
  assert.equal(rec.ok, true);
  assert.equal(rec.status, 'acked');
  const upd = calls.filter(([q]) => /UPDATE engine_nudges SET outcome/.test(q)).pop();
  assert.equal(upd[1][1], 'acted');
  const recN = await n.recordOutcome({ nudge_id: 'NUD-1', by: 'U0AAAAAAA', checked: notActed }, odb('sent', 'U0AAAAAAA'));
  assert.equal(recN.status, 'sent');
  ok('only the person it reached, Destiny or Jason states an outcome; acted moves a nudge to acked, not_acted leaves it open; a closed or unknown nudge is refused');

  const sdb = { query: async (sql) => (/GROUP BY/.test(sql) ? { rows: [{ outcome: 'acted', category: null, n: '3' }, { outcome: 'not_acted', category: 'unclear_ask', n: '2' }, { outcome: null, category: null, n: '5' }] } : { rows: [] }) };
  const sum = await n.outcomeSummary({ days: 30 }, sdb);
  assert.equal(sum.nudges, 10);
  assert.equal(sum.acted, 3);
  assert.equal(sum.not_acted, 2);
  assert.equal(sum.no_answer_yet, 5);
  assert.deepEqual(sum.not_acted_by_category, { unclear_ask: 2 });
  ok('the summary counts silence apart from acted and not acted');

  const reads = [];
  const rdb = { query: async (sql, vals) => { if (/engine_mcp_writes/.test(sql)) return { rows: [{ audit_id: 7, natural_id: 'NUD-1-AB12', detail: 'due a -> b' }] }; reads.push([sql, vals]); return { rows: [{ nudge_id: 'NUD-1-AB12', status: 'closed', matched: '1' }], rowCount: 1 }; } };
  assert.equal((await n.readNudges({}, rdb)).reason, 'bad_ask');
  assert.equal((await n.readNudges({ loop_id: 'PKU3' }, rdb)).reason, 'bad_ask');
  const byId = await n.readNudges({ nudge_ids: 'nud-1-ab12, NUD-2-CD34' }, rdb);
  assert.equal(byId.nudges[0].due_changes[0].audit_id, 7);
  assert.deepEqual(byId.not_found, ['NUD-2-CD34']);
  assert.deepEqual(byId.nudges, [{ nudge_id: 'NUD-1-AB12', status: 'closed', due_changes: [{ audit_id: 7, detail: 'due a -> b' }] }]);
  assert.ok(!/status <> 'closed'/.test(reads.pop()[0]));
  await n.readNudges({ loop_id: 'LOOP-1798115749370-PKU3' }, rdb);
  assert.ok(/status <> 'closed'/.test(reads.pop()[0]));
  await n.readNudges({ loop_id: 'LOOP-1798115749370-PKU3', include_closed: true }, rdb);
  assert.ok(!/status <> 'closed'/.test(reads.pop()[0]));
  ok('a nudge is read back by id whatever its status, a loop read is the open ones, and a missing id is named');
  // set_nudge_due: the record names the day, or nothing moves.
  assert.equal(n.namesDay('by Mon 4 Jan 2027, 12:00 PM IST', '2027-01-04'), true); c++;
  assert.equal(n.namesDay('2027-01-04', '2027-01-04'), true); c++;
  assert.equal(n.namesDay('by 14 Jan 2027', '2027-01-04'), false); c++;
  assert.equal(n.namesDay('by 4 Jan 2028', '2027-01-04'), false); c++;
  const loopId = 'LOOP-1798115749370-PKU3';
  let wrote = null;
  const fake = (row, src) => ({ query: async (sql, vals) => {
    if (sql.startsWith('SELECT status')) return { rows: row ? [row] : [] };
    if (sql.startsWith('SELECT')) return { rows: src ? [src] : [] };
    wrote = { sql, vals }; return { rows: [], rowCount: 1 };
  } });
  const opened = { status: 'sent', due_date: '2027-01-01T06:30:00Z', loop_ids: [loopId] };
  const ask = { nudge_id: 'NUD-1-AAAA', due_date: '2027-01-04T12:00:00+05:30', source_id: 'DW-1-BBBB' };
  const moved = await n.setNudgeDue(ask, fake(opened, { record_id: loopId, d: 'by Mon 4 Jan 2027' }));
  assert.equal(moved.ok, true); assert.equal(moved.after, '2027-01-04T06:30:00.000Z'); assert.match(wrote.sql, /huddle_at = NULL/); c += 3;
  wrote = null;
  assert.equal((await n.setNudgeDue(ask, fake(opened, { record_id: loopId, d: 'by 2 Jan 2027' }))).reason, 'source_does_not_name_it'); c++;
  assert.equal((await n.setNudgeDue(ask, fake(opened, { record_id: 'LOOP-1-ZZZZ', d: '4 Jan' }))).reason, 'source_not_linked'); c++;
  assert.equal((await n.setNudgeDue(ask, fake({ ...opened, status: 'closed' }, null))).reason, 'already_closed'); c++;
  assert.equal((await n.setNudgeDue({ ...ask, due_date: '2027-01-04' }, fake(opened, null))).reason, 'bad_date'); c++;
  assert.equal(wrote, null); c++;

  console.log(`\n${c} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
