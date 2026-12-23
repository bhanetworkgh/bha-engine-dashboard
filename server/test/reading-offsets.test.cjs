/*
 * "Stable but offset" (11 Dec 2026, Destiny; Jason, C0ASMPYQLG3 1797002780.832139). Pure: no database, no network.
 * Proof type: test_forced.
 *
 * Run with:  npm run test:reading-offsets
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ro = require(path.join(DIST, 'server/src/readingOffsets.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const mapped = [{ farm_id: 'F1', device_id: 'ph_a', offset: ro.PH_4502C_10DEC }];
const check = { metric: 'ph', value: 7.1, min: 5.5, max: 6.5, unit: 'pH', ok: false };

const q = ro.qualify(check, 'F1', 'ph_a', mapped);
assert.equal(q.value, 7.1);
assert.equal(q.calibration.offset_id, 'PH4502C-2026-12-10');
assert.match(q.calibration.summary, /reads about \+0\.25 pH high near neutral/);
assert.match(q.calibration.claim_rule, /do not state an absolute pH near neutral as exact/);
assert.match(q.calibration.trend, /trend and delta are reliable/);
assert.equal(q.calibration.status, 'in_force');
assert.ok(q.calibration.sources.includes('EV-1796984792803-THZ8'));
ok('a pH check on the mapped device carries the offset note and its sources; the reading is unchanged');

assert.equal(ro.qualify(check, 'F1', 'ph_b', mapped).calibration, undefined);
assert.equal(ro.qualify(check, 'F2', 'ph_a', mapped).calibration, undefined);
assert.equal(ro.qualify({ ...check, metric: 'ec' }, 'F1', 'ph_a', mapped).calibration, undefined);
ok('another device, another farm, or another metric is never qualified');

assert.equal(ro.MAPPED.length, 1);
assert.equal(ro.MAPPED[0].farm_id, '21dde23e-f7f6-46bc-9b54-e97fabaaafd7');
assert.equal(ro.MAPPED[0].device_id, 'rack1_ph');
assert.equal(ro.qualify(check, '21dde23e-f7f6-46bc-9b54-e97fabaaafd7', 'rack1_ph').calibration.offset_id, 'PH4502C-2026-12-10');
assert.equal(ro.qualify(check, '21dde23e-f7f6-46bc-9b54-e97fabaaafd7', 'rack1_soil').calibration, undefined);
assert.equal(ro.qualify(check, 'F1', 'rack1_ph').calibration, undefined);
ok('production MAPPED holds only farm 21dde23e device rack1_ph; that device is qualified, its neighbours and other farms are not');

// 23 Dec 2026: the probe failed and was recalibrated, so the old note may not be said any more.
const held = ro.qualify({ ...check, value: 5.38 }, '21dde23e-f7f6-46bc-9b54-e97fabaaafd7', 'rack1_ph');
assert.equal(held.value, 5.38);
assert.equal(held.calibration.status, 'on_hold');
assert.match(held.calibration.summary, /Not usable since 2026-12-22/);
assert.match(held.calibration.trend, /not reliable/);
assert.match(held.calibration.claim_rule, /quote no pH value .* raw or corrected, and dose nothing/);
assert.doesNotMatch(JSON.stringify(held.calibration), /trend and delta are reliable|no drift|Stable but offset/);
assert.equal(ro.holdFor('21dde23e-f7f6-46bc-9b54-e97fabaaafd7', 'rack1_soil'), null);
assert.equal(ro.holdFor('F1', 'rack1_ph'), null);
assert.equal(ro.holdFor('F1', 'ph_a', mapped), null);
ok('a device on hold never says its trend is reliable or its offset is known, and only that device is held');

assert.equal(ro.PH_4502C_10DEC.offset, 0.25);
assert.match(ro.PH_4502C_10DEC.checked_at_4, /not measured above pH 7/);
ok('the offset is +0.25, and the note says it is not measured above pH 7');

console.log(`\n${n} checks passed (proof type: test_forced)`);
