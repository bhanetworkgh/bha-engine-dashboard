/**
 * The pre-check applies the review's own P1 rules (21 Dec 2026, Destiny: the 21 Dec pre-check read 100% and Jason's card read
 * 0% for P1_NO_MOVEMENT and a Genie Builder flag). `logPrecheck.pay` runs p1Movement, p1p2Doctrine and the builder trail over
 * a row built from the draft. A fake `pg.query` stands in for the database. Run with:  npm run test:log-precheck-p1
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
const pg = require(path.join(DIST, 'server/src', 'pg.js'));
const lp = require(path.join(DIST, 'server/src', 'logPrecheck.js'));

const LOOP = 'LOOP-1797197147091-NV64';
const AT = '2026-12-21T15:00:00Z';
let history = [];
let failHistory = false;
pg.query = async (sql) => {
  if (/FROM engine_lane_profiles/.test(sql)) return { rows: [] };
  if (/FROM engine_loops/.test(sql)) return { rows: [{ natural_id: LOOP, fields: { What: 'P1 genie builder', Status: 'In Progress', p1: true, 'Assignee Slack User ID': 'U0AEW3TBYH1' } }] };
  if (/FROM engine_record_history/.test(sql)) { if (failHistory) throw new Error('history down'); return { rows: history }; }
  return { rows: [] };
};
const closedIn = (when) => ({ changed_at: when, changed_keys: ['Status'], before_fields: { Status: 'In Progress' }, after_values: { Status: 'Closed', 'Close Evidence': 'PR 131 merged' } });
const openClosed = (when) => ({ changed_at: when, changed_keys: ['Status'], before_fields: { Status: 'Open' }, after_values: { Status: 'Closed', 'Close Evidence': 'PR 131 merged' } });
const review = { Verdict: 'Aligned & Moving the Needle', 'Red Flags': 'None', 'Log Class': 'fresh_build', 'Work Parts': JSON.stringify([{ what: 'x', kind: 'non_code', proof_level: 3, new_this_session: true, merged: true, hooked_up: true, live_event: true }]) };
const body = { review, builder_user_id: 'U0AEW3TBYH1', at: AT, transcript: `Worked on ${LOOP} today. proof_type: live_natural.`, summary: '' };
const progressRow = (when) => ({ changed_at: when, changed_keys: ['decision_log'], before_fields: { decision_log: [] }, after_values: { decision_log: ['PR 131 opened for the genie builder'] } });
let n = 0; const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  history = [openClosed('2026-12-21T11:00:00Z')];
  let r = await lp.pay(body);
  assert.equal(r.ready, false); assert.equal(r.full_day, false); assert.equal(r.credited, 0);
  assert.ok(r.blocked_by.includes('P1_NO_MOVEMENT'));
  assert.match(r.line, /^0% of a day \(P1_NO_MOVEMENT\)/);
  assert.ok(r.flags.some((f) => /P1/.test(f)));
  ok('a named P1 loop with only Open to Closed that day reads 0% and not ready');

  history = [closedIn('2026-12-21T11:00:00Z')];
  r = await lp.pay(body);
  assert.ok(!r.blocked_by.includes('P1_NO_MOVEMENT'));
  assert.equal(r.p1_movement.applies, false);
  ok('an In Progress to Closed change with evidence on the UTC day clears the movement rule');

  history = [closedIn('2026-12-20T11:00:00Z')];
  r = await lp.pay(body);
  assert.ok(r.blocked_by.includes('P1_NO_MOVEMENT'));
  ok('a move on the day before does not count');

  history = [progressRow('2026-12-21T11:00:00Z')];
  r = await lp.pay(body);
  assert.ok(!r.blocked_by.includes('P1_NO_MOVEMENT'));
  assert.equal(r.p1_movement.events[0].kind, 'progress');
  ok('a named loop still In Progress with a PR written to it that day clears the movement rule (the same function production runs)');

  history = [openClosed('2026-12-21T11:00:00Z')];
  failHistory = false;

  failHistory = true;
  r = await lp.pay(body);
  assert.equal(r.ready, false);
  assert.ok(r.blocked_by.some((x) => /UNREAD/.test(x)));
  failHistory = false;
  ok('a check that cannot run blocks ready, never reads as a pass');

  console.log(`\nlog-precheck-p1: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
