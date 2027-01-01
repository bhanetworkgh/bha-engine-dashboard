/**
 * Order-to-watch against a local database: the real QA64 and 0P1N order maps onto the watches already open, an
 * order with no watch opens one, and a missing timezone writes nothing. Run with: npm run test:order-watch-db
 */
const assert = require('node:assert/strict');
const path = require('node:path');
if (!/@(localhost|127\.0\.0\.1)[:/][^ ]*_test/.test(process.env.DATABASE_URL || '')) {
  console.error('test:order-watch-db writes rows, so it only runs against a local _test DATABASE_URL.');
  process.exit(1);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const req = (m) => require(path.join(DIST, 'server/src', m));
const ME = 'U0AEW3TBYH1';
const KAVIN = 'U0BNQGG020Y';

(async () => {
  await req('migrations.js').migrate();
  const { query } = req('pg.js');
  const o = req('orderWatch.js');
  const dw = req('decisionWatch.js');
  await query(`DELETE FROM engine_decision_watches WHERE owner_user_id = $1`, [KAVIN]);
  await query(`DELETE FROM engine_loops WHERE natural_id LIKE 'LOOP-1700000000000-%'`);
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'order_watch%'`);
  await query(`DELETE FROM meta WHERE key LIKE 'order_watch.%'`);
  for (const code of ['QA64', '0P1N', 'ZZ7Q']) {
    const id = `LOOP-1700000000000-${code}`;
    await query(`INSERT INTO engine_loops (natural_id, fields, created_time, source, builder_id, first_seen_at, updated_at) VALUES ($1, $2, now(), 'engine', 'kavin', now(), now())`, [id, JSON.stringify({ loop_id: id, Status: 'Open', lane_tag: 'VFARM_HARDWARE', What: code })]);
  }
  const held = [];
  for (const code of ['QA64', '0P1N']) {
    const r = await dw.open({ decision: `Kavin owes the ${code} proof`, owner_user_id: KAVIN, record_kind: 'loops', record_id: `LOOP-1700000000000-${code}`, created_by: ME });
    assert.ok(r.ok, r.message);
    held.push(r.watch.watch_id);
  }
  const posted = [];
  const now = Date.parse('2026-12-31T18:20:00Z');
  await query(`INSERT INTO meta (key, value) VALUES ('order_watch.since', $1)`, [String(now / 1000 - 600)]);
  process.env.ORDER_WATCH_CHANNELS = 'C0TEST00001';
  const msg = (ts, text) => ({ ts, user: ME, text });
  const order = `Orders\n• <@${KAVIN}> by Fri 1 Jan, 12:00 PM IST, post the line on QA64.\n• <@${KAVIN}> New date for 0P1N: run it. New date: Wed 6 Jan, 6:00 PM IST, same conditions.`;
  let messages = [msg(`${now / 1000 - 60}.000100`, order)];
  const deps = { history: async () => ({ ok: true, messages }), replies: async () => ({ ok: true, messages: [] }), say: async (c, t, text) => (posted.push(text), { ok: true }), now: () => now };
  const first = await o.sweep(deps);
  assert.deepEqual([first.orders, first.asked, first.failed], [2, 0, []]);
  const rows = async () => (await query(`SELECT watch_id, record_id, checkpoints FROM engine_decision_watches WHERE owner_user_id = $1 AND status = 'watching' ORDER BY record_id`, [KAVIN])).rows;
  let got = await rows();
  assert.deepEqual(got.map((w) => w.watch_id).sort(), [...held].sort(), 'no duplicate watch');
  assert.deepEqual(got.map((w) => w.checkpoints.map((c) => c.due_at)), [['2027-01-06T12:30:00.000Z'], ['2027-01-01T06:30:00.000Z']]);
  assert.ok(held.every((id) => posted[0].includes(id)));
  const loop = async (code) => (await query(`SELECT fields FROM engine_loops WHERE natural_id = $1`, [`LOOP-1700000000000-${code}`])).rows[0].fields;
  assert.equal((await loop('QA64')).Status, 'In Progress');
  console.log('ok 1 the QA64 and 0P1N order lands on the two watches already open, with the loops In Progress');

  // The same post read again does nothing; a moved date replaces the one that has not come.
  await query(`DELETE FROM meta WHERE key = 'order_watch.cursor.C0TEST00001'`);
  await o.sweep(deps);
  assert.equal(posted.length, 1);
  messages = [msg(`${now / 1000 - 30}.000200`, `<@${KAVIN}> QA64 moves. New date: Mon 4 Jan, 6:00 PM IST.`)];
  await o.sweep(deps);
  got = await rows();
  assert.deepEqual(got.find((w) => w.record_id.endsWith('QA64')).checkpoints.map((c) => c.due_at), ['2027-01-04T12:30:00.000Z']);
  console.log('ok 2 one post is acted on once, and a new date replaces the old one');

  messages = [msg(`${now / 1000 - 20}.000300`, `DECISION: <@${KAVIN}> by Mon 4 Jan 6:00 PM post the photo on ZZ7Q.`)];
  await o.sweep(deps);
  assert.match(posted[posted.length - 1], /the timezone/);
  assert.equal((await rows()).length, 2);
  messages = [msg(`${now / 1000 - 10}.000400`, `DECISION: <@${KAVIN}> by Mon 4 Jan 6:00 PM IST post the photo on ZZ7Q.`)];
  await o.sweep(deps);
  assert.equal((await rows()).length, 3);
  console.log('ok 3 no timezone asks and writes nothing; with it, a watch is opened');

  // The normal reminders still count these watches.
  const queue = await dw.postQueue(new Date(now + 40 * 86_400_000));
  assert.ok(queue.some((q) => q.owner_user_id === KAVIN));
  console.log('ok 4 a watch with an order date stays in the normal reminder queue');
  // Status correction (YPI2): the F2/F3 planned date read as done.
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'status_correct%'`);
  const before = posted.length;
  const claim = { ts: `${now / 1000 - 9}.000450`, user: 'U0ADAEB9JTH', text: 'QA64: F2 and F3 are fitted on 17 Jan.' };
  const root = `${now / 1000 - 9}.000450`;
  messages = [{ ...msg(`${now / 1000 - 8}.000500`, `One correction: F2 and F3 are not fitted yet on QA64; 17 Jan is the date they go in.`), thread_ts: root }];
  deps.replies = async () => ({ ok: true, messages: [claim] });
  await query(`DELETE FROM meta WHERE key = 'order_watch.cursor.C0TEST00001'`);
  await o.sweep({ ...deps, history: async () => ({ ok: true, messages }) });
  assert.equal(posted.length, before + 1);
  assert.match(posted[before], /^Status corrected on QA64:/);
  assert.match(JSON.stringify((await loop('QA64')).decision_log), /STATUS CORRECTED.*Earlier claim: https/);
  const ev = (await query(`SELECT detail FROM engine_events WHERE event_type = 'status_corrected'`)).rows;
  assert.equal(ev.length, 1);
  assert.match(ev[0].detail.claim.text, /fitted on 17 Jan/);
  assert.match((await query(`SELECT next_step FROM engine_decision_watches WHERE record_id = 'LOOP-1700000000000-QA64'`)).rows[0].next_step, /Status correction/);
  console.log('ok 5 a correction is written on the loop and its watch, logged, and answered in the thread');
  messages = [msg(`${now / 1000 - 7}.000600`, 'Correction: the fuses are not fitted yet.')];
  await o.sweep(deps);
  assert.match(posted[posted.length - 1], /names no proof/);
  assert.equal((await query(`SELECT 1 FROM engine_events WHERE event_type = 'status_corrected'`)).rows.length, 1);
  console.log('ok 6 a correction with no proof asks and writes nothing');
  console.log('test:order-watch-db: all checks passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
