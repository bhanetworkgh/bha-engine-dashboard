/*
 * The nudge close, snooze and sweep rules (11 Dec 2026, Destiny; SOP 38e146fc, LOOP-1796928392188-BD8Y).
 * Pure: stubbed database handle and stubbed Slack. Nothing is sent.
 *
 * Run with:  npm run test:nudge-sweep
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const n = require(path.join(DIST, 'server/src/nudges.js'));
const s = require(path.join(DIST, 'server/src/nudgeSweep.js'));
let c = 0;
const ok = (m) => { c += 1; console.log('  ok  ' + m); };
const DESTINY = 'U0AEW3TBYH1';
const NOW = new Date('2026-12-20T12:00:00Z');
const row = (o) => ({ nudge_id: 'NUD-1', recipient_slack_id: 'U0AAAAAAA', owner: null, loop_ids: ['LOOP-1-AAAA'], checklist: 'Close-out', due_date: '2026-12-18T00:00:00Z', status: 'sent', reminders_sent: 0, escalated_at: null, snoozed_until: null, escalation_after_hours: 168, escalation_target: 'U0A9V97949F', thread_link: null, ...o });

(async () => {
  // close
  const calls = [];
  const db = (status, count = 1) => ({ query: async (sql, p) => { calls.push([sql, p]); return sql.startsWith('SELECT') ? { rows: status ? [{ status }] : [], rowCount: status ? 1 : 0 } : { rows: [], rowCount: count }; } });
  assert.equal((await n.closeNudge({ nudge_id: 'NUD-9', by: DESTINY, reason: 'done in person' }, db(null))).reason, 'not_found');
  assert.equal((await n.closeNudge({ nudge_id: 'NUD-1', by: DESTINY, reason: 'x' }, db('sent'))).reason, 'proof_required');
  assert.equal((await n.closeNudge({ nudge_id: 'NUD-1', by: 'U0AAAAAAA', reason: 'long enough reason' }, db('sent'))).reason, 'proof_required');
  assert.equal((await n.closeNudge({ nudge_id: 'NUD-1', by: DESTINY, proof: 'a Slack reply saying done' }, db('sent'))).ok, false);
  assert.equal((await n.closeNudge({ nudge_id: 'NUD-1', by: DESTINY, reason: 'whatever' }, db('closed'))).reason, 'already_closed');
  const r = await n.closeNudge({ nudge_id: 'NUD-1', by: DESTINY, proof: 'https://github.com/x/y/pull/1' }, db('sent'));
  assert.equal(r.ok, true);
  assert.match(calls[calls.length - 1][0], /status = 'closed'/);
  ok('close: a proof link, or Destiny or Jason with a reason of 8+ characters; a Slack reply alone, a stranger and an already-closed nudge are refused');

  // snooze
  assert.equal((await n.snoozeNudge({ nudge_id: 'NUD-1', until: 'soon' }, NOW, db('sent'))).reason, 'bad_date');
  assert.equal((await n.snoozeNudge({ nudge_id: 'NUD-1', until: '2026-12-01' }, NOW, db('sent'))).reason, 'date_in_past');
  assert.equal((await n.snoozeNudge({ nudge_id: 'NUD-1', until: '2027-03-01' }, NOW, db('sent'))).reason, 'too_far');
  assert.equal((await n.snoozeNudge({ nudge_id: 'NUD-1', until: '2026-12-25' }, NOW, db('sent'))).ok, true);
  assert.equal((await n.snoozeNudge({ nudge_id: 'NUD-1', clear: true }, NOW, db('sent'))).snoozed_until, null);
  assert.equal((await n.snoozeNudge({ nudge_id: 'NUD-1', clear: true }, NOW, db('sent', 0))).reason, 'not_open');
  ok('snooze: future date within 30 days, or clear; past, far and closed are refused');

  // plan: 48h after due -> reminder_1
  let p = s.plan([row({})], NOW);
  assert.equal(p.send.length, 1);
  assert.equal(p.send[0].step, 'reminder_1');
  assert.equal(p.send[0].to, 'U0AAAAAAA');
  // 8 days after due -> escalate to Jason
  p = s.plan([row({ due_date: '2026-12-10T00:00:00Z' })], NOW);
  assert.equal(p.send[0].step, 'escalate');
  assert.equal(p.send[0].to, 'U0A9V97949F');
  // snoozed, closed, former builder: nothing
  assert.equal(s.plan([row({ snoozed_until: '2026-12-30T00:00:00Z' })], NOW).send.length, 0);
  assert.equal(s.plan([row({ status: 'closed' })], NOW).send.length, 0);
  assert.equal(s.plan([row({ recipient_slack_id: 'U0BKT6MAW2Y' })], NOW).send.length, 0);
  // escalation target who left is held, never sent
  p = s.plan([row({ due_date: '2026-12-10T00:00:00Z', escalation_target: 'U0AD1V1D65N' })], NOW);
  assert.equal(p.send.length, 0);
  assert.equal(p.held[0].reason, 'escalation_target_left_bha');
  ok('plan: reminder 1, escalation to the target, nothing for snoozed, closed or former builders, a departed target is held');

  // guardrail
  for (const o of [
    { recipient_slack_id: 'U0AF011R821' },
    { recipient_slack_id: 'U0BNQGG020Y' },
    { loop_ids: ['LOOP-1794856525804-H9KF'] },
    { loop_ids: ['LOOP-1-AAAA', 'LOOP-1791587880697-L4WA'] },
    { due_date: '2026-12-10T00:00:00Z', escalation_target: 'U0AF011R821' },
  ]) {
    p = s.plan([row(o)], NOW);
    assert.equal(p.send.length, 0, JSON.stringify(o));
    assert.equal(p.held[0].reason, 'held_by_guardrail');
  }
  ok('guardrail: Jegan, Kavin, H9KF and L4WA nudges are listed as held_by_guardrail and never planned for sending');

  // sweep with stubs
  const mk = (rows, sendOk) => {
    const log = { claimed: [], unclaimed: [], sent: [], events: [] };
    return { log, deps: {
      load: async () => rows,
      claim: async (r, st) => { log.claimed.push([r.nudge_id, st]); return true; },
      unclaim: async (r, st) => { log.unclaimed.push([r.nudge_id, st]); },
      send: async (to, text) => { log.sent.push([to, text]); return sendOk ? { ok: true } : { ok: false, error: 'channel_not_found' }; },
      event: async (t, id, d) => { log.events.push([t, id]); (log.details = log.details || {})[t] = d; },
      now: () => NOW,
    } };
  };
  let m = mk([row({}), row({ nudge_id: 'NUD-2', recipient_slack_id: 'U0AF011R821' })], true);
  let res = await s.sweep({}, m.deps);
  assert.equal(res.dry_run, true);
  assert.equal(m.log.claimed.length + m.log.sent.length + m.log.events.length, 0);
  assert.equal(res.would_send.length, 1);
  assert.equal(res.held_by_guardrail.length, 1);
  ok('sweep: dry run by default plans and held-lists but claims, sends and records nothing');

  m = mk([row({}), row({ nudge_id: 'NUD-2', recipient_slack_id: 'U0AF011R821' })], true);
  res = await s.sweep({ dry_run: false }, m.deps);
  assert.deepEqual(m.log.sent.map((x) => x[0]), ['U0AAAAAAA']);
  assert.deepEqual(m.log.claimed, [['NUD-1', 'reminder_1']]);
  assert.deepEqual(m.log.events, [['nudge_reminder_sent', 'NUD-1']]);
  assert.equal(res.held_by_guardrail[0].nudge_id, 'NUD-2');
  assert.ok(!m.log.sent.some((x) => /NUD-2/.test(x[1])));
  ok('sweep: claims, sends to the recipient, records one event, and never touches the held nudge');

  m = mk([row({})], false);
  res = await s.sweep({ dry_run: false }, m.deps);
  assert.deepEqual(m.log.unclaimed, [['NUD-1', 'reminder_1']]);
  assert.deepEqual(m.log.events, [['nudge_send_failed', 'NUD-1']]);
  assert.equal(res.failed.length, 1);
  assert.equal(res.sent.length, 0);
  ok('sweep: a DM Slack refuses gives the claim back and records a failure');

  m = mk([row({})], true);
  m.deps.claim = async () => false;
  res = await s.sweep({ dry_run: false }, m.deps);
  assert.equal(m.log.sent.length, 0);
  assert.deepEqual(res.skipped_claimed, ['NUD-1']);
  ok('sweep: a step another pass already claimed is not sent again');

  // scheduled pass (12 Dec 2026)
  const at = (iso) => { const mm = mk([row({}), row({ nudge_id: 'NUD-2', recipient_slack_id: 'U0AF011R821' }), row({ nudge_id: 'NUD-3', recipient_slack_id: 'U0BBBBBBB' })], true); mm.deps.now = () => new Date(iso); return mm; };
  m = at('2026-12-20T12:00:00Z');
  let sp = await s.scheduledPass({ NUDGE_SWEEP: 'off' }, m.deps);
  assert.equal(sp.ran, false); assert.equal(sp.why, 'switched_off'); assert.equal(m.log.sent.length, 0);
  m = at('2026-12-20T03:00:00Z');
  sp = await s.scheduledPass({}, m.deps);
  assert.equal(sp.ran, false); assert.equal(sp.why, 'outside_window'); assert.equal(m.log.sent.length, 0);
  m = at('2026-12-20T12:00:00Z');
  sp = await s.scheduledPass({ NUDGE_SWEEP: 'dry' }, m.deps);
  assert.equal(sp.ran, true); assert.equal(sp.dry_run, true); assert.equal(m.log.sent.length + m.log.events.length, 0);
  m = at('2026-12-20T12:00:00Z');
  sp = await s.scheduledPass({}, m.deps);
  assert.equal(sp.ran, true); assert.deepEqual(m.log.sent.map((x) => x[0]), ['U0AAAAAAA', 'U0BBBBBBB']);
  assert.ok(m.log.events.some((e) => e[0] === 'nudge_sweep_pass'));
  const pe = m.log.details.nudge_sweep_pass;
  assert.equal(pe.window_utc, '6:00-17:00'); assert.equal(pe.hour_utc, 12); assert.deepEqual(pe.kill_switch, { env: 'NUDGE_SWEEP', state: 'on' }); assert.equal(pe.sent_count, 2); assert.equal(pe.cap, 5);
  assert.deepEqual(Object.keys(pe).sort().filter((k) => s.PASS_EVENT_FIELDS.includes(k)), [...s.PASS_EVENT_FIELDS].sort());
  assert.equal(pe.scope.dms, 'internal_only'); assert.equal(pe.scope.external_clients, false);
  for (const f of s.PASS_EVENT_FIELDS) { const bad = { ...pe }; delete bad[f]; assert.throws(() => s.assertPassEvent(bad), new RegExp(f)); const nul = { ...pe, [f]: null }; assert.throws(() => s.assertPassEvent(nul), new RegExp(f)); }
  ok('pass event contract: every field present, and dropping or nulling any one throws');
  assert.ok(!m.log.sent.some((x) => x[0] === 'U0AF011R821'));
  ok('scheduled pass: off and outside the window do nothing, dry only plans, a live pass sends to builders not on the guardrail and leaves one pass event');
  const many = []; for (let i = 0; i < 8; i += 1) many.push(row({ nudge_id: 'NUD-X' + i, recipient_slack_id: 'U0CCCCC' + i }));
  m = mk(many, true); m.deps.now = () => new Date('2026-12-20T12:00:00Z');
  sp = await s.scheduledPass({}, m.deps);
  assert.equal(m.log.sent.length, 5);
  ok('scheduled pass: at most 5 DMs in one pass, the rest wait for the next hour');

  console.log(`\n${c} groups passed`);
})().catch((e) => { console.error(e); process.exit(1); });
