/*
 * The cooler run sweep (29 Dec 2026; Jason in C0ASMPYQLG3 1798567957.184609). Pure: no database, no network.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { approvesCoolerRun, violationsOf, newCoolerSigns, wire, RULE } = require(path.join(DIST, 'server/src/coolerSweep.js'));
const events = require(path.join(DIST, 'server/src/events.js'));

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };
const L = 'LOOP-1796000000000-AAAA';
const after = '2026-12-30T00:00:00Z';
const four = { cooler_f2_f3: 'EV-1798000000000-AAAA', cooler_low_test: 'EV-1798000000000-BBBB', cooler_board_location: 'bench', cooler_cutoff_in_path: 'yes' };

ok('an approval line is found, a rule or a refusal is not', () => {
  assert.ok(approvesCoolerRun('2026-12-30 (Destiny): approved the 24-hour cooler run tonight.'));
  assert.equal(approvesCoolerRun('2026-12-30 (Kavin): go ahead, cooler on direct mains.').direct, true);
  assert.equal(approvesCoolerRun('2026-12-30: the 24-hour cooler run is NOT approved.'), null);
  assert.equal(approvesCoolerRun('2026-12-30: DECISION no 24-hour cooler run may be approved unless F2 and F3 are fitted.'), null);
  assert.equal(approvesCoolerRun('2026-12-30 (engine): the safety sweep checks 24-hour cooler approvals.'), null);
});
ok('a 24-hour approval passes with the four conditions, direct mains never does', () => {
  const log = (t) => ({ What: 'Fit the cooler', Status: 'In Progress', decision_log: [t] });
  assert.equal(violationsOf(L, log('2026-12-30: approved 24-hour cooler run.'), after).length, 1);
  assert.equal(violationsOf(L, { ...log('2026-12-30: approved 24-hour cooler run.'), ...four }, after).length, 0);
  assert.equal(violationsOf(L, { ...log('2026-12-30: approved cooler run on direct mains.'), ...four }, after).length, 1);
  assert.equal(violationsOf(L, log('2026-12-28: approved 24-hour cooler run.'), after).length, 0);
});
ok('a loop made after the gate without the conditions is found, an older or closed one is not', () => {
  const f = { What: 'Run the cooler for 24 hours', Status: 'Open' };
  assert.equal(violationsOf(L, f, after).length, 1);
  assert.equal(violationsOf(L, f, '2026-12-28T00:00:00Z').length, 0);
  assert.equal(violationsOf(L, { ...f, Status: 'Closed' }, after).length, 0);
});
ok('a new approval line or violation is a sign once, an old one or a plain write is not', () => {
  const seen = new Set();
  const f = { What: 'Fit the cooler', Status: 'In Progress', ...four, decision_log: ['2026-12-30: approved 24-hour cooler run.'] };
  assert.equal(newCoolerSigns(L, f, after, seen).length, 1);
  assert.equal(newCoolerSigns(L, f, after, seen).length, 0);
  assert.equal(newCoolerSigns(L, { What: 'Fit the cooler', decision_log: ['2026-12-30: board fitted.'] }, after, seen).length, 0);
});

(async () => {
  const ran = [];
  const off = wire((why) => ran.push(why), async () => ({ natural_id: L, fields: { What: 'Fit the cooler', ...four, decision_log: ['2026-12-31: approved the 24-hour cooler run.'] }, created_time: after }));
  events.changed('codex', 1);
  events.changed('loops', 1);
  events.changed('loops', 1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ran, ['cooler_approval']);
  off();
  assert.equal(typeof require(path.join(DIST, 'server/src/engineEvents.js')).onRecorded, 'function');
  n++;
  console.log('  ok  a loop write carrying a cooler approval asks for a sweep, once');
  assert.ok(RULE.watch);
  console.log(`${n} cooler-sweep checks passed.`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
