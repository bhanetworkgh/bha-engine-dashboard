/*
 * Destiny's hardware-pay SOP (7 Dec 2026, Jason in C0ASMPYQLG3 1796660616.077389, BG-1796661501917-FLIO).
 * Pure: no database, no network. Prints "N hardware-pay-sop checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const sop = require(path.join(DIST, 'server/src/hardwarePaySop.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const JEGAN = 'U0AF011R821';
const KAVIN = 'U0BNQGG020Y';
const LOOP = 'LOOP-1795456936085-97UU';
const DONE = [
  { item: 'Solenoid valve working at the rack', kind: 'video' },
  { item: 'UNO box printed and mounted with wiring', kind: 'photo' },
  { item: 'One-line proof summary', kind: 'text' },
];
const loop = (o = {}) => ({ loop_id: LOOP, lane_tag: 'VFARM_HARDWARE', tags: [], assignee: JEGAN, working_builder: KAVIN, what: 'Attach photos and a short video of the solenoid valve', done_definition: DONE, ...o });
const held = [{ submission_id: 'U0BNQGG020Y_1795438137963', codex_entry_id: 'CODEX-20261123-kavin', held_share: 0.2 }];
const vid = { source: 'slack', id: 'F1', kind: 'video', name: 'valve.mp4', link: null, by: KAVIN };
const pic = { source: 'slack', id: 'F2', kind: 'photo', name: 'box.jpg', link: null, by: KAVIN };
const txt = { source: 'slack', id: '1.2', kind: 'text', name: '97UU proof for 23 Nov', link: null, by: KAVIN };

let r = sop.assess(loop({ lane_tag: 'CST' }), [], held);
assert.equal(r.result, 'out_of_scope');
assert.equal(r.checks, undefined);
ok('a loop outside VFARM_HARDWARE / HARDWARE_PAY is refused with no check run');

r = sop.assess(loop({ lane_tag: 'KIOSK', tags: ['HARDWARE_PAY'] }), [vid, pic, txt], held);
assert.equal(r.in_scope, true);
ok('a HARDWARE_PAY tag brings a loop into scope');

r = sop.assess(loop({ assignee: KAVIN, working_builder: null }), [vid, pic, txt], held);
assert.equal(r.result, 'fail');
assert.equal(r.checks.lane.pass, false);
assert.match(r.checks.lane.detail, /Jegan.*Kavin/);
assert.equal(r.suggested_note.type, 'HOLD');
ok('owner ≠ assignee fails naming both, and full proof still gives a HOLD');

r = sop.assess(loop(), [], held, 2);
assert.equal(r.suggested_note.type, 'HOLD');
assert.equal(r.missing.length, 3);
assert.match(r.suggested_note.text, /20% of a day on CODEX-20261123-kavin stays held/);
assert.match(r.suggested_note.text, /Drive links alone do not count/);
assert.equal(r.checks.evidence.drive_links_not_counted, 2);
ok('nothing on record: HOLD naming every missing item, Drive links counted and refused');

r = sop.assess(loop(), [vid, txt], held);
assert.equal(r.suggested_note.type, 'PARTIAL RELEASE');
assert.deepEqual(r.missing, ['UNO box printed and mounted with wiring (photo)']);
assert.match(r.suggested_note.text, /Release 15% of a day of the 20% held/);
assert.match(r.suggested_note.text, /5% of a day stays held until UNO box/);
ok('two of three items: PARTIAL RELEASE with a concrete share of a day');

r = sop.assess(loop(), [vid, pic, txt], held);
assert.equal(r.result, 'pass');
assert.equal(r.suggested_note.type, 'FULL RELEASE');
assert.match(r.suggested_note.text, /Release 20% of a day/);
ok('every item met and the owner settled: FULL RELEASE');

r = sop.assess(loop(), [{ ...pic, kind: 'other' }], held);
assert.equal(r.suggested_note.type, 'HOLD');
ok('a file of another kind never counts');

const d = sop.doneItems({ what: 'Attach photos and a short video of the valve', done_definition: null });
assert.deepEqual(d.items.map((i) => i.kind), ['video', 'photo', 'text']);
assert.equal(d.from, 'what');
ok('with no Done Definition the items are read from the What');

assert.equal(sop.kindOf('video/quicktime', 'a.mov'), 'video');
assert.equal(sop.kindOf(null, 'IMG_1.HEIC'), 'photo');
assert.equal(sop.kindOf('application/pdf', 'x.pdf'), 'other');
assert.equal(sop.namesLoop('97UU proof for 23 Nov', LOOP), true);
assert.equal(sop.namesLoop('nothing here', LOOP), false);
ok('file kinds and loop naming');

console.log(`${passed} hardware-pay-sop checks passed.`);
