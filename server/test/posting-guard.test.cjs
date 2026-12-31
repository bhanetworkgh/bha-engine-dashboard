/*
 * The engine-doctrine posting guard (31 Dec 2026, Jason in C0C24D5PZQE). Part 1 is pure; part 2 runs against a
 * throwaway database (DATABASE_URL on localhost, name ending _test) with Slack stood in.
 *
 * Run with:  npm run test:posting-guard
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
process.env.DATABASE_URL = url || 'postgres://x@localhost/x';
delete process.env.POSTING_GUARD_WAKE;
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const load = (m) => require(path.join(DIST, 'server/src', m));
const pg = load('postingGuard.js');
let n = 0;
const ok = (x) => console.log(`  ok ${++n} ${x}`);

const G = '<@U0ADAEB9JTH>';
const D = 'U0AEW3TBYH1';
const J = '<@U0A9V97949F>';
const msg = (text, over = {}) => ({ user: D, text, ...over });
const out = (text, over) => pg.classify(msg(text, over)).outcome;

// Shaped on real messages of 30 and 31 Dec 2026.
const PAY_HOLDS = `${J} the condition-sliced pay holds are live on the dashboard (PR 243). The writer is off.\nTo turn the writer on, send a message here with the line \`PAY HOLD WRITER ON\` and tag Genie.`;
assert.equal(out(PAY_HOLDS), pg.VIOLATION);
ok('a control instruction addressed to a person first is a violation');
assert.equal(out(`${G}, lock this doctrine for pay holds: a hold must never release without proof.`), null);
assert.equal(out(`${G} ${J}\nThe guard must never post twice.`), null);
ok('a message that opens with @Genie is not flagged');
assert.equal(out(`${J} from now on the close check must refuse a loop with no proof. ${G} log this.`), pg.VIOLATION);
assert.equal(out('PAY HOLD WRITER ON'), pg.VIOLATION);
ok('a trailing tag does not count, and a bare control line is flagged');
assert.equal(out('Genie, hold the writer until Monday.'), pg.VIOLATION);
ok('Genie named without the tag, as an instruction, is flagged');
assert.equal(out(`> The writer must never run without Jason.\nThat was the old line.`), pg.NOT_FLAGGED);
assert.equal(out('The pay hold evaluator was deployed and the writer has been off since.'), pg.NOT_FLAGGED);
ok('quotes and reports are silent');
assert.equal(out('I think the guard should look at the second channel too.'), pg.REVIEW);
assert.equal(pg.classify(msg('I think the guard should look at it.')).decision, 'hold');
ok('an unsure one is held for a person, not acted on');
assert.equal(out('<@U0AF011R821> attach the invoice and the photos to ZKO4 by Wed 6 Jan.'), null);
assert.equal(out('<@U0BKAVIN> approved: the tomato rack moves to the Rack PCB. The pump must stay unplugged.'), null);
assert.equal(out(PAY_HOLDS, { bot_id: 'B1' }), null);
ok('builder work orders and bot posts are not judged');
const r = pg.reminderText(D, `${J} the writer must never run`, 'https://x');
assert.equal((r.match(/<@U0ADAEB9JTH>/g) || []).length, 1);
assert.ok(!r.includes(J));
ok('the reminder re-tags nobody inside the quoted lines');

async function main() {
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
    console.log(`\n${n} checks passed (part 2 skipped: DATABASE_URL is not a local _test database)`);
    return;
  }
  await load('migrations.js').migrate();
  const { query, getPool } = load('pg.js');
  await query('TRUNCATE engine_posting_events RESTART IDENTITY').catch(() => undefined);
  await query(`DELETE FROM meta WHERE key LIKE 'posting_guard.%'`);
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'posting_guard%'`);
  process.env.POSTING_GUARD_CHANNELS = 'C0TEST';
  const t = Math.floor(Date.now() / 1000) + 5;
  const parent = { ts: `${t - 86400}.000100`, user: D, text: 'The writer must never run.', latest_reply: `${t + 2}.000100` };
  const reply = { ts: `${t + 2}.000100`, thread_ts: parent.ts, user: D, text: PAY_HOLDS };
  const reminders = [];
  const woken = [];
  let fail = false;
  const deps = {
    history: async () => (fail ? { ok: false, error: 'ratelimited' } : { ok: true, messages: [parent] }),
    replies: async () => ({ ok: true, messages: [parent, reply] }),
    remind: async (c, th, text) => (reminders.push({ c, th, text }), { ok: true }),
    wake: async (c, th) => (woken.push(th), { ok: true }),
    now: () => (t + 10) * 1000,
  };
  let s = await pg.sweep(deps);
  assert.equal(s.violations, 1);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].th, parent.ts);
  assert.equal(woken.length, 0);
  ok('a reply is found, logged once and reminded in its thread; history before the guard is not judged');
  await query(`DELETE FROM meta WHERE key LIKE 'posting_guard.cursor.%'`);
  s = await pg.sweep(deps);
  assert.equal(s.violations, 0);
  assert.equal(reminders.length, 1);
  ok('the same message read again gives no second row or reminder');
  await assert.rejects(query('UPDATE engine_posting_events SET author = $1', ['x']), /append-only/);
  await assert.rejects(query('DELETE FROM engine_posting_events'), /append-only/);
  ok('the events cannot be rewritten');
  fail = true;
  s = await pg.sweep(deps);
  assert.equal(s.failed.length, 1);
  const view = await pg.read();
  assert.equal(view.channels[0].ok, false);
  assert.deepEqual([view.counts[0].name, view.counts[0].violations, view.wake], ['Destiny', 1, 'off']);
  ok('a channel that cannot be read is named in the audit view, with per-person counts');
  await getPool().end();
  console.log(`\n${n} checks passed`);
}
main().catch((e) => { console.error(e); process.exit(1); });
