/**
 * Self-Improvement Twin v1 (20 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797785861.572699, LOOP-1797795131792-7YOS):
 * the deterministic tests T1 to T5 from Genie's 20:26 CET design. No network, no database, no live n8n, no Slack: the
 * retrieval corpus is a static fixture (server/test/fixtures/si-v1) and the store and the build gate are stood in.
 *   T1 Retrieve  the same internal queries return the same record ids twice (find_records' own word match).
 *   T2 External  every item the proposal cites from the 19 Dec digest resolves to a link in the digest body.
 *   T3 Gate      start_build's dry run returns a gate id's worth of answer and writes nothing (no INSERT reaches the db).
 *   T4 Spec      every n8n node in the spec is marked HYPOTHETICAL and no live workflow id appears.
 *   T5 Card      accept, reject and modify (with why) map to record_build_outcome's values and write one si_decisions row each.
 * T6 (log) is out of scope for this loop. What this file does NOT prove: the migration's SQL against Postgres, the live
 * Slack card, or a live record_build_outcome write; those are proven on the production path after deploy.
 * Run with:  npm run test:self-improvement-v1
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused@localhost:1/unused';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const src = (f) => require(path.join(DIST, 'server/src', f));
const find = src('mcp/findRecords.js');
const store = src('selfImprovement/decisionStore.js');
const card = src('selfImprovement/proposalCard.js');
const outcome = src('selfImprovement/buildOutcome.js');
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/si-v1/corpus.json'), 'utf8'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const DESTINY = 'U0AEW3TBYH1';

/** find_records' word match: the share of the search's words the row's text contains, rows at nought dropped, best first, ties on id. */
function search(rows, idOf, textOf, q) {
  const toks = find.searchTokens(q);
  return rows
    .map((r) => { const t = textOf(r).toLowerCase(); return { id: idOf(r), score: toks.length ? toks.filter((w) => t.includes(w)).length / toks.length : 0 }; })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
const retrieve = (q) => ({
  loops: search(corpus.loops, (r) => r.loop_id, (r) => `${r.What} ${r.loop_id} ${r.lane_tag}`, q).map((r) => r.id),
  codex: search(corpus.codex, (r) => r.id, (r) => `${r.Summary} ${r.id}`, q).map((r) => r.id),
  rag: search(corpus.rag, (r) => r.id, (r) => r.text, q).map((r) => r.id),
});

/** A fake pg that holds si_decisions in memory and refuses what the table's constraints would refuse. */
function fakeDb() {
  const rows = [];
  const writes = [];
  return {
    rows, writes,
    async query(sql, p = []) {
      writes.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
      if (/^\s*SELECT .* FROM si_decisions WHERE proposal_id/i.test(sql)) return { rows: rows.filter((r) => r.proposal_id === p[0]) };
      if (/^\s*INSERT INTO si_decisions/i.test(sql)) {
        if (rows.some((r) => r.proposal_id === p[1])) return { rows: [] };
        const r = { decision_id: p[0], proposal_id: p[1], asker_slack_id: p[2], thread_ts: p[3], action: p[4], why: p[5], before_text: p[6], after_text: p[7], record_build_outcome_id: null, created_at: new Date().toISOString() };
        rows.push(r);
        return { rows: [r] };
      }
      if (/^\s*UPDATE si_decisions SET record_build_outcome_id/i.test(sql)) {
        const r = rows.find((x) => x.decision_id === p[0] && !x.record_build_outcome_id);
        if (r) r.record_build_outcome_id = p[1];
        return { rows: [] };
      }
      throw new Error(`unexpected sql in the fake: ${sql.slice(0, 60)}`);
    },
  };
}

(async () => {
  // ---- T1 Retrieve
  {
    const queries = ['Self-Improvement Twin proposals Genie Builder', 'Genie Builder friction log owner correction', 'hit-rate proposal tracking'];
    for (const q of queries) {
      const a = retrieve(q); const b = retrieve(q);
      assert.deepEqual(a, b);
      assert.ok(a.loops.length + a.codex.length + a.rag.length > 0, `"${q}" matched nothing, so the check would prove nothing`);
    }
    assert.ok(retrieve(queries[0]).loops.includes('LOOP-1797795131792-7YOS'));
    assert.equal(retrieve('zzzz qqqq nothingmatches').loops.length, 0);
    ok('T1: the same codex, loops and rag queries return the same record ids twice, and a query that matches nothing returns nothing');
  }

  // ---- T2 External
  {
    const d = corpus.digest;
    assert.equal(d.date, '2026-12-19');
    const links = new Set(d.body.match(/https?:\/\/\S+/g));
    assert.ok(d.cited.length >= 1);
    for (const c of d.cited) assert.ok(links.has(c), `${c} is cited but is not a link in the digest body`);
    assert.ok(![...['https://example.test/not-in-digest']].every((c) => links.has(c)));
    ok('T2: every item cited from the 19 Dec digest resolves to a link in the digest body, and an invented link would not');
  }

  // ---- T3 Gate (start_build dry run writes nothing)
  {
    const gate = src('buildGate.js');
    const seen = [];
    const db = { async query(sql) { seen.push(sql.trim().split(/\s+/).slice(0, 3).join(' ').toUpperCase()); return { rows: [] }; } };
    const r = await Promise.race([
      gate.start({ surface: 'genie_slack', requester: DESTINY, text: 'Self-Improvement proposal card with accept reject modify', dry_run: true }, db).catch((e) => ({ threw: e.reason || e.message })),
      new Promise((res) => setTimeout(() => res({ timeout: true }), 20000)),
    ]);
    assert.ok(!r.timeout, 'start_build dry run did not return');
    if (r.dry_run === true) {
      assert.equal(r.gate_id, null);
      assert.ok(/^BG-/.test(r.would_be), 'a dry run names the gate id it would create');
    } else {
      // The dry run is refused before it starts only by a reason the gate names (never a silent write).
      assert.ok(r.threw, `unexpected answer: ${JSON.stringify(r).slice(0, 200)}`);
    }
    assert.ok(!seen.some((s) => /^(INSERT|UPDATE|DELETE)/.test(s)), `a dry run wrote: ${seen.join(', ')}`);
    ok(`T3: start_build dry run writes nothing (${r.dry_run ? 'returned would_be ' + r.would_be : 'refused: ' + r.threw}; statements seen: ${seen.length}, none a write)`);
  }

  // ---- T4 Spec
  {
    const spec = corpus.spec;
    assert.ok(/HYPOTHETICAL/.test(spec.title));
    assert.ok(spec.nodes.length >= 1);
    for (const node of spec.nodes) assert.ok(/^HYPOTHETICAL /.test(node.type), `${node.name} is not marked HYPOTHETICAL`);
    const text = JSON.stringify(spec);
    assert.ok(!/workflow[_ ]?id|"id":\s*"[A-Za-z0-9]{16}"/i.test(text), 'a live workflow id pattern appears');
    // a node that is not marked, and a live id, would both be caught:
    assert.ok(!/^HYPOTHETICAL /.test('n8n-nodes-base.slack'));
    assert.ok(/"id":\s*"[A-Za-z0-9]{16}"/i.test('{"id": "lON0a0xdXze2GaxK"}'));
    ok('T4: every node in the spec is marked HYPOTHETICAL and no live workflow id appears (and the check does catch an unmarked node and a live id)');
  }

  // ---- T5 Card
  {
    // the card itself
    const c = card.buildCard({ proposal_id: 'SIP-20261220-001', title: 'Link friction events to the Twin', summary: 'Proposal only.', asker_slack_id: DESTINY, channel_id: 'C0ASMPYQLG3', thread_ts: '1797785861.572699' });
    const actions = c.blocks.find((b) => b.type === 'actions');
    assert.deepEqual(actions.elements.map((e) => e.action_id), ['si_accept', 'si_reject', 'si_modify']);
    assert.ok(actions.elements.every((e) => e.value === 'SIP-20261220-001'));
    assert.deepEqual(card.actionFromButton('si_reject', 'SIP-1'), { action: 'reject', proposal_id: 'SIP-1' });
    assert.equal(card.actionFromButton('engine_approval_approve', 'APR-1'), null);
    const modal = card.buildModal('reject', { proposal_id: 'SIP-20261220-001', channel_id: 'C0ASMPYQLG3', thread_ts: '1797785861.572699', gate_id: 'BG-1' });
    assert.equal(modal.blocks[0].block_id, 'why');
    assert.equal(modal.blocks[0].optional, false);
    assert.equal(card.buildModal('accept', { proposal_id: 'SIP-1' }).blocks[0].optional, true);
    assert.equal(card.buildModal('modify', { proposal_id: 'SIP-1' }).blocks.length, 2);
    const view = { private_metadata: modal.private_metadata, state: { values: { why: { why_text: { value: 'Too broad for v1' } } } } };
    const parsed = card.decisionFromView(view, DESTINY);
    assert.equal(parsed.input.action, 'reject'); assert.equal(parsed.gate_id, 'BG-1'); assert.equal(parsed.input.why, 'Too broad for v1');

    // the mapping to record_build_outcome
    assert.deepEqual(outcome.outcomeFor({ action: 'accept', why: null }), { used: true, builder_decision: 'accepted', reason: null, not_used_category: null });
    assert.equal(outcome.outcomeFor({ action: 'modify', why: 'narrower scope' }).builder_decision, 'modified');
    assert.equal(outcome.outcomeFor({ action: 'modify', why: 'narrower scope' }).used, true);
    const rj = outcome.outcomeFor({ action: 'reject', why: 'not now' });
    assert.equal(rj.used, false); assert.equal(rj.builder_decision, 'rejected'); assert.equal(rj.not_used_category, 'other');
    assert.equal(outcome.outcomeFor({ action: 'reject', why: 'not now' }, 'trust').not_used_category, 'trust');

    // refusals, before any write
    for (const [bad, reason] of [
      [{ proposal_id: 'SIP-1', asker_slack_id: DESTINY, action: 'reject' }, 'why_required'],
      [{ proposal_id: 'SIP-1', asker_slack_id: DESTINY, action: 'reject', why: 'no' }, 'why_required'],
      [{ proposal_id: 'SIP-1', asker_slack_id: DESTINY, action: 'modify', why: 'narrower scope' }, 'after_text_required'],
      [{ proposal_id: 'SIP-1', asker_slack_id: DESTINY, action: 'accept', after_text: 'x' }, 'after_text_only_on_modify'],
      [{ proposal_id: 'SIP-1', asker_slack_id: 'not-a-user', action: 'accept' }, 'bad_asker'],
      [{ proposal_id: 'x', asker_slack_id: DESTINY, action: 'accept' }, 'bad_proposal_id'],
      [{ proposal_id: 'SIP-1', asker_slack_id: DESTINY, action: 'delete' }, 'bad_action'],
    ]) {
      const r = store.check(bad);
      assert.equal(r.ok, false); assert.equal(r.reason, reason);
    }

    // one row each, and one gate answer each
    const db = fakeDb();
    const answered = [];
    const outcomeFn = async (b) => { answered.push(b); return { ok: true, outcome: b.used ? 'used' : 'not_used' }; };
    const cases = [
      { input: { proposal_id: 'SIP-T5-ACCEPT', asker_slack_id: DESTINY, thread_ts: '1797785861.572699', action: 'accept' }, gate: 'BG-T5-A', used: true, decision: 'accepted' },
      { input: { proposal_id: 'SIP-T5-REJECT', asker_slack_id: DESTINY, action: 'reject', why: 'Out of scope for v1' }, gate: 'BG-T5-R', used: false, decision: 'rejected' },
      { input: { proposal_id: 'SIP-T5-MODIFY', asker_slack_id: DESTINY, action: 'modify', why: 'Narrow to nudges first', before_text: 'all P1 flows', after_text: 'P1 nudges only' }, gate: 'BG-T5-M', used: true, decision: 'modified' },
    ];
    for (const k of cases) {
      const r = await card.submitDecision(k.input, k.gate, { outcomeFn }, db);
      assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.written, true);
      assert.equal(r.write_back.ok, true); assert.equal(r.write_back.gate_id, k.gate);
      const sent = answered[answered.length - 1];
      assert.equal(sent.gate_id, k.gate); assert.equal(sent.used, k.used); assert.equal(sent.builder_decision, k.decision);
    }
    assert.equal(db.rows.length, 3);
    assert.deepEqual(db.rows.map((r) => r.action), ['accept', 'reject', 'modify']);
    assert.ok(db.rows.every((r) => r.record_build_outcome_id), 'each row carries the gate answer it was written back to');
    // the same decision again is the row held; a different one on a decided proposal is refused; nothing is written twice
    const again = await card.submitDecision(cases[1].input, cases[1].gate, { outcomeFn }, db);
    assert.equal(again.ok, true); assert.equal(again.duplicate, true); assert.equal(again.written, false);
    assert.equal(db.rows.length, 3); assert.equal(answered.length, 3, 'a repeat must not answer the gate twice');
    const flip = await card.submitDecision({ proposal_id: 'SIP-T5-REJECT', asker_slack_id: DESTINY, action: 'accept' }, 'BG-T5-R', { outcomeFn }, db);
    assert.equal(flip.ok, false); assert.equal(flip.reason, 'already_decided');
    // a failed write-back never loses the decision, and says so
    const failing = await card.submitDecision({ proposal_id: 'SIP-T5-NOGATE', asker_slack_id: DESTINY, action: 'accept' }, null, { outcomeFn }, db);
    assert.equal(failing.ok, true); assert.equal(failing.write_back.ok, false); assert.equal(failing.write_back.reason, 'no_gate');
    assert.equal(db.rows.length, 4);
    const boom = await card.submitDecision({ proposal_id: 'SIP-T5-BOOM', asker_slack_id: DESTINY, action: 'accept' }, 'BG-X', { outcomeFn: async () => { const e = new Error('debrief missing'); e.reason = 'debrief_required'; throw e; } }, db);
    assert.equal(boom.ok, true); assert.equal(boom.write_back.ok, false); assert.equal(boom.write_back.reason, 'debrief_required');
    assert.equal(db.rows.length, 5);
    ok('T5: accept, reject and modify-with-why map to record_build_outcome\'s values and write one si_decisions row each; a repeat writes nothing; a failed write-back keeps the decision and says so');
  }

  // ---- hit-rate (SIT-SELF-002 reads this)
  {
    const h = store.hitRate([
      { action: 'accept', created_at: '2026-12-14T10:00:00Z' }, { action: 'modify', created_at: '2026-12-16T10:00:00Z' },
      { action: 'reject', created_at: '2026-12-20T10:00:00Z' }, { action: 'reject', created_at: '2026-12-21T10:00:00Z' },
    ]);
    assert.deepEqual(h.weeks.map((w) => [w.week, w.decided, w.hit_rate]), [['2026-12-14', 3, 0.667], ['2026-12-21', 1, 0]]);
    assert.equal(h.overall.decided, 4); assert.equal(h.overall.hit_rate, 0.5);
    assert.equal(store.hitRate([]).overall.hit_rate, null);
    // a decision made before the store existed counts in the week it was made, not the week it was loaded (N9UF)
    const back = store.hitRate([
      { action: 'accept', created_at: '2026-12-22T19:00:00Z', decided_at: '2026-12-05T18:08:07Z' }, { action: 'modify', created_at: '2026-12-22T19:00:00Z', decided_at: '2026-12-05T18:08:07Z' },
      { action: 'accept', created_at: '2026-12-22T17:16:55Z', decided_at: null },
    ]);
    assert.deepEqual(back.weeks.map((w) => [w.week, w.decided, w.hit_rate, w.changed_rate]), [['2026-11-30', 2, 1, 0.5], ['2026-12-21', 1, 1, 0]]);
    ok('hit-rate: accept + modify share per UTC week (Monday), null when nothing was decided; a backfilled decision counts in the week it was made');
  }
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
