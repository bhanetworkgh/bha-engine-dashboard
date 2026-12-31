/**
 * The P1/P2 infra pay doctrine, end to end against a database (20 Dec 2026, Jason in the Slack thread 1794836096384769:
 * "an end-to-end DB-backed test that proves an escalated P1/P2 watch with no real answer actually produces a 0% day in
 * watchPenalty, the 'cannot age out' behavior is enforced", and the non-P1/P2 watches are unaffected).
 * It runs watchPenalty.judge() for real: the watch row, the lane marker, the loop and its history trigger, the owner's
 * log and the penalty row are all in the database. Slack (the thread read) and Genie (the one-line post) are local
 * stand-ins. Needs a local database whose name ends in _test.
 * Run with: npm run test:p1p2-doctrine-db
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
  console.log('0 checks passed (part 2 skipped: DATABASE_URL must be a local database whose name ends in _test)');
  process.exit(0);
}

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const ts = (iso) => (new Date(iso).getTime() / 1000).toFixed(6);

(async () => {
  // Stand-ins, set before the modules load (they read the environment at load).
  const threads = new Map(); // `${channel}:${thread}` -> messages
  const slack = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const p = new URLSearchParams(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, messages: threads.get(`${p.get('channel')}:${p.get('ts')}`) ?? [] }));
    });
  });
  const posts = [];
  const genie = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { posts.push(JSON.parse(body)); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, ts: '1.1' })); });
  });
  await new Promise((r) => slack.listen(0, '127.0.0.1', r));
  await new Promise((r) => genie.listen(0, '127.0.0.1', r));
  process.env.SLACK_API_URL = `http://127.0.0.1:${slack.address().port}`;
  process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-test';
  process.env.GENIE_URL = `http://127.0.0.1:${genie.address().port}`;
  process.env.DASHBOARD_INBOUND_KEY = 'test-key';

  const wp = require(path.join(DIST, 'server/src', 'watchPenalty.js'));
  const p1p2 = require(path.join(DIST, 'server/src', 'p1p2Doctrine.js'));
  const { migrate } = require(path.join(DIST, 'server/src', 'migrations.js'));
  const { query, closePool } = require(path.join(DIST, 'server/src', 'pg.js'));
  const { setMeta } = require(path.join(DIST, 'server/src', 'db.js'));
  await migrate();

  const stamp = '2026-12-20T00:00:00.000Z';
  const OPENED = '2026-12-10T00:00:00.000Z';
  // Escalation time: never before the moment the test moves the loop. The history trigger stamps the server's real clock, so a fixed
  // date turned this test red the day the clock passed it (21 Dec 2026).
  const ESC = new Date(Math.max(new Date('2026-12-21T00:00:00.000Z').getTime(), Date.now() + 60 * 60 * 1000));
  // A blocker's new date must not have passed at the escalation: a fixed date (30 Dec 2026) turned this test red on 31 Dec.
  const LATER = new Date(ESC.getTime() + 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const wipe = async () => {
    await query(`DELETE FROM engine_watch_penalties WHERE watch_id LIKE 'DW-TEST-P1P2-%'`);
    await query(`DELETE FROM engine_decision_watches WHERE watch_id LIKE 'DW-TEST-P1P2-%'`);
    await query(`DELETE FROM engine_codex_submissions WHERE source = 'p1p2test'`);
    await query(`DELETE FROM engine_loops WHERE source = 'p1p2test'`);
    await query(`DELETE FROM engine_events WHERE subject_id LIKE 'DW-TEST-P1P2-%'`).catch(() => undefined);
  };
  try {
    await wipe();
    await setMeta('watch_penalty.enabled_at', '2026-12-01T00:00:00.000Z');

    // ---- the lane marker
    const marked = await p1p2.markedLanes();
    assert.ok(marked.has('VFARM_HARDWARE'), 'migration 250 marks VFARM_HARDWARE');
    for (const l of ['CST', 'KIOSK', 'CAPITAL', 'GENIE']) assert.ok(!marked.has(l), `${l} is not marked`);
    ok('migration 250: VFARM_HARDWARE is marked P1/P2 infra; CST, KIOSK, CAPITAL and GENIE are not');

    // ---- seed
    const loop = async (id, lane, what, extra = {}) =>
      query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1,'destiny',$2::jsonb,'p1p2test',$3,$3)`,
        [id, JSON.stringify({ loop_id: id, What: what, Status: 'Open', lane_tag: lane, ...extra }), stamp]);
    const log = async (owner, sid) =>
      query(`INSERT INTO engine_codex_submissions (natural_id, builder_id, fields, source, created_time, first_seen_at, updated_at) VALUES ($1,'x',$2::jsonb,'p1p2test',$3,$4,$4)`,
        [sid, JSON.stringify({ 'Builder User ID': owner, 'Submission ID': sid }), '2026-12-15T10:00:00.000Z', stamp]);
    const watch = async (id, owner, o) => {
      const channel = 'C0TESTP1P2';
      const thread = `17970000${id.slice(-2).replace(/\D/g, '0')}.000100`;
      await query(
        `INSERT INTO engine_decision_watches (watch_id, decision, owner_user_id, lane, channel_id, thread_ts, thread_link, record_kind, record_id, status, created_at, fixture)
         VALUES ($1,$2,$3,$4,$5,$6,'https://x.slack.com/archives/C0TESTP1P2/p1',$7,$8,'escalated',$9,false)`,
        [id, o.decision, owner, o.lane ?? null, channel, thread, o.loop ? 'loops' : null, o.loop ?? null, OPENED],
      );
      threads.set(`${channel}:${thread}`, (o.messages ?? []).map((m) => ({ user: owner, ts: ts(m.at), text: m.text })));
    };

    await loop('LOOP-1797000000001-AAAA', 'VFARM_HARDWARE', 'P1 relay board');
    await loop('LOOP-1797000000004-DDDD', 'VFARM_HARDWARE', 'P1 relay board, moved');
    await loop('LOOP-1797000000005-EEEE', 'CST', 'P1 CST health fix');
    for (const o of ['UP1', 'UP2', 'UP3', 'UP4', 'UP5', 'UP6', 'UP7', 'UP8']) await log(o, `S-${o}`);

    // S1: marked lane, P1 watch, owner silent, logged meanwhile -> the whole day.
    await watch('DW-TEST-P1P2-01', 'UP1', { decision: 'Who owns the P1 relay board?', lane: 'VFARM_HARDWARE', loop: 'LOOP-1797000000001-AAAA' });
    // S2: same, owner answered with a dated blocker and nothing behind it.
    await watch('DW-TEST-P1P2-02', 'UP2', { decision: 'P1 relay board date', lane: 'VFARM_HARDWARE', messages: [{ at: '2026-12-15T09:00:00Z', text: 'blocked on the supplier, new date ' + LATER }] });
    // S3: the owner posted a link, and the linked loop never moved.
    await watch('DW-TEST-P1P2-03', 'UP3', { decision: 'P1 relay board proof', lane: 'VFARM_HARDWARE', loop: 'LOOP-1797000000001-AAAA', messages: [{ at: '2026-12-15T09:00:00Z', text: 'done https://github.com/x/y/pull/9' }] });
    // S4: a link, and the loop's state changed while the watch was open -> a real answer.
    await watch('DW-TEST-P1P2-04', 'UP4', { decision: 'P1 relay board moved', lane: 'VFARM_HARDWARE', loop: 'LOOP-1797000000004-DDDD', messages: [{ at: '2026-12-15T09:00:00Z', text: 'merged https://github.com/x/y/pull/10' }] });
    await query(`UPDATE engine_loops SET fields = jsonb_set(fields, '{Status}', '"In Progress"') WHERE natural_id = 'LOOP-1797000000004-DDDD'`);
    // S5: a P1-worded CST watch, silent: the 10/25/50 ladder, never the doctrine.
    await watch('DW-TEST-P1P2-05', 'UP5', { decision: 'Who owns the P1 CST health fix?', lane: 'CST', loop: 'LOOP-1797000000005-EEEE' });
    // S6: a watch that is not P1/P2 in the marked lane: the ladder.
    await watch('DW-TEST-P1P2-06', 'UP6', { decision: 'Rename the rack labels', lane: 'VFARM_HARDWARE' });
    // S7: a P1-worded watch in GENIE, a lane nobody marked: out of scope altogether.
    await watch('DW-TEST-P1P2-07', 'UP7', { decision: 'P1 Genie Builder V1.5 owner', lane: 'GENIE' });
    // S8: a P1 watch in a marked lane with a blocker that links a real dependency: a real answer.
    await watch('DW-TEST-P1P2-08', 'UP8', { decision: 'P1 relay board supplier', lane: 'VFARM_HARDWARE', messages: [{ at: '2026-12-15T09:00:00Z', text: 'blocked on the supplier, tracked in https://github.com/vendor/boards/issues/4, new date ' + LATER }] });

    const run = (id) => wp.judge(id, ESC);
    const pen = async (id) => (await query(`SELECT * FROM engine_watch_penalties WHERE watch_id = $1`, [id])).rows[0];

    // ---- the doctrine, through judge()
    let r = await run('DW-TEST-P1P2-01');
    assert.equal(r.outcome, 'penalty'); assert.equal(Number(r.penalty.share), 1);
    assert.match(r.penalty.finding, /^P1P2_SILENT_MISS \(SOP c704ed03\)/);
    ok('an escalated P1 watch in a marked lane with no answer takes the whole day (share 1), tagged P1P2_SILENT_MISS');

    r = await run('DW-TEST-P1P2-02');
    assert.equal(r.outcome, 'penalty'); assert.equal(Number(r.penalty.share), 1);
    ok('a dated blocker with nothing behind it is not a real answer: still 0% for the day');

    r = await run('DW-TEST-P1P2-03');
    assert.equal(r.outcome, 'penalty'); assert.equal(Number(r.penalty.share), 1);
    ok('an evidence link, with the linked loop never moved, is not a real answer: still 0% for the day');

    r = await run('DW-TEST-P1P2-04');
    assert.equal(r.outcome, 'clean_response'); assert.equal(await pen('DW-TEST-P1P2-04'), undefined);
    ok('an evidence link with the loop state changed while the watch was open is a real answer: no penalty');

    r = await run('DW-TEST-P1P2-08');
    assert.equal(r.outcome, 'clean_response');
    ok('a blocker that links the external dependency being worked is a real answer: no penalty');

    // ---- not the doctrine
    r = await run('DW-TEST-P1P2-05');
    assert.equal(r.outcome, 'penalty'); assert.equal(Number(r.penalty.share), 0.1); assert.equal(r.penalty.level, 1);
    ok('a P1-worded CST watch is the 10/25/50 ladder, not the doctrine (CST is not marked)');

    r = await run('DW-TEST-P1P2-06');
    assert.equal(r.outcome, 'penalty'); assert.equal(Number(r.penalty.share), 0.1);
    ok('a watch in the marked lane that is not P1/P2 stays on the ladder');

    r = await run('DW-TEST-P1P2-07');
    assert.equal(r.outcome, 'out_of_scope'); assert.equal(await pen('DW-TEST-P1P2-07'), undefined);
    ok('a P1-worded watch in an unmarked lane outside the scope (GENIE) is untouched');

    // ---- marking a lane is what brings it in
    await query(`UPDATE engine_lane_profiles SET p1p2_infra = true WHERE lane_id = 'CST'`).catch(() => undefined);
    await query(`INSERT INTO engine_lane_profiles (lane_id, kind, anchors, p1p2_infra, updated_by) VALUES ('GENIE','work','{}',true,'test') ON CONFLICT (lane_id) DO UPDATE SET p1p2_infra = true`);
    assert.ok((await p1p2.markedLanes()).has('GENIE'));
    await query(`UPDATE engine_decision_watches SET history = '[]' WHERE watch_id = 'DW-TEST-P1P2-07'`);
    await query(`DELETE FROM engine_events WHERE subject_id = 'DW-TEST-P1P2-07'`);
    r = await run('DW-TEST-P1P2-07');
    assert.equal(r.outcome, 'penalty'); assert.equal(Number(r.penalty.share), 1);
    await query(`UPDATE engine_lane_profiles SET p1p2_infra = false WHERE lane_id = 'GENIE'`);
    await query(`DELETE FROM engine_lane_profiles WHERE lane_id = 'GENIE' AND updated_by = 'test'`);
    ok('marking GENIE P1/P2 infra in lane metadata brings its P1 watch under the 0% rule (and nothing else does)');

    // ---- attaches to the miss day only (Jason, 21 Dec 2026)
    const p = await pen('DW-TEST-P1P2-01');
    assert.equal(p.status, 'pending');
    await query(`UPDATE engine_decision_watches SET status = 'cancelled', closed_at = now(), close_reason = 'closed later' WHERE watch_id = 'DW-TEST-P1P2-01'`);
    const sameDay = new Date(Date.UTC(ESC.getUTCFullYear(), ESC.getUTCMonth(), ESC.getUTCDate(), 0, 5));
    const sameDayLate = new Date(Date.UTC(ESC.getUTCFullYear(), ESC.getUTCMonth(), ESC.getUTCDate(), 23, 59));
    const nextDay = new Date(sameDayLate.getTime() + 120_000);
    const pending = await wp.pendingFor('UP1', sameDay);
    assert.equal(pending.penalty_id, p.penalty_id); assert.equal(Number(pending.share), 1);
    assert.equal((await wp.pendingFor('UP1', sameDayLate)).penalty_id, p.penalty_id);
    assert.deepEqual(wp.takeOff(1, 0, Number(pending.share)), { credited: 0, held: 0, taken: 1 });
    assert.equal(await wp.pendingFor('UP1', nextDay), null);
    assert.equal(await wp.pendingFor('UP1', new Date(ESC.getTime() + 400 * 86_400_000)), null);
    // The ladder is unchanged: a 10% penalty still waits for the next log, on any later day.
    const ladder = await pen('DW-TEST-P1P2-05');
    assert.equal((await wp.pendingFor(ladder.owner_user_id, new Date(ESC.getTime() + 30 * 86_400_000))).penalty_id, ladder.penalty_id);
    // Judging it again changes nothing and adds no second penalty.
    r = await run('DW-TEST-P1P2-01');
    assert.equal(r.outcome, 'already_recorded');
    assert.equal((await query(`SELECT 1 FROM engine_watch_penalties WHERE watch_id = 'DW-TEST-P1P2-01'`)).rowCount, 1);
    assert.equal(wp.levelFor([], ESC), 1);
    ok('a 0% day attaches only to a log on the miss day (UTC); a later day, even 400 days on, is never touched; the 10/25/50 ladder still waits for the next log; a repeat adds nothing');

    // ---- the miss day ended with no log: withdrawn by the engine, with the reason, and no log can ever take it
    await query(`UPDATE engine_watch_penalties SET escalated_at = escalated_at - interval '3 days' WHERE penalty_id = $1`, [p.penalty_id]);
    const gone = await wp.withdrawDayPenalties();
    assert.ok(gone.includes(p.penalty_id));
    const after = await pen('DW-TEST-P1P2-01');
    assert.equal(after.status, 'overridden'); assert.equal(after.override_by, 'engine');
    assert.match(after.override_reason, /miss day, \d{4}-\d\d-\d\d \(UTC\)/);
    assert.equal(await wp.pendingFor('UP1', sameDay), null);
    assert.equal((await pen('DW-TEST-P1P2-05')).status, 'pending');
    ok('a doctrine penalty whose miss day has ended is withdrawn by the engine with a written reason; ladder penalties are never withdrawn');

    assert.ok(posts.length >= 1 && posts.some((x) => /P1\/P2 pay doctrine/.test(x.text)));
    ok('the owner is told in the watch thread, naming the doctrine');
    console.log(`\n${n} checks passed`);
  } finally {
    await wipe().catch(() => undefined);
    slack.close(); genie.close();
    await closePool?.();
  }
})().catch((e) => { console.error(e); process.exit(1); });
