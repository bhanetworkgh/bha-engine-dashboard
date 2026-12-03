/**
 * Decision Watch lessons (3 Dec 2026, Jason in D0AF0DG8ZPY 1796170692.647259). Pure: no database, no network.
 * Run with: npm run test:watch-lessons
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const wl = require(path.join(DIST, 'server/src/watchLessons.js'));
const dw = require(path.join(DIST, 'server/src/decisionWatch.js'));

// 1. The category is read from the owner's own words, and anything unplaced is other.
const cases = [
  ["forgot, it slipped while I was on the rack", 'forgot'],
  ["Why: didn't see it, the ping got buried", 'didnt_see'],
  ['I never saw the reminder in that thread', 'didnt_see'],
  ['blocked - waiting on Jegan for the valve part', 'blocked'],
  ['I was waiting for the PCB to arrive', 'blocked'],
  ["wasn't sure what was being asked here", 'unclear'],
  ['unclear which loop this belonged to', 'unclear'],
  ['my bad, lost track of it', 'forgot'],
  ['Here is the proof: https://github.com/x/y/pull/3', 'other'],
];
for (const [t, c] of cases) assert.equal(wl.categorize(t), c, t);
console.log('ok - a reason is placed from its own words, and other when nothing fits');

// 2. The class is the lane group, else General.
assert.equal(wl.classOf('KIOSK'), 'vFarm');
assert.equal(wl.classOf('vfarm_hardware'), 'vFarm');
assert.equal(wl.classOf('CST'), 'CST');
assert.equal(wl.classOf('GENIE'), 'Engine');
assert.equal(wl.classOf(null), 'General');
assert.equal(wl.classOf('UNASSIGNED'), 'General');
assert.equal(wl.classOf('SOMETHING_NEW'), 'General');
for (const c of wl.CLASSES) assert.ok(wl.SEED_NOTES[c], `a seeded note for ${c}`);
console.log('ok - every class has a seeded note');

// 3. A reminder carries the note from reminder 2, with the owner's past reason; reminder 1 never does.
const note = { class: 'vFarm', ...wl.SEED_NOTES.vFarm };
const lines = wl.lessonLines(note, { category: 'didnt_see', reason_text: "didn't see the <@U1> ping" });
assert.equal(lines.length, 3);
assert.match(lines[0], /Why this matters \(vFarm\)/);
assert.match(lines[1], /If it escalates:/);
assert.match(lines[2], /you said: didn't see it/);
assert.doesNotMatch(lines[2], /<@U1>/, 'mentions are taken out of the quoted reason');
assert.deepEqual(wl.lessonLines(null, null), []);
const w = { watch_id: 'DW-1-T', owner_user_id: 'U0BNQGG020Y', decision: 'Pick the valve', record_id: null, record_kind: null, next_step: null, sop_refs: null, ns_refs: null, thread_ts: '1.2', thread_link: null, max_reminders: 3, quiet_since: new Date(Date.now() - 80 * 3600e3).toISOString(), fixture: false, lane: 'KIOSK' };
const rem = dw.reminderText(w, 2, new Date(), null, lines);
assert.match(rem, /Why this matters \(vFarm\)/);
assert.ok(rem.indexOf('If it escalates') < rem.indexOf('Reminder 2 of 3'), 'the lesson sits above the closing line');
assert.doesNotMatch(dw.reminderText(w, 1, new Date()), /Why this matters/);
console.log('ok - reminders 2 and 3 say what the watch costs the engine');

// 4. The escalation asks why it was missed, and says it does not change the penalty.
const esc = dw.escalationText(w);
assert.match(esc, /start with why this was missed \(forgot, didn't see it, unclear, or blocked\)/);
assert.match(esc, /does not change any pay penalty/);
assert.doesNotMatch(dw.escalationText({ ...w, thread_ts: null }), /why this was missed/, 'no thread, nothing to reply in');
assert.doesNotMatch(dw.escalationText({ ...w, fixture: true }), /why this was missed/);
const ack = wl.ackText('U0BNQGG020Y', 'DW-1-T', 'blocked', note);
assert.match(ack, /Recorded for `DW-1-T` as \*blocked\*/);
assert.match(ack, /does not change the pay penalty/);
console.log('ok - the escalation asks, and the acknowledgement names the class note');
