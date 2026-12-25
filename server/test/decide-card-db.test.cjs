/**
 * decide_card (25 Dec 2026, Destiny, 3H8B): one card decided on Destiny's word in chat. Genie is stood in for here by a
 * local server that decides through genieApprovals.decide, as the real route does. Needs a local _test database.
 *
 * Run with:  npm run test:decide-card-db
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
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  let mode = 'live';
  const sent = [];
  let ga;
  const genie = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', async () => {
      const body = JSON.parse(b);
      sent.push({ url: req.url, key: req.headers['x-dashboard-key'], body });
      const answer = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (mode === 'old') return answer(404, { error: 'not found' });
      if (mode === 'lost_before') return req.socket.destroy();
      const r = await ga.decide(body);
      if (r.ok && r.decision === 'approved') await ga.finish({ id: body.id, ok: true, result: 'done' });
      if (mode === 'lost_after') return req.socket.destroy();
      return answer(200, r.ok ? { ok: true, decided: true, decision: r.decision } : { ok: false, decided: false, reason: r.reason, message: r.message });
    });
  });
  await new Promise((r) => genie.listen(0, '127.0.0.1', r));
  process.env.GENIE_URL = `http://127.0.0.1:${genie.address().port}`;
  process.env.DASHBOARD_INBOUND_KEY = 'test';

  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  ga = D('genieApprovals.js');
  const { decideCard, reasonOnRecord } = D('mcp/approvalTools.js');
  const { parseWhy } = D('buildGate.js');
  await query(`DELETE FROM engine_genie_approvals WHERE id LIKE 'GAP-10000000001%'`);
  await query(`DELETE FROM engine_events WHERE subject_id LIKE 'GAP-10000000001%' OR subject_id LIKE 'APR-10000000001%'`);
  await query(`DELETE FROM engine_approvals WHERE approval_id LIKE 'APR-10000000001%'`);
  const add = (id, over = {}) => query(
    `INSERT INTO engine_genie_approvals (id, server, tool, args, summary, channel_id, thread_ts, requester, digest, status, card_ts, plan, requires_why, expires_at)
     VALUES ($1, 'render', 'update_environment_variables', $2::jsonb, 'turn a switch off', 'C0TEST0001', '1.1', $3, $1, 'pending', '1.2', '{}'::jsonb, true, now() + ($4 || ' hours')::interval)`,
    [id, JSON.stringify({ serviceId: 'srv-x', envVars: [] }), DESTINY, String(over.hours ?? 5)],
  );
  const row = async (id) => (await query(`SELECT * FROM engine_genie_approvals WHERE id = $1`, [id])).rows[0];
  const events = async (id) => (await query(`SELECT * FROM engine_events WHERE subject_id = $1 AND event_type = 'card_decided_on_word' ORDER BY id`, [id])).rows;
  const call = (args, deps = { access: 'write' }) => decideCard.handler({ decision: 'approve', said: 'yes, turn it off', said_in: 'project thread, 25 Dec', why: 'The check it was for is finished.', ...args }, deps);

  const A = 'GAP-1000000000101-AAAA';
  await add(A);
  assert.equal((await call({ card_id: A }, { access: 'write', agent: 'bays' })).reason, 'agent_not_permitted');
  assert.equal((await call({ card_id: A }, { access: 'write', agent: 'genie' })).reason, 'agent_not_permitted');
  assert.equal((await call({ card_id: A, said: '' })).reason, 'word_required');
  assert.equal((await call({ card_id: A, said_in: '' })).reason, 'word_required');
  assert.equal((await call({ card_id: A, why: 'ok' })).reason, 'why_required');
  assert.equal((await call({ card_id: 'DW-1' })).reason, 'bad_id');
  assert.equal((await call({ card_id: A, choice: 'reuse' })).reason, 'bad_choice');
  assert.equal((await row(A)).status, 'pending');
  assert.equal(sent.length, 0);
  ok('an agent token, no word from Destiny, no place, no reason, a wrong id and a mismatched choice are refused; Genie is never asked');

  const dry = await call({ card_id: A, dry_run: true });
  assert.equal(dry.ok, true);
  assert.match(dry.reason_on_record, /^On Destiny's word in chat: "yes, turn it off" \(reason written by Claude\)\nThe check/);
  assert.equal((await row(A)).status, 'pending');
  assert.equal(sent.length, 0);
  assert.equal((await events(A)).length, 0);
  ok('a dry run runs every check and changes nothing');

  mode = 'old';
  const old = await call({ card_id: A });
  assert.deepEqual([old.ok, old.decided, old.reason], [false, false, 'genie_route_missing']);
  mode = 'lost_before';
  const lost = await call({ card_id: A });
  assert.deepEqual([lost.decided, lost.raise, lost.status], [null, true, 'pending']);
  assert.equal((await events(A)).length, 0);
  ok('a Genie without the route, or one not heard from, is never reported as decided');

  mode = 'live';
  const yes = await call({ card_id: A });
  assert.deepEqual([yes.ok, yes.decided, yes.status, yes.decided_by], [true, true, 'done', DESTINY]);
  const a = await row(A);
  assert.match(a.decision_why, /yes, turn it off/);
  assert.match(a.decision_why, /written by Claude/);
  const last = sent.at(-1);
  assert.deepEqual([last.url, last.key, last.body.decider, last.body.channel, last.body.card_ts, 'dry_run' in last.body], ['/api/genie/decide-approval', 'test', DESTINY, 'C0TEST0001', '1.2', false]);
  const ev = await events(A);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].detail.said, ev[0].detail.said_in, ev[0].detail.written_by, ev[0].detail.ran_ok], ['yes, turn it off', 'project thread, 25 Dec', 'claude', true]);
  ok("a yes approves the card as Destiny, runs it once and keeps Destiny's words and who wrote the reason");
  const asks = sent.length;
  assert.equal((await call({ card_id: A })).reason, 'already_decided');
  assert.equal(sent.length, asks);
  ok('the same card again is refused and Genie is not asked');

  const B = 'GAP-1000000000102-BBBB';
  await add(B);
  mode = 'lost_after';
  const after = await call({ card_id: B });
  assert.deepEqual([after.decided, after.status], [true, 'done']);
  assert.equal((await events(B)).length, 1);
  ok("when Genie's answer is lost after it decided, the row settles it");
  mode = 'live';

  const C = 'GAP-1000000000103-CCCC';
  await add(C);
  const no = await call({ card_id: C, decision: 'deny', said: 'no', why: 'Wrong card, it only posts a message.' });
  assert.deepEqual([no.decided, no.status], [true, 'denied']);
  const E = 'GAP-1000000000104-EEEE';
  await add(E, { hours: -1 });
  assert.equal((await call({ card_id: E })).reason, 'expired');
  ok('a no denies the card, and an expired card is refused');

  const why = 'North Star: engine leverage\nProblem: a switch is on\nAlternative rejected: leaving it on\nFull why: LOOP-1797623981983-3H8B';
  const p = parseWhy(reasonOnRecord(why, 'yes\nNorth Star: something else'));
  assert.deepEqual([p.missing, p.bad_ref, p.why.north_star, p.why.ref], [[], undefined, 'engine leverage', 'LOOP-1797623981983-3H8B']);
  ok("the build gate still reads the labelled lines, and Destiny's words are never read as one");

  const G = 'APR-1000000000101-GGGG';
  assert.equal((await call({ card_id: G })).reason, 'not_found');
  D('approvals.js').setApproverRule('decide_card_test_tool', async () => ['U0A9V97949F']);
  const cols = (await query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'engine_approvals' AND is_nullable = 'NO' AND column_default IS NULL`)).rows;
  const vals = { approval_id: G, tool: 'decide_card_test_tool', arguments: '{}', expires_at: new Date(Date.now() + 3600e3).toISOString() };
  for (const c of cols) if (!(c.column_name in vals)) vals[c.column_name] = /json/.test(c.data_type) ? '{}' : /timestamp/.test(c.data_type) ? new Date().toISOString() : c.data_type === 'boolean' ? false : 'x';
  const keys = Object.keys(vals);
  await query(`INSERT INTO engine_approvals (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, keys.map((k) => vals[k]));
  assert.equal((await call({ card_id: G })).reason, 'not_destinys');
  assert.equal((await query(`SELECT status FROM engine_approvals WHERE approval_id = $1`, [G])).rows[0].status, 'pending');
  ok('a card only Jason may decide is refused and left as it was');

  console.log(`\n${n} decide card checks passed`);
  genie.close();
  await getPool().end();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
