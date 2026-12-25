/**
 * The P1 build debrief (25 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798160434.086219). Part 1 is pure. Part 2 runs on a
 * LOCAL database only (name ending _test), through the real tool handlers: stored on the gate and as evidence, refused
 * when incomplete, a P1 gate not answerable without one, the builder's answer, and the Twin's read opening tasks.
 * Run with:  npm run test:debrief   (part 2 needs DATABASE_URL)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const at = (p) => require(path.join(DIST, 'server/src', p));
const d = at('debrief.js');
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const DESTINY = 'U0AEW3TBYH1';
const LOOP = 'LOOP-1796999749131-8KZ0';
const good = () => ({
  request: { asker: DESTINY, lane: 'GENIE', thread: 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1798160434086219' },
  internal_sources_used: [{ id: LOOP, read_at: '2026-12-26T09:00:00Z', used_for: 'the ask' }],
  external_sources_used: [],
  options: [{ option: 'A', summary: 'store it on the gate', reason: 'one place' }, { option: 'park', summary: 'wait', reason: 'P1 needs it now' }],
  reuse_check: 'Extends 8KZ0.',
  sop_gates: [{ sop: 'a478ab43', status: 'satisfied', note: '' }],
  plan: [{ step: 'build it', role: 'engine builder', window: '1 day' }],
  automation_plan: [{ node: 'daily read', status: 'HYPOTHETICAL', detail: 'reads debriefs' }],
  proof_path: { evidence: 'a real gate', proof_type: 'live_natural', run_time: '1 build', pass: 'stored', fail: 'refused' },
  build_platform_choice: { chosen: 'dashboard_code', why: 'the gate lives there', alternates: [{ platform: 'n8n', why_not: 'no access to the gate table' }], gates_applied: ['CI'], reversibility: 'revert the commit' },
  caveats: [], open_questions: [{ text: 'who reviews', owner: 'Destiny' }],
  recommendation: { verdict: 'APPROVE', because: 'it is the approved shape' },
});

(async () => {
  let c = d.checkDebrief(good());
  assert.equal(c.ok, true);
  assert.equal(c.debrief.autonomy_level, 'L0');
  assert.equal(d.checkDebrief(JSON.stringify(good())).ok, true);
  ok('a complete debrief passes, as an object or as JSON text, at L0');
  for (const key of ['request', 'internal_sources_used', 'external_sources_used', 'options', 'reuse_check', 'sop_gates', 'plan', 'automation_plan', 'proof_path', 'build_platform_choice', 'caveats', 'open_questions', 'recommendation']) {
    const b = good(); delete b[key];
    c = d.checkDebrief(b);
    assert.equal(c.ok, false, key);
    assert.ok(c.missing.some((m) => m.includes(key)), key);
  }
  ok('each of the 13 parts is required and named when missing');
  const bad = (f) => { const b = good(); f(b); return d.checkDebrief(b); };
  assert.match(bad((b) => { b.automation_plan[0].status = 'live-ish'; }).missing.join(), /automation_plan\[0\]\.status/);
  assert.match(bad((b) => { b.build_platform_choice.alternates = []; }).missing.join(), /alternates \(at least 1\)/);
  assert.match(bad((b) => { b.build_platform_choice.alternates[0].why_not = ''; }).missing.join(), /why_not/);
  assert.match(bad((b) => { b.open_questions[0].owner = ''; }).missing.join(), /open_questions\[0\]\.owner/);
  assert.match(bad((b) => { b.internal_sources_used[0].read_at = 'yesterday-ish'; }).missing.join(), /read_at \(a time\)/);
  assert.match(bad((b) => { b.autonomy_level = 'L1'; }).missing.join(), /cannot raise it/);
  ok('LIVE or HYPOTHETICAL, an alternate with why not, an owner, a read time, and no level but L0');

  assert.equal(bad((b) => { b.sop_gates[0].status = 'pending'; }).ok, true);
  const { stampRead } = at('mcp/index.js');
  assert.ok(Date.parse(stampRead(true, { ok: true }).read_at));
  assert.equal(stampRead(true, { read_at: 'x' }).read_at, 'x');
  assert.deepEqual([stampRead(false, { ok: true }), stampRead(true, [1])], [{ ok: true }, [1]]);
  ok('an SOP the build has yet to meet is pending, and every read says when it was read');

  const g = { in_scope: true, created_at: '2026-12-28T10:00:00Z', surface: 'genie_slack', text: 'x', scope_why: ['Genie production code'] };
  assert.equal(d.needsDebrief(g), false);
  for (const t of ['Stage 1 sensor check', 'safety rule', 'the charge gate', 'charge path', 'front door form', 'PY34 variable', 'Pilot 1 rack']) assert.equal(d.needsDebrief({ ...g, text: t }), true, t);
  assert.equal(d.needsDebrief({ ...g, text: 'P1', surface: 'codex' }), false);
  assert.equal(d.needsDebrief({ ...g, text: 'P1', source_ref: 'GAP-1-AAAA' }), false);
  assert.equal(d.needsDebrief({ ...g, text: 'P1', created_at: '2026-12-25T10:00:00Z' }), false);
  ok('asked of P1, Stage 1, safety, charge path, front door and PY34 builds from 26 Dec, not of a log or one approved call');

  const now = Date.parse('2026-12-29T10:00:00Z');
  const gate = (i, over = {}, st = null) => ({ ...g, gate_id: `BG-${i}`, text: 'P1 work', created_at: '2026-12-27T10:00:00Z', debrief: st ? { structured: st } : {}, ...over });
  const st = (over) => ({ ...good(), evidence_id: 'EV-1', adoption: null, ...over });
  assert.deepEqual(d.findings([gate(1), gate(2)], now), []);
  assert.equal(d.findings([gate(1), gate(2), gate(3)], now)[0].signature, 'no_debrief');
  assert.deepEqual(d.findings([gate(1), gate(2), gate(3, { created_at: '2026-12-29T09:00:00Z' })], now), []);
  const gap = { sop_gates: [{ sop: 'NFT standard', status: 'missing', note: '' }] };
  assert.equal(d.findings([gate(1, {}, st(gap)), gate(2, {}, st(gap))], now)[0].signature, 'sop_missing:nft standard');
  const no = { adoption: { adopted: false, adoption_reason: 'too slow to use', rating: 4 } };
  assert.equal(d.findings([1, 2, 3].map((i) => gate(i, { not_used_category: 'too_slow' }, st(no))), now)[0].signature, 'not_adopted:too_slow');
  assert.equal(d.findings([1, 2, 3].map((i) => gate(i, {}, st({ adoption: { adopted: true, adoption_reason: 'ok enough', rating: 2 } }))), now)[0].signature, 'rated_low');
  ok('three repeats in 7 days, or two on one SOP gap, is a finding; a build under a day old is not yet missing one');
  assert.equal(d.scanDue(new Date('2026-12-25T09:00:00Z')), false);
  assert.equal(d.scanDue(new Date('2026-12-26T09:00:00Z')), false);
  assert.equal(d.scanDue(new Date('2026-12-28T07:59:00Z')), false);
  assert.equal(d.scanDue(new Date('2026-12-28T08:00:00Z')), true);
  ok('the read runs on weekdays from 08:00 UTC, never on 25 Dec');

  const url = process.env.DATABASE_URL || '';
  if (!/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1):\d+\/\w*_test$/.test(url)) { console.log(`debrief: ${n} pure checks passed; part 2 skipped (no local _test database)`); return; }
  const pg = at('pg.js');
  await at('migrations.js').migrate();
  const bg = at('buildGate.js');
  const tools = Object.fromEntries(at('mcp/genieBuilderTools.js').GENIE_BUILDER_WRITE_TOOLS.map((t) => [t.name, (a) => t.handler(a, { access: 'write' })]));
  const clean = async () => {
    await pg.query(`DELETE FROM engine_build_gates WHERE gate_id LIKE 'BG-179999%'`);
    await pg.query(`DELETE FROM engine_loops WHERE natural_id = $1`, [LOOP]);
    await pg.query(`DELETE FROM engine_events WHERE event_type LIKE '%debrief%'`);
    await pg.query(`DELETE FROM engine_lane_backlog WHERE fields->>'origin' = 'debrief_scan'`);
  };
  await clean();
  await pg.query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', '{"What":"x","Status":"Open"}', 'engine', now(), now())`, [LOOP]);
  const stamp = String(Date.now()).slice(-7);
  const seed = async (tail, created, over = {}) => {
    const id = `BG-179999${stamp}-${tail}`;
    await pg.query(`INSERT INTO engine_build_gates (gate_id, surface, requester, text, in_scope, scope_why, reuse, matches, top_score, strong, status, north_star, debrief, created_at, chosen_at, choice, choice_by, proposal_ref)
      VALUES ($1,'claude_code',$2,'P1 Stage 1 work',true,'["P1: names Pilot 1 or Stage 1 work"]','{}','[]',0,false,'accepted','{"ran":true}','{"route":"dashboard","outside_sources":[]}',$3,$3,'new',$2,$4)`, [id, DESTINY, created, over.ref ?? null]);
    return id;
  };
  const id = await seed('AAAA', '2026-12-27T10:00:00Z');
  const args = { gate_id: id, requester_user_id: DESTINY, proposal_ref: `GENIE-DEBRIEF-001:${LOOP}` };

  let r = await tools.record_build_outcome({ gate_id: id, used: true, reason: 'used it as planned', usefulness_rating: 4, requester_user_id: DESTINY });
  assert.equal(r.reason, 'debrief_required');
  assert.match(r.message, /write_build_debrief/);
  assert.ok((await bg.productionBlockers({ build_ref: id })).join().includes('no stored debrief'));
  ok('a P1 gate cannot be answered or marked production without a debrief');

  const partial = good(); delete partial.build_platform_choice.alternates;
  r = await tools.write_build_debrief({ ...args, debrief: partial });
  assert.equal(r.reason, 'debrief_incomplete');
  assert.deepEqual(r.missing, ["build_platform_choice.alternates (a list)"]);
  assert.equal((await tools.write_build_debrief({ ...args, proposal_ref: undefined, debrief: good() })).reason, 'proposal_ref_required');
  assert.equal((await tools.write_build_debrief({ ...args, proposal_ref: 'GENIE-DEBRIEF-001:LOOP-1796999749131-ZZZZ', debrief: good() })).reason, 'loop_not_found');
  assert.equal((await tools.write_build_debrief({ ...args, dry_run: true, debrief: good() })).written, false);
  assert.equal((await bg.get(id)).debrief.structured, undefined);
  ok('an incomplete one, one with no proposal, an unknown loop and a dry run store nothing');

  r = await tools.write_build_debrief({ ...args, debrief: good() });
  assert.equal(r.ok, true, r.message);
  let row = await bg.get(id);
  assert.equal(row.proposal_ref, args.proposal_ref);
  assert.equal(row.debrief.route, 'dashboard');
  assert.equal(row.debrief.structured.evidence_id, r.evidence_id);
  const ev = await at('evidence.js').get(r.evidence_id);
  assert.equal(ev.gate, id);
  assert.equal(ev.loop_id, LOOP);
  assert.ok(ev.text.includes('dashboard_code') && ev.text.includes('not n8n'));
  ok('stored whole on the gate and as an evidence record on the same loop, beside what the gate already held');
  assert.equal((await tools.write_build_debrief({ ...args, debrief: good() })).written, false);
  const changed = good(); changed.recommendation.verdict = 'DEFER';
  const v2 = await tools.write_build_debrief({ ...args, debrief: changed });
  assert.equal(v2.written, true, v2.message);
  assert.equal((await at('evidence.js').get(v2.evidence_id)).supersedes, r.evidence_id);
  ok('the same debrief again writes nothing; a changed one is a new version');

  assert.equal((await tools.record_build_outcome({ gate_id: id, used: true, reason: 'used it as planned', requester_user_id: DESTINY })).reason, 'adoption_required');
  r = await tools.record_build_outcome({ gate_id: id, used: true, reason: 'used it as planned', usefulness_rating: 4, requester_user_id: DESTINY });
  assert.equal(r.ok, true, r.message);
  row = await bg.get(id);
  assert.equal(row.outcome, 'used');
  assert.deepEqual([row.debrief.structured.adoption.adopted, row.debrief.structured.adoption.rating], [true, 4]);
  assert.notEqual(row.debrief.structured.evidence_id, v2.evidence_id);
  assert.ok((await at('evidence.js').get(row.debrief.structured.evidence_id)).text.includes('Adopted, rated 4 of 5'));
  assert.equal((await tools.write_build_debrief({ ...args, debrief: good() })).reason, 'already_answered');
  ok("the builder's answer needs its reason and rating, lands on the gate and the evidence, and closes the debrief");

  for (const t of ['BBBB', 'CCCC', 'DDDD']) await seed(t, '2026-12-27T10:00:00Z');
  const open = at('mcp/genieBuilderTools.js').openImprovementTask;
  assert.equal((await d.scan({ open, now, dry_run: true })).opened[0].signature, 'no_debrief');
  let s = await d.scan({ open, now });
  assert.equal(s.ok, true, JSON.stringify(s.failed));
  const task = (await pg.query(`SELECT fields FROM engine_lane_backlog WHERE natural_id = $1`, [s.opened[0].task_id])).rows[0].fields;
  assert.equal(task.lane, 'SELF_IMPROVEMENT');
  assert.equal(task.gate_ids.length, 3);
  await pg.query(`UPDATE engine_events SET at = $1 WHERE event_type = 'debrief_improvement_opened'`, [new Date(now)]);
  s = await d.scan({ open, now: now + 3600_000 });
  assert.equal(s.opened.length, 0);
  assert.match(s.held[0].why, /30 days/);
  s = await d.scan({ open: async () => ({ ok: false, id: null, message: 'refused' }), now: now + 31 * 86400_000 });
  assert.equal(s.gates_read, 0);
  ok('three P1 builds with no debrief open one real backlog task, once');
  await clean();
  await pg.query('TRUNCATE engine_evidence').catch(() => undefined);
  console.log(`debrief: all ${n} checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
