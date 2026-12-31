/**
 * Dated checkpoints on a Decision Watch (BKZY closure bar). Pure part always; the sweep part against a local
 * database (test:decision-watch's job). Run with: npm run test:watch-checkpoints
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '');
const posts = [];
let refuse = false;
const srv = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const b = (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
    const send = (o) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)));
    if (req.url === '/api/genie/post-card' || req.url === '/chat.postMessage') {
      if (refuse) return send({ ok: false, error: 'channel_not_found' });
      posts.push(b);
      return send({ ok: true, channel: b.channel, ts: `${Math.floor(Date.now() / 1000)}.00000${posts.length % 10}` });
    }
    if (req.url === '/conversations.replies') return send({ ok: true, messages: [{ ts: b.ts }] });
    send({ ok: false, error: 'unknown_method' });
  });
});

(async () => {
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  process.env.SLACK_API_URL = `http://127.0.0.1:${port}`;
  process.env.GENIE_URL = `http://127.0.0.1:${port}`;
  process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-bays';
  process.env.DASHBOARD_INBOUND_KEY = 'test-inbound-key';
  process.env.DATABASE_URL ||= 'postgres://x:x@127.0.0.1:1/x';
  const req = (m) => require(path.join(DIST, 'server/src', m));
  const cp = req('watchCheckpoints.js');
  let passed = 0;
  const ok = (n) => (passed++, console.log(`  ok  ${n}`));

  /* pure */
  const list = [
    { key: 'A', label: 'US order ids for all five parts.', due_at: '2026-12-31T23:59:00Z', check: 'order_ids', miss_code: 'missed_order_id_deadline', remind_before_h: 6 },
    { key: 'B', label: 'All five label photos on record.', due_at: '2027-01-05T23:59:00Z', check: 'label_photos', miss_code: 'missing_label_or_etl_photo' },
    { key: 'C', label: 'Mains gate decided.', due_at: '2027-01-08T23:59:00Z', check: 'mains_gate', miss_code: 'gate_undecided_after_decision_date' },
  ];
  const parsed = cp.parse(list, null);
  assert.equal(parsed.ok, true);
  assert.equal(cp.parse([{ ...list[0], due_at: '2026-12-31' }], null).ok, false, 'a time with its zone is required');
  assert.equal(cp.parse([list[0], list[0]], null).ok, false);
  const at = (s) => new Date(s);
  assert.deepEqual(cp.owed(parsed.checkpoints, at('2026-12-31T17:00:00Z')), []);
  assert.deepEqual(cp.owed(parsed.checkpoints, at('2026-12-31T18:00:00Z')).map((o) => [o.kind, o.checkpoint.key]), [['remind', 'A']]);
  assert.deepEqual(cp.owed(parsed.checkpoints, at('2027-01-01T00:00:00Z')).map((o) => [o.kind, o.checkpoint.key]), [['judge', 'A']], 'no reminder after the due time');
  assert.equal(cp.nextStep(parsed.checkpoints).at.toISOString(), '2026-12-31T17:59:00.000Z');
  ok('one reminder before a due time, never after it');
  assert.equal(cp.judge('order_ids', { 'US order ids': 'TO BE FILLED by Jason' }).met, false);
  assert.match(cp.judge('order_ids', { 'US order ids': 'pump 1, lights 2' }).missing, /12 V supply, Pi supply, fan/);
  assert.equal(cp.judge('order_ids', { 'US order ids': 'pump 111, lights 112, Waveshare 113, Pi 114, fan 115' }).met, true);
  const labels = ['pump', 'light', 'psu_12v', 'pi_supply', 'fan'].map((part_id) => ({ part_id, evidence_id: `EV-${part_id}` }));
  assert.equal(cp.judge('label_photos', { us_mains_labels: labels }).met, true);
  assert.match(cp.judge('label_photos', { us_mains_labels: labels.slice(1) }).missing, /pump/);
  assert.equal(cp.judge('mains_gate', { decision_log: ['2027-01-08 (Destiny): DECISION US_MAINS_GATE: PASSED on five labels'] }).met, true);
  assert.equal(cp.judge('mains_gate', { decision_log: ['2027-01-08 (engine): GOVERNANCE MISS x'] }).met, false);
  ok('each check says what is missing');

  if (!local) {
    console.log(`test:watch-checkpoints: ${passed} pure checks passed; the sweep checks need a local DATABASE_URL.`);
    return srv.close();
  }

  /* the sweep */
  await req('migrations.js').migrate();
  const { query } = req('pg.js');
  const dw = req('decisionWatch.js');
  const JASON = 'U0A9V97949F';
  const loop = `LOOP-${Date.now()}-CPT1`;
  const nowIso = new Date().toISOString();
  await query(`INSERT INTO engine_loops (natural_id, builder_id, created_time, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', $2, $3::jsonb, 'engine', $2, $2)`, [loop, nowIso, JSON.stringify({ loop_id: loop, What: 'checkpoint test loop', Status: 'Open', 'US order ids': 'TO BE FILLED' })]);
  const opened = await dw.open({ decision: 'Order the five parts and show the labels.', owner_user_id: JASON, channel_id: 'C0CPT000001', thread_ts: `${Math.floor(Date.now() / 1000)}.000001`, created_by: JASON, created_via: 'bays' });
  assert.equal(opened.ok, true);
  const id = opened.watch.watch_id;
  const due = new Date(Date.now() + 3 * 3_600_000).toISOString();
  assert.equal((await dw.update(id, 'U0OTHER0001', {}, { checkpoints: [] })).reason, 'not_permitted');
  const linked = await dw.update(id, JASON, {}, { linkRecord: { kind: 'loops', id: loop }, checkpoints: [{ ...list[0], due_at: due }] });
  assert.equal(linked.ok, true, linked.message);
  assert.equal(linked.watch.record_id, loop);
  assert.equal(linked.watch.watch_id, id);
  ok('an open watch is linked to a loop without being opened again');
  const row = async () => (await query(`SELECT * FROM engine_decision_watches WHERE watch_id = $1`, [id])).rows[0];
  const misses = async () => (await query(`SELECT fields->'decision_log' d FROM engine_loops WHERE natural_id = $1`, [loop])).rows[0].d || [];
  const count = () => posts.filter((p) => String(p.text).includes(id)).length;

  refuse = true;
  await dw.sweep(new Date(), { only: id });
  assert.equal((await row()).checkpoints[0].reminded_at, null, 'a refused post gives the claim back');
  refuse = false;
  await dw.sweep(new Date(), { only: id });
  await dw.sweep(new Date(), { only: id });
  assert.equal(count(), 1, 'one reminder');
  assert.equal((await misses()).length, 0);
  ok('the reminder before the due time goes once');
  const after = new Date(Date.parse(due) + 60_000);
  await dw.sweep(after, { only: id });
  await dw.sweep(new Date(after.getTime() + 5 * 86_400_000), { only: id });
  assert.equal(count(), 2, 'one miss, then nothing, days later');
  assert.match(String((await misses())[0]), /GOVERNANCE MISS missed_order_id_deadline \[DW-/);
  assert.equal((await misses()).length, 1);
  const w = await row();
  assert.equal(w.status, 'watching');
  assert.equal(w.reminders_sent, 0);
  assert.equal(w.checkpoints[0].outcome, 'missed');
  ok('a miss is posted once, written on the loop under its code, and nothing escalates');
  assert.match(dw.show(w).how_it_moves, /dated checkpoints/);
  const { updateDecisionWatch } = req('mcp/decisionWatchTools.js');
  const viaString = await updateDecisionWatch.handler({ watch_id: id, requester_user_id: JASON, checkpoints: JSON.stringify([{ ...list[1], due_at: new Date(Date.now() + 86_400_000).toISOString() }]) }, {});
  assert.equal(viaString.ok, true, viaString.message);
  assert.equal((await row()).checkpoints[0].key, 'B');
  assert.equal((await updateDecisionWatch.handler({ watch_id: id, requester_user_id: JASON, checkpoints: 'not json' }, {})).reason, 'bad_checkpoints');
  ok('checkpoints sent as a JSON string are read');
  await query(`UPDATE engine_decision_watches SET status = 'cancelled' WHERE watch_id = $1`, [id]);
  console.log(`test:watch-checkpoints: ${passed} checks passed.`);
  srv.close();
  await req('pg.js').pool?.end?.();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
