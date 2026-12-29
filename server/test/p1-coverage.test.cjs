/*
 * P1 milestone coverage (29 Dec 2026, LOOP-1798496735295-OH6X). Pure: no database.
 *
 * Run with:  npm run test:p1-coverage
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const p = require(path.join(DIST, 'server/src/p1Coverage.js'));
const g = require(path.join(DIST, 'server/src/buildRecordGates.js'));
let c = 0;
const ok = (x) => { c += 1; console.log('  ok  ' + x); };

assert.equal(g.isP1({ What: 'anything', Priority: 'P1' }), true);
assert.equal(g.isP1({ What: 'anything', Priority: 'P2' }), false);
assert.equal(g.isMarkedP1({ What: 'P1 tomatoes' }), false);
ok('Priority P1 makes a loop P1; words alone never mark it');

const row = (loop_id, fields) => ({ loop_id, fields: { Status: 'Open', What: 'x', ...fields } });
const out = p.coverage([
  row('A', { Priority: 'P1', 'Due Date': '2027-01-06' }),
  row('B', { p1: 'true' }),
  row('C', { p1: true, milestone_exemption: 'no date set yet, Jason' }),
  row('D', { What: 'P1 rack work' }),
  row('E', { What: 'P1 rack work' }),
  row('F', { Priority: 'P1', Status: 'Closed' }),
  row('G', {}),
], new Set(['B', 'E']));
assert.equal(out.marked, 3);
assert.deepEqual(out.covered, ['B']);
assert.deepEqual(out.exempt, ['C']);
assert.deepEqual(out.uncovered.map((u) => u.loop_id), ['A']);
assert.deepEqual(out.text_only, { open: 2, uncovered: 1, open_ids: ['D', 'E'], uncovered_ids: ['D'] });
ok('open marked loops are covered, exempt or uncovered; text-only mentions are counted apart; closed loops are left out');

assert.deepEqual(p.gapsFor(out).map((x) => `${x.kind}:${x.ref}`), ['p1_loop_without_milestone:A']);
assert.match(p.gapsFor(out)[0].message, /2027-01-06/);
ok('each uncovered marked loop is one gap, with its due date');

console.log(`\n${c} checks passed`);
