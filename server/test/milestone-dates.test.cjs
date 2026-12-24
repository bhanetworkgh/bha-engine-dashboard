/*
 * The date engine and the P1 milestone rule (22 Dec 2026, Destiny; Jason on RXRS, C0ASMPYQLG3 1797908384.025509).
 * Part 1 is the date rule, pure. Part 2 runs the real tools against a local database whose name ends in _test: the
 * goals read, a proposal per gate, a P1 loop refused with no milestone and accepted with one, and the board's gate
 * date read from its milestone.
 *
 * Run with:  npm run test:milestone-dates
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const HAS_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(url) && /_test(\?|$)/.test(url);
process.env.DATABASE_URL = url || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const load = (f) => require(path.join(DIST, 'server/src', f));
const d = load('milestoneDates.js');
let n = 0;
const ok = (x) => { n += 1; console.log('  ok  ' + x); };

const TODAY = '2026-12-22'; // a Tuesday
const loop = (loop_id, o = {}) => [loop_id, { loop_id, status: 'In Progress', due: null, lane: 'VFARM_HARDWARE', owner: null, what: '', blocked_by: [], ...o }];
const TOP = ['VFARM_HARDWARE', 'BAYS', 'CST'];

assert.equal(d.addWorkingDays('2026-12-24', 1), '2026-12-25');
assert.equal(d.addWorkingDays('2026-12-25', 1), '2026-12-28');
assert.equal(d.addWorkingDays('2026-12-26', 1), '2026-12-28');
ok('working days skip Saturday and Sunday');

const day = (o, more = []) => d.loopDay('A', new Map([loop('A', o), ...more]), TOP, TODAY).day;
assert.equal(day({ due: '2026-12-24' }), '2026-12-24');
assert.equal(day({}), '2026-12-29');
assert.equal(day({ due: '2026-12-18' }), '2026-12-29');
assert.equal(day({ status: 'Open' }), '2027-01-05');
assert.equal(day({ lane: 'MEDIA' }), '2027-01-05');
ok('a date still ahead stands; no date or a passed one gets 5 or 10 working days, 5 more off North Star\'s top lanes');

assert.equal(day({ due: '2026-12-23', blocked_by: ['B'] }, [loop('B', { due: '2026-12-30' })]), '2026-12-31');
assert.equal(day({ due: '2026-12-23', blocked_by: ['B'] }, [loop('B', { status: 'Closed', due: '2026-12-30' })]), '2026-12-23');
assert.equal(day({ due: '2026-12-23', blocked_by: ['B'] }, [loop('B', { due: '2026-12-24', blocked_by: ['A'] })]), '2026-12-25');
// P1 safety: soil rule 129d8d8d (LOOP-1797954811443-7UW6) was given 5 Jan for a switch Jason wanted the next day.
assert.equal(day({ status: 'Open', lane: 'KIOSK', safety: true }), '2026-12-23');
assert.equal(day({ status: 'Open', due: '2026-12-19', safety: true }), '2026-12-23');
assert.equal(day({ due: '2026-12-24', safety: true }), '2026-12-24');
assert.equal(day({ safety: true, blocked_by: ['B'] }, [loop('B', { due: '2026-12-30' })]), '2026-12-31');
assert.equal(d.isSafety(undefined, 'P1 execution step: enable the rule', 'P1 safety: Soil Alerts enabled at 45%'), true);
assert.equal(d.isSafety(true, 'anything'), true);
assert.equal(d.isSafety(false, 'P1 safety: named so, answered no'), false);
assert.equal(d.isSafety(undefined, 'P1 tomatoes: safety firmware flashed', null), false);
ok('a P1 safety fix gets one working day whatever its status or lane, still waits for an open blocker, and is never guessed from the word safety alone');
ok('a loop lands after the open loop that blocks it, a closed blocker does not count, and two loops blocking each other still end');

const facts = new Map([loop('A', { due: '2026-12-24' }), loop('B', { due: '2026-12-30' }), loop('C', { status: 'Closed' })]);
const g = d.goalDay(['A', 'B', 'C'], facts, TOP, TODAY);
assert.equal(g.proposed_date, '2026-12-31');
assert.deepEqual(g.basis.map((b) => b.loop_id), ['B', 'A']);
assert.equal(d.goalDay(['A'], facts, TOP, TODAY, '2026-12-31').proposed_date, '2026-12-31');
assert.equal(d.goalDay(['C'], facts, TOP, TODAY).proposed_date, null);
assert.equal(d.goalDay([], facts, TOP, TODAY).proposed_date, null);
assert.equal(d.stage1Floor(TODAY), '2027-01-19'); // 28 calendar days: Jason's Stage 1 window on TU4O
const held = d.goalDay(['A'], facts, TOP, TODAY, d.stage1Floor(TODAY), 'the window');
assert.deepEqual([held.proposed_date, held.why], ['2027-01-19', 'the window']);
ok('a gate lands one working day after its last open loop, never before the gate it follows, and has no date with nothing open');

if (!HAS_DB) {
  console.log(`${n} checks passed (part 2 skipped: DATABASE_URL must be a local database whose name ends in _test)`);
  process.exit(0);
}

(async () => {
  const { migrate } = load('migrations.js');
  const { query, closePool } = load('pg.js');
  const { WRITE_TOOLS } = load('mcp/writeTools.js');
  const { MILESTONE_READ_TOOLS, MILESTONE_WRITE_TOOLS } = load('mcp/milestoneTools.js');
  const board = load('incomeBoard.js');
  await migrate();
  const DESTINY = 'U0AEW3TBYH1';
  const JEGAN = 'U0AF011R821';
  const PKU3 = 'LOOP-1798115749370-PKU3';
  const deps = { access: 'write' };
  const run = (name, args) => [...WRITE_TOOLS, ...MILESTONE_READ_TOOLS, ...MILESTONE_WRITE_TOOLS].find((t) => t.name === name).handler(args, deps);
  const later = d.addWorkingDays(new Date().toISOString().slice(0, 10), 8);
  try {
    assert.equal((await query(`SELECT 1 FROM engine_milestones LIMIT 1`)).rowCount, 0, 'this test wants an empty milestone table');
    await query(`INSERT INTO engine_loops (airtable_record_id, natural_id, builder_id, table_id, fields, source, created_time, first_seen_at, updated_at) VALUES ('recMSTEST1', $1, 'jegan', 'tblqMepD3XGZY4tZz', $2::jsonb, 'mstest', now(), now(), now())`,
      [PKU3, JSON.stringify({ loop_id: PKU3, What: 'vFarm Stage 1 Hardware Proof', Status: 'In Progress', 'Due Date': later, lane_tag: 'VFARM_HARDWARE', 'Assignee Slack User ID': JEGAN, p1: true })]);

    let p = await run('propose_milestone_dates', { loop_ids: [PKU3] });
    assert.equal(p.ok, true);
    assert.equal(p.goals_read.income_board.question, board.QUESTION);
    assert.equal(p.goals_read.north_star.top_lanes.length, 3);
    const s1 = p.gates.find((x) => x.gate_id === 'STAGE1_PASSED');
    assert.ok(s1.proposed_date > later && s1.basis.some((b) => b.loop_id === PKU3 && b.day === later));
    assert.ok(p.without_milestone.includes(PKU3));
    ok('propose reads the board and North Star\'s lanes, dates STAGE1_PASSED from its loops, and names the P1 loop with no milestone');

    const fields = { What: 'P1 tomatoes: confirm the dosing pump reading with Shibu', 'Raised By': 'Destiny Arupi', lane_tag: 'BAYS', 'Assignee Slack User ID': DESTINY, not_a_build: 'a check on a reading, no build', this_slips: 'nothing slips: a ten minute check inside the day' };
    let r = await run('create_record', { kind: 'loops', fields, requester_user_id: DESTINY });
    assert.equal(r.reason, 'p1_loop_needs_milestone', JSON.stringify(r).slice(0, 400));
    assert.equal((await query(`SELECT 1 FROM engine_events WHERE event_type = 'p1_milestone_blocked'`)).rowCount, 1);
    ok('create_record refuses a P1 loop with no milestone and keeps the refusal as an event');

    const noProof = await run('create_milestone', { name: 'STAGE1_PASSED test gate', type: 'pilot_gate', gate_id: 'STAGE1_PASSED', owner: JEGAN, target_date: s1.proposed_date, linked_loops: [PKU3], requester_user_id: DESTINY });
    assert.equal(noProof.reason, 'proof_condition_required');
    const made = await run('create_milestone', { name: 'STAGE1_PASSED test gate', type: 'pilot_gate', gate_id: 'STAGE1_PASSED', owner: JEGAN, target_date: s1.proposed_date, linked_loops: [PKU3], proof_condition: 'a real Stage 1 record passed for both PKU3 and L4WA', requester_user_id: DESTINY });
    assert.equal(made.ok, true, JSON.stringify(made));
    const ms = made.milestone.milestone_id;
    r = await run('create_record', { kind: 'loops', fields: { ...fields, milestone_id: ms }, requester_user_id: DESTINY });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
    assert.deepEqual(r.milestone, { milestone_id: ms, linked: true });
    const listed = (await run('list_milestones', { milestone_id: ms, with_history: true })).milestones[0];
    assert.ok(listed.linked_loops.includes(r.natural_id));
    assert.ok(listed.history.some((h) => h.change === 'link_added' && h.to_value === r.natural_id));
    ok('with a milestone the same loop is created, linked to it and written into its history');

    // A date a person confirmed stands; the engine does not offer another beside it.
    await run('update_milestone', { milestone_id: ms, target_date: later, proposed_ns: false, reason: 'agreed with the owner for this test', requester_user_id: DESTINY });
    p = await run('propose_milestone_dates', { loop_ids: [PKU3] });
    assert.equal(p.gates.find((x) => x.gate_id === 'STAGE1_PASSED').proposed_date, later);
    assert.equal(p.loops.find((x) => x.loop_id === PKU3).proposed_date, later);
    assert.ok(p.gates.find((x) => x.gate_id === 'CHARGE_GATE_OPEN').milestone === null);
    assert.equal(p.p1_safety_default.proposed_date, d.addWorkingDays(new Date().toISOString().slice(0, 10), 1));
    await run('update_milestone', { milestone_id: ms, target_date: s1.proposed_date, reason: 'back to the proposal for this test', requester_user_id: DESTINY });
    ok('a confirmed date is given back as it stands, and a P1 safety fix not logged yet has a default');

    const gate = (await board.read()).gates.find((x) => x.id === 'STAGE1_PASSED');
    assert.equal(gate.target_date, s1.proposed_date);
    assert.equal(gate.owner, 'Jegan');
    const set = await board.setItem({ action: 'update', record_id: 'STAGE1_PASSED', target_date: later, reason: 'a second date for the gate', requester: DESTINY });
    assert.equal(set.reason, 'use_update_milestone');
    ok('the board reads the gate\'s one owner and one date from its milestone, and will not take a second date');
  } finally {
    await query(`TRUNCATE engine_milestone_history, engine_milestones`).catch((e) => console.error(e.message));
    await query(`DELETE FROM engine_loops WHERE source = 'mstest' OR fields->>'What' LIKE 'P1 tomatoes: confirm the dosing pump%'`);
    await query(`DELETE FROM engine_events WHERE event_type = 'p1_milestone_blocked'`);
    await closePool?.();
  }
  console.log(`${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
