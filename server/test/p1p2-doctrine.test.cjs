/**
 * The P1/P2 infra pay doctrine (20 Dec 2026, SOP c704ed03): pure rules, plus annotate() and the watch penalty against a
 * stand-in database. Run with: npm run test:p1p2-doctrine
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused@127.0.0.1:1/unused';
const d = require(path.join(DIST, 'server/src/p1p2Doctrine'));
const ps = require(path.join(DIST, 'server/src/paySuggest'));
const pn = require(path.join(DIST, 'server/src/payNote'));
const wp = require(path.join(DIST, 'server/src/watchPenalty'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const at = (s) => new Date(s);
const NOW = at('2026-12-28T12:00:00Z');
const h = (when, keys, before, after) => ({ changed_at: when, changed_keys: keys, before_fields: before, after_values: after });

// What counts as P1/P2.
assert.ok(d.isP1P2Text('P1 relay board') && d.isP1P2Text('Pilot 1 racks') && d.isP1P2Text('P2.0 gate') && d.isP1P2Text('fix p2 sensor'));
assert.ok(!d.isP1P2Text('P10 thing') && !d.isP1P2Text('help2 page') && !d.isP1P2Text('PR 12 merged'));
const HW = new Set(['VFARM_HARDWARE']);
// Lane scope (Jason, 20 Dec 2026): a marked lane, or a loop tagged p1/p2 itself. Words alone, in an unmarked lane, never count.
assert.ok(d.isP1P2Loop({ What: 'Ship the P1 spine', lane_tag: 'VFARM_HARDWARE' }, HW));
assert.ok(!d.isP1P2Loop({ What: 'Ship the P1 spine', lane_tag: 'CST' }, HW), 'a P1-worded CST loop is not in scope');
assert.ok(!d.isP1P2Loop({ What: 'Ship the P1 spine', lane_tag: 'KIOSK' }, HW), 'a P1-worded KIOSK loop is not in scope');
assert.ok(!d.isP1P2Loop({ What: 'Ship the P1 spine' }, HW), 'a loop with no lane is not in scope');
assert.ok(d.isP1P2Loop({ What: 'x', p1: true, lane_tag: 'CST' }, HW), 'a CST loop tagged p1 is in scope');
assert.ok(!d.isP1P2Loop({ What: 'tidy docs', lane_tag: 'VFARM_HARDWARE' }, HW), 'a marked lane alone is not P1/P2 work');
assert.ok(!d.isP1P2Loop({ What: 'Ship the P1 spine', lane_tag: 'VFARM_HARDWARE' }, new Set()), 'no marked lane: words alone never count');
assert.ok(d.watchIsP1P2({ decision: 'who owns P1 relay?' }, null, 'VFARM_HARDWARE', HW));
assert.ok(d.watchIsP1P2({ decision: 'who owns it' }, { What: 'P2 gate', lane_tag: 'VFARM_HARDWARE' }, 'VFARM_HARDWARE', HW));
assert.ok(!d.watchIsP1P2({ decision: 'who owns it' }, { What: 'docs', lane_tag: 'VFARM_HARDWARE' }, 'VFARM_HARDWARE', HW));
assert.ok(!d.watchIsP1P2({ decision: 'who owns P1 relay?' }, null, 'CST', HW), 'a P1-worded CST watch is the ladder, not the doctrine');
assert.ok(!d.watchIsP1P2({ decision: 'who owns P1 relay?' }, null, null, HW));
assert.ok(d.watchIsP1P2({ decision: 'who owns it' }, { What: 'x', p2: true }, 'CST', HW), 'a watch on a loop tagged p2 is in scope');
assert.ok(d.watchIsP1P2({ decision: 'P1 thing' }, null, 'GENIE', new Set(['GENIE'])), 'a lane marked later is in scope');
ok('P1, P2, P1.0 and Pilot 1 are named; P10 and PR 12 are not');

assert.equal(d.dueEnd('2026-12-22').toISOString(), '2026-12-22T23:59:59.999Z');
assert.equal(d.dueEnd('nonsense'), null);
assert.ok(d.isEscalationEntry('2026-12-22 (Destiny): ESCALATION: relay board slips') && d.isEscalationEntry('ESCALATION slips') && !d.isEscalationEntry('2026-12-22 (Destiny): no escalation needed'));
ok('a date-only due date ends at the end of its UTC day; an ESCALATION entry is recognised');

// 1. Original date passed, open, nothing on record: a silent miss.
let m = d.silentMisses({ due: '2026-12-22', status: 'Open' }, [], NOW);
assert.equal(m.length, 1); assert.equal(m[0].ended_at, null);
// not due yet
assert.equal(d.silentMisses({ due: '2026-12-30', status: 'Open' }, [], NOW).length, 0);
// no date at all
assert.equal(d.silentMisses({ due: '', status: 'Open' }, [], NOW).length, 0);
ok('a passed due date with no escalation is a silent miss; a future or missing date is not');

// 2. Moved before it passed: the plan was reset in advance. The new date is judged on its own.
const moveEarly = h('2026-12-20T10:00:00Z', ['Due Date'], { 'Due Date': '2026-12-22' }, { 'Due Date': '2026-12-30' });
assert.equal(d.silentMisses({ due: '2026-12-30', status: 'Open' }, [moveEarly], NOW).length, 0);
m = d.silentMisses({ due: '2026-12-30', status: 'Open' }, [moveEarly], at('2027-01-02T00:00:00Z'));
assert.equal(m.length, 1); assert.equal(m[0].due, '2026-12-30');
ok('moving the date before it passes is escalation; the new date, passed silently, is a new miss and the old one is not');

// 3. An ESCALATION entry before the date counts; one after does not.
const esc = (when, entry) => h(when, ['decision_log'], { decision_log: ['2026-12-01 (X): started'] }, { decision_log: ['2026-12-01 (X): started', entry] });
assert.equal(d.silentMisses({ due: '2026-12-22', status: 'Open' }, [esc('2026-12-21T09:00:00Z', '2026-12-21 (Kavin): ESCALATION: slips to the 29th')], NOW).length, 0);
assert.equal(d.silentMisses({ due: '2026-12-22', status: 'Open' }, [esc('2026-12-23T09:00:00Z', '2026-12-23 (Kavin): ESCALATION: slips')], NOW).length, 1);
assert.equal(d.silentMisses({ due: '2026-12-22', status: 'Open' }, [esc('2026-12-21T09:00:00Z', '2026-12-21 (Kavin): on it, going well')], NOW).length, 1);
ok('an ESCALATION line written before the date protects it; after, or a plain progress line, does not');

// 4. Moved only after it passed: the old date was missed silently.
const moveLate = h('2026-12-24T10:00:00Z', ['Due Date'], { 'Due Date': '2026-12-22' }, { 'Due Date': '2027-01-10' });
m = d.silentMisses({ due: '2027-01-10', status: 'Open' }, [moveLate], NOW);
assert.equal(m.length, 1); assert.equal(m[0].due, '2026-12-22'); assert.equal(m[0].ended_by, 'moved_late');
ok('a date moved after it passed is a silent miss, found late');

// 5. An escalation before the FIRST date does not protect the date it was moved to.
const both = [esc('2026-12-20T09:00:00Z', '2026-12-20 (Kavin): ESCALATION: slips'), h('2026-12-20T09:05:00Z', ['Due Date'], { 'Due Date': '2026-12-22' }, { 'Due Date': '2026-12-26' })];
m = d.silentMisses({ due: '2026-12-26', status: 'Open' }, both, NOW);
assert.equal(m.length, 1); assert.equal(m[0].due, '2026-12-26');
const both2 = [...both, esc('2026-12-25T09:00:00Z', '2026-12-25 (Kavin): ESCALATION: slips again')];
assert.equal(d.silentMisses({ due: '2026-12-26', status: 'Open' }, both2, NOW).length, 0);
ok('an escalation made for the old date does not protect the new one; one made after the move does');

// 6. Closed in time is not a miss; closed late is; closed with no readable time goes to the builder.
const closed = (when) => h(when, ['Status'], { Status: 'Open' }, { Status: 'Closed' });
assert.equal(d.silentMisses({ due: '2026-12-22', status: 'Closed' }, [closed('2026-12-22T20:00:00Z')], NOW).length, 0);
m = d.silentMisses({ due: '2026-12-22', status: 'Closed' }, [closed('2026-12-24T08:00:00Z')], NOW);
assert.equal(m.length, 1); assert.equal(m[0].ended_by, 'closed_late');
assert.equal(d.silentMisses({ due: '2026-12-22', status: 'Closed' }, [], NOW).length, 0);
ok('closed in time is no miss; closed late is; a close with no readable time is read for the builder');

// 7. Which logs fall on a miss.
const miss = { due: '2026-12-22', due_end: '2026-12-22T23:59:59.999Z', ended_at: '2026-12-24T08:00:00Z', ended_by: 'closed_late' };
assert.equal(d.logOnMiss(miss, at('2026-12-22T15:00:00Z')), false);
assert.equal(d.logOnMiss(miss, at('2026-12-23T15:00:00Z')), true);
assert.equal(d.logOnMiss(miss, at('2026-12-24T22:00:00Z')), true);
assert.equal(d.logOnMiss(miss, at('2026-12-25T00:30:00Z')), false);
assert.equal(d.logOnMiss({ ...miss, ended_at: null, ended_by: null }, at('2027-01-05T00:00:00Z')), true);
ok('a log is on a miss from the day after the date to the end of the day the date stopped being in force');

// assess() and annotate() against a stand-in database.
const BUILDER = 'U0KAVIN0001';
const LOOP = 'LOOP-1797000000000-ABCD';
function fakeDb({ loop, hist }) {
  return { query: async (sql) => {
    if (/FROM engine_lane_profiles/.test(sql)) return { rows: [{ lane_id: 'VFARM_HARDWARE' }] };
    if (/FROM engine_loops WHERE natural_id = ANY/.test(sql)) return { rows: loop ? [{ natural_id: LOOP, fields: loop }] : [] };
    if (/FROM engine_record_history/.test(sql)) return { rows: hist ?? [] };
    return { rows: [] };
  } };
}
const log = (extra = {}) => ({ 'Builder User ID': BUILDER, 'Builder Name': 'Kavin', 'Submission ID': 'S-1', Timestamp: '2026-12-23T10:00:00Z', Transcript: `Worked on ${LOOP} today.`, Summary: '', ...extra });
const p1Loop = { What: 'P1 relay board', lane_tag: 'VFARM_HARDWARE', Status: 'Open', 'Due Date': '2026-12-22', 'Assignee Slack User ID': BUILDER };
(async () => {
  let a = await d.assess(log(), fakeDb({ loop: p1Loop }), NOW);
  assert.equal(a.applies, true); assert.equal(a.loops[0].loop_id, LOOP); assert.match(a.line, /SOP c704ed03/);
  ok('assess: a P1 loop of the builder, passed with no escalation, applies');

  a = await d.assess(log(), fakeDb({ loop: { ...p1Loop, What: 'tidy docs' } }), NOW);
  assert.equal(a.applies, false); ok('assess: a loop that is not P1/P2 never applies');
  a = await d.assess(log(), fakeDb({ loop: { ...p1Loop, 'Assignee Slack User ID': 'U0OTHER' } }), NOW);
  assert.equal(a.applies, false); ok('assess: someone else\'s P1 loop named in the log never applies');
  a = await d.assess(log({ Timestamp: '2026-12-21T10:00:00Z' }), fakeDb({ loop: p1Loop }), NOW);
  assert.equal(a.applies, false); ok('assess: a log written before the date passed never applies');
  a = await d.assess(log(), fakeDb({ loop: p1Loop, hist: [esc('2026-12-21T09:00:00Z', '2026-12-21 (Kavin): ESCALATION: slips')] }), NOW);
  assert.equal(a.applies, false); ok('assess: an escalation on the loop before the date means 0% does not apply');
  a = await d.assess(log({ Transcript: 'no loops named' }), fakeDb({ loop: p1Loop }), NOW);
  assert.equal(a, null); ok('assess: a log naming no loop is not assessed');
  a = await d.assess(log({ 'Builder Name': 'Kavin', 'Builder User ID': 'U0X' }), fakeDb({ loop: { ...p1Loop, 'Assignee Slack User ID': '', working_builder: 'Kavin' } }), NOW);
  assert.equal(a.applies, true); ok('assess: the working builder is accountable too');

  // annotate: the suggestion is 0%, docked, tagged, and the doctrine line leads the flags.
  const pastLoop = { ...p1Loop, 'Due Date': '2026-12-10' };
  const out = await ps.annotate({ ...log({ Timestamp: '2026-12-11T10:00:00Z' }), 'Work Parts': JSON.stringify([{ what: 'relay board', kind: 'code', merged: true, integrated: true, live_event: true, evidence: 'PR 12' }]) }, fakeDb({ loop: pastLoop }));
  const sug = JSON.parse(out['Pay Suggestion']);
  assert.equal(sug.pay_recommendation, 'none'); assert.equal(sug.rest, 'dock'); assert.equal(sug.credited_share, 0); assert.equal(sug.held_share, 0); assert.equal(sug.docked_share, 1);
  assert.equal(sug.reason_tag, 'P1P2_SILENT_MISS'); assert.match(sug.flags[0], /P1\/P2 doctrine/); assert.equal(sug.doctrine.loops[0].loop_id, LOOP);
  assert.match(sug.doctrine.normal_suggestion_line, /Full day/);
  ok('annotate: the suggestion is 0% docked with the doctrine tag; the normal suggestion is kept beside it');

  const out2 = await ps.annotate({ ...log({ Timestamp: '2026-12-11T10:00:00Z' }), 'Work Parts': JSON.stringify([{ what: 'relay board', kind: 'code', merged: true, integrated: true, live_event: true, evidence: 'PR 12' }]) }, fakeDb({ loop: { ...p1Loop, 'Due Date': '2099-01-01' } }));
  assert.equal(JSON.parse(out2['Pay Suggestion']).pay_recommendation, 'full'); ok('annotate: a log that is on time is suggested exactly as before');

  // payNote: the tag is allowed and an override is visible on the event.
  assert.ok(pn.REASON_TAGS.includes('P1P2_SILENT_MISS'));
  assert.deepEqual(pn.doctrineAudit(null, 1), {}); assert.deepEqual(pn.doctrineAudit({}, 1), {});
  assert.deepEqual(pn.doctrineAudit(sug, 0).p1p2_doctrine, { sop: 'c704ed03', loops: [LOOP], followed: true, overridden: false });
  assert.equal(pn.doctrineAudit(sug, 1).p1p2_doctrine.overridden, true);
  ok('payNote: the tag is a legal reason; a decision that pays a doctrine 0% is marked overridden on its event');

  // A P1-worded loop in CST is not assessed.
  a = await d.assess(log(), fakeDb({ loop: { ...p1Loop, lane_tag: 'CST' } }), NOW);
  assert.equal(a.applies, false); assert.deepEqual(a.checked, []); ok('assess: a P1-worded CST loop is not P1/P2 infra, so 0% never applies');

  // The real-answer test (Jason, 20 Dec 2026), pure part.
  {
    const posted = at('2026-12-21T10:00:00Z');
    const none = { moved: false, held_ev: new Set(), own_refs: ['LOOP-1-OWNX'] };
    assert.equal(wp.classify('blocked on the board, new date 2026-12-28', posted, none), null, 'a dated blocker alone is not a real answer');
    assert.deepEqual(wp.classify('blocked on the relay, new date 2026-12-28, tracked in https://github.com/x/y/pull/9', posted, none), { kind: 'blocker', new_date: '2026-12-28' }, 'a blocker with a linked dependency is');
    assert.equal(wp.classify('blocked on LOOP-1-OWNX, new date 2026-12-28', posted, none), null, 'pointing at its own loop is not a dependency');
    assert.equal(wp.classify('done: https://github.com/x/y/pull/9', posted, none), null, 'an evidence link with no movement is not a real answer');
    assert.deepEqual(wp.classify('done: https://github.com/x/y/pull/9', posted, { ...none, moved: true }), { kind: 'evidence' }, 'an evidence link, with the loop moved, is');
    assert.deepEqual(wp.classify('see EV-1797000000000-ABCD', posted, { ...none, held_ev: new Set(['EV-1797000000000-ABCD']) }), { kind: 'evidence' }, 'a held EV record is');
    assert.equal(wp.classify('on it, will look today', posted, { ...none, moved: true }), null);
    // the original rule is unchanged where no strict context is given
    assert.deepEqual(wp.classify('blocked on the board, new date 2026-12-28', posted), { kind: 'blocker', new_date: '2026-12-28' });
    assert.deepEqual(wp.classify('done: https://github.com/x/y/pull/9', posted), { kind: 'evidence' });
    const opened = at('2026-12-10T00:00:00Z'); const esc = at('2026-12-21T00:00:00Z');
    const msg = [{ ts: String(at('2026-12-15T09:00:00Z').getTime() / 1000), text: 'blocked on the board, new date 2026-12-30' }];
    assert.equal(wp.silence(msg, opened, esc).clean, true);
    assert.equal(wp.silence(msg, opened, esc, none).clean, false);
    assert.equal(wp.silence(msg, opened, esc, { ...none, moved: true }).clean, false, 'moved does not turn a bare blocker into an answer');
    ok('doctrine real answer: a dated blocker alone, or evidence with no movement, is not an answer; a linked dependency, a moved loop or a held EV is');
  }

  // watchPenalty: VFARM_HARDWARE is in scope; a P1/P2 penalty reads as the whole day; the ladder is untouched.
  assert.ok(wp.inScopeLane('VFARM_HARDWARE') && wp.inScopeLane('CST') && !wp.inScopeLane('CAPITAL') && !wp.inScopeLane('GENIE'));
  assert.equal(wp.takeOff(1, 0, 1).credited, 0); assert.equal(wp.takeOff(0.5, 0.5, 1).taken, 1);
  assert.match(wp.cardFlag({ watch_id: 'DW-1', share: 1, level: 1, penalty_id: 'WP-1' }), /100%.*P1\/P2 doctrine, the whole miss day only/);
  assert.match(wp.cardFlag({ watch_id: 'DW-1', share: 0.25, level: 2, penalty_id: 'WP-1' }), /25%.*escalation 2/);
  // The thread line says "the miss day" for a doctrine penalty and never "next log"; the ladder keeps its own wording.
  const tl = wp.threadLine({ owner: 'U1', finding: 'P1P2_SILENT_MISS', logCount: 2, doctrine: true, share: 1, escalatedAt: new Date('2026-12-21T14:45:29Z'), level: 1, id: 'WP-1' });
  assert.match(tl, /comes off the miss day, 2026-12-21 \(UTC\)/);
  assert.match(tl, /0% pay for that day only; nothing carries to a later day/);
  assert.doesNotMatch(tl, /next log/);
  const ladder = wp.threadLine({ owner: 'U1', finding: 'silent', logCount: 1, doctrine: false, share: 0.25, escalatedAt: new Date('2026-12-21T14:45:29Z'), level: 2, id: 'WP-2' });
  assert.match(ladder, /of a day comes off your next log/); assert.doesNotMatch(ladder, /miss day/);
  assert.deepEqual([1, 2, 3, 4].map(wp.shareFor), [0.1, 0.25, 0.5, 0.5]);
  ok('watchPenalty: VFARM_HARDWARE is in scope, a P1/P2 penalty takes the whole day, 10/25/50 stays for the rest');

  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
