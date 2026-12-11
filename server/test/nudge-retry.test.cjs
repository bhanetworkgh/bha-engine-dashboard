/*
 * The nudge-lane retry rules (11 Dec 2026, Destiny; VR1E). Pure: the database handle is an in-memory stand-in and
 * the replayer is a stub. Nothing is sent. Proof type: test_forced, never a natural retry.
 *
 * Run with:  npm run test:nudge-retry
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const pg = require(path.join(DIST, 'server/src/pg.js'));
const engineEvents = require(path.join(DIST, 'server/src/engineEvents.js'));
engineEvents.record = async () => ({ recorded: true });
const nr = require(path.join(DIST, 'server/src/nudgeRetry.js'));
let c = 0;
const ok = (m) => { c += 1; console.log('  ok  ' + m); };

// In-memory stand-in for the two tables.
const retries = new Map();
const attempts = [];
pg.query = async (sql, p = []) => {
  if (sql.includes('INSERT INTO engine_nudge_retries')) {
    retries.set(p[0], { retry_id: p[0], tool: p[1], agent: p[2], args: JSON.parse(p[3]), error: p[5], status: 'queued', attempts: 0, next_attempt_at: p[6], reason: null });
    return { rows: [], rowCount: 1 };
  }
  if (sql.includes("SET status = 'replaying'")) {
    const rows = [...retries.values()].filter((r) => r.status === 'queued' && r.next_attempt_at <= p[0]);
    for (const r of rows) { r.status = 'replaying'; r.attempts += 1; }
    return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
  }
  if (sql.includes('INSERT INTO engine_nudge_retry_attempts')) { attempts.push({ retry_id: p[0], attempt: p[1], outcome: p[2], reason: p[3], verdict: p[4] }); return { rows: [], rowCount: 1 }; }
  if (sql.includes("SET status = 'queued'")) { const r = retries.get(p[0]); Object.assign(r, { status: 'queued', args: JSON.parse(p[1]), error: p[2], next_attempt_at: p[3] }); return { rows: [], rowCount: 1 }; }
  if (sql.includes('SET status = $2')) { const r = retries.get(p[0]); Object.assign(r, { status: p[1], reason: p[2], next_attempt_at: null }); return { rows: [], rowCount: 1 }; }
  throw new Error('unexpected sql: ' + sql.slice(0, 60));
};

const answer = (results, extra = {}) => ({ ok: false, reason: 'slack_refused', sent_count: 0, failed_count: results.length, results, audit_id: 7, ...extra });
const fail = (id, error, role = 'recipient') => ({ recipient: id, user_id: id, role, ok: false, error });
const args = { recipients: ['U0AAAAAAA'], text: 'hello', requester_user_id: 'U0AEW3TBYH1', ask: { channel_id: 'C1', message_ts: '1.1' } };

(async () => {
  // classification and the allowlist
  assert.equal(nr.isTransient('ratelimited'), true);
  assert.equal(nr.isTransient('internal_error'), true);
  assert.equal(nr.isTransient('channel_not_found'), false);
  assert.equal(nr.isTransient('not_a_slack_user_id'), false);
  assert.equal(nr.isTransient(''), false);
  ok('only transient Slack errors are classed transient');
  assert.equal(nr.plan('post_file', args, answer([fail('U0AAAAAAA', 'ratelimited')])), null);
  ok('only send_nudge is on the allowlist');

  // what is saved
  assert.equal(nr.plan('send_nudge', args, answer([fail('U0AAAAAAA', 'channel_not_found')])), null);
  assert.equal(nr.plan('send_nudge', args, { ok: false, reason: 'awaiting_approval', results: [] }), null);
  assert.equal(nr.plan('send_nudge', args, { ok: false, reason: 'intent_mismatch' }), null);
  assert.equal(nr.plan('send_nudge', args, { ok: true, results: [] }), null);
  ok('a guard refusal, an approval wait, a non-transient error and a success save nothing');
  const mixed = nr.plan('send_nudge', { ...args, recipients: ['U0AAAAAAA', 'U0BBBBBBB'] }, answer([fail('U0AAAAAAA', 'ratelimited'), fail('U0BBBBBBB', 'user_not_found')]));
  assert.deepEqual(mixed.args.recipients, ['U0AAAAAAA']);
  assert.equal(mixed.args.ask.channel_id, 'C1');
  ok('a mixed failure keeps only the transient recipient, and the ask stays on the record');

  // backoff
  const t0 = new Date('2026-12-11T10:00:00Z');
  assert.equal(nr.dueAt(1, t0).toISOString(), '2026-12-11T10:02:00.000Z');
  assert.equal(nr.dueAt(2, t0).toISOString(), '2026-12-11T10:10:00.000Z');
  ok('backoff is 2 minutes, then 10');

  // capture then sweep: healed on the first replay
  const id1 = await nr.capture({ tool: 'send_nudge', agent: 'genie', args, answer: answer([fail('U0AAAAAAA', 'ratelimited')]), auditId: 7 });
  assert.match(id1, /^NR-\d+-[A-Z0-9]{4}$/);
  assert.equal(retries.get(id1).status, 'queued');
  assert.equal((await nr.sweep({ gate: async () => { throw new Error('must not run'); }, send: async () => { throw new Error('must not run'); } }, new Date())).length, 0);
  ok('a record is saved with an id, and nothing replays before its time');
  const later = new Date(Date.now() + 3 * 60_000);
  const gates = [];
  const healed = await nr.sweep({ gate: async (a, x) => { gates.push([a, x.ask.channel_id]); return { refusal: null, args: x }; }, send: async () => ({ ok: true, audit_id: 9 }) }, later);
  assert.equal(healed[0].outcome, 'healed_on_its_own');
  assert.deepEqual(gates, [['genie', 'C1']]);
  assert.equal(retries.get(id1).status, 'healed_on_its_own');
  assert.equal(attempts.filter((a) => a.retry_id === id1).length, 1);
  assert.equal(attempts.find((a) => a.retry_id === id1).outcome, 'healed_on_its_own');
  ok('the intent check runs again on the replay, and a delivered replay is healed_on_its_own with a trace row');

  // still transient: requeued once, then a person
  const id2 = await nr.capture({ tool: 'send_nudge', agent: 'bays', args, answer: answer([fail('U0AAAAAAA', 'internal_error')]) });
  const still = { gate: async (a, x) => ({ refusal: null, args: x }), send: async () => answer([fail('U0AAAAAAA', 'internal_error')]) };
  const r1 = await nr.sweep(still, new Date(Date.now() + 3 * 60_000));
  assert.equal(r1[0].outcome, 'requeued');
  assert.equal(retries.get(id2).status, 'queued');
  assert.equal((await nr.sweep(still, new Date(Date.now() + 4 * 60_000))).length, 0);
  const r2 = await nr.sweep(still, new Date(Date.now() + 30 * 60_000));
  assert.equal(r2[0].outcome, 'still_requires_human');
  assert.match(retries.get(id2).reason, /still failing after 2 replays/);
  assert.equal(attempts.filter((a) => a.retry_id === id2).length, 2);
  assert.equal((await nr.sweep(still, new Date(Date.now() + 90 * 60_000))).length, 0);
  ok('two bounded replays with backoff, then still_requires_human, one trace row each, and never a third');

  // a refused intent check ends it
  const id3 = await nr.capture({ tool: 'send_nudge', agent: 'genie', args, answer: answer([fail('U0AAAAAAA', 'ratelimited')]) });
  let sent = 0;
  const refused = await nr.sweep({ gate: async () => ({ refusal: { reason: 'intent_mismatch' }, args }), send: async () => { sent += 1; return { ok: true }; } }, new Date(Date.now() + 3 * 60_000));
  assert.equal(refused[0].outcome, 'still_requires_human');
  assert.equal(sent, 0);
  assert.match(retries.get(id3).reason, /intent check refused/);
  ok('an intent-check refusal is never replayed around');

  // a non-transient failure on the replay goes to a person at once
  const id4 = await nr.capture({ tool: 'send_nudge', agent: 'genie', args, answer: answer([fail('U0AAAAAAA', 'ratelimited')]) });
  const hard = await nr.sweep({ gate: async (a, x) => ({ refusal: null, args: x }), send: async () => answer([fail('U0AAAAAAA', 'user_not_found')], { message: 'user_not_found' }) }, new Date(Date.now() + 3 * 60_000));
  assert.equal(hard[0].outcome, 'still_requires_human');
  assert.match(retries.get(id4).reason, /non-transient/);
  ok('a non-transient failure on a replay goes to a person at once');

  // the Pilot 1 guardrail holds on a replay
  const id5 = await nr.capture({ tool: 'send_nudge', agent: 'genie', args: { ...args, recipients: ['U0AF011R821'] }, answer: answer([fail('U0AF011R821', 'ratelimited')]) });
  let sent5 = 0;
  const g = await nr.sweep({ gate: async (a, x) => ({ refusal: null, args: x }), send: async () => { sent5 += 1; return { ok: true }; } }, new Date(Date.now() + 3 * 60_000));
  assert.equal(g.find((x) => x.retry_id === id5).outcome, 'still_requires_human');
  assert.equal(sent5, 0);
  assert.match(retries.get(id5).reason, /guardrail/);
  ok('no automatic replay to Jegan or Kavin (the nudge sweep guardrail)');

  console.log(`\n${c} checks passed (proof type: test_forced)`);
})().catch((e) => { console.error(e); process.exit(1); });
