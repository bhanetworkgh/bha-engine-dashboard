/**
 * update_record's append (2026-11-23, Jason in C0ASMPYQLG3 1795434107.741089): a decision is added below what a
 * field holds and never replaces it. Run with: npm run test:update-append
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { appendTo, replaceIn, repeatsEntry } = require(path.join(DIST, 'server/src/mcp/writeTools'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const e = '2026-11-24 (Jason): Decision - P1.0 FLAGSHIP is one in-house rack, not four.';
assert.deepEqual(appendTo(undefined, [e]), { ok: true, value: [e] }); ok('no field yet becomes a list of the new entry');
assert.deepEqual(appendTo(['a'], [e]), { ok: true, value: ['a', e] }); ok('a list gets the entry added at the end');
assert.deepEqual(appendTo('old note', [e]), { ok: true, value: ['old note', e] }); ok('text already there becomes the first item');
assert.deepEqual(appendTo('', [e, 'x']), { ok: true, value: [e, 'x'] }); ok('an empty field takes every entry in order');
assert.equal(appendTo(42, [e]).ok, false); ok('a number is refused, never guessed at');
assert.equal(appendTo({ a: 1 }, [e]).ok, false); ok('an object is refused');
// replace (26 Nov 2026, HSJ6): exact cuts applied to the field as it stands, never a rewrite from memory.
const field = 'Intro. Sub-250µs target, see S3. Middle. Sub-250µs target, see S3. Austin Virtual pilot. End.';
const r = replaceIn(field, [{ find: 'Sub-250µs target, see S3. ', with: '' }, { find: ' Austin Virtual pilot.', with: '' }]);
assert.deepEqual(r, { ok: true, value: 'Intro. Middle. End.', counts: [2, 1] }); ok('every place a find appears is cut, and the rest stays byte for byte');
assert.equal(replaceIn(field, [{ find: 'Austin', with: 'X' }]).value, field.replace('Austin', 'X')); ok('with swaps the text');
const miss = replaceIn(field, [{ find: ' Austin Virtual pilot.', with: '' }, { find: 'not there', with: '' }]);
assert.equal(miss.ok, false); assert.match(miss.message, /edit 2/); ok('a find that is not there refuses the whole call');
assert.equal(replaceIn(['a'], [{ find: 'a', with: '' }]).ok, false); ok('a field that is not text is refused');
// a repeat of a stored entry (30 Dec 2026, QA64 audits 24481 and 24486: the two real texts)
const first = '2026-12-30 (Kavin G N): Confirmed CAB-02 status: 12 V disconnected at 6:27 PM IST on 30 Dec 2026; the board power socket is empty. USB is not connected and both USB ports are empty. 240 V is not connected. The air cooler is disconnected; the pump and fan are not on CH3. Only the sensor and relay cables remain plugged in, and they do not power the board. Kavin reports that the attached photo was taken at 6:40 PM IST on 30 Dec 2026, after unplugging.';
const again = '2026-12-30 (Kavin G N): Confirmed. Everything is disconnected from CAB-02. Photo attached, taken at 6:40 PM IST on 30 Dec, after the unplug. 12 V: disconnected at 6:27 PM IST; the power socket on the board is empty. USB: not connected; both USB ports are empty. 240 V: not connected. Air cooler: disconnected; the pump and fan are not on CH3. Only the sensor and relay cables are still plugged in; they do not power the board.';
assert.equal(repeatsEntry([first], again), first); ok('the same status said again is a repeat');
assert.equal(repeatsEntry([first], again.replace('6:27', '6:29')), null); ok('a changed time is new');
assert.equal(repeatsEntry([first], again.replace('USB: not connected', 'USB: connected')), null); ok('a changed yes or no is new');
assert.equal(repeatsEntry([first], again.replace('2026-12-30', '2026-12-31')), null); ok('another day is new');
assert.equal(repeatsEntry([first], again.replace('(Kavin G N)', '(Jason)')), null); ok('another author is new');
assert.equal(repeatsEntry([first], '2026-12-30 (Kavin G N): CAB-02 photo taken at 6:40 PM IST shows 12 V out at 6:27 PM; 240 V and CH3 checked, F2 fitted.'), null); ok('the same numbers with other news is new');
console.log(`update-append: ${n} passed`);
