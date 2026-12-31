/** The live value behind an admin view is settled from data in code (31 Dec 2026, LPS9). Pure. Run: npm run test:view-check */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const v = require(path.join(DIST, 'server/src/viewCheck.js'));
const mc = require(path.join(DIST, 'server/src/mediaCheck.js'));

const spec = v.viewSpec({ view: 'drain_rules', program: 'fdbc4719', expect: 'disabled' });
assert.deepEqual(spec, { view: 'drain_rules', program: 'fdbc4719', expect: 'disabled' });
assert.deepEqual(v.viewSpec(JSON.stringify(spec)), spec);
assert.equal(v.viewSpec(undefined), null);
assert.match(v.viewSpec('{'), /not JSON/);
assert.match(v.viewSpec({ view: 'other', program: 'fdbc4719' }), /no known view/);
assert.match(v.viewSpec({ view: 'drain_rules', program: 'f' }), /8 characters/);
assert.match(v.viewSpec({ view: 'drain_rules', program: 'fdbc4719', expect: 'off' }), /enabled or disabled/);

const now = Date.parse('2026-12-31T18:00:00Z');
const off = { state: 'disabled', program_id: 'fdbc4719-x', read_at: null };
const at = '2026-12-31T17:59:00Z';
assert.equal(v.settleView(spec, off, at, now).outcome, 'pass');
assert.equal(v.settleView(spec, { ...off, state: 'enabled' }, at, now).outcome, 'gaps');
assert.equal(v.settleView(spec, { state: 'not_sent' }, null, now).outcome, 'not_checked');
assert.equal(v.settleView(spec, off, '2026-12-31T17:00:00Z', now).outcome, 'not_checked');
assert.equal(v.settleView({ ...spec, expect: null }, off, at, now).value, 'disabled');

assert.deepEqual(v.overridesIn(['2026-12-31 (engine): HUMAN OVERRIDE. Closed by Destiny', '2026-12-31: a note']), ['2026-12-31 (engine): HUMAN OVERRIDE. Closed by Destiny']);
assert.deepEqual(v.overridesIn(undefined), []);
assert.match(mc.promptFor('image', []), /A record id .*checked on the records, not in the file/);
console.log('  ok  view check: spec, settle, stale and unsent never pass, overrides surfaced, record ids not asked of a picture');
