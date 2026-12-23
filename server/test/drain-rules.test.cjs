/**
 * The drain lane's accepted Research Twin rules (9 Dec 2026, H5VJ). Pure: no database, no network.
 * Run with:  npm run test:drain-rules   (after the server build)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const dr = require(path.join(DIST, 'server/src', 'drainRules.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const TZ = 'Asia/Kolkata';
// 17:00 IST is 11:30 UTC.
assert.equal(new Date(dr.zonedInstant('2026-12-08', '17:00', TZ)).toISOString(), '2026-12-08T11:30:00.000Z');
assert.equal(dr.localDay(Date.parse('2026-12-08T20:00:00Z'), TZ), '2026-12-09');
ok('17:00 in Coimbatore is 11:30 UTC, and the local day turns at 18:30 UTC');

const now = Date.parse('2026-12-09T13:00:00Z'); // 18:30 IST on 9 Dec
const cyc = (at, ms, status = 'ok', tray = 'Sub Location A') => ({ at, opened_at: at, tray, status, actual_duration_ms: ms });

// R-DRAIN-2: one slow day opens, a back-to-normal day closes; failed cycles never count.
const slow = dr.slowDrain([cyc('2026-12-06T11:45:00Z', 230000), cyc('2026-12-06T11:46:00Z', 225000), cyc('2026-12-07T11:45:00Z', 20000, 'failed')], 173000, TZ, now);
assert.equal(slow.open, true); assert.equal(slow.open_since, '2026-12-06'); assert.equal(slow.days.length, 1);
const back = dr.slowDrain([cyc('2026-12-06T11:45:00Z', 230000), cyc('2026-12-07T11:45:00Z', 180000)], 173000, TZ, now);
assert.equal(back.open, false);
const between = dr.slowDrain([cyc('2026-12-06T11:45:00Z', 230000), cyc('2026-12-07T11:45:00Z', 200000)], 173000, TZ, now);
assert.equal(between.open, true, 'between 1.1x and 1.25x stays as it was');
ok('R-DRAIN-2 opens over 1.25 x the baseline, closes under 1.1 x, and reads normal cycles only');

// Q34J (23 Dec 2026): the real 17:00 runs of 15 to 22 Dec read as normal on the live numbers, and none counts as late.
const A = dr.RULE.trays[0];
const real = [['2026-12-17T11:44:00.031Z', 300247], ['2026-12-18T11:44:00.062Z', 300238], ['2026-12-22T11:44:00.621Z', 300303]].map(([at, ms]) => cyc(at, ms));
const realNow = Date.parse('2026-12-23T10:00:00Z');
const live = dr.slowDrain(real, A.baseline_ms, TZ, realNow);
assert.equal(live.open, false); assert.deepEqual(live.days.map((d) => d.ratio), [1, 1, 1]);
assert.equal(dr.slowDrain(real, 173000, TZ, realNow).open, true, 'the old stopwatch baseline read the same runs as slow');
const d22 = dr.missedDrain(real, A, TZ, realNow).find((d) => d.day === '2026-12-22');
assert.equal(d22.drained, true); assert.equal(d22.late_after, '2026-12-22T11:55:00.000Z');
ok('Q34J: the real 300 s runs read 1.0 x on the live baseline; 22 Dec is on time (deadline 17:25)');

// R-DRAIN-5: a drain at 17:14 IST is on time (deadline 17:00 + 1,020 s + 270 s = 17:21:30); none is late.
const t = { schedule: '17:00', program_run_ms: 1_020_000, window_ms: 270_000 };
const days = dr.missedDrain([cyc('2026-12-09T11:44:00Z', 170000)], t, TZ, now, 2);
assert.deepEqual(days.map((d) => [d.day, d.drained]), [['2026-12-08', false], ['2026-12-09', true]]);
assert.equal(days[1].late_after, '2026-12-09T11:51:30.000Z');
const early = dr.missedDrain([], t, TZ, Date.parse('2026-12-09T11:50:00Z'), 1);
assert.equal(early.length, 0, 'a day whose deadline has not passed is not judged');
ok('R-DRAIN-5 counts the program run before the window, and judges a day only after its deadline');

// The program state, and what each state means.
const rows = [cyc('2026-12-09T11:44:00Z', 170000)];
const notSent = dr.evaluate(rows, dr.programState([], 'fdbc4719'), now);
assert.equal(notSent.trays[0].status, 'present_program_state_not_sent');
assert.equal(notSent.trays[0].rules['R-DRAIN-5'].armed, false);
assert.equal(notSent.trays[1].status, 'pending_measurement');
assert.equal(notSent.opens_research, false);
const off = dr.evaluate(rows, dr.programState([{ source_id: 'fdbc4719-aaaa', row: { id: 'fdbc4719-aaaa', enabled: false } }], 'fdbc4719'), now);
assert.equal(off.trays[0].status, 'present_program_disabled');
const on = dr.evaluate(rows, dr.programState([{ source_id: 'fdbc4719-aaaa', row: { id: 'fdbc4719-aaaa', enabled: true } }], 'fdbc4719'), now);
assert.equal(on.trays[0].status, 'live_and_firing');
assert.equal(on.trays[0].rules['R-DRAIN-5'].armed, true);
assert.equal(on.trays[0].operational, false, 'never operational from code alone');
assert.deepEqual(on.held, [], 'nothing is held since 9 Dec');
assert.deepEqual(on.present.map((h) => h.id), ['R-DRAIN-1', 'R-DRAIN-3', 'R-DRAIN-4']);
assert.equal(on.present[0].status, 'present_armed');
assert.equal(off.present[0].status, 'present_dormant');
const noBool = dr.programState([{ source_id: 'fdbc4719-aaaa', row: { id: 'fdbc4719-aaaa' } }], 'fdbc4719');
assert.equal(noBool.state, 'not_sent', 'a row with no enabled flag is not read as on or off');
ok('present-program-disabled, present-state-not-sent and live-and-firing are told apart; Tray B is pending; 1, 3 and 4 present');

// R-DRAIN-1, 3 and 4 (Jason accepted 9 Dec, arm only while the program is enabled).
const fail = (at, reason, extra = {}) => ({ at, opened_at: at, tray: 'Sub Location A', status: 'failed', actual_duration_ms: 270000, failure_reason: reason, safety_timer_tripped: reason === 'safety_timer_trip', relay_confirmed: reason !== 'relay_no_confirm', ...extra });
const good = (at) => ({ ...cyc(at, 170000), relay_confirmed: true, safety_timer_tripped: false, failure_reason: null });
const N = Date.parse('2026-12-09T13:00:00Z');
// 1: two trips in 24 h open; two trips three days apart do not; three in 7 days do; three normal cycles after close it.
assert.equal(dr.safetyTimerTrips([fail('2026-12-09T01:00:00Z', 'safety_timer_trip'), fail('2026-12-09T05:00:00Z', 'safety_timer_trip')], N).open, true);
assert.equal(dr.safetyTimerTrips([fail('2026-12-06T01:00:00Z', 'safety_timer_trip'), fail('2026-12-09T05:00:00Z', 'safety_timer_trip')], N).open, false);
assert.equal(dr.safetyTimerTrips([fail('2026-12-04T01:00:00Z', 'safety_timer_trip'), fail('2026-12-06T01:00:00Z', 'safety_timer_trip'), fail('2026-12-08T05:00:00Z', 'safety_timer_trip')], N).open, true);
const closed1 = dr.safetyTimerTrips([fail('2026-12-09T01:00:00Z', 'safety_timer_trip'), fail('2026-12-09T02:00:00Z', 'safety_timer_trip'), good('2026-12-09T05:00:00Z'), good('2026-12-09T06:00:00Z'), good('2026-12-09T07:00:00Z')], N);
assert.equal(closed1.open, false); assert.equal(closed1.normal_cycles_since_last_trip, 3);
assert.equal(dr.safetyTimerTrips([fail('2026-12-09T01:00:00Z', 'safety_timer_trip'), fail('2026-12-09T02:00:00Z', 'safety_timer_trip'), good('2026-12-09T05:00:00Z'), good('2026-12-09T06:00:00Z')], N).open, true, 'two normal cycles do not close it');
ok('R-DRAIN-1 opens on 2 trips in 24 h or 3 in 7 days and closes on 3 normal cycles in a row');
// 3: two relay-not-confirmed in 7 days open; three confirmed cycles close.
assert.equal(dr.relayNotConfirmed([fail('2026-12-05T01:00:00Z', 'relay_no_confirm'), fail('2026-12-08T01:00:00Z', 'relay_no_confirm')], N).open, true);
assert.equal(dr.relayNotConfirmed([fail('2026-12-05T01:00:00Z', 'relay_no_confirm')], N).open, false);
assert.equal(dr.relayNotConfirmed([fail('2026-12-05T01:00:00Z', 'relay_no_confirm'), fail('2026-12-08T01:00:00Z', 'relay_no_confirm'), good('2026-12-08T05:00:00Z'), good('2026-12-08T06:00:00Z'), good('2026-12-09T05:00:00Z')], N).open, false);
ok('R-DRAIN-3 opens on 2 relay-not-confirmed closes in 7 days and closes on 3 confirmed cycles in a row');
// 4: two crashes in 7 days open; a crash older than 7 days does not count.
assert.equal(dr.agentCrashes([fail('2026-12-05T01:00:00Z', 'agent_crash'), fail('2026-12-08T01:00:00Z', 'agent_crash')], N).open, true);
assert.equal(dr.agentCrashes([fail('2026-11-30T01:00:00Z', 'agent_crash'), fail('2026-12-08T01:00:00Z', 'agent_crash')], N).open, false);
ok('R-DRAIN-4 opens on 2 agent-crash closes in 7 days and counts nothing older');
// Arm condition: dormant while the program is disabled or unsent, read when enabled.
const trips = [fail('2026-12-09T01:00:00Z', 'safety_timer_trip'), fail('2026-12-09T05:00:00Z', 'safety_timer_trip')];
const dis = dr.evaluate(trips, dr.programState([{ source_id: 'fdbc4719-aaaa', row: { id: 'fdbc4719-aaaa', enabled: false } }], 'fdbc4719'), N);
for (const id of ['R-DRAIN-1', 'R-DRAIN-3', 'R-DRAIN-4']) { assert.equal(dis.trays[0].rules[id].armed, false); assert.equal(dis.trays[0].rules[id].open, false); assert.match(dis.trays[0].rules[id].not_armed_because, /dormant/); }
const ns = dr.evaluate(trips, dr.programState([], 'fdbc4719'), N);
assert.equal(ns.trays[0].rules['R-DRAIN-1'].open, false);
const en = dr.evaluate(trips, dr.programState([{ source_id: 'fdbc4719-aaaa', row: { id: 'fdbc4719-aaaa', enabled: true } }], 'fdbc4719'), N);
assert.equal(en.trays[0].rules['R-DRAIN-1'].armed, true); assert.equal(en.trays[0].rules['R-DRAIN-1'].open, true);
assert.equal(en.trays[0].rules['R-DRAIN-1'].arm_condition, 'program enabled');
assert.equal(en.trays[1].rules, undefined, 'Tray B has no rules');
ok('R-DRAIN-1, 3 and 4 are dormant while the program is disabled or unsent, and read once it is enabled');

// 5: owner routing (K8U0): an open rule goes to its recorded owner; no owner escalates, never guessed; closed sends nothing.
const open2 = { open: true, open_since: '2026-12-10', open_when: 'x', close_when: 'y' };
const r2 = dr.ownerNudge('R-DRAIN-2', open2);
assert.equal(r2.routed, true); assert.deepEqual(r2.recipients, ['U0AEW3TBYH1']); assert.match(r2.text, /R-DRAIN-2 is open since 2026-12-10/);
assert.equal(dr.ownerNudge('R-DRAIN-2', { open: false }).routed, false);
const nn = dr.ownerNudge('R-DRAIN-9', open2);
assert.equal(nn.routed, false); assert.equal(nn.reason, 'no_owner'); assert.deepEqual(nn.escalate_to, ['U0AEW3TBYH1', 'U0A9V97949F']);
assert.deepEqual(en.trays[0].rules['R-DRAIN-2'].owner, { user_id: 'U0AEW3TBYH1', name: 'Destiny' });
ok('every drain rule carries a recorded owner; an open rule is routed to it, no owner escalates, closed sends nothing');

// 6: the sender (K8U0) picks only operational trays' open rules; today none is operational, so nothing is sent.
const dn = require(path.join(DIST, 'server/src', 'drainNudge.js'));
const fake = (operational) => ({ trays: [{ operational, rules: { 'R-DRAIN-2': { open: true, owner: dr.OWNERS['R-DRAIN-2'], open_since: '2026-12-14' }, 'R-DRAIN-5': { open: false } } }] });
assert.equal(dn.pending(fake(false)).length, 0);
const pd = dn.pending(fake(true));
assert.equal(pd.length, 1); assert.equal(pd[0].rule, 'R-DRAIN-2'); assert.equal(pd[0].nudge.routed, true);
ok('the sender sends nothing while no tray is operational, and routes an open rule to its owner once one is');

console.log(`\n${n} checks passed`);
