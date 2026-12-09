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
assert.deepEqual(on.held.map((h) => h.id), ['R-DRAIN-1', 'R-DRAIN-3', 'R-DRAIN-4']);
const noBool = dr.programState([{ source_id: 'fdbc4719-aaaa', row: { id: 'fdbc4719-aaaa' } }], 'fdbc4719');
assert.equal(noBool.state, 'not_sent', 'a row with no enabled flag is not read as on or off');
ok('present-program-disabled, present-state-not-sent and live-and-firing are told apart; Tray B is pending; 1, 3 and 4 held');

console.log(`\n${n} checks passed`);
