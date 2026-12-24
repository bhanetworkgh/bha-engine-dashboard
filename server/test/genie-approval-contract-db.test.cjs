/**
 * The approval contract on a Genie request (22 Dec 2026, Jason in C0ASMPYQLG3 1797907688.206299, GAP-1797795420388-JSRN):
 * a lasting approval_status, decided_by, one approval_decided event tied to the request id, the watch's rationale on the
 * request, and a request that ran can be reopened and approved again through the live card. Needs a local _test database.
 *
 * Run with:  npm run test:genie-approval-contract-db
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
if (!/^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url)) {
  console.log('SKIPPED: DATABASE_URL is not a local _test database.');
  process.exit(process.env.CI ? 1 : 0);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  // Genie's repost route, answered here: no request in this test leaves the machine.
  let cardOk = true;
  const cards = [];
  const genie = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      cards.push(JSON.parse(b));
      res.writeHead(cardOk ? 200 : 502, { 'content-type': 'application/json' });
      res.end(JSON.stringify(cardOk ? { ok: true, ts: '1797900000.000100', old_rewritten: true } : { ok: false, error: 'channel_not_found' }));
    });
  });
  await new Promise((r) => genie.listen(0, '127.0.0.1', r));
  process.env.GENIE_URL = `http://127.0.0.1:${genie.address().port}`;
  process.env.DASHBOARD_INBOUND_KEY = 'test';

  const { query, getPool } = D('pg.js');
  const { migrate } = D('migrations.js');
  await migrate();
  const ga = D('genieApprovals.js');
  const { readRecordHistory } = D('mcp/trueHomeTools.js');
  const { reopenGenieApproval } = D('mcp/approvalTools.js');
  const W = 'DW-1000000000001-TEST';
  const RATIONALE = 'North Star dimension: engine leverage.\nProblem: improvements depend on manual review.';
  await query(`DELETE FROM engine_genie_approvals WHERE id LIKE 'GAP-1000000000%' OR thread_ts = '1.9'`);
  await query(`DELETE FROM engine_events WHERE subject_id LIKE 'GAP-1000000000%'`);
  await query(`DELETE FROM engine_decision_watches WHERE watch_id = $1`, [W]);
  await query(`INSERT INTO engine_decision_watches (watch_id, decision, owner_user_id, channel_id, thread_ts, created_by, ns_refs) VALUES ($1, 'a test decision', $2, 'C0TEST0001', '1.1', $2, $3)`, [W, DESTINY, RATIONALE]);
  const add = (id, over = {}) => query(
    `INSERT INTO engine_genie_approvals (id, server, tool, args, summary, channel_id, thread_ts, requester, digest, status, card_ts, plan)
     VALUES ($1, 'dashboard', $2, $3::jsonb, 's', 'C0TEST0001', '1.1', $4, $1, $5, '1.2', '{}'::jsonb)`,
    [id, over.tool || 'update_decision_watch', JSON.stringify({ watch_id: W, next_step: 'x', replace: true, requester_user_id: JASON }), JASON, over.status || 'pending'],
  );
  const row = async (id) => (await query(`SELECT * FROM engine_genie_approvals WHERE id = $1`, [id])).rows[0];
  const events = async (id) => (await query(`SELECT * FROM engine_events WHERE subject_id = $1 AND event_type = 'approval_decided' ORDER BY id`, [id])).rows;

  const A = 'GAP-1000000000001-AAAA';
  await add(A);
  assert.equal((await ga.decide({ id: A, decider: DESTINY, decision: 'approve' })).ok, true);
  await ga.finish({ id: A, ok: true, result: 'done' });
  let a = await row(A);
  assert.deepEqual([a.status, a.approval_status, a.decided_by], ['done', 'approved', DESTINY]);
  ok('approval_status stays approved, with decided_by, after the call has run');
  let ev = await events(A);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].actor, ev[0].detail.approval_status, ev[0].detail.reapplied], [DESTINY, 'approved', false]);
  ok('one approval_decided event carries the request id');

  const B = 'GAP-1000000000002-BBBB';
  await add(B);
  await ga.decide({ id: B, decider: JASON, decision: 'deny' });
  assert.equal((await row(B)).approval_status, 'denied');
  assert.equal((await events(B))[0].detail.approval_status, 'denied');
  ok('a denial is held and recorded the same way');

  assert.equal((await ga.reopen({ id: A, requester: 'U0OTHER0001', reason: 'a long enough reason' })).reason, 'not_permitted');
  assert.equal((await ga.reopen({ id: A, requester: DESTINY, reason: 'short' })).reason, 'reason_required');
  assert.equal((await ga.reopen({ id: B, requester: DESTINY, reason: 'a long enough reason' })).reason, 'not_done');
  const C = 'GAP-1000000000003-CCCC';
  await add(C, { tool: 'update_record', status: 'done' });
  assert.equal((await ga.reopen({ id: C, requester: DESTINY, reason: 'a long enough reason' })).reason, 'not_reopenable');
  assert.equal((await ga.reopen({ id: A, requester: DESTINY, reason: 'a long enough reason', rationale_from: 'DW-0-NONE' })).reason, 'rationale_not_found');
  const dry = await reopenGenieApproval.handler({ approval_id: A, requester_user_id: DESTINY, reason: 'a long enough reason', rationale_from: W, dry_run: true }, { access: 'write' });
  assert.equal(dry.ok, true);
  assert.equal(dry.rationale, RATIONALE);
  assert.equal(cards.length, 0);
  assert.equal((await row(A)).status, 'done');
  ok('reopen is refused for anyone else, without a reason, on a denied request and on any other tool; a dry run changes nothing');

  const before = await row(A);
  cardOk = false;
  assert.equal((await ga.reopen({ id: A, requester: DESTINY, reason: 'a long enough reason', rationale_from: W })).reason, 'card_not_posted');
  assert.deepEqual(await row(A), before);
  ok('a card that cannot be posted puts the whole row back as it was');

  cardOk = true;
  const re = await reopenGenieApproval.handler({ approval_id: A, requester_user_id: DESTINY, reason: 'Jason asked for it to be reapplied', rationale_from: W }, { access: 'write' });
  assert.equal(re.ok, true);
  a = await row(A);
  assert.deepEqual([a.status, a.approval_status, a.decided_by, a.requires_why, a.rationale, a.rationale_source, a.card_ts], ['pending', null, null, true, RATIONALE, W, '1797900000.000100']);
  assert.equal(a.decisions.length, 1);
  assert.equal(a.decisions[0].decided_by, DESTINY);
  assert.equal(cards.at(-1).old_ts, '1.2');
  ok('reopen keeps the first decision, copies the rationale word for word and posts a fresh card');

  assert.equal((await ga.decide({ id: A, decider: DESTINY, decision: 'approve' })).reason, 'why_required');
  assert.equal((await row(A)).status, 'pending');
  ok('approving it again without a reason is refused and leaves it pending');
  assert.equal((await ga.decide({ id: A, decider: DESTINY, decision: 'approve', why: 'Reapplied through the live form' })).ok, true);
  const fin = await ga.finish({ id: A, ok: true, result: 'already holds exactly this' });
  const kept = (await query(`SELECT detail FROM engine_events WHERE event_type = 'approval_why_recorded' AND subject_id = $1`, [A])).rows;
  assert.equal(kept.length, 1);
  assert.equal(kept[0].detail.why, 'Reapplied through the live form');
  assert.deepEqual(fin.why_filed_on, []);
  ok('a request approved with a why keeps it as its own event once the call has run');
  const h = await readRecordHistory.handler({ kind: 'genie_approvals', natural_id: A }, { access: 'write' });
  ev = await events(A);
  assert.equal(ev.length, 2);
  assert.equal(ev[1].detail.reapplied, true);
  assert.deepEqual([h.status, h.approval_status, h.decided_by, h.rationale, h.rationale_source, h.approval_decided_event.id, h.earlier_decisions.length], ['done', 'approved', DESTINY, RATIONALE, W, Number(ev[1].id), 1]);
  ok('the read-back shows approval_status, decided_by, the event id, the rationale and the earlier decision');

  // Jason, 24 Dec 2026 (C0AD3PM603T 1798075914.384179): GAP-1798074876254-5OH2's own call, through the real request route.
  const L = 'LOOP-1000000000001-QZ94';
  await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [L]);
  await query(`INSERT INTO engine_loops (natural_id, builder_id, source, fields, first_seen_at, updated_at) VALUES ($1, 'destiny', 'engine', $2::jsonb, now(), now())`, [L, JSON.stringify({ loop_id: L, What: 'STOP and START replies', Status: 'In Progress' })]);
  const env = await ga.request({ server: 'render', tool: 'update_environment_variables', args: { deploy: true, envVars: [{ key: 'CST_SMS_KEYWORD_REPLIES', value: 'service' }], serviceId: 'srv-db8hepqvcj2c73adpus0' }, summary: 'render: update_environment_variables', goal: 'Both QZ94 dates stand, turn it on', channel_id: 'C0TEST0001', thread_ts: '1.9', requester: JASON });
  assert.equal(env.ok, true, JSON.stringify(env));
  assert.equal(env.requires_why, true);
  assert.match(env.held_because, /live setting on bha-cst/);
  assert.equal((await ga.decide({ id: env.id, decider: JASON, decision: 'approve' })).reason, 'why_required');
  assert.equal((await row(env.id)).status, 'pending');
  const yes = await ga.decide({ id: env.id, decider: JASON, decision: 'approve', why: 'North Star: customer safety\nProblem: Our side owns the replies while Twilio is off\nAlternative rejected: waiting leaves STOP unanswered for Pilot 1\nPieces: 1\nLanes: CST\nUsed in: every text line we run' });
  assert.equal(yes.ok, true, JSON.stringify(yes));
  const filed = await ga.finish({ id: env.id, ok: true, result: 'Environment variables updated' });
  assert.deepEqual(filed.why_filed_on, [L]);
  const logLine = (await query(`SELECT fields->'decision_log' AS l FROM engine_loops WHERE natural_id = $1`, [L])).rows[0].l;
  assert.match(JSON.stringify(logLine), /Our side owns the replies while Twilio is off/);
  ok('a Render setting change on bha-cst refuses a bare Approve, and its why lands on the loop the ask names by its short code');
  await query(`DELETE FROM engine_genie_approvals WHERE id = $1`, [env.id]);
  await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [L]);

  // 3H8B, the multi-field North Star card (Jason, C0ASMPYQLG3 1797703057.243389: "fields wiped on submit, no approval recorded").
  const many = await ga.request({ server: 'github', tool: 'create_issue', args: { owner: 'bhanetworkgh', repo: 'scratch', title: 'zqx tidy' }, summary: 'github: create_issue', goal: 'zqx tidy the scratch repo', channel_id: 'C0TEST0001', thread_ts: '1.9', requester: JASON });
  assert.equal(many.ok, true, JSON.stringify(many));
  const press = (why) => ga.decide({ id: many.id, decider: JASON, decision: 'approve', choice: 'go_ahead', ...(why ? { why } : {}) });
  const untouched = async () => { const r = await row(many.id); assert.deepEqual([r.status, r.decided_by, r.decision_why], ['pending', null, null]); assert.equal((await events(many.id)).length, 0); };
  for (const why of [null, 'Yes, go ahead with it', 'North Star: P1 income\nProblem: the scratch repo has no owner']) {
    const no = await press(why);
    assert.deepEqual([no.ok, no.reason, no.structured_why], [false, 'why_required', true], JSON.stringify(no));
    await untouched();
  }
  ok('the multi-field card refuses a bare Approve, a one-line yes and a why with a part missing, and records no decision');
  const typed = 'North Star: P1 income\nProblem: the scratch repo has no owner\nAlternative rejected: leaving it, which hides the named pilot work\nPieces: 1\nLanes: GENIE\nUsed in: the build gate';
  const through = await press(typed);
  assert.equal(through.ok, true, JSON.stringify(through));
  const held = await row(many.id);
  assert.deepEqual([held.status, held.decided_by, held.decision_why], ['approved', JASON, typed]);
  assert.equal((await events(many.id)).length, 1);
  ok('the same card with every part filled in is recorded once, with every field exactly as typed');
  await query(`DELETE FROM engine_genie_approvals WHERE id = $1`, [many.id]);

  // 3H8B: approving by typed message, record only. It is checked, kept and answered, and it never decides a request.
  const ty = D('typedApproval.js');
  const T = 'GAP-1000000000009-TYPE';
  const FULL = `APPROVE ${T}\n*North Star:* P1 income\n• Problem: the card's box failed\nAlternative rejected: waiting for the card\nFull why: the reason belongs on the record\nand this line is part of it`;
  const p = ty.parse(`<@U0GENIE> ${FULL}`);
  assert.deepEqual([p.decision, p.id, p.north_star, p.problem, p.alternative_rejected, p.full_why, p.missing], ['approve', T, 'P1 income', "the card's box failed", 'waiting for the card', 'the reason belongs on the record\nand this line is part of it', []]);
  assert.deepEqual(ty.parse(`Approve ${T}`).missing, ['North Star', 'Problem', 'Alternative rejected', 'Full why']);
  assert.deepEqual(ty.parse(FULL.replace(/Problem:.*\n/, '\n')).missing, ['Problem']);
  assert.equal(ty.parse(`I would not approve ${T} yet`), null);
  assert.equal(ty.parse('approve: go ahead'), null);
  ok('a typed approval is read by its labels; a message that only mentions a request is not one');
  await query(`DELETE FROM engine_events WHERE subject_id = $1`, [T]);
  await add(T);
  await query(`UPDATE engine_genie_approvals SET channel_id = 'C0TESTTYPE', thread_ts = '1797900000.000001', card_ts = '1797900000.000002', requires_why = true WHERE id = $1`, [T]);
  const whole = await row(T);
  let msgs = [];
  const said = [];
  const deps = { read: async (c) => ({ ok: true, messages: c === 'C0TESTTYPE' ? msgs : [] }), post: async (c, th, text) => { said.push([c, th, text]); return { ok: true }; } };
  const typed1 = async () => (await query(`SELECT event_type, actor, detail FROM engine_events WHERE subject_id = $1 AND event_type LIKE 'typed_approval%' ORDER BY id`, [T])).rows;
  const say = (ts, user, text, over = {}) => ({ ts: `1797900001.00000${ts}`, user, text, ...over });
  msgs = [say(1, 'U0AF011R821', FULL), say(2, JASON, `APPROVE ${T}`), say(3, JASON, FULL, { bot_id: 'B1' }), say(4, JASON, FULL.replace(/Full why:[\s\S]*/, ''))];
  assert.deepEqual(await ty.sweep(deps), { recorded: 0, refused: 3, unread: 0 });
  assert.deepEqual((await typed1()).map((e) => [e.event_type, e.detail.reason]), [['typed_approval_refused', 'not_permitted'], ['typed_approval_refused', 'fields_missing'], ['typed_approval_refused', 'fields_missing']]);
  assert.match(said[1][2], /needs North Star, Problem, Alternative rejected, Full why/);
  assert.match(said[2][2], /needs Full why/);
  assert.deepEqual(await row(T), whole);
  ok('a typed approval from anyone else, with no reason, or with one field missing is refused, answered and changes nothing');
  msgs.push(say(5, JASON, FULL), say(6, DESTINY, `DENY ${T}`));
  assert.deepEqual(await ty.sweep(deps), { recorded: 1, refused: 1, unread: 0 });
  const kept2 = (await typed1()).slice(-2);
  assert.deepEqual([kept2[0].event_type, kept2[0].actor, kept2[0].detail.applied, kept2[0].detail.north_star], ['typed_approval_recorded', JASON, false, 'P1 income']);
  assert.equal(kept2[1].detail.reason, 'already_typed');
  assert.match(said.at(-2)[2], /nothing has run and the request is still waiting/);
  assert.deepEqual(await row(T), whole);
  assert.equal((await events(T)).length, 0);
  assert.deepEqual(await ty.sweep(deps), { recorded: 0, refused: 0, unread: 0 });
  assert.equal(said.length, 5);
  ok('a full one is recorded once and the first stands, but the request is untouched: only the card decides');
  assert.equal(ty.judge(p, JASON, { ...whole, status: 'done' }, { inThread: true, earlier: null }).reason, 'already_decided');
  assert.equal(ty.judge(p, JASON, { ...whole, expires_at: new Date(0) }, { inThread: true, earlier: null }).reason, 'expired');
  assert.equal(ty.judge(p, JASON, whole, { inThread: false, earlier: null }).reason, 'wrong_thread');
  assert.equal(ty.judge(p, JASON, null, { inThread: false, earlier: null }).reason, 'not_found');
  assert.equal((await ty.sweep({ ...deps, read: async () => ({ ok: false, error: 'down' }) })).unread >= 1, true);
  assert.ok(D('engineEvents.js').externalRefusal('typed_approval_recorded'));
  ok('a decided, expired, unknown or misplaced request is refused by name, an unread thread is counted, and no outside post can fake one');
  await query(`DELETE FROM engine_genie_approvals WHERE id = $1`, [T]);
  await query(`DELETE FROM engine_events WHERE subject_id = $1`, [T]);

  // The migration's own backfill, on rows as they stood before it.
  await query(`UPDATE engine_genie_approvals SET approval_status = NULL WHERE id = ANY($1)`, [[A, B, C]]);
  await query(`DELETE FROM schema_migrations WHERE id = 254`);
  assert.deepEqual((await migrate()).applied, [254]);
  assert.deepEqual([(await row(A)).approval_status, (await row(B)).approval_status, (await row(C)).approval_status], ['approved', 'denied', null]);
  ok('the backfill marks only requests a person decided');

  await query(`DELETE FROM engine_genie_approvals WHERE id LIKE 'GAP-1000000000%'`);
  await query(`DELETE FROM engine_decision_watches WHERE watch_id = $1`, [W]);
  genie.close();
  await getPool().end();
  console.log(`\n${n} genie approval contract checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
