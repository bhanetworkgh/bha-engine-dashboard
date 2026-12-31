/* The past-due miss path (31 Dec 2026). Pure checks always; the database half runs only on a local _test database. */
const assert = require('node:assert/strict');
const path = require('node:path');
const D = (f) => require(path.join(__dirname, '../../server-dist/server/src', f));
let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const url = process.env.DATABASE_URL || '';
const WITH_DB = /@(localhost|127\.0\.0\.1)(:\d+)?\/\w*_test\b/.test(url);
if (!WITH_DB) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none_test';
const p = D('pastDueMiss.js');

assert.equal(p.failedReminder({ outcome: 'refused', detail: 'time_in_the_past', dry_run: false }), true);
assert.equal(p.failedReminder({ outcome: 'failed', detail: 'chat.scheduleMessage: not_in_channel', dry_run: false }), true);
assert.equal(p.failedReminder({ outcome: 'refused', detail: 'time_needs_a_zone', dry_run: false }), false);
assert.equal(p.failedReminder({ outcome: 'refused', detail: 'time_in_the_past', dry_run: true }), false);
ok('a passed time or a Slack refusal is a failed reminder; a typing error or a dry run is not');
const at = '2026-12-30T18:06:10Z';
assert.deepEqual(p.classify({ need_by: '2026-12-30T18:05:00Z', missed_at: at, later_reminder: false, proof: null }), { classification: 'true_miss', recommended: 'escalate' });
assert.equal(p.classify({ need_by: '2026-12-30T18:05:00Z', missed_at: at, later_reminder: false, proof: 'x' }).recommended, 'close_satisfied_late');
assert.equal(p.classify({ need_by: '2025-12-30T18:00:00Z', missed_at: at, later_reminder: false, proof: null }).classification, 'misdate');
assert.equal(p.classify({ need_by: null, missed_at: at, later_reminder: true, proof: null }).classification, 'superseded');
ok('true miss, misdate and superseded are told apart');
const link = 'https://x.slack.com/archives/C1/p1798696552753039?thread_ts=1.2';
assert.equal(p.proofOnLog([`2026-12-29 (Kavin): ${link}`], at, 'Kavin G N'), null);
assert.equal(p.proofOnLog([`2026-12-31 (Genie, per Jason): ${link}`], at, 'Kavin G N'), null);
assert.equal(p.proofOnLog([`2026-12-31 (Kavin G N): ${link};`], at, 'Kavin G N'), link);
assert.equal(p.proofOnLog([`2026-12-31 (Kavin G N): ${link}`], at, null), null);
assert.equal(p.proofOnLog([`2026-12-31 (Kavin): answer ${link}`, '2026-12-31 (engine): PAST-DUE MISS https://x.slack.com/archives/C1/p2'], at, 'Kavin G N'), link);
ok('the proposed proof is a Slack link from the owner\'s own line on or after the miss');

assert.equal(p.learnt('escalate', ['close_satisfied_late', 'close_satisfied_late']).recommended, 'escalate');
assert.equal(p.learnt('escalate', ['close_satisfied_late', 'close_satisfied_late', 're_date', 'close_satisfied_late']).recommended, 'close_satisfied_late');
assert.match(p.learnt('escalate', ['re_date', 're_date', 're_date']).basis, /3 of the last 3/);
assert.equal(p.learnt('re_date', ['re_date', 're_date', 're_date']).basis, null);
ok('a different action chosen often enough becomes the recommendation, with what it was learned from');

if (!WITH_DB) {
  console.log(`SKIPPED the database half: DATABASE_URL is not a local _test database. ${n} pure checks passed.`);
  process.exit(0);
}

