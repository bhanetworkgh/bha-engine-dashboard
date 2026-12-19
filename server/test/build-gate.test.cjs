/**
 * The start-a-build gate (2 Dec 2026, Genie Builder Phase 1, LOOP-1796149098891-M7V3; Jason in #bha-coordination
 * 1796140937.447999). No database and no network: pg is stubbed and the gate's own functions are driven with an
 * in-memory stand-in for engine_build_gates. What is pinned, one line per Phase 1 item:
 *
 *   1. scope: P1 (an Income Board item, Pilot 1 / Stage 1), BHARAG / CST / Genie / dashboard / RAG code, vFarm Twin
 *      PCB and hardware, reusable media are in Jason's mandatory scope; other work is not;
 *   2. the gate runs the reuse check first, stores every match with its score, and accepts nothing until a choice;
 *   3. at 70% or more "new" is refused unless extend or fork with a reason, or an exemption by Destiny or Jason;
 *      below 70% new is allowed; a target must be one of the gate's matches;
 *   4. an in-scope gate is not done without its used / not used answer, and not used needs its reason;
 *   5. the trail check: PCB or hardware work with no code part and P1 infra loops are serious builds, a gate counts
 *      as a trail, and in scope a missing trail is a violation;
 *   6. trust: every match shown is a shown line, every choice and every answer a vote;
 *   7. North Star's counter-proposal (Jason, 2 Dec, 1796175730.901369): a build on a top-3 lane is aligned, any other
 *      gets the counter-proposal and must log the three-part WHY (except in Genie's chat app, recorded as missing);
 *      an exploration build needs its upside and the WHY, is not refused over a strong match and casts no vote.
 *
 * Run with:  npm run test:build-gate
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));

// pg is stubbed; the trust and event writes land in these arrays.
const trustRows = [];
const events = [];
let reuseMatches = [];
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const trust = require(path.join(DIST, 'server/src/patternTrust.js'));
trust.recordShown = async (ids, ref) => { for (const id of ids) trustRows.push({ id, kind: 'shown', ref }); };
trust.vote = async (v) => { trustRows.push({ id: v.pattern_id, kind: v.kind, reason: v.reason, ref: v.source_ref }); return true; };
trust.scores = async () => new Map();
const ee = require(path.join(DIST, 'server/src/engineEvents.js'));
ee.record = async (e) => { events.push(e); return { ok: true }; };
const reuse = require(path.join(DIST, 'server/src/reuseCheck.js'));
reuse.check = async () => ({ ok: true, ran: true, matches: reuseMatches, steps: ['stub'], choices: ['reuse', 'extend', 'go_ahead'], summary: 'stub' });
const lr = require(path.join(DIST, 'server/src/laneRanking.js'));
lr.ranking = async () => ({ lanes: [{ lane_id: 'VFARM_HARDWARE', rank: 1, score: 45.2 }, { lane_id: 'CST', rank: 2, score: 45 }, { lane_id: 'MONITORING_TWIN', rank: 3, score: 45 }, { lane_id: 'BAYS', rank: 6, score: 20 }, { lane_id: 'GENIE', rank: 10, score: 0.2 }] });
const gate = require(path.join(DIST, 'server/src/buildGate.js'));
const bt = require(path.join(DIST, 'server/src/builderTrail.js'));
const ga = require(path.join(DIST, 'server/src/genieApprovals.js'));

const loopLanes = { 'LOOP-1794856066847-5DX1': 'CST' };
// An in-memory engine_build_gates, answering the few statements the gate sends.
function memDb(board = []) {
  const rows = new Map();
  return {
    rows,
    async query(sql, p = []) {
      if (/FROM engine_income_board_items/.test(sql)) return { rows: board.map((record_id) => ({ record_id })) };
      if (/FROM engine_loops WHERE natural_id = ANY/.test(sql)) return { rows: p[0].filter((id) => loopLanes[id]).map((id) => ({ lane: loopLanes[id] })) };
      if (/^\s*INSERT INTO engine_build_gates/.test(sql)) {
        const [gate_id, surface, requester, text, build_ref, source_ref, in_scope, scope_why, reuseJ, matches, top_score, strong, status, northStar, ask_key] = p;
        rows.set(gate_id, { gate_id, surface, requester, text, build_ref, source_ref, in_scope, scope_why: JSON.parse(scope_why), reuse: JSON.parse(reuseJ), matches: JSON.parse(matches), top_score, strong, status, north_star: JSON.parse(northStar), ask_key: ask_key ?? null, attempts: [], outcome: null, choice: null, choice_target: null, interaction_id: null, exploration_kind: null, created_ms: Date.now() });
        return { rows: [] };
      }
      if (/WHERE ask_key = \$1 AND requester = \$2/.test(sql)) return { rows: [...rows.values()].filter((r) => r.ask_key === p[0] && r.requester === p[1] && Date.now() - r.created_ms < p[2] * 60_000).slice(0, 1) };
      if (/SELECT \* FROM engine_build_gates WHERE gate_id = \$1/.test(sql)) return { rows: rows.has(p[0]) ? [rows.get(p[0])] : [] };
      if (/SET attempts = attempts/.test(sql)) { const r = rows.get(p[0]); r.attempts.push(...JSON.parse(p[1])); return { rows: [] }; }
      if (/SET choice = \$2/.test(sql)) {
        const r = rows.get(p[0]);
        if (!r || r.status !== 'awaiting_choice') return { rows: [] };
        Object.assign(r, { choice: p[1], choice_target: p[2], choice_reason: p[3], choice_by: p[4], exempt: p[5], status: p[6], interaction_id: p[7] ?? r.interaction_id, why: p[8] ? JSON.parse(p[8]) : null, why_missing: p[9], exploration: p[10], upside: p[11], exploration_kind: p[12], revenue_path: p[13] ?? null, asset_plan: p[14] ? JSON.parse(p[14]) : null });
        return { rows: [r] };
      }
      if (/SET outcome = \$2/.test(sql)) { const r = rows.get(p[0]); Object.assign(r, { outcome: p[1], outcome_reason: p[2], outcome_by: p[3], status: 'done' }); return { rows: [] }; }
      if (/WHERE \(\$1::text IS NOT NULL AND interaction_id = \$1\)/.test(sql)) return { rows: [...rows.values()].filter((r) => (p[0] && r.interaction_id === p[0]) || (p[1] && r.gate_id === p[1])) };
      throw new Error(`unexpected SQL in the test: ${sql.slice(0, 80)}`);
    },
  };
}

(async () => {
  assert.equal(gate.RULE.strong, reuse.RULE.strong_score, 'the gate\'s 70% is the reuse check\'s strong match line');
  // 1. scope
  const board = ['LOOP-1794856066847-5DX1'];
  assert.equal(gate.inGenieBuilderScope({ text: 'Fix the reminder copy for LOOP-1794856066847-5DX1', income_board_ids: board }).in_scope, true);
  assert.match(gate.inGenieBuilderScope({ text: 'x LOOP-1794856066847-5DX1', income_board_ids: board }).why.join(' '), /Income Board item/);
  assert.equal(gate.inGenieBuilderScope({ text: 'Change the Genie planner prompt' }).in_scope, true);
  assert.equal(gate.inGenieBuilderScope({ text: 'New rack PCB v2 for the vFarm cabinet' }).in_scope, true);
  assert.equal(gate.inGenieBuilderScope({ text: 'Media Twin reusable post pattern' }).in_scope, true);
  assert.equal(gate.inGenieBuilderScope({ text: 'Rename a column in my personal notes spreadsheet' }).in_scope, false);
  ok('1. scope: P1 loops, the named production systems, vFarm hardware and reusable media are in; other work is not');

  // 2 and 3. the gate and the 70% rule (pure)
  const strong = { strong: true, top_score: 0.82, matches: [{ id: 'BP-ENGINE-1', kind: 'pattern', score: 0.82 }, { id: 'LOOP-1-AAAA', kind: 'loop', score: 0.55 }] };
  const weak = { strong: false, top_score: 0.55, matches: [{ id: 'LOOP-1-AAAA', kind: 'loop', score: 0.55 }] };
  assert.equal(gate.judgeChoice(strong, { choice: 'new', reason: 'nope', by: 'U0BNQGG020Y' }).reason, 'strong_match');
  assert.equal(gate.judgeChoice(strong, { choice: 'new', reason: 'short', by: 'U0AEW3TBYH1' }).reason, 'strong_match', 'an exemption needs a real written reason');
  assert.deepEqual(gate.judgeChoice(strong, { choice: 'new', reason: 'Exempt: a one-off probe for the PCB bench, nothing to reuse.', by: 'U0A9V97949F' }), { ok: true, exempt: true });
  assert.equal(gate.judgeChoice(strong, { choice: 'extend', target: 'BP-ENGINE-1', by: 'U0BNQGG020Y' }).reason, 'reason_required');
  assert.equal(gate.judgeChoice(strong, { choice: 'fork', target: 'BP-NOT-SHOWN', reason: 'a different board layout', by: 'U0BNQGG020Y' }).reason, 'target_not_matched');
  assert.equal(gate.judgeChoice(strong, { choice: 'extend', target: 'BP-ENGINE-1', reason: 'adds the rover case to it', by: 'U0BNQGG020Y' }).ok, true);
  assert.equal(gate.judgeChoice(strong, { choice: 'use_existing', target: 'BP-ENGINE-1', by: 'U0BNQGG020Y' }).ok, true);
  assert.equal(gate.judgeChoice(weak, { choice: 'new', by: 'U0BNQGG020Y' }).ok, true, 'below 70% new is allowed');
  assert.match(gate.judgeChoice(weak, { choice: 'new', by: 'U0BNQGG020Y' }).warning, /reason is recommended/);
  assert.equal(gate.judgeChoice(weak, { choice: 'maybe' }).reason, 'bad_choice');
  ok('3. at 70%+ new is refused unless extend/fork with a reason or an exemption by Destiny or Jason; below 70% new is allowed');

  // 2, 3, 4 and 6 through the gate's own functions on the in-memory table
  const db = memDb(board);
  reuseMatches = [{ kind: 'pattern', id: 'BP-ENGINE-1', title: 'Engine pattern', score: 0.82, shared: 6, how: 'words' }, { kind: 'loop', id: 'LOOP-1-AAAA', title: 'a loop', score: 0.55, shared: 4, how: 'words' }];
  const g = await gate.start({ surface: 'claude_code', requester: 'U0AEW3TBYH1', text: 'Extend the Genie approval card with the gate', build_ref: 'LOOP-1794856066847-5DX1' }, db);
  assert.equal(g.status, 'awaiting_choice');
  assert.equal(g.strong, true);
  assert.equal(g.in_scope, true);
  assert.equal(g.matches.length, 2);
  assert.ok(trustRows.some((t) => t.id === 'LOOP-1-AAAA' && t.kind === 'shown'), 'a non-pattern match shown is a trust line');
  await assert.rejects(gate.outcome({ gate_id: g.gate_id, used: true, by: 'U0AEW3TBYH1' }, db), /choose_first|no choice yet/);
  const refused = await gate.choose({ gate_id: g.gate_id, choice: 'new', by: 'U0BNQGG020Y' }, db);
  assert.equal(refused.ok, false);
  assert.equal(db.rows.get(g.gate_id).attempts.length, 1, 'a refusal is kept on the gate');
  assert.equal(db.rows.get(g.gate_id).status, 'awaiting_choice', 'a refusal accepts nothing');
  const chosen = await gate.choose({ gate_id: g.gate_id, choice: 'extend', target: 'BP-ENGINE-1', reason: 'adds the gate step to the card pattern', by: 'U0AEW3TBYH1' }, db);
  assert.equal(chosen.accepted, true);
  assert.ok(trustRows.some((t) => t.id === 'BP-ENGINE-1' && t.kind === 'up' && t.reason === 'extend'));
  assert.deepEqual(gate.doneBlockers({ in_scope: true, status: 'accepted', outcome: null }).length, 1, 'in scope, no answer: not done');
  await assert.rejects(gate.outcome({ gate_id: g.gate_id, used: false, reason: 'no', by: 'U0AEW3TBYH1' }, db), /reason/);
  const out = await gate.outcome({ gate_id: g.gate_id, used: true, by: 'U0AEW3TBYH1' }, db);
  assert.equal(out.outcome, 'used');
  assert.ok(trustRows.some((t) => t.id === 'BP-ENGINE-1' && t.kind === 'up' && t.reason === 'used'));
  assert.deepEqual(gate.doneBlockers({ in_scope: true, status: 'done', outcome: 'used' }), []);
  assert.ok(events.some((e) => e.event_type === 'build_gate_started') && events.some((e) => e.event_type === 'build_gate_refused') && events.some((e) => e.event_type === 'build_gate_outcome'));
  // a gate below 70% takes new, and the production rule reads the gate
  reuseMatches = [];
  const g2 = await gate.start({ surface: 'genie_slack', requester: 'U0AEW3TBYH1', text: 'A brand new Genie digest step' }, db);
  assert.equal(g2.strong, false);
  assert.equal(g2.north_star.aligned, false, 'a Genie build is not on a top-3 lane today');
  const noWhy = await gate.choose({ gate_id: g2.gate_id, choice: 'new', reason: 'nothing like it exists', by: 'U0AEW3TBYH1' }, db);
  assert.equal(noWhy.reason, 'why_required', 'off the twin\'s top lanes, a free reason is not the WHY');
  assert.match(noWhy.message, /North Star: /);
  assert.equal((await gate.choose({ gate_id: g2.gate_id, choice: 'new', reason: 'North Star: engine leverage for Pilot 1\nProblem: digests are read late\nAlternative rejected: a CST fix, already in hand\nPieces: 1\nLanes: BAYS\nUsed in: the morning digest every builder reads', by: 'U0AEW3TBYH1', interaction_id: 'GB-T-9' }, db)).accepted, true);
  assert.equal(db.rows.get(g2.gate_id).why.problem, 'digests are read late', 'the WHY is stored in its three parts');
  assert.match((await gate.productionBlockers({ interaction_id: 'GB-T-9' }, db)).join(' '), /used \/ not used/);
  assert.match((await gate.productionBlockers({ interaction_id: 'GB-NONE', plan_summary: 'Genie planner change', queued_at: '2026-12-02T10:00:00Z' }, db)).join(' '), /start-a-build gate/);
  assert.deepEqual(await gate.productionBlockers({ interaction_id: 'GB-OLD', plan_summary: 'Genie planner change', queued_at: '2026-11-30T10:00:00Z' }, db), [], 'a build before the gate is not held to it');
  await assert.rejects(gate.start({ surface: 'nowhere', requester: 'U1', text: 'x y z' }, db), /surface/);
  ok('2, 4 and 6. reuse check first, matches stored with scores, choice before work, used / not used before done, every step a trust line');

  // 7. North Star counter-proposal, the WHY and exploration
  const ranked = [{ lane_id: 'VFARM_HARDWARE', rank: 1, score: 45.2 }, { lane_id: 'CST', rank: 2, score: 45 }, { lane_id: 'MONITORING_TWIN', rank: 3, score: 45 }, { lane_id: 'GENIE', rank: 10, score: 0.2 }];
  assert.equal(gate.counterProposal(ranked, ['CST']).aligned, true);
  assert.equal(gate.counterProposal(ranked, ['CST']).why_asked, false);
  const cp = gate.counterProposal(ranked, ['GENIE']);
  assert.equal(cp.aligned, false);
  assert.match(cp.proposal, /Counter-proposal: North Star ranks VFARM_HARDWARE \(45\.2\), CST \(45\), MONITORING_TWIN \(45\) first/);
  assert.equal(gate.counterProposal(ranked, []).why_asked, true, 'a build North Star cannot place is asked for the WHY');
  assert.deepEqual(gate.lanesFor('a genie and cst change', ['KIOSK']), ['KIOSK'], 'a named loop\'s lane wins over words');
  assert.deepEqual(gate.lanesFor('vFarm Assist voice line for the rack', []), ['CST', 'VFARM_HARDWARE']);
  assert.equal(gate.parseWhy({ north_star: 'engine leverage', problem: 'amnesia', alternative_rejected: 'a big rewrite' }).why.problem, 'amnesia');
  assert.deepEqual(gate.parseWhy('North Star: P1 income\nProblem: x').missing, ['problem', 'alternative_rejected']);
  // 9 Dec 2026 (C0AFPJ5S1C1 1794334139.739009): a long part is kept whole, a part over several lines is kept whole,
  // and the full reasoning may live on a record the WHY names.
  const long = 'x'.repeat(2500);
  assert.equal(gate.parseWhy({ north_star: 'engine leverage', problem: long, alternative_rejected: 'a big rewrite' }).why.problem.length, 2500, 'a 2,500-character part is not cut');
  const multi = gate.parseWhy('North Star: engine leverage\nProblem: Genie Builder stops on its step cap\nand writes no record.\nAlternative rejected: waiting for the event\nFull why: LOOP-1796531433685-RAEI').why;
  assert.equal(multi.problem, 'Genie Builder stops on its step cap and writes no record.', 'a part written over two lines is kept whole');
  assert.equal(multi.ref, 'LOOP-1796531433685-RAEI');
  assert.equal(gate.parseWhy('North Star: engine leverage\nProblem: no record\nAlternative rejected: waiting\nPieces: 1\nLanes: MEDIA\nUsed in: the watch thread').why.alternative_rejected, 'waiting', 'the asset plan lines end the last part');
  assert.match(gate.whyText(multi), /\nFull why: LOOP-1796531433685-RAEI$/);
  assert.equal(gate.parseWhy({ north_star: 'engine leverage', problem: 'amnesia', alternative_rejected: 'a big rewrite', ref: 'see the thread' }).bad_ref, 'see the thread', 'a ref that is not an id is named, never kept');
  assert.equal(gate.parseWhy({ north_star: 'engine leverage', problem: 'amnesia', alternative_rejected: 'a big rewrite' }).why.ref, undefined, 'no ref, no ref field');
  assert.equal(gate.judgeChoice(strong, { choice: 'new', by: 'U0BNQGG020Y', exploration: true, upside: 'short' }).reason, 'upside_required');
  assert.equal(gate.judgeChoice(strong, { choice: 'new', by: 'U0BNQGG020Y', exploration: true, upside: 'could halve the rack wiring' }).reason, 'why_required');
  const why = gate.parseWhy({ north_star: 'P1 income', problem: 'wiring takes a day', alternative_rejected: 'the current harness' }).why;
  const asset_plan = { pieces: 2, lanes: ['VFARM_HARDWARE'], used_in: 'the rack build sheet and the Stage 1 checklist' };
  assert.equal(gate.judgeChoice(strong, { choice: 'new', by: 'U0BNQGG020Y', exploration: true, upside: 'could halve the rack wiring', why, asset_plan: gate.parseAssetPlan(asset_plan).plan }).ok, true, 'exploration is not refused over a strong match');
  reuseMatches = [{ kind: 'pattern', id: 'BP-RACK-1', title: 'Rack wiring', score: 0.9, shared: 6, how: 'words' }];
  const g3 = await gate.start({ surface: 'claude_code', requester: 'U0BNQGG020Y', text: 'Try a new rack harness layout for the PCB' }, db);
  assert.equal(g3.north_star.aligned, true, 'rack hardware is North Star\'s number 1');
  const before = trustRows.length;
  const ex = await gate.choose({ gate_id: g3.gate_id, choice: 'new', by: 'U0BNQGG020Y', exploration: true, upside: 'could halve the rack wiring', why, asset_plan }, db);
  assert.equal(ex.accepted, true);
  assert.equal(trustRows.slice(before).filter((t) => t.reason === 'overridden').length, 0, 'an exploration build casts no vote against the match');
  assert.equal(db.rows.get(g3.gate_id).exploration, true);
  reuseMatches = [];
  const g4 = await gate.start({ surface: 'genie_chat', requester: 'U0AEW3TBYH1', text: 'A Genie chat sidebar tweak' }, db);
  const chat = await gate.choose({ gate_id: g4.gate_id, choice: 'new', reason: 'a sidebar fix the team asked for', by: 'U0AEW3TBYH1' }, db);
  assert.equal(chat.accepted, true, 'the chat app has no WHY box yet, so it is not blocked');
  assert.equal(chat.why_missing, true, 'and the missing WHY is recorded');
  ok('7. North Star counter-proposal on every gate; the three-part WHY when the build does not follow it; exploration on its own track');

  // 8. 3 Dec 2026 fixes, from Genie's read of the Phase 1 completion record
  // a) a build that went against North Star with the WHY is on the exploration track (Jason, 2 Dec)
  assert.deepEqual(gate.explorationOf(false, false, why), { exploration: true, kind: 'deviation' });
  assert.deepEqual(gate.explorationOf(false, true, why), { exploration: false, kind: null }, 'an aligned build is not a deviation');
  assert.deepEqual(gate.explorationOf(false, false, null), { exploration: false, kind: null }, 'no WHY, no track');
  assert.deepEqual(gate.explorationOf(true, true, why), { exploration: true, kind: 'flagged' });
  reuseMatches = [];
  const g5 = await gate.start({ surface: 'claude_code', requester: 'U0AEW3TBYH1', text: 'Genie planner: a tidier debrief line' }, db);
  assert.equal(g5.north_star.aligned, false, 'Genie is rank 10');
  const dev = await gate.choose({ gate_id: g5.gate_id, choice: 'new', reason: 'small planner change', why, asset_plan, by: 'U0AEW3TBYH1' }, db);
  assert.equal(dev.exploration, true);
  assert.equal(dev.exploration_kind, 'deviation');
  assert.equal(db.rows.get(g5.gate_id).exploration_kind, 'deviation');
  ok('8a. a build against North Star with the three-part WHY counts on the exploration track, as a deviation');
  // 9. SOP 5e8ecd30 (Jason, 2 Dec 2026, 1796175730.901369): off the top lanes or exploration, a revenue path and an asset plan
  assert.equal(gate.revenuePath('more early vFarm signups from the site'), 'early_vfarm_signups');
  assert.equal(gate.revenuePath('North Star: income\nProblem: few Early Access leads'), 'early_vfarm_signups');
  assert.equal(gate.revenuePath('answers the 971 calls faster'), '971_calls');
  assert.equal(gate.revenuePath('closes the Pilot 1 offer with Shibu'), 'named_pilot');
  assert.equal(gate.revenuePath('engine leverage and less amnesia'), null, 'no revenue path named');
  assert.deepEqual(gate.parseAssetPlan('Pieces: 6\nLanes: MEDIA, VFARM_HARDWARE\nUsed in: the /vfarm page and the Pilot 1 deck').plan, { pieces: 6, lanes: ['MEDIA', 'VFARM_HARDWARE'], used_in: 'the /vfarm page and the Pilot 1 deck' });
  assert.deepEqual(gate.parseAssetPlan({ pieces: 0, lanes: [], used_in: 'x' }).missing, ['pieces', 'lanes', 'used_in']);
  const noRevenue = gate.parseWhy({ north_star: 'engine leverage', problem: 'amnesia', alternative_rejected: 'a big rewrite' }).why;
  const weakState = { strong: false, top_score: 0.1, matches: [] };
  assert.equal(gate.judgeChoice(weakState, { choice: 'new', by: 'U1', why_required: true, why: noRevenue }).reason, 'revenue_path_required');
  assert.equal(gate.judgeChoice(weakState, { choice: 'new', by: 'U1', why_required: true, why }).reason, 'asset_plan_required');
  assert.equal(gate.judgeChoice(weakState, { choice: 'new', by: 'U1', why_required: true, why, asset_plan: gate.parseAssetPlan(asset_plan).plan }).ok, true);
  assert.equal(gate.judgeChoice(weakState, { choice: 'new', by: 'U1', why: noRevenue }).ok, true, 'an aligned build is not held to it');
  const g9 = await gate.start({ surface: 'claude_code', requester: 'U0AEW3TBYH1', text: 'Genie planner: another debrief line' }, db);
  const r9 = await gate.choose({ gate_id: g9.gate_id, choice: 'new', why, by: 'U0AEW3TBYH1' }, db);
  assert.equal(r9.reason, 'asset_plan_required');
  assert.ok(r9.asset_template);
  const a9 = await gate.choose({ gate_id: g9.gate_id, choice: 'new', why, asset_plan, by: 'U0AEW3TBYH1' }, db);
  assert.equal(a9.accepted, true);
  assert.equal(a9.revenue_path, 'named_pilot');
  assert.equal(a9.asset_plan.pieces, 2);
  ok('9. SOP 5e8ecd30: off the top lanes or exploration, the WHY names a revenue path and the build carries an asset plan');
  // b) one ask is one gate
  const n0 = db.rows.size;
  const s1 = await gate.start({ surface: 'genie_slack', requester: 'U0A9V97949F', text: 'Close 1YA9\nupdate_record', source_ref: 'GAP-1', ask_key: 'slack:C1:111.1:abc' }, db);
  const s2 = await gate.start({ surface: 'genie_slack', requester: 'U0A9V97949F', text: 'Close 1YA9\nlog_sop', source_ref: 'GAP-2', ask_key: 'slack:C1:111.1:abc' }, db);
  assert.equal(s2.gate_id, s1.gate_id, 'the second card of the same ask shares the first gate');
  assert.equal(s2.shared_gate, true);
  assert.equal(db.rows.size, n0 + 1, 'one gate, not two');
  const s3 = await gate.start({ surface: 'genie_slack', requester: 'U0A9V97949F', text: 'A different ask', source_ref: 'GAP-3', ask_key: 'slack:C1:111.1:xyz' }, db);
  assert.notEqual(s3.gate_id, s1.gate_id, 'a different ask is its own gate');
  ok('8b. one ask is one gate: a second card for the same ask in the window shares it');
  // c) a Codex log's own named loops are references, not a rebuild
  assert.equal(gate.judgedTop('codex', [{ score: 1, how: 'id' }, { score: 0.4, how: 'words' }]), 0.4);
  assert.equal(gate.judgedTop('genie_slack', [{ score: 1, how: 'id' }]), 1, 'a Genie build naming the loop it extends still counts');
  reuseMatches = [{ kind: 'loop', id: 'LOOP-1796180508332-5VCM', title: 'a loop the log opened', score: 1, shared: 0, how: 'id' }];
  const lg = await gate.start({ surface: 'codex', requester: 'U0AEW3TBYH1', text: 'Session log naming LOOP-1796180508332-5VCM' }, db);
  assert.equal(lg.strong, false);
  assert.equal(lg.status, 'logged');
  ok('8c. a Codex log matching only the loops it names is not a strong match');
  // d) the open-gate nudge goes to the builder, else whoever chose, never to Genie or someone who left
  assert.equal(gate.nudgeTo({ requester: 'U0AF011R821', choice_by: 'U0A9V97949F' }, []), 'U0AF011R821');
  assert.equal(gate.nudgeTo({ requester: 'genie', choice_by: 'U0A9V97949F' }, []), 'U0A9V97949F');
  assert.equal(gate.nudgeTo({ requester: 'U0BKT6MAW2Y', choice_by: 'U0AEW3TBYH1' }, ['U0BKT6MAW2Y']), 'U0AEW3TBYH1');
  assert.equal(gate.nudgeTo({ requester: 'genie', choice_by: null }, []), null);
  ok('8d. an open gate is nudged to its builder, else whoever chose');
  // e) P1 builds: link-only reminder in the gate's own thread, never a DM
  assert.equal(gate.isP1Gate({ scope_why: ['names Pilot 1 or Stage 1 work'] }), true);
  assert.equal(gate.isP1Gate({ scope_why: ['BHARAG production code'] }), false);
  assert.deepEqual(gate.threadOf('https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1797616315225299'), { channel: 'C0ASMPYQLG3', thread_ts: '1797616315.225299' });
  assert.equal(gate.threadOf('no link'), null);
  assert.match(gate.p1ReminderText('BG-1-ABCD'), /^Build BG-1-ABCD still needs.*gate=BG-1-ABCD$/);
  ok('8e. a P1 gate reminder is a short link in its thread, never a DM');

  // The Approve card maps onto the gate
  const plan = { reuse: { matches: [{ id: 'LOOP-1-AAAA', score: 0.55 }, { id: 'BP-ENGINE-1', score: 0.82 }] } };
  assert.deepEqual(ga.gateChoiceFor(plan, 'extend', 'U0AEW3TBYH1', 'adds it'), { choice: 'extend', target: 'BP-ENGINE-1', reason: 'adds it' });
  assert.deepEqual(ga.gateChoiceFor(plan, 'reuse', 'U0AEW3TBYH1', ''), { choice: 'use_existing', target: 'BP-ENGINE-1', reason: null });
  assert.deepEqual(ga.gateChoiceFor(plan, '', 'U0AEW3TBYH1', ''), { choice: 'new', target: null, reason: null });
  ok('the Approve card\'s extend, use what exists and approve are extend, use_existing and new on the strongest match');

  // 5. the trail
  const hw = { Timestamp: '2026-12-01T12:00:00Z', 'Work Parts': JSON.stringify([{ kind: 'non_code', what: 'bench test' }]), 'Session Description': 'Rack PCB v2 merge for the vFarm cabinet', 'Builder User ID': 'U0BNQGG020Y' };
  const none = { genie: [], approvals: [], gates: [], p1_loops: [] };
  assert.equal(bt.isSerious(hw), true, 'PCB work with no code part is a serious build');
  assert.equal(bt.judge(hw, none).state, 'violation');
  assert.match(bt.cardFlag({ 'Builder Trail': JSON.stringify(bt.judge(hw, none)) }), /violation/);
  assert.equal(bt.judge(hw, { ...none, gates: ['BG-1-AAAA'] }).state, 'recorded', 'a gate is a trail');
  const p1 = { Timestamp: '2026-12-01T12:00:00Z', 'Work Parts': JSON.stringify([{ kind: 'non_code' }]), 'Session Description': 'Moved LOOP-1794856066847-5DX1 forward', 'Builder User ID': 'U0AF011R821' };
  assert.equal(bt.judge(p1, none).state, 'not_serious');
  assert.equal(bt.judge(p1, { ...none, p1_loops: ['LOOP-1794856066847-5DX1'] }).state, 'violation', 'a P1 infra loop is serious and in scope');
  const plainCode = { Timestamp: '2026-12-01T12:00:00Z', 'Work Parts': JSON.stringify([{ kind: 'code' }]), 'Session Description': 'Tidied a spreadsheet export script', 'Builder User ID': 'U1' };
  assert.equal(bt.judge(plainCode, none).state, 'missing', 'out of scope it stays a flag');
  ok('5. PCB / hardware and P1 infra loops are serious; a gate counts as a trail; in scope a missing trail is a violation');

  // 8. The debrief (item 7, 6 Dec 2026): recommendation and matches from the gate, outside sources and route given.
  {
    const ms = [{ id: 'LOOP-1-AAAA', kind: 'loop', score: 0.6 }, { id: 'BP-X', kind: 'pattern', score: 0.9 }];
    const d0 = gate.composeDebrief(null, ms, {});
    assert.equal(d0.recommended.id, 'BP-X', 'with no target the strongest match is the recommendation');
    assert.equal(d0.outside_sources, null, 'nothing said about outside sources is recorded as not said');
    assert.equal(d0.route, null);
    const d1 = gate.composeDebrief(d0, ms, { target: 'LOOP-1-AAAA', route: 'n8n workflow lON0a0xdXze2GaxK', outside_sources: ['web_fetch: https://example.org', 'web_fetch: https://example.org', ''] });
    assert.equal(d1.recommended.id, 'LOOP-1-AAAA', 'the chosen target is the recommendation');
    assert.deepEqual(d1.outside_sources, ['web_fetch: https://example.org'], 'repeats and blanks dropped');
    assert.equal(d1.route, 'n8n workflow lON0a0xdXze2GaxK');
    const d2 = gate.composeDebrief(d1, ms, {});
    assert.equal(d2.route, d1.route, 'a later step keeps what was said');
    assert.deepEqual(gate.composeDebrief(null, [], { outside_sources: [] }).outside_sources, [], 'an empty list says none was read');
    assert.deepEqual(gate.outsideSourcesOf('[]'), [], 'a list sent as JSON text is the list');
    assert.deepEqual(gate.outsideSourcesOf('["web_fetch: https://a.org"]'), ['web_fetch: https://a.org']);
    const after = new Date(Date.parse(gate.RULE.debrief_effective) + 60_000);
    const before = new Date(Date.parse(gate.RULE.debrief_effective) - 60_000);
    assert.equal(gate.debriefBlockers({ in_scope: true, created_at: after, debrief: d0 }).length, 2, 'in scope after item 7: route and outside sources owed');
    assert.equal(gate.debriefBlockers({ in_scope: true, created_at: after, debrief: d1 }).length, 0);
    assert.equal(gate.debriefBlockers({ in_scope: true, created_at: before, debrief: null }).length, 0, 'a gate made before item 7 is not held to it');
    assert.equal(gate.debriefBlockers({ in_scope: false, created_at: after, debrief: null }).length, 0, 'out of scope it is never required');
    assert.equal(gate.debriefBlockers({ in_scope: true, debrief: null }).length, 0, 'no creation time, no judgement');
    ok('8. the debrief: recommendation, matches, outside sources and route; in scope after 6 Dec the route and sources come first');
  }

  console.log(`\n${passed} passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
