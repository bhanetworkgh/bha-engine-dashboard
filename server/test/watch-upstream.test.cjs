// 6 Dec 2026 (XC83): a watch can wait on one upstream item; while it is open nothing is posted, and when it
// closes the full wait starts again. Pure plus a scripted query stub; no database.
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) { if (request === 'pg') return require.resolve('./_pg-stub.cjs'); return realResolve.call(this, request, ...rest); };
const dist = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const pg = require(path.join(dist, 'server/src', 'pg.js'));
const calls = [];
let script = [];
pg.query = async (text, values) => { calls.push({ text, values }); const next = script.shift(); return next ? next(text, values) : { rows: [], rowCount: 0 }; };
const dw = require(path.join(dist, 'server/src', 'decisionWatch.js'));
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const DESTINY = 'U0AEW3TBYH1', JEGAN = 'U0AF011R821', OTHER = 'U0000000001';
const base = { watch_id: 'DW-1796000000000-AAAA', status: 'watching', owner_user_id: DESTINY, created_by: DESTINY, owner_name: 'Destiny', decision: 'post the rover pack', next_step: null, thread_ts: '1.1', thread_link: 'https://x', record_id: null, reminders_sent: 1, max_reminders: 3, wait_minutes: 1440, quiet_since: new Date('2026-12-01T00:00:00Z'), snoozed_until: null, last_error: null, history: [], waits_on: null };

(async () => {
  ok(dw.UPSTREAM_RE.test('LOOP-1796000000000-ABCD') && dw.UPSTREAM_RE.test('DW-1796000000000-AB12') && dw.UPSTREAM_RE.test('TASK-1796000000000-ZZZZ'), 'watch, loop and task ids are upstream ids');
  ok(!dw.UPSTREAM_RE.test('CARD-1796000000000-ABCD') && !dw.UPSTREAM_RE.test('loop 7'), 'anything else is not');

  // show(): a watch waiting upstream is never overdue and names what it waits on.
  const now = new Date('2026-12-06T12:00:00Z');
  const waiting = dw.show({ ...base, waits_on: 'LOOP-1796000000000-ABCD', waits_on_by: DESTINY }, now);
  ok(waiting.state === 'waiting on upstream LOOP-1796000000000-ABCD', 'state names the upstream');
  ok(waiting.overdue === false && waiting.next_action_at === null, 'never overdue, no next action time');
  ok(/when LOOP-1796000000000-ABCD closes/.test(waiting.next_action_when), 'next action is when it closes');
  ok(/nothing is posted while that is open/.test(waiting.how_it_moves), 'how_it_moves explains the hold');
  const plain = dw.show(base, now);
  ok(plain.overdue === true && plain.waits_on === null, 'without an upstream the watch is overdue as before');

  // digest: an upstream wait is shown, not counted as overdue.
  const items = dw.digestItems([{ ...base, waits_on: 'DW-1796000000000-BBBB' }], now);
  ok(items[0].overdue === false && items[0].waits_on === 'DW-1796000000000-BBBB', 'digest marks it as waiting on upstream');
  ok(/waits on DW-1796000000000-BBBB/.test(dw.digestText(DESTINY, items)), 'digest text says what it waits on');

  // setUpstream refusals.
  script = [async () => ({ rows: [{ ...base }] })];
  let r = await dw.setUpstream(base.watch_id, OTHER, 'LOOP-1796000000000-ABCD', null, now);
  ok(!r.ok && r.reason === 'not_permitted', 'someone else is refused');
  script = [async () => ({ rows: [{ ...base }] })];
  r = await dw.setUpstream(base.watch_id, DESTINY, base.watch_id, null, now);
  ok(!r.ok && r.reason === 'self', 'a watch cannot wait on itself');
  script = [async () => ({ rows: [{ ...base }] }), async () => ({ rows: [] })];
  r = await dw.setUpstream(base.watch_id, DESTINY, 'LOOP-1796000000000-ABCD', null, now);
  ok(!r.ok && r.reason === 'upstream_not_found', 'an unknown upstream is refused');
  script = [async () => ({ rows: [{ ...base }] }), async () => ({ rows: [{ status: 'Closed', hash: 'h' }] })];
  r = await dw.setUpstream(base.watch_id, DESTINY, 'LOOP-1796000000000-ABCD', null, now);
  ok(!r.ok && r.reason === 'upstream_closed', 'a closed upstream is refused: the owner can act now');
  script = [async () => ({ rows: [{ ...base }] }), async () => ({ rows: [{ status: 'watching' }] }), async () => ({ rows: [{ waits_on: base.watch_id }] })];
  r = await dw.setUpstream(base.watch_id, DESTINY, 'DW-1796000000000-BBBB', null, now);
  ok(!r.ok && r.reason === 'cycle', 'two watches waiting on each other are refused');

  // setUpstream success: the row is written with the upstream and an event is recorded.
  calls.length = 0;
  script = [
    async () => ({ rows: [{ ...base }] }),
    async () => ({ rows: [{ status: 'In Progress', hash: 'h' }] }),
    async (_t, v) => ({ rows: [{ ...base, waits_on: v[1], waits_on_by: v[2] }] }),
  ];
  r = await dw.setUpstream(base.watch_id, JEGAN === DESTINY ? JEGAN : DESTINY, 'loop-1796000000000-abcd', 'rover pack waits on the pass', now);
  ok(r.ok && r.changed && r.waits_on === 'LOOP-1796000000000-ABCD', 'set: upstream stored upper-cased');
  const upd = calls.find((c) => /UPDATE engine_decision_watches/.test(c.text));
  ok(upd && upd.values[1] === 'LOOP-1796000000000-ABCD' && /no reminder goes while it is open/.test(upd.values[4]), 'the history line says no reminder goes');

  // clearing restarts the wait from now.
  calls.length = 0;
  script = [async () => ({ rows: [{ ...base, waits_on: 'LOOP-1796000000000-ABCD' }] }), async (_t, v) => ({ rows: [{ ...base, waits_on: v[1] }] })];
  r = await dw.setUpstream(base.watch_id, DESTINY, null, null, now);
  const clr = calls.find((c) => /UPDATE engine_decision_watches/.test(c.text));
  ok(r.ok && r.changed && r.waits_on === null && clr.values[5] === now.toISOString() && /full wait starts again/.test(clr.values[4]), 'clearing restarts the wait from now');

  // postQueue leaves waiting watches out.
  calls.length = 0; script = [async () => ({ rows: [] })];
  await dw.postQueue(now);
  ok(/waits_on IS NULL/.test(calls[0].text), 'the post queue never picks a watch waiting upstream');

  console.log(`watch upstream: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
