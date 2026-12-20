/**
 * P1/P2 infra pay doctrine (20 Dec 2026, SOP 3eeb5c2c). No database, no network. Run with: npm run test:p1-doctrine
 *   1. window; 2. P1/P2 detection; 3. a missed date with no escalation is a miss; 4. early escalation, on-time close and
 *   closure after the date; 5. a log naming a missed loop is 0%, others only flagged; 6. outside the window nothing changes;
 *   7. the tag is a pay-note reason.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'pg') return require.resolve('./_pg-stub.cjs');
  return realResolve.call(this, request, ...rest);
};
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const d = require(path.join(DIST, 'server/src', 'p1Doctrine.js'));
const note = require(path.join(DIST, 'server/src', 'payNote.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const now = new Date('2026-12-28T10:00:00Z');
const loop = (o) => ({ What: 'P1 vFarm spine gate', Status: 'In Progress', 'Due Date': '2026-12-24', ...o });

assert.ok(d.inWindow('2026-12-20') && d.inWindow('2027-01-31') && !d.inWindow('2026-12-19') && !d.inWindow('2027-02-01')); ok('the rule runs 20 Dec 2026 to 31 Jan 2027');
assert.ok(d.isP1P2({ What: 'Pilot 1 gate' }) && d.isP1P2({ What: 'x', criticality: 'P2' }) && !d.isP1P2({ What: 'tidy docs', criticality: 'P3' })); ok('P1 and P2 loops are told apart');
assert.equal(d.loopMiss('LOOP-1', loop(), now).due, '2026-12-24'); ok('a P1 loop past its date with no escalation is a miss');
assert.equal(d.loopMiss('LOOP-1', loop({ 'Due Date': '2026-12-30' }), now), null); ok('a date still ahead is not a miss');
assert.equal(d.loopMiss('LOOP-1', loop({ 'Escalated At': '2026-12-23' }), now), null); ok('escalating before the date is not a miss');
assert.equal(d.loopMiss('LOOP-1', loop({ decision_log: ['2026-12-22 (Jegan): new date 2026-12-30, hardware late'] }), now), null); ok('a dated renegotiation before the date is not a miss');
assert.ok(d.loopMiss('LOOP-1', loop({ 'Escalated At': '2026-12-26' }), now)); ok('escalating after the date is still a miss');
assert.equal(d.loopMiss('LOOP-1', loop({ Status: 'Closed', 'Closed At': '2026-12-24' }), now), null); ok('closed on the date is not a miss');
assert.ok(d.loopMiss('LOOP-1', loop({ Status: 'Closed', 'Closed At': '2026-12-26' }), now)); ok('closed after the date is a miss');
assert.equal(d.loopMiss('LOOP-1', { What: 'tidy docs', 'Due Date': '2026-12-24', Status: 'Open' }, now), null); ok('a loop that is neither P1 nor P2 is never judged');
assert.equal(d.loopMiss('LOOP-1', loop({ 'Due Date': '2026-12-10' }), now), null); ok('nothing is applied backwards');

const miss = d.loopMiss('LOOP-17-ABCD', loop(), now);
let v = d.verdict({ Transcript: 'I worked on LOOP-17-ABCD today' }, [miss], new Date('2026-12-27T09:00:00Z'));
assert.equal(v.zero, true); assert.match(v.line, /0% for that work, no partial day/); ok('a log that names the missed loop is 0%');
v = d.verdict({ Transcript: 'other work' }, [miss], new Date('2026-12-27T09:00:00Z'));
assert.equal(v.zero, false); assert.match(v.line, /does not name it/); ok('another log of that builder is flagged, not changed');
v = d.verdict({ Transcript: 'LOOP-17-ABCD' }, [miss], new Date('2027-02-03T09:00:00Z'));
assert.equal(v.zero, false); assert.equal(v.line, ''); ok('after January nothing applies');
assert.ok(note.REASON_TAGS.includes('P1_SILENT_MISS')); ok('P1_SILENT_MISS is a pay-note reason tag');
console.log(`\n${n} checks passed`);