(async () => {
  delete process.env.SLACK_NORTH_STAR_BOT_TOKEN;
  process.env.SLACK_BAYS_BOT_TOKEN = 'test';
  const posts = [];
  let refusePost = false;
  global.fetch = async (u, o) => {
    if (!String(u).includes('slack.com')) throw new Error('no network in this test: ' + u);
    const method = String(u).split('/').pop().split('?')[0];
    let body = {};
    try { body = JSON.parse(o.body); } catch { body = Object.fromEntries(new URLSearchParams(String(o.body))); }
    posts.push({ method, ...body });
    if (refusePost && method === 'chat.postMessage') return new Response(JSON.stringify({ ok: false, error: 'not_in_channel' }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, ts: '1799000000.000100', messages: [] }), { status: 200 });
  };
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const LOOP = 'LOOP-1797968491655-ZZ9S';
  const WATCH = 'DW-1798483724365-ZZX1';
  const THREAD = '1798478713.496729';
  await query(`DELETE FROM engine_past_due_cards`);
  await query(`DELETE FROM engine_past_due_misses`);
  await query(`DELETE FROM engine_mcp_writes WHERE tool = 'schedule_reminder'`);
  await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [LOOP]);
  await query(`DELETE FROM engine_decision_watches WHERE watch_id = $1`, [WATCH]);
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'past_due%'`);
  const engineWrite = D('engineWrite.js');
  const ctx = () => ({ endpoint: 'test', method: 'POST', key_label: 'test', t0: Date.now() });
  await engineWrite.postRecord('loops', { record_id: null, builder_id: 'destiny', fields: { loop_id: LOOP, What: 'fuses', Status: 'Open', lane_tag: 'VFARM_HARDWARE', 'Assignee Slack User ID': 'U0BNQGG020Y', violations: 'kept' } }, ctx());
  await query(
    `INSERT INTO engine_decision_watches (watch_id, decision, owner_user_id, owner_name, channel_id, thread_ts, thread_link, record_kind, record_id, status, created_by, history)
     VALUES ($1, 'Where was CAB-02', 'U0BNQGG020Y', 'Kavin', 'C0ASMPYQLG3', $2, 'https://x.slack.com/archives/C0ASMPYQLG3/p1798478713496729', 'loop', $3, 'watching', 'U0A9V97949F', '[]'::jsonb)`,
    [WATCH, THREAD, LOOP],
  );

  const { scheduleReminder } = D('mcp/reminderTools.js');
  const deps = { access: 'write', agent: 'bays' };
  const args = { channel_id: 'C0ASMPYQLG3', thread_ts: THREAD, text: 'Reminder for <@U0BNQGG020Y>: post your CAB-02 location on ZZ9S.', post_at: '2020-12-30T18:08:00Z', requester_user_id: 'U0A9V97949F' };
  const answer = await scheduleReminder.handler(args, deps);
  assert.equal(answer.reason, 'time_in_the_past');
  assert.match(answer.past_due_miss, /^MISS-\d+$/);
  let [m] = (await p.read()).misses;
  assert.equal(m.loop_id, LOOP);
  assert.equal(m.watch_id, WATCH);
  assert.equal(m.owner, 'U0BNQGG020Y');
  assert.equal(m.scope, 'VFARM_HARDWARE');
  assert.equal(m.status, 'open');
  assert.equal(m.card.card_ts, '1799000000.000100');
  const card = posts.find((x) => x.method === 'chat.postMessage');
  assert.equal(card.thread_ts, THREAD);
  assert.equal(card.blocks.filter((b) => b.type === 'actions').length, 3);
  const logOf = async () => (await query(`SELECT fields->'decision_log' AS l, fields->>'violations' AS v FROM engine_loops WHERE natural_id = $1`, [LOOP])).rows[0];
  assert.equal((await logOf()).l.filter((x) => /PAST-DUE MISS/.test(x)).length, 1);
  ok('a refused reminder logs the miss at once, writes the loop line and posts one card in the thread');

  const writeId = Number(m.source_write_id);
  const posted = () => posts.filter((x) => x.method === 'chat.postMessage').length;
  const before = posted();
  assert.equal((await p.fromWrite(writeId)).created, false);
  await p.sweep();
  assert.equal(posted(), before);
  assert.equal((await logOf()).l.length, 1);
  ok('logging it again adds no row, no line and no card');

  const id = m.card.proposal_id;
  assert.equal((await p.decide({ id, decision: 'close_satisfied_late', why: 'answered the next morning', user_id: 'U0BNQGG020Y' })).reason, 'not_permitted');
  assert.equal((await p.decide({ id, decision: 'close_satisfied_late', why: 'short', user_id: 'U0AEW3TBYH1' })).reason, 'why_required');
  assert.equal((await p.decide({ id, decision: 'close_satisfied_late', why: 'answered the next morning', user_id: 'U0AEW3TBYH1' })).reason, 'proof_required');
  assert.equal((await p.decide({ id, decision: 're_date', why: 'move it along a bit', user_id: 'U0AEW3TBYH1' })).reason, 'new_date_required');
  ok('only Destiny or Jason decide, with a why, a proof link for satisfied-late and a date for re-date');

  let d = await p.decide({ id, decision: 'escalate', why: 'no answer on record yet', user_id: 'U0AEW3TBYH1' });
  assert.equal(d.status, 'open');
  ok('escalate keeps the miss open and can still be decided later');

  d = await p.decide({ id, decision: 'close_satisfied_late', why: `answered late ${link}`, user_id: 'U0AEW3TBYH1', proof: link });
  assert.equal(d.status, 'resolved');
  assert.match(d.watch_result, /closed with the proof/);
  const w = (await query(`SELECT status FROM engine_decision_watches WHERE watch_id = $1`, [WATCH])).rows[0];
  assert.equal(w.status, 'answered');
  const after = await logOf();
  assert.equal(after.v, 'kept');
  assert.equal(after.l.filter((x) => /PAST-DUE MISS/.test(x)).length, 3);
  [m] = (await p.read({ status: 'resolved' })).misses;
  assert.equal(m.card.decided_by, 'U0AEW3TBYH1');
  assert.equal(m.card.proof_link, link);
  assert.equal((await p.decide({ id, decision: 'escalate', why: 'once more please', user_id: 'U0A9V97949F' })).reason, 'already_decided');
  ok('satisfied-late writes the proof on the loop, closes the watch, keeps the miss and the violations, and cannot be re-decided');

  refusePost = true;
  const second = await scheduleReminder.handler({ ...args, text: 'Second reminder on ZZ9S', thread_ts: '1798000000.000001' }, deps);
  const [m2] = (await p.read({ miss_id: second.past_due_miss })).misses;
  assert.equal(m2.card.card_ts, null);
  assert.equal(m2.card.card_error, 'not_in_channel');
  refusePost = false;
  p.RULE.since = '2020-01-01T00:00:00Z';
  await p.sweep();
  assert.equal((await p.read({ miss_id: second.past_due_miss })).misses[0].card.card_ts, '1799000000.000100');
  ok('a refused card is recorded and the sweep posts it');

  // Self-diagnosis: a failure nobody logged, and a miss left undecided.
  await query(`INSERT INTO engine_mcp_writes (tool, arguments, digest, outcome, detail, actor, access, dry_run, at) VALUES ('schedule_reminder', '{}'::jsonb, 'x', 'refused', 'time_in_the_past', 'test', 'write', false, now() - interval '1 hour')`);
  const later = new Date(Date.now() + 25 * 3_600_000);
  const kinds = (await p.diagnose(later)).map((f) => f.kind);
  assert.ok(kinds.includes('unlogged_miss'));
  assert.ok(kinds.includes('undecided_too_long'));
  const said = () => posts.filter((x) => /still needs a decision/.test(x.text ?? '')).length;
  await p.report(later);
  await p.report(later);
  assert.equal(said(), 1);
  assert.equal((await query(`SELECT count(*)::int AS n FROM engine_events WHERE event_type = 'past_due_path_fault' AND detail->>'kind' = 'undecided_too_long'`)).rows[0].n, 1);
  ok('the path finds its own misfires, raises each once and says a stale miss once in its thread');
  const got = await p.read();
  assert.ok(got.path_faults.length > 0);
  assert.equal(got.learning.decided, 1);
  ok('the read carries the faults and what the decisions say');

  console.log(`past-due-miss: all ${n} checks passed.`);
  await getPool().end();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
