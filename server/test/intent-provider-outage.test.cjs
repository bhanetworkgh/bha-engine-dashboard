/*
 * SH-1 (27 Dec 2026, LOOP-1798309080887-OQEJ; the unchecked writes IC-1798138062879-674A and IC-1798164490247-0276):
 * with both intent-check models forced to fail, the write is not made and is held; the replay runs the check again;
 * a refusal is never held; INTENT_OUTAGE_PASS=1 puts the old pass-through back. Both models, BHARAG and Slack are
 * stood in on localhost. Proof type: test_forced. The database half needs a local _test database.
 * Run with:  npm run test:intent-provider-outage
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
delete process.env.INTENT_OUTAGE_PASS;
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
let c = 0;
const ok = (s) => { c += 1; console.log('  ok  ' + s); };

let model = 'down'; // 'down' | 'match' | 'mismatch'
const bharagCalls = [];
let incidents = 0;
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    const body = raw.startsWith('{') ? JSON.parse(raw) : {};
    if (req.url.startsWith('/anthropic')) return model === 'down' ? send(400, { error: { message: 'Your credit balance is too low' } }) : send(200, { content: [{ type: 'text', text: JSON.stringify({ match: model === 'match', reason: 'stand-in', asked: 'x' }) }] });
    if (req.url.startsWith('/openrouter')) return send(402, { error: { message: 'This request would exceed your available credits' } });
    if (req.url.startsWith('/bharag')) {
      bharagCalls.push({ url: req.url, body });
      if (req.method === 'POST' && req.url === '/bharag/incidents') { incidents += 1; return send(200, { id: `INC-BAYS.AGENT-9${String(incidents).padStart(2, '0')}` }); }
      return send(200, { ok: true });
    }
    return send(200, { ok: true, ts: '1.1', channel: 'C0TEST' });
  });
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: 'a', OPENROUTER_API_KEY: 'o', ANTHROPIC_API_URL: `${base}/anthropic`, OPENROUTER_API_URL: `${base}/openrouter`,
    BHARAG_API_URL: `${base}/bharag`, BHARAG_BAYS_INCIDENTS: 'k', SLACK_API_URL: `${base}/slack`, SLACK_BAYS_BOT_TOKEN: 'xoxb-test', QUOTA_ALERT_CHANNEL: 'C0TEST',
  });
  const wr = D('writeReplay.js');
  assert.equal(wr.passThrough({}), false); assert.equal(wr.passThrough({ INTENT_OUTAGE_PASS: '0' }), false); assert.equal(wr.passThrough({ INTENT_OUTAGE_PASS: '1' }), true);
  ok('a write is held unless the rollback switch is explicitly on');
  assert.equal(wr.digestOf('bays', 't', { a: 1, b: { c: 2, d: 3 }, ask: { text: 'x' } }), wr.digestOf('bays', 't', { b: { d: 3, c: 2 }, a: 1 }));
  ok('the same call is one call, whatever its key order or ask');
  assert.deepEqual(wr.pinAsk({ ask: { channel_id: 'C1', message_ts: 'latest' } }, 'slack:C1:1798000000.000100').ask, { channel_id: 'C1', message_ts: '1798000000.000100' });
  ok('the replay is judged against the message first read, not a newer one');
  assert.deepEqual(wr.targetsAtRisk('update_record', { natural_id: 'LOOP-1', append: { decision_log: 'x' } }), []);
  assert.deepEqual(wr.targetsAtRisk('update_record', { natural_id: 'LOOP-1', fields: { What: 'x' } }), ['LOOP-1']);
  assert.deepEqual(wr.targetsAtRisk('archive_record', { natural_id: 'LOOP-1' }), ['LOOP-1']);
  ok('only a write that replaces or closes can be overtaken; an append cannot');

  if (!hasDb) { console.log(`intent-provider-outage: ${c} checks passed; database half skipped`); server.close(); process.exit(0); }

  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const ic = D('intentCheck.js');
  const { realReplayer } = D('mcp/writeReplayRunner.js');
  for (const t of ['engine_write_retries', 'engine_intent_checks']) await query(`DELETE FROM ${t}`);
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'intent%'`);
  await query(`DELETE FROM engine_record_history`);
  await query(`DELETE FROM engine_loops`);
  const DESTINY = 'U0AEW3TBYH1';
  const loop = async (suffix) => {
    const id = `LOOP-1798000000000-${suffix}`;
    await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', $2, 'engine', $3, $3)`,
      [id, JSON.stringify({ loop_id: id, What: `Outage test ${suffix}`, Status: 'Open', lane_tag: 'BAYS', 'Assignee Slack User ID': DESTINY }), new Date().toISOString()]);
    return id;
  };
  const fieldsOf = async (id) => (await query('SELECT fields FROM engine_loops WHERE natural_id = $1', [id])).rows[0].fields;
  const call = (id, note) => ({ kind: 'loops', natural_id: id, fields: { 'Progress Note': note }, requester_user_id: DESTINY, ask: { text: `add the progress note "${note}" to ${id}` } });
  const held = async (rid) => (await query('SELECT * FROM engine_write_retries WHERE retry_id = $1', [rid])).rows[0];
  const later = (min) => new Date(Date.now() + min * 60_000);
  const sweep = (min) => wr.sweep(realReplayer(), later(min));

  // 1. both models down: not written, held, incident, never 'passed'
  const a = await loop('AAAA');
  model = 'down';
  const g1 = await ic.gate('bays', 'update_record', call(a, 'one'));
  assert.equal(g1.refusal.reason, 'intent_check_unavailable'); assert.equal(g1.refusal.written, false); assert.match(g1.refusal.held_as, /^WR-/);
  assert.equal((await fieldsOf(a))['Progress Note'], undefined);
  const r1 = await held(g1.refusal.held_as);
  assert.equal(r1.status, 'queued'); assert.equal(r1.incident_id, 'INC-BAYS.AGENT-901');
  const inc = bharagCalls.find((x) => x.url === '/bharag/incidents').body;
  assert.match(inc.summary, /SH-1/); assert.match(inc.payload.error_message, /IC-1798138062879-674A, IC-1798164490247-0276/);
  const rows = (await query('SELECT verdict, reason FROM engine_intent_checks')).rows;
  assert.equal(rows.length, 1); assert.equal(rows[0].verdict, 'unchecked'); assert.match(rows[0].reason, /^not written: /);
  ok('with both models failing the write is refused, held and raised as an incident');

  // 2. sent again while down: one held copy
  const g2 = await ic.gate('bays', 'update_record', call(a, 'one'));
  assert.equal(g2.refusal.held_as, g1.refusal.held_as);
  assert.equal((await query('SELECT count(*)::int n FROM engine_write_retries')).rows[0].n, 1); assert.equal(incidents, 1);
  ok('the same call sent again is held once, with one incident');

  // 3. not due, then due with the models still down
  assert.deepEqual(await sweep(0), []);
  assert.deepEqual((await sweep(3)).map((x) => x.outcome), ['requeued']);
  assert.equal((await held(g1.refusal.held_as)).status, 'queued'); assert.equal((await fieldsOf(a))['Progress Note'], undefined);
  assert.equal((await query('SELECT count(*)::int n FROM engine_write_retries')).rows[0].n, 1);
  ok('a replay with the models still down writes nothing and waits again');

  // 4. models back: the check runs again, then the write lands and the incident closes
  model = 'match';
  assert.deepEqual((await sweep(30)).map((x) => x.outcome), ['replayed']);
  assert.equal((await fieldsOf(a))['Progress Note'], 'one');
  assert.equal((await query(`SELECT count(*)::int n FROM engine_intent_checks WHERE verdict = 'match'`)).rows[0].n, 1);
  assert.ok(bharagCalls.some((x) => x.url === '/bharag/incidents/INC-BAYS.AGENT-901/status' && x.body.resolution_status === 'self_healed'));
  assert.deepEqual(await sweep(90), []);
  ok('once a model answers, the held write is checked, written once and its incident closed');

  // 5. the replayed check says no: not written, never tried again
  const b = await loop('BBBB');
  model = 'down';
  const g5 = await ic.gate('bays', 'update_record', call(b, 'two'));
  model = 'mismatch';
  assert.deepEqual((await sweep(3)).map((x) => x.outcome), ['refused']);
  assert.equal((await fieldsOf(b))['Progress Note'], undefined);
  model = 'match';
  assert.deepEqual(await sweep(60), []); assert.equal((await held(g5.refusal.held_as)).status, 'refused');
  ok('a refusal on replay ends the record; it is never replayed');

  // 6. a refusal with the models up is never held
  model = 'mismatch';
  const before = (await query('SELECT count(*)::int n FROM engine_write_retries')).rows[0].n;
  const g6 = await ic.gate('bays', 'update_record', call(b, 'three'));
  assert.equal(g6.refusal.reason, 'intent_mismatch');
  assert.equal((await query('SELECT count(*)::int n FROM engine_write_retries')).rows[0].n, before);
  ok('a guard refusal is not held');

  // 7. the record changed while the write waited: not overwritten
  const d = await loop('DDDD');
  model = 'down';
  const g7 = await ic.gate('bays', 'update_record', call(d, 'old news'));
  await query(`UPDATE engine_loops SET fields = fields || '{"Progress Note":"newer"}' WHERE natural_id = $1`, [d]);
  model = 'match';
  assert.deepEqual((await sweep(3)).map((x) => x.outcome), ['stale']);
  assert.equal((await fieldsOf(d))['Progress Note'], 'newer'); assert.equal((await held(g7.refusal.held_as)).status, 'stale');
  ok('a held write never overwrites a later change');

  // 8. the agent resends and it passes: the held copy is dropped
  const e = await loop('EEEE');
  model = 'down';
  const g8 = await ic.gate('bays', 'update_record', call(e, 'resent'));
  model = 'match';
  const again = await ic.gate('bays', 'update_record', call(e, 'resent'));
  assert.equal(again.refusal, null); assert.equal((await held(g8.refusal.held_as)).status, 'superseded');
  assert.deepEqual(await sweep(60), []);
  ok('a resend that passes drops the held copy, so it cannot be written twice');

  // 9. a day with no model: given up, said so
  const f = await loop('FFFF');
  model = 'down';
  const g9 = await ic.gate('bays', 'update_record', call(f, 'late'));
  assert.deepEqual((await sweep(25 * 60)).map((x) => x.outcome), ['expired']);
  assert.equal((await held(g9.refusal.held_as)).status, 'expired'); assert.equal((await fieldsOf(f))['Progress Note'], undefined);
  ok('after a day unchecked the write is dropped as expired, not made');

  // 10. the one rollback switch
  process.env.INTENT_OUTAGE_PASS = '1';
  const g10 = await ic.gate('bays', 'update_record', call(f, 'rolled back'));
  assert.equal(g10.refusal, null); assert.ok(!('ask' in g10.args));
  delete process.env.INTENT_OUTAGE_PASS;
  ok('INTENT_OUTAGE_PASS=1 restores the old pass-through');

  console.log(`intent-provider-outage: all ${c} checks passed`);
  server.close();
  await getPool().end().catch(() => undefined);
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
