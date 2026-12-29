/*
 * EDVU (check before build) and WRY3 (P1 "this slips") on create_record / update_record (5 Dec 2026, Destiny —
 * LOOP-1796309798841-7UTG; Jason in C0ASMPYQLG3 1794986400.960859). Pure: the database is stood in, no network.
 * Prints "N build-record-gates checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const HELD = new Set(['LOOP-1796000000000-AAAA', 'TASK-ENGINE-0001']);
const events = [];
const PROOF = 'a real Stage 1 record passed for both racks';
const MS = { milestone_id: 'MS-1797159751190-N136', name: 'STAGE1_PASSED', status: 'at_risk', owner_slack_id: 'U0AF011R821', target_kind: 'date', target_date: '2026-12-30', linked_loops: ['LOOP-1'], proof_condition: PROOF };
const MILESTONES = [MS, { ...MS, milestone_id: 'MS-1797159752187-BARE', linked_loops: ['LOOP-3'], proof_condition: null }];
const stub = {
  query: async (sql, params = []) => {
    if (/FROM engine_loops WHERE natural_id = \$1/.test(sql) || /FROM engine_lane_backlog WHERE natural_id = \$1/.test(sql)) return { rows: HELD.has(params[0]) ? [{ '?column?': 1 }] : [] };
    if (/count\(\*\) n FROM/.test(sql)) return { rows: [{ n: '4' }] };
    if (/FROM engine_milestones WHERE milestone_id/.test(sql)) return { rows: MILESTONES.filter((m) => m.milestone_id === params[0]) };
    if (/FROM engine_milestones WHERE \$1 = ANY/.test(sql)) return { rows: MILESTONES.filter((m) => m.linked_loops.includes(params[0])) };
    if (/INSERT INTO engine_events/i.test(sql)) { events.push(params); return { rows: [{ id: 1 }] }; }
    return { rows: [] };
  },
  withTransaction: async (fn) => fn({ query: stub.query }),
};
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: stub };
const g = require(path.join(DIST, 'server/src/buildRecordGates.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const DESTINY = 'U0AEW3TBYH1';
const AHAD = 'U0AG9AHAD00';

(async () => {
  // what reads as build work
  assert.equal(g.readsAsBuild('Build the rover pass endpoint'), true);
  assert.equal(g.readsAsBuild('Wire the CST farm-status tool into vFarm Assist'), true);
  assert.equal(g.readsAsBuild('Reply to Shibu about the site visit date'), false);
  ok('build work is read from the text');

  assert.equal(g.isP1({ What: 'P1 tomatoes: confirm the dosing pump' }), true);
  assert.equal(g.isP1({ What: 'Pilot 1 install plan' }), true);
  assert.equal(g.isP1({ What: 'P10 thing' }), false);
  assert.equal(g.isP1({ What: 'anything', p1: true }), true);
  ok('a P1 loop is read from its words or p1: true');

  // EDVU, pure
  let r = g.judgeEdvu({ What: 'Build a thing' }, 0, AHAD);
  assert.equal(r.ok, false); assert.equal(r.reason, 'edvu_fields_missing'); assert.equal(r.missing.length, 3);
  ok('a build with no fields is refused and names build_choice, commercial_job and scope');

  r = g.judgeEdvu({ build_choice: 'extend', commercial_job: 'Pilot 1 paid install', scope: 'software' }, 0, AHAD);
  assert.equal(r.ok, false); assert.ok(r.missing.some((m) => m.startsWith('extends_pattern')));
  ok('extend needs extends_pattern');

  r = g.judgeEdvu({ build_choice: 'new', net_new_reason: 'short', commercial_job: 'Pilot 1 paid install', scope: 'software' }, 0, AHAD);
  assert.equal(r.ok, false); assert.ok(r.missing.some((m) => m.startsWith('net_new_reason')));
  ok('new needs a net_new_reason of 20+ characters');

  const NEW = { build_choice: 'new', net_new_reason: 'No farm-status tool exists on the call line yet', commercial_job: 'Pilot 1 CST support for Shibu', scope: 'software' };
  assert.deepEqual(g.judgeEdvu(NEW, 0.4, AHAD), { ok: true, build: true });
  ok('a complete new build under 70% passes');

  r = g.judgeEdvu(NEW, 0.75, AHAD);
  assert.equal(r.ok, false); assert.equal(r.reason, 'edvu_strong_match');
  ok('new at 75% is refused');
  assert.equal(g.judgeEdvu({ ...NEW, edvu_exemption: 'Jason ok in thread' }, 0.75, AHAD).ok, false);
  ok('an exemption from anyone but Destiny or Jason does not count');
  assert.equal(g.judgeEdvu({ ...NEW, edvu_exemption: 'Different surface, ok by me' }, 0.75, DESTINY).ok, true);
  ok('Destiny’s written exemption lets new through at 75%');
  assert.equal(g.judgeEdvu({ build_choice: 'fork', extends_pattern: 'BP-CST-001', commercial_job: 'Pilot 1 CST support', scope: 'software' }, 0.9, AHAD).ok, true);
  ok('fork of a match passes at 90%');

  assert.deepEqual(g.judgeEdvu({ not_a_build: 'Reply to Shibu about dates' }, 0, AHAD), { ok: true, build: false });
  assert.equal(g.judgeEdvu({ not_a_build: 'no' }, 0, AHAD).reason, 'not_a_build_reason_short');
  ok('not_a_build passes with a reason and is refused without one');

  // WRY3, pure
  assert.equal(g.judgeThisSlips(undefined, '').reason, 'this_slips_missing');
  assert.equal(g.judgeThisSlips('LOOP-1796000000000-AAAA', 'LOOP-1796000000000-AAAA').reason, 'this_slips_self');
  assert.deepEqual(g.judgeThisSlips('LOOP-1796000000000-AAAA slips a week', ''), { ok: true, slips: 'LOOP-1796000000000-AAAA' });
  assert.equal(g.judgeThisSlips('nothing slips', '').reason, 'this_slips_reason_short');
  assert.deepEqual(g.judgeThisSlips('nothing slips: Ahad finished CST Gate A today and has the week', ''), { ok: true, slips: null });
  ok('this_slips: missing, self, an id and "nothing slips: why"');

  assert.equal(g.reassigns({ 'Assignee Slack User ID': 'A' }, { 'Assignee Slack User ID': 'B' }), true);
  assert.equal(g.reassigns({ 'Assignee Slack User ID': 'A' }, { 'Progress Note': 'x' }), false);
  assert.equal(g.reassigns({ working_builder: 'A' }, { working_builder: 'C' }), true);
  ok('a reassignment is a new assignee or working builder');

  // onCreate, with the database stood in
  let c = await g.onCreate('loops', { What: 'Build the CST farm status tool' }, AHAD);
  assert.equal(c.ok, false); assert.equal(c.gate, 'EDVU');
  ok('create_record: a build loop with no fields is refused');

  c = await g.onCreate('loops', { What: 'Build the CST farm status tool', ...NEW }, AHAD);
  assert.equal(c.ok, true); assert.ok(c.fields.reuse_check && c.fields.reuse_check.ran !== undefined, 'reuse_check filled by the server');
  ok('create_record: a complete build passes and reuse_check is filled by the server');

  c = await g.onCreate('loops', { What: 'Reply to Shibu about the site visit' }, AHAD);
  assert.equal(c.ok, true); assert.equal(c.checks[0].result, 'skipped');
  ok('create_record: a loop that is not build work is not gated');

  c = await g.onCreate('loops', { What: 'P1 tomatoes: build the dosing alarm', ...NEW, 'Assignee Slack User ID': AHAD }, AHAD);
  assert.equal(c.ok, false); assert.equal(c.gate, 'WRY3'); assert.match(c.message, /4 open P1/);
  ok('create_record: a P1 build without this_slips is refused, with the capacity line');

  c = await g.onCreate('loops', { What: 'P1 tomatoes: build the dosing alarm', ...NEW, this_slips: 'LOOP-1796999999999-ZZZZ' }, AHAD);
  assert.equal(c.reason, 'this_slips_not_found');
  ok('create_record: this_slips naming an item not held is refused');

  c = await g.onCreate('loops', { What: 'P1 tomatoes: build the dosing alarm', ...NEW, this_slips: 'TASK-ENGINE-0001 moves a week', milestone_id: MS.milestone_id }, AHAD);
  assert.equal(c.ok, true); assert.equal(c.attach, MS.milestone_id); assert.ok(c.checks.some((k) => k.guard === 'wry3_p1_this_slips'));
  ok('create_record: a P1 build with a held this_slips and a milestone passes every gate');

  // RXRS: no milestone, no P1 loop
  const P1 = { What: 'P1 tomatoes: build the dosing alarm', ...NEW, this_slips: 'TASK-ENGINE-0001 moves a week' };
  const seen = events.length;
  c = await g.onCreate('loops', P1, AHAD);
  assert.equal(c.ok, false); assert.equal(c.gate, 'RXRS'); assert.equal(c.reason, 'p1_loop_needs_milestone'); assert.match(c.message, /propose_milestone_dates/); assert.equal(events.length, seen + 1);
  ok('create_record: a P1 loop with no milestone is refused, says how to fix it, and writes one event');
  assert.match((await g.onCreate('loops', { ...P1, milestone_id: 'MS-1-NONE' }, AHAD)).message, /not a milestone on record/);
  assert.match((await g.onCreate('loops', { ...P1, milestone_id: 'MS-1797159752187-BARE' }, AHAD)).message, /no proof condition/);
  assert.equal((await g.onCreate('loops', { ...P1, milestone_exemption: 'please let me through' }, AHAD)).ok, false);
  assert.equal((await g.onCreate('loops', { ...P1, milestone_exemption: 'one-off, tracked in the thread' }, DESTINY)).ok, true);
  assert.equal((await g.onCreate('loops', { ...P1, p1: false }, AHAD)).ok, false);
  assert.equal((await g.onCreate('loops', { ...P1, p1: false }, DESTINY)).ok, true);
  ok('a milestone that is unknown or has no proof condition does not count; only Destiny or Jason exempt a loop or take it off P1');

  const before = events.length;
  await g.onCreate('loops', { What: 'Build x thing' }, AHAD, { dry_run: true });
  assert.equal(events.length, before);
  ok('a dry run refusal writes no event');

  // onUpdate
  assert.deepEqual(await g.onUpdate('loops', { What: 'P1 pump', 'Assignee Slack User ID': 'A' }, { 'Progress Note': 'x' }, 'LOOP-1', AHAD), { ok: true, checks: [], attach: null });
  ok('update_record: a P1 note that does not reassign is not gated (no backfill)');
  let u = await g.onUpdate('loops', { What: 'P1 pump', 'Assignee Slack User ID': 'A' }, { 'Assignee Slack User ID': 'B' }, 'LOOP-1', AHAD);
  assert.equal(u.ok, false); assert.equal(u.gate, 'WRY3');
  ok('update_record: reassigning a P1 loop without this_slips is refused');
  u = await g.onUpdate('loops', { What: 'P1 pump', 'Assignee Slack User ID': 'A' }, { 'Assignee Slack User ID': 'B', this_slips: 'LOOP-1796000000000-AAAA' }, 'LOOP-1', AHAD);
  assert.equal(u.ok, true);
  ok('update_record: reassigning with this_slips passes');
  u = await g.onUpdate('loops', { What: 'pump' }, { What: 'P1 pump' }, 'LOOP-1', AHAD);
  assert.equal(u.ok, false);
  ok('update_record: making a loop P1 needs this_slips');
  assert.deepEqual(await g.onUpdate('loops', { What: 'not p one' }, { 'Assignee Slack User ID': 'B' }, 'LOOP-1', AHAD), { ok: true, checks: [], attach: null });
  ok('update_record: a non-P1 reassignment is not gated');

  const open = { What: 'P1 pump', Status: 'Open' };
  u = await g.onUpdate('loops', open, { Status: 'In Progress' }, 'LOOP-2', AHAD);
  assert.equal(u.reason, 'p1_loop_needs_milestone'); assert.match(u.message, /LOOP-2 is P1 and cannot be started/);
  assert.match((await g.onUpdate('loops', open, { Status: 'Closed' }, 'LOOP-2', AHAD)).message, /cannot be closed/);
  assert.equal((await g.onUpdate('loops', open, { Status: 'Closed' }, 'LOOP-3', AHAD)).ok, false);
  assert.equal((await g.onUpdate('loops', open, { Status: 'Closed' }, 'LOOP-1', AHAD)).ok, true);
  u = await g.onUpdate('loops', open, { Status: 'In Progress', milestone_id: MS.milestone_id }, 'LOOP-2', AHAD);
  assert.equal(u.ok, true); assert.equal(u.attach, MS.milestone_id);
  assert.equal((await g.onUpdate('loops', open, { 'Due Date': '2026-12-30', decision_log: ['x'] }, 'LOOP-2', AHAD)).ok, true);
  assert.equal((await g.onUpdate('loops', { ...open, p1: false }, { Status: 'Closed' }, 'LOOP-2', AHAD)).ok, true);
  ok('update_record: starting or closing a P1 loop needs its milestone; notes and dates do not, nor a loop already taken off P1');

  // the cooler run rule (Jason, 29 Dec 2026)
  const COOL = { cooler_f2_f3: 'https://x.slack.com/archives/C1/p1', cooler_low_test: 'EV-1797866603788-U76B', cooler_board_location: 'bench', cooler_cutoff_in_path: 'yes' };
  const n = events.length;
  c = await g.onCreate('loops', { What: 'Approve cooler run: 24-hour air cooler run on CAB-02' }, DESTINY);
  assert.equal(c.ok, false); assert.equal(c.gate, 'COOLER'); assert.equal(c.missing.length, 4); assert.equal(events.length, n + 1);
  assert.equal((await g.onCreate('loops', { What: '24h cooler trial on CAB-02', ...COOL }, DESTINY)).ok, true);
  c = await g.onCreate('loops', { What: 'Run the air cooler directly on mains for the leak test', ...COOL }, DESTINY);
  assert.equal(c.reason, 'cooler_direct_mains_refused');
  assert.equal((await g.onCreate('loops', { What: 'Cooler 24-hour run. Not on the PCB, direct mains, tank refilled by hand' }, DESTINY)).ok, false);
  for (const What of ['SAFETY RULE: cooler run gate. No 24-hour or direct-mains cooler run unless F2 and F3 are fitted.', 'Add a tank level switch to the cooler so its pump cannot run dry', 'Stage 1 28-day unattended run on VFARM-CAB-001']) {
    assert.equal(g.judgeCoolerRun({ What }).asked, false, What);
  }
  assert.equal((await g.onUpdate('loops', { What: 'Cooler check' }, { What: 'Cooler 24 hour run' }, 'LOOP-9', DESTINY)).ok, false);
  assert.equal((await g.onUpdate('loops', { What: 'Cooler 24 hour run', Status: 'Open' }, { Status: 'In Progress' }, 'LOOP-9', DESTINY)).ok, false);
  assert.equal((await g.onUpdate('loops', { What: 'Cooler 24 hour run', Status: 'Open' }, { Status: 'Closed' }, 'LOOP-9', DESTINY)).ok, true);
  ok('a cooler run loop needs the four conditions, direct mains is refused, and rule or design loops are not gated');

  console.log(`${passed} build-record-gates checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });

// 5 Dec 2026: the log door tags, never refuses.
{
  const g2 = g;
  const f = g2.flagFromLog({ What: 'Build the relay board firmware for rack 2', 'Raised By': 'Kavin G N (session log)' });
  if (!f || f.check_before_build !== 'missing') throw new Error('a log build loop with no fields is tagged missing');
  if (g2.flagFromLog({ What: 'Ask Jason about the price' }) !== null) throw new Error('a non-build log loop is not tagged');
  if (g2.flagFromLog({ What: 'Build the relay board', build_choice: 'new' }) !== null) throw new Error('a declared loop is not tagged');
  console.log('  ok  the log door tags build loops with no check-before-build, and nothing else');
}
