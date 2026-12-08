/**
 * The SOP gate on Genie Builder (30 Nov 2026, LOOP-1795644054401-YUTA; SOP 0e0128ce, every serious build goes
 * through Genie Builder from 1 Dec 2026). No database and no network. What is pinned:
 *
 *   - a build logs its SOP checks, each satisfied, violated or not_applicable, a reason on every one not satisfied;
 *   - a build queued from 1 Dec 2026 with no SOP check, or with a violated SOP and no override, cannot be marked
 *     production; one queued before is not held to it; only Destiny or Jason override;
 *   - a Codex log from 1 Dec 2026 whose work includes code is a serious build: with no Builder record around it, it
 *     is flagged on Jason's card, unless an exemption is on the log; a report, a non-code log and an earlier log are
 *     never flagged.
 *
 * Run with:  npm run test:builder-trail
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };

require(path.join(DIST, 'server/src/payNote.js'));
const gb = require(path.join(DIST, 'server/src/genieBuilder.js'));
const bt = require(path.join(DIST, 'server/src/builderTrail.js'));

const base = { interaction_id: 'GB-T-1', rail_id: 'genie-web-chat', stage: 'sop_check', proof_type: 'test_forced' };
let s = gb.parseStage({ ...base, sop_checks: [{ sop: '0e0128ce', result: 'satisfied' }, { sop: 'SOP -- Protected records', result: 'not_applicable', reason: 'no protected record touched' }] });
assert.equal(s.stage, 'sop_check');
assert.equal(JSON.parse(s.cols.sop_checks).length, 2);
assert.throws(() => gb.parseStage({ ...base, sop_checks: [] }), /sop_checks is required/);
assert.throws(() => gb.parseStage({ ...base, sop_checks: [{ sop: 'x', result: 'violated' }] }), /reason is required/);
assert.throws(() => gb.parseStage({ ...base, sop_checks: [{ sop: 'x', result: 'maybe' }] }), /not one of satisfied, violated, not_applicable/);
assert.throws(() => gb.parseStage({ ...base, sop_checks: [{ sop: 'x', result: 'violated', reason: 'r' }], sop_override: { by: 'U0BKT6MAW2Y', reason: 'a long enough reason' } }), /only Destiny or Jason/);
s = gb.parseStage({ ...base, sop_checks: [{ sop: 'x', result: 'violated', reason: 'r' }], sop_override: { by: 'U0A9V97949F', reason: 'shipping it as an experiment' } });
assert.equal(JSON.parse(s.cols.sop_override).by, 'U0A9V97949F');
const term = gb.parseStage({ ...base, stage: 'terminal', status: 'done', live_effect: false, backend_debrief: {}, submission: {}, sop_checks: [{ sop: 'x', result: 'satisfied' }] });
assert.ok(term.cols.sop_checks, 'sop_checks may ride on terminal');
ok('a build logs its SOP checks, a reason on every one not satisfied, and only Destiny or Jason override');

const done = { reuse_result: 'reused', finished_at: '2026-12-01T10:00:00Z', builder_decision: 'accepted', used_genie: true };
assert.match(gb.productionBlockers({ ...done, queued_at: '2026-12-01T09:00:00Z' }).join(' '), /no SOP gate check is logged/);
assert.deepEqual(gb.productionBlockers({ ...done, queued_at: '2026-11-29T09:00:00Z' }), [], 'a build queued before 1 Dec is not held to it');
assert.match(gb.productionBlockers({ ...done, queued_at: '2026-12-01T09:00:00Z', sop_checks: [{ sop: 'S1', result: 'violated' }] }).join(' '), /violates S1/);
assert.deepEqual(gb.productionBlockers({ ...done, queued_at: '2026-12-01T09:00:00Z', sop_checks: [{ sop: 'S1', result: 'violated' }], sop_override: { by: 'U0AEW3TBYH1' } }), []);
assert.deepEqual(gb.productionBlockers({ ...done, queued_at: '2026-12-01T09:00:00Z', sop_checks: JSON.stringify([{ sop: 'S1', result: 'satisfied' }]) }), []);
assert.equal(gb.sopState({ queued_at: '2026-12-02T00:00:00Z', sop_checks: null }).state, 'missing');
ok('from 1 Dec, no SOP check or an unoverridden violation keeps a build from production');

const code = JSON.stringify([{ kind: 'code', what: 'x' }]);
const log = { Timestamp: '2026-12-01T12:00:00Z', 'Work Parts': code, 'Builder User ID': 'U0AC6RFNP3P', 'Submission ID': 'S1' };
const none = { genie: [], approvals: [] };
assert.equal(bt.judge(log, none).state, 'missing');
assert.equal(bt.judge(log, { genie: [{ id: 'GB-1', used_genie: true }], approvals: [] }).state, 'recorded');
assert.equal(bt.judge(log, { genie: [], approvals: ['GAP-1'] }).state, 'recorded');
assert.equal(bt.judge(log, { genie: [{ id: 'GB-2', used_genie: false }], approvals: [] }).state, 'recorded_without_genie');
assert.equal(bt.judge({ ...log, 'Builder Trail Exemption': 'Jason, C0ASMPYQLG3 1: hardware bench work' }, none).state, 'exempt');
assert.equal(bt.judge({ ...log, 'Log Kind': 'Report' }, none).state, 'report');
assert.equal(bt.judge({ ...log, 'Work Parts': JSON.stringify([{ kind: 'non_code' }]) }, none).state, 'not_serious');
assert.equal(bt.judge({ ...log, Timestamp: '2026-11-30T12:00:00Z' }, none).state, 'before_rule');
const flag = bt.cardFlag({ 'Builder Trail': JSON.stringify(bt.judge(log, none)) });
assert.match(flag, /No Genie Builder trail for this build \(SOP 0e0128ce\): it is not counted as done unless an exemption is recorded/);
assert.equal(bt.cardFlag({ 'Builder Trail': JSON.stringify(bt.judge(log, { genie: [{ id: 'GB-1', used_genie: true }], approvals: [] })) }), null);
ok('a serious build from 1 Dec with no Builder record is flagged, unless exempt; reports, non-code and earlier logs never are');

{
  const hw = { ...log, 'Session Description': 'Shibu dev rack: hardware assembled, wiring harness built', Timestamp: '2026-12-04T12:00:00Z' };
  const lateRec = { id: 'GB-CODEX-x', used_genie: false, queued_at: '2026-12-08T08:54:49.838Z', not_used_reason: 'No gate was opened before the build.' };
  const t = bt.judge(hw, { genie: [lateRec], approvals: [] });
  assert.equal(t.state, 'violation', 'a reason filed four days later is not a trail');
  assert.equal(t.reasons.length, 1);
  assert.equal(t.reasons[0].id, 'GB-CODEX-x');
  assert.match(t.why, /recorded after the build, on GB-CODEX-x: No gate was opened/);
  assert.match(t.why, /not a trail and not an exemption/);
  assert.match(bt.cardFlag({ 'Builder Trail': JSON.stringify(t) }), /reason was recorded after the build \(GB-CODEX-x\)/);
  const inTime = bt.judge(hw, { genie: [{ ...lateRec, queued_at: '2026-12-04T13:00:00Z' }], approvals: [] });
  assert.equal(inTime.state, 'recorded_without_genie', 'a not_used record inside the window is still a trail');
  assert.equal(gb.sopState({ used_genie: false, build_ref: 'CODEX-20261204-jeganathan-shibu-rack-build', queued_at: '2026-12-08T08:54:49Z' }).state, 'trail_reason');
  assert.equal(gb.productionBlockers({ used_genie: false, build_ref: 'CODEX-20261204-jeganathan-shibu-rack-build', queued_at: '2026-12-08T08:54:49Z', reuse_result: 'built_new', not_used_reason: 'r' }).length, 0, 'a reason-only record owes no SOP gate check');
  assert.equal(gb.sopState({ used_genie: false, build_ref: 'LOOP-1796583615325-RVHZ', queued_at: '2026-12-08T08:54:49Z' }).state, 'missing', 'a not_used build on a loop still owes its SOP check');
  assert.equal(gb.sopState({ used_genie: true, build_ref: 'CODEX-20261204-x', queued_at: '2026-12-08T08:54:49Z' }).state, 'missing', 'a Genie build still owes its SOP check');
  ok('a reason filed after the build is put on the trail and stays a violation; a reason-only record owes no SOP gate check');
}

(async () => {
  const kept = await bt.onSubmission({ ...log, 'Jason Status': 'Approved' });
  assert.equal(kept['Builder Trail'], undefined, 'a decided log is left as it is');
  const fresh = await bt.onSubmission(log);
  assert.equal(JSON.parse(fresh['Builder Trail']).state, 'missing', 'with nothing found, a pending serious log is flagged');
  ok('the trail is written on a log still waiting for Jason, never on a decided one');
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
