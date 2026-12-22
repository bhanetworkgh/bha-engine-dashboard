/**
 * "Pay only for P1 movement" (20 Dec 2026, SOP c704ed03 point 1; Jason's definition in Slack thread 1794836096384769):
 * pure rules and annotate() against a stand-in database, then the same rule against a real Postgres when DATABASE_URL
 * is a local database whose name ends in _test. Run with: npm run test:p1-movement
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const realUrl = process.env.DATABASE_URL || '';
process.env.DATABASE_URL = realUrl || 'postgres://unused@127.0.0.1:1/unused';
const m = require(path.join(DIST, 'server/src/p1Movement'));
const ps = require(path.join(DIST, 'server/src/paySuggest'));
const pn = require(path.join(DIST, 'server/src/payNote'));
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };
const NOW = new Date('2026-12-28T12:00:00Z');
const DAY = '2026-12-23';
const h = (when, keys, before, after) => ({ changed_at: when, changed_keys: keys, before_fields: before, after_values: after });
const closed = (when, extra = {}) => h(when, ['Status'], { Status: 'In Progress' }, { Status: 'Closed', ...extra });

// ---- evidence is read from text, and only the kinds Jason named
{
  const r = m.evidenceRefs('merged https://github.com/bhanetworkgh/x/pull/118 and PR #119; deploy dep-d1abc2def3gh; npm run test:p1p2-doctrine passed; 22 checks passed; EV-1797000000000-ABCD; DW-1797000000001-WXYZ');
  assert.deepEqual(r.prs, ['PR 118', 'PR 119']);
  assert.deepEqual(r.deploys, ['dep-d1abc2def3gh']);
  assert.deepEqual(r.tests, ['npm run test:p1p2-doctrine', '22 checks passed']);
  assert.deepEqual(r.evs, ['EV-1797000000000-ABCD']);
  assert.deepEqual(r.dws, ['DW-1797000000001-WXYZ']);
  const none = m.evidenceRefs('done, looks good, see the thread. PR was discussed. test later');
  assert.deepEqual([none.prs, none.deploys, none.tests, none.evs, none.dws], [[], [], [], [], []]);
  ok('evidence: a merged PR id, a deploy id, a passing test, an EV id and a watch id are read; prose is not');
}

// ---- a movement is a real state change from In Progress to Closed, on the day
{
  const cur = { What: 'P1 relay board', Status: 'Closed', 'Close Evidence': 'PR 118 merged' };
  assert.equal(m.transitionsOn(DAY, cur, [closed('2026-12-23T10:00:00Z')]).length, 1);
  assert.equal(m.transitionsOn(DAY, cur, [closed('2026-12-22T23:59:59Z')]).length, 0, 'the day before is not the day');
  assert.equal(m.transitionsOn(DAY, cur, [closed('2026-12-24T00:00:00Z')]).length, 0, 'the day after is not the day');
  assert.equal(m.transitionsOn(DAY, cur, [h('2026-12-23T10:00:00Z', ['decision_log'], { decision_log: [] }, { decision_log: ['2026-12-23 (K): done'] })]).length, 0, 'a comment is not a state change');
  assert.equal(m.transitionsOn(DAY, cur, [h('2026-12-23T10:00:00Z', ['Status'], { Status: 'Open' }, { Status: 'Closed' })]).length, 0, 'Open to Closed is not In Progress to Closed');
  assert.equal(m.transitionsOn(DAY, cur, [h('2026-12-23T10:00:00Z', ['Status'], { Status: 'Open' }, { Status: 'In Progress' })]).length, 0, 'starting work is not completing it');
  assert.equal(m.transitionsOn(DAY, cur, [h('2026-12-23T10:00:00Z', ['Status'], { Status: 'In Progress' }, { Status: 'Open' })]).length, 0, 'reopening is not movement');
  const t = m.transitionsOn(DAY, cur, [closed('2026-12-23T10:00:00Z', { 'Close Evidence': 'EV-1797000000000-ABCD' })]);
  assert.match(t[0].text, /EV-1797000000000-ABCD/); assert.match(t[0].text, /PR 118/);
  ok('movement: only a real In Progress to Closed change on that UTC day counts; a comment, Open to Closed or a reopen does not');
}

// ---- a transition with no linked evidence item is not movement; held EV and tied watch count
{
  const loop = { id: 'LOOP-1797000000000-ABCD', what: 'P1 relay board' };
  const none = new Set();
  assert.equal(m.eventFrom(loop, { at: 'x', text: 'closed, all good' }, none, none), null, 'state changed, nothing backs it');
  const pr = m.eventFrom(loop, { at: 'x', text: 'merged in PR 118' }, none, none);
  assert.deepEqual(pr.evidence, [{ kind: 'pr', ref: 'PR 118', pr_unverified: true }], 'a PR is read from the text and flagged unverified');
  assert.equal(m.eventFrom(loop, { at: 'x', text: 'live as dep-d1abc2def3gh' }, none, none).evidence[0].kind, 'deploy');
  assert.equal(m.eventFrom(loop, { at: 'x', text: 'npm run test:relay 14 of 14 checks passed' }, none, none).evidence[0].kind, 'test');
  assert.equal(m.eventFrom(loop, { at: 'x', text: 'EV-1797000000000-ABCD' }, none, none), null, 'an EV that is not held (or is a test) is not evidence');
  assert.equal(m.eventFrom(loop, { at: 'x', text: 'EV-1797000000000-ABCD' }, new Set(['EV-1797000000000-ABCD']), none).evidence[0].kind, 'ev');
  assert.equal(m.eventFrom(loop, { at: 'x', text: 'DW-1797000000001-WXYZ cleared' }, none, none), null, 'watch text alone is not movement');
  assert.equal(m.eventFrom(loop, { at: 'x', text: 'DW-1797000000001-WXYZ cleared' }, none, new Set(['DW-1797000000001-WXYZ'])).evidence[0].kind, 'watch');
  ok('event: a state change with no evidence item is not movement; PR, deploy id, passing test, held EV and a watch tied to the loop each are');
}


// ---- progress: proof on the record that day counts even while the loop is still open (21 Dec 2026 correction)
{
  const dl = (at, add, before = []) => h(at, ['decision_log'], { decision_log: before }, { decision_log: [...before, add] });
  const cur = { What: 'P1 relay board', Status: 'In Progress' };
  assert.equal(m.progressOn(DAY, [dl('2026-12-23T10:00:00Z', '2026-12-23 (K): PR 131 opened for the relay board')]).length, 1, 'a PR written to the loop that day');
  assert.equal(m.progressOn(DAY, [dl('2026-12-22T23:00:00Z', '2026-12-22 (K): PR 131')]).length, 0, 'the day before is not the day');
  assert.equal(m.eventFrom({ id: 'L', what: 'x' }, m.progressOn(DAY, [dl('2026-12-23T10:00:00Z', 'working on it, no link yet')])[0], new Set(), new Set(), 'progress', 'In Progress'), null, 'a comment with no proof is not movement');
  const p = m.progressOn(DAY, [dl('2026-12-23T10:00:00Z', 'ran npm run test:relay 14 of 14 checks passed')])[0];
  assert.equal(m.eventFrom({ id: 'L', what: 'x' }, p, new Set(), new Set(), 'progress', 'In Progress').kind, 'progress');
  assert.equal(m.progressOn(DAY, [h('2026-12-23T10:00:00Z', ['Status', 'Close Evidence'], { Status: 'Open' }, { Status: 'Closed', 'Close Evidence': 'PR 118 merged' })]).length, 0, 'Open straight to Closed in one update is not movement');
  assert.equal(m.progressOn(DAY, [h('2026-12-23T09:00:00Z', ['Status'], { Status: 'Open' }, { Status: 'In Progress' }), h('2026-12-23T11:00:00Z', ['Status', 'Close Evidence'], { Status: 'In Progress' }, { Status: 'Closed', 'Close Evidence': 'PR 118' })]).length, 1, 'Open to In Progress then closed is two updates');
  assert.equal(m.progressOn(DAY, [h('2026-12-23T10:00:00Z', ['Proof Link'], {}, { 'Proof Link': 'https://github.com/o/r/pull/9' })]).length, 1, 'any evidence/proof field written that day is read');
  assert.ok(cur);
  ok('progress: PR, test line or proof field written to the loop that UTC day counts; a bare comment, the day before and an Open to Closed jump do not');
}

// ---- annotate() against a stand-in database
const BUILDER = 'U0KAVIN0001';
const LOOP = 'LOOP-1797000000000-ABCD';
const OTHER = 'LOOP-1797000000009-ZZZZ';
const p1Loop = { What: 'P1 relay board', lane_tag: 'VFARM_HARDWARE', Status: 'Closed', 'Due Date': '2099-01-01', 'Assignee Slack User ID': BUILDER, 'Close Evidence': '' };
function fakeDb({ loops, hist, ev }) {
  return { query: async (sql, params) => {
    if (/FROM engine_lane_profiles/.test(sql)) return { rows: [{ lane_id: 'VFARM_HARDWARE' }] };
    if (/FROM engine_loops\s+WHERE fields->>/.test(sql)) return { rows: Object.entries(loops).map(([id, f]) => ({ natural_id: id, fields: f })) };
    if (/FROM engine_loops WHERE natural_id = ANY/.test(sql)) return { rows: Object.entries(loops).filter(([id]) => params[0].includes(id)).map(([id, f]) => ({ natural_id: id, fields: f })) };
    if (/FROM engine_record_history/.test(sql)) return { rows: (hist ?? {})[params[0]] ?? [] };
    if (/FROM engine_evidence/.test(sql)) return { rows: (ev ?? []).filter((x) => params[0].includes(x)).map((x) => ({ evidence_id: x })) };
    return { rows: [] };
  } };
}
const log = (extra = {}) => ({ 'Builder User ID': BUILDER, 'Builder Name': 'Kavin', 'Submission ID': 'S-1', Timestamp: `${DAY}T10:00:00Z`, Transcript: `Worked on ${LOOP} today.`, Summary: '', ...extra });
const parts = JSON.stringify([{ what: 'relay board', kind: 'code', merged: true, integrated: true, live_event: true, evidence: 'PR 12' }]);
(async () => {
  // no movement that day: 0%, tagged, the normal suggestion kept beside it
  let out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' } } }));
  let sug = JSON.parse(out['Pay Suggestion']);
  assert.equal(sug.pay_recommendation, 'none'); assert.equal(sug.rest, 'dock'); assert.equal(sug.credited_share, 0); assert.equal(sug.held_share, 0); assert.equal(sug.docked_share, 1);
  assert.equal(sug.reason_tag, 'P1_NO_MOVEMENT'); assert.match(sug.flags[0], /P1 movement/); assert.equal(sug.p1_movement.no_movement, true); assert.deepEqual(sug.p1_movement.events, []);
  assert.match(sug.p1_movement.normal_suggestion_line, /Full day/);
  ok('annotate: a day with no P1 movement event is suggested at 0% docked, tag P1_NO_MOVEMENT, the normal suggestion kept beside it');

  // a comment is not movement: the loop is still In Progress, only its log changed
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' } }, hist: { [LOOP]: [h(`${DAY}T09:00:00Z`, ['decision_log'], { decision_log: [] }, { decision_log: ['x'] })] } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).reason_tag, 'P1_NO_MOVEMENT'); ok('annotate: a comment on the loop, with no state change, is still 0%');

  // a state change with no evidence: still 0%
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: p1Loop }, hist: { [LOOP]: [closed(`${DAY}T09:00:00Z`)] } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).reason_tag, 'P1_NO_MOVEMENT'); ok('annotate: In Progress to Closed with no evidence item is still 0%');

  // a qualifying event: the suggestion is exactly the normal one, and the event is named
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, 'Close Evidence': 'merged PR 118' } }, hist: { [LOOP]: [closed(`${DAY}T09:00:00Z`)] } }));
  sug = JSON.parse(out['Pay Suggestion']);
  assert.equal(sug.pay_recommendation, 'full'); assert.equal(sug.reason_tag === 'P1_NO_MOVEMENT', false);
  assert.equal(sug.p1_movement.no_movement, false); assert.equal(sug.p1_movement.events.length, 1);
  assert.equal(sug.p1_movement.events[0].loop_id, LOOP); assert.equal(sug.p1_movement.events[0].evidence[0].pr_unverified, true);
  assert.match(sug.flags.join(' '), /P1 movement on 2026-12-23/);
  ok('annotate: with one qualifying movement event the suggestion is the normal one (full) and the event is named, PR flagged unverified');

  // the event may be on another P1 loop of the builder, not the one the log names
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' }, [OTHER]: { ...p1Loop, 'Close Evidence': 'dep-d1abc2def3gh live' } }, hist: { [OTHER]: [closed(`${DAY}T09:00:00Z`)] } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).pay_recommendation, 'full'); ok('annotate: movement on another P1/P2 infra loop of the same builder that day counts');

  // someone else\'s movement does not count
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' }, [OTHER]: { ...p1Loop, 'Assignee Slack User ID': 'U0OTHER', 'Close Evidence': 'PR 5' } }, hist: { [OTHER]: [closed(`${DAY}T09:00:00Z`)] } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).reason_tag, 'P1_NO_MOVEMENT'); ok('annotate: another builder\'s movement does not count');

  // a log outside the rule\'s scope is untouched
  out = await ps.annotate({ ...log({ Transcript: 'no loops named' }), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' } } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).pay_recommendation, 'full'); ok('annotate: a log naming no loop is not touched');
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, What: 'tidy docs', Status: 'In Progress' } } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).pay_recommendation, 'full'); ok('annotate: a log naming only a loop that is not P1/P2 is not touched');
  out = await ps.annotate({ ...log({ Timestamp: '2026-12-19T10:00:00Z' }), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' } } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).pay_recommendation, 'full'); ok('annotate: a log from before 20 Dec 2026 is not touched');

  // a check that cannot run says so and never reads as "no movement"
  const broken = { query: async (sql, p) => { if (/FROM engine_loops WHERE natural_id = ANY/.test(sql)) throw new Error('db down'); return fakeDb({ loops: {} }).query(sql, p); } };
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, broken);
  sug = JSON.parse(out['Pay Suggestion']);
  assert.notEqual(sug.reason_tag, 'P1_NO_MOVEMENT'); assert.match(sug.flags.join(' '), /P1 movement check could not run \(db down\)/);
  ok('annotate: a movement check that cannot run is named on the card and never read as no movement');


  // 21 Dec 2026 correction: a named loop still In Progress with a PR written to it that day IS movement
  const dlh = (at, add) => [{ changed_at: at, changed_keys: ['decision_log'], before_fields: { decision_log: [] }, after_values: { decision_log: [add] } }];
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' } }, hist: { [LOOP]: dlh(`${DAY}T09:00:00Z`, `${DAY} (K): PR 131 opened`) } }));
  sug = JSON.parse(out['Pay Suggestion']);
  assert.equal(sug.pay_recommendation, 'full'); assert.notEqual(sug.reason_tag, 'P1_NO_MOVEMENT');
  assert.equal(sug.p1_movement.no_movement, false); assert.equal(sug.p1_movement.events[0].kind, 'progress'); assert.equal(sug.p1_movement.events[0].to, 'In Progress');
  ok('annotate: a named loop still In Progress with a PR written to it that day is movement, the normal suggestion stands');
  out = await ps.annotate({ ...log(), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' } }, hist: { [LOOP]: dlh(`${DAY}T09:00:00Z`, 'worked on it all day') } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).reason_tag, 'P1_NO_MOVEMENT'); ok('annotate: narration with no proof on the loop is still 0%');
  out = await ps.annotate({ ...log({ Transcript: 'Worked on it. PR 131 opened and the test passed.' }), 'Work Parts': parts }, fakeDb({ loops: {} }));
  assert.equal(JSON.parse(out['Pay Suggestion']).pay_recommendation, 'full'); ok('annotate: a log that names no loop is untouched, whatever its narration says');
  out = await ps.annotate({ ...log({ Transcript: `Worked on ${LOOP}. PR 131 opened, 14 checks passed.` }), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: 'In Progress' } }, hist: { [LOOP]: dlh(`${DAY}T09:00:00Z`, 'no link') } }));
  assert.equal(JSON.parse(out['Pay Suggestion']).reason_tag, 'P1_NO_MOVEMENT'); ok('annotate: a PR named only in the log narration, not on the loop record, is still 0%');

  // 22 Dec 2026, Jason (SOP d5677f1b): proof counts only while the loop is In Progress, and the event says the true state
  {
    const LINE = `${DAY} (K): PR 131 opened`;
    const row = (at, status, add) => ({ changed_at: at, changed_keys: ['decision_log'], before_fields: { Status: status, decision_log: [] }, after_values: { decision_log: [add] } });
    const move = (at, from, to) => h(at, ['Status'], { Status: from }, { Status: to });
    const read = async (status, hist, extra = {}) => JSON.parse((await ps.annotate({ ...log(extra), 'Work Parts': parts }, fakeDb({ loops: { [LOOP]: { ...p1Loop, Status: status } }, hist: { [LOOP]: hist } })))['Pay Suggestion']);
    let s = await read('Open', [row(`${DAY}T09:00:00Z`, 'Open', LINE)]);
    assert.equal(s.reason_tag, 'P1_NO_MOVEMENT'); assert.deepEqual(s.p1_movement.events, []);
    assert.equal(s.p1_movement.not_counted[0].from, 'Open'); assert.equal(s.p1_movement.not_counted[0].to, 'Open');
    assert.match(s.flags[0], /had PR 131, but was Open when it landed/);
    ok('annotate: an Open loop with a PR written to it that day is 0%, and the card says it was Open when the proof landed');
    s = await read('In Progress', [row(`${DAY}T09:00:00Z`, 'Open', LINE), move(`${DAY}T10:00:00Z`, 'Open', 'In Progress')]);
    assert.equal(s.reason_tag, 'P1_NO_MOVEMENT'); assert.equal(s.p1_movement.not_counted[0].to, 'Open');
    ok('annotate: proof that landed while Open does not count because the loop moved to In Progress later that day (the Z4VC case)');
    s = await read('In Progress', [move(`${DAY}T08:00:00Z`, 'Open', 'In Progress'), row(`${DAY}T09:00:00Z`, 'In Progress', LINE)]);
    assert.equal(s.pay_recommendation, 'full'); assert.equal(s.p1_movement.events[0].from, 'In Progress'); assert.equal(s.p1_movement.events[0].to, 'In Progress'); assert.equal(s.p1_movement.not_counted, undefined);
    ok('annotate: moved to In Progress first, then proof: movement');
    s = await read('In Progress', [h(`${DAY}T09:00:00Z`, ['Status', 'decision_log'], { Status: 'Open', decision_log: [] }, { Status: 'In Progress', decision_log: [LINE] })]);
    assert.equal(s.pay_recommendation, 'full'); assert.equal(s.p1_movement.events[0].from, 'Open'); assert.equal(s.p1_movement.events[0].to, 'In Progress');
    ok('annotate: moved to In Progress and proof added in one update counts, labelled from Open, not a constant In Progress');
    s = await read('Open', [row(`${DAY}T09:00:00Z`, 'In Progress', LINE), move(`${DAY}T15:00:00Z`, 'In Progress', 'Open')]);
    assert.equal(s.pay_recommendation, 'full'); assert.equal(s.p1_movement.events[0].from, 'In Progress');
    ok('annotate: the state is the one at the time of the proof, not what the loop is now');
    s = await read('Closed', [row(`${DAY}T09:00:00Z`, 'Closed', LINE)]);
    assert.equal(s.reason_tag, 'P1_NO_MOVEMENT');
    ok('annotate: proof added to a loop already closed is not progress');
    const old = '2026-12-21';
    s = await read('Open', [row(`${old}T15:23:39Z`, 'Open', LINE)], { Timestamp: `${old}T16:00:00Z` });
    assert.equal(s.pay_recommendation, 'full'); assert.equal(s.p1_movement.events[0].from, 'Open', 'the label is true there too');
    ok('annotate: a log day before 22 Dec 2026 keeps the reading it was approved on, with the true label');
  }

  // payNote: the tag is legal and the event records whether Jason followed it
  assert.ok(pn.REASON_TAGS.includes('P1_NO_MOVEMENT'));
  const noMove = { p1_movement: { sop: 'c704ed03', day: DAY, events: [], no_movement: true } };
  assert.deepEqual(pn.movementAudit(null, 1), {}); assert.deepEqual(pn.movementAudit({}, 1), {});
  assert.deepEqual(pn.movementAudit(noMove, 0).p1_movement, { sop: 'c704ed03', day: DAY, events: 0, no_movement: true, followed: true, overridden: false });
  assert.equal(pn.movementAudit(noMove, 0.5).p1_movement.overridden, true);
  assert.deepEqual(pn.movementAudit({ p1_movement: { sop: 'c704ed03', day: DAY, events: [{}], no_movement: false } }, 1).p1_movement, { sop: 'c704ed03', day: DAY, events: 1, no_movement: false });
  ok('payNote: P1_NO_MOVEMENT is a legal reason; the event says whether a 0% was followed or paid anyway');

  // ---- the database half: the real queries against a real Postgres
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(realUrl) || !/_test(\?|$)/.test(realUrl)) {
    console.log(`\n${n} checks passed (database half skipped: DATABASE_URL must be a local database whose name ends in _test)`);
    return;
  }
  const { migrate } = require(path.join(DIST, 'server/src', 'migrations.js'));
  const { query, closePool } = require(path.join(DIST, 'server/src', 'pg.js'));
  await migrate();
  const wipe = async () => {
    await query(`DELETE FROM engine_record_history WHERE table_name = 'engine_loops' AND natural_id LIKE 'LOOP-17970000990%'`).catch(() => undefined);
    await query(`DELETE FROM engine_loops WHERE source = 'p1movetest'`);
    await query(`DELETE FROM engine_decision_watches WHERE watch_id LIKE 'DW-1797000099%'`);
    await query(`DELETE FROM engine_evidence WHERE evidence_id IN ('EV-1797000099001-MVAA', 'EV-1797000099007-MVGG')`).catch(() => undefined);
  };
  try {
    await wipe();
    const mk = async (id, fields) => query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1,'destiny',$2::jsonb,'p1movetest',now(),now())`, [id, JSON.stringify({ loop_id: id, What: 'P1 relay board', lane_tag: 'VFARM_HARDWARE', Status: 'In Progress', 'Assignee Slack User ID': 'UMVTEST1', ...fields })]);
    const setStatus = (id, to, extra = '{}') => query(`UPDATE engine_loops SET fields = fields || jsonb_build_object('Status', $2::text) || $3::jsonb, updated_at = now() WHERE natural_id = $1`, [id, to, extra]);
    const dbLog = (extra = {}) => ({ 'Builder User ID': 'UMVTEST1', 'Builder Name': 'Mv Test', 'Submission ID': 'S-MV', Timestamp: new Date().toISOString(), Transcript: 'Worked on LOOP-1797000099001-MVAA.', Summary: '', ...extra });
    const today = new Date().toISOString().slice(0, 10);

    await mk('LOOP-1797000099001-MVAA', {});
    let a = await m.assess(dbLog());
    assert.equal(a.in_scope, true); assert.equal(a.applies, true); assert.deepEqual(a.events, []);
    ok('db: a P1 loop still In Progress today is in scope with no movement event: 0%');

    await setStatus('LOOP-1797000099001-MVAA', 'Closed', '{}');
    a = await m.assess(dbLog());
    assert.equal(a.applies, true, 'closed, but with no evidence item');
    ok('db: the loop moved In Progress to Closed with no evidence item: still no movement');

    await setStatus('LOOP-1797000099001-MVAA', 'Closed', JSON.stringify({ 'Close Evidence': 'merged in PR 118' }));
    a = await m.assess(dbLog());
    assert.equal(a.applies, false); assert.equal(a.events.length, 1); assert.equal(a.events[0].evidence[0].kind, 'pr');
    ok('db: Closed with a PR id on Close Evidence, read from the trigger-written history, is one movement event');

    // a held EV counts, an unheld one does not; a watch counts only beside a state change and only if tied to this loop and closed that day
    await mk('LOOP-1797000099002-MVBB', { 'Close Evidence': 'EV-1797000099001-MVAA DW-1797000099001-MVWW' });
    await setStatus('LOOP-1797000099002-MVBB', 'Closed');
    a = await m.assess(dbLog({ Transcript: 'Worked on LOOP-1797000099002-MVBB.' }));
    assert.equal(a.events.filter((e) => e.loop_id === 'LOOP-1797000099002-MVBB').length, 0, 'EV not held and watch not held: no evidence');
    await query(`INSERT INTO engine_decision_watches (watch_id, decision, owner_user_id, status, record_kind, record_id, closed_at, fixture) VALUES ('DW-1797000099001-MVWW','P1 relay','UMVTEST1','closed','loops','LOOP-1797000099002-MVBB', now(), false)`);
    a = await m.assess(dbLog({ Transcript: 'Worked on LOOP-1797000099002-MVBB.' }));
    const wev = a.events.find((e) => e.loop_id === 'LOOP-1797000099002-MVBB');
    assert.ok(wev && wev.evidence.some((x) => x.kind === 'watch'), 'a watch tied to the loop and closed today, beside the state change, counts');
    await query(`UPDATE engine_decision_watches SET record_id = 'LOOP-1797000099001-MVAA' WHERE watch_id = 'DW-1797000099001-MVWW'`);
    a = await m.assess(dbLog({ Transcript: 'Worked on LOOP-1797000099002-MVBB.' }));
    assert.equal(a.events.find((e) => e.loop_id === 'LOOP-1797000099002-MVBB'), undefined, 'a watch tied to a different loop does not count');
    ok('db: a watch state change counts only beside the loop\'s own state change and only when tied to that loop; text alone never does');


    // 21 Dec 2026: partial progress on a named, still-open loop
    await mk('LOOP-1797000099003-MVCC', { 'Assignee Slack User ID': 'UMVTEST2' });
    await setStatus('LOOP-1797000099003-MVCC', 'In Progress', JSON.stringify({ decision_log: ['comment only'] }));
    a = await m.assess(dbLog({ 'Builder User ID': 'UMVTEST2', Transcript: 'Worked on LOOP-1797000099003-MVCC.' }));
    assert.equal(a.applies, true, 'a comment is not proof');
    await setStatus('LOOP-1797000099003-MVCC', 'In Progress', JSON.stringify({ decision_log: ['comment only', 'PR 131 opened for the relay board'] }));
    a = await m.assess(dbLog({ 'Builder User ID': 'UMVTEST2', Transcript: 'Worked on LOOP-1797000099003-MVCC.' }));
    assert.equal(a.applies, false); assert.equal(a.events[0].kind, 'progress'); assert.equal(a.events[0].evidence[0].ref, 'PR 131');
    await mk('LOOP-1797000099005-MVEE', { 'Assignee Slack User ID': 'UMVTEST2' });
    a = await m.assess(dbLog({ 'Builder User ID': 'UMVTEST2', Transcript: 'Worked on LOOP-1797000099005-MVEE.' }));
    assert.equal(a.events.some((e) => e.loop_id === 'LOOP-1797000099003-MVCC'), false, 'progress counts only for a loop the log names');
    await mk('LOOP-1797000099004-MVDD', { 'Assignee Slack User ID': 'UMVTEST2' });
    await query(`INSERT INTO engine_evidence (evidence_id, name, version, title, proves, loop_id, author_id, saved_by, via, source_kind, file_name, content_type, file_size, file_sha256, file_bytes, text, text_chars, text_sha256, test) VALUES ('EV-1797000099001-MVAA','mv-held-ev',1,'t','a proof of at least ten chars','LOOP-1797000099004-MVDD','UMVTEST1','UMVTEST1','test','text','a.txt','text/plain',1,'x','\\x61','a',1,'x',false) ON CONFLICT DO NOTHING`);
    a = await m.assess(dbLog({ 'Builder User ID': 'UMVTEST2', Transcript: 'Worked on LOOP-1797000099004-MVDD.' }));
    assert.equal(a.events.find((e) => e.loop_id === 'LOOP-1797000099004-MVDD')?.evidence[0].kind, 'ev', 'a held non-test EV tied to the loop and saved today counts');
    ok('db: a PR line on a named In Progress loop, or a held EV tied to it, is movement that day; a comment is not; an unnamed loop gets no progress credit');

    // 22 Dec 2026: In Progress only, through the real trigger-written history
    const u3 = (id) => dbLog({ 'Builder User ID': 'UMVTEST3', Transcript: `Worked on ${id}.` });
    await mk('LOOP-1797000099006-MVFF', { 'Assignee Slack User ID': 'UMVTEST3', Status: 'Open' });
    await setStatus('LOOP-1797000099006-MVFF', 'Open', JSON.stringify({ decision_log: ['PR 140 opened'] }));
    a = await m.assess(u3('LOOP-1797000099006-MVFF'));
    assert.equal(a.applies, true); assert.equal(a.not_counted[0].from, 'Open');
    await setStatus('LOOP-1797000099006-MVFF', 'In Progress');
    a = await m.assess(u3('LOOP-1797000099006-MVFF'));
    assert.equal(a.applies, true, 'moved afterwards: the earlier proof still landed while Open');
    await setStatus('LOOP-1797000099006-MVFF', 'In Progress', JSON.stringify({ decision_log: ['PR 140 opened', 'PR 141 opened'] }));
    a = await m.assess(u3('LOOP-1797000099006-MVFF'));
    assert.equal(a.applies, false); assert.deepEqual(a.events[0].evidence.map((x) => x.ref), ['PR 141'], 'only the proof that landed while In Progress'); assert.equal(a.events[0].from, 'In Progress');
    // a held EV record is read at the time it was saved
    await mk('LOOP-1797000099007-MVGG', { 'Assignee Slack User ID': 'UMVTEST3', Status: 'Open' });
    await query(`INSERT INTO engine_evidence (evidence_id, name, version, title, proves, loop_id, author_id, saved_by, via, source_kind, file_name, content_type, file_size, file_sha256, file_bytes, text, text_chars, text_sha256, test) VALUES ('EV-1797000099007-MVGG','mv-open-ev',1,'t','a proof of at least ten chars','LOOP-1797000099007-MVGG','UMVTEST3','UMVTEST3','test','text','a.txt','text/plain',1,'y','\\x61','a',1,'y',false)`);
    const seven = async () => { const x = await m.assess(u3('LOOP-1797000099007-MVGG')); return [x.events, x.not_counted].map((l) => l.filter((e) => e.loop_id === 'LOOP-1797000099007-MVGG')); };
    let [yes, no] = await seven();
    assert.equal(yes.length, 0); assert.equal(no[0].evidence[0].kind, 'ev'); assert.equal(no[0].from, 'Open');
    await setStatus('LOOP-1797000099007-MVGG', 'In Progress');
    [yes, no] = await seven();
    assert.equal(yes.length, 0, 'the EV was saved while Open'); assert.equal(no[0].from, 'Open');
    await query(`INSERT INTO engine_decision_watches (watch_id, decision, owner_user_id, status, record_kind, record_id, closed_at, fixture) VALUES ('DW-1797000099007-MVGG','P1 relay','UMVTEST3','closed','loops','LOOP-1797000099007-MVGG', clock_timestamp(), false)`);
    [yes] = await seven();
    assert.deepEqual(yes[0].evidence.map((x) => x.kind), ['watch'], 'a watch closed after the move counts, the earlier EV does not');
    ok('db: proof counts only from the moment the loop is In Progress: a PR line, a held EV and a watch are each read against the loop history');

    // another day, and another builder
    a = await m.assess(dbLog({ Timestamp: new Date(Date.now() + 86400e3).toISOString() }));
    assert.equal(a.applies, true, 'tomorrow has no movement yet');
    a = await m.assess(dbLog({ 'Builder User ID': 'UMVOTHER', 'Builder Name': 'Other' }));
    assert.equal(a.in_scope, false); assert.equal(today.length, 10);
    ok('db: movement is judged on the log\'s own UTC day and the builder\'s own loops');
    console.log(`\n${n} checks passed`);
  } finally {
    await wipe().catch(() => undefined);
    await closePool().catch(() => undefined);
  }
})().catch((e) => { console.error(e); process.exit(1); });
