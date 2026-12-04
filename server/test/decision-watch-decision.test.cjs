/**
 * A watch's decision text is rewritten in place by Destiny or Jason (4 Dec 2026, Jason on PP66 /
 * DW-1793423107291-J0LZ). Run with: npm run test:decision-watch-decision
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('test:decision-watch-decision writes rows, so it only runs against a local DATABASE_URL.');
  process.exit(1);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const srv = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/conversations.replies' ? { ok: true, messages: [] } : { ok: true, ts: '1.1', channel: 'C1' }));
  });
});

(async () => {
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  process.env.SLACK_API_URL = `http://127.0.0.1:${port}`;
  process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-bays';
  const req = (m) => require(path.join(DIST, 'server/src', m));
  await req('migrations.js').migrate();
  const { query } = req('pg.js');
  const dw = req('decisionWatch.js');

  const T = Date.now();
  const OWNER = 'U0OWNER0003';
  const JASON = 'U0A9V97949F';
  const CH = `C0D${String(T).slice(-7)}`;
  await query(`INSERT INTO engine_builder_profiles (airtable_record_id, natural_id, fields, source, first_seen_at, updated_at, created_time) VALUES ($1, $1, $2::jsonb, 'engine', now(), now(), now()) ON CONFLICT DO NOTHING`, [OWNER, JSON.stringify({ user_id: OWNER, name: 'Owner Test' })]);
  await query(`INSERT INTO engine_channel_tracking (airtable_record_id, natural_id, fields, source, first_seen_at, updated_at, created_time) VALUES ($1, $1, '{}'::jsonb, 'engine', now(), now(), now()) ON CONFLICT DO NOTHING`, [CH]);
  const opened = await dw.open({ decision: 'The old Tello line is set up.', owner_user_id: OWNER, created_by: JASON, created_via: 'test', channel_id: CH, thread_ts: '1791733311.000009' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const W = opened.watch.watch_id;

  assert.equal((await dw.update(W, OWNER, {}, { decision: 'The owner tries to change what is owed.' })).reason, 'not_permitted', 'only Destiny or Jason rewrite the decision');
  assert.equal((await dw.update(W, JASON, {}, { decision: 'short' })).reason, 'decision_required');
  assert.equal((await dw.update(W, JASON, {}, { decision: 'x'.repeat(dw.DECISION_MAX + 1) })).reason, 'too_long');

  const NEW = 'Closed paths: Tello 7950, Tello 5862, Twilio 971. Active branch: AT&T Business line.';
  const r = await dw.update(W, JASON, { next_step: 'Finish AT&T checkout and log the order on the loop.' }, { decision: NEW, replace: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.watch.decision, NEW);
  assert.equal(r.watch.next_step, 'Finish AT&T checkout and log the order on the loop.');
  assert.equal(r.changed[0].field, 'decision');
  assert.equal(r.changed[0].from, 'The old Tello line is set up.');
  assert.equal(r.watch.owner_user_id, OWNER, 'the owner never changes');
  assert.match(JSON.stringify(r.watch.history), /decision changed to/);

  const again = await dw.update(W, JASON, {}, { decision: NEW });
  assert.equal(again.ok, true);
  assert.equal(again.changed.length, 0, 'the same text again changes nothing');

  await query(`DELETE FROM engine_decision_watches WHERE watch_id = $1`, [W]);
  await query(`DELETE FROM engine_events WHERE subject_id = $1`, [W]);
  console.log('test:decision-watch-decision: all checks passed');
  srv.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
