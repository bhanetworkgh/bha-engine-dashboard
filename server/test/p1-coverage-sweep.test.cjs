/**
 * The daily P1 coverage sweep (31 Dec 2026, BKZY). The pure rules always run; the database half needs a local _test
 * database. Slack is stood in for: nothing leaves this machine.
 * Run with:  npm run test:p1-coverage-sweep
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const WITH_DB = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!WITH_DB) {
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'pg' ? require('./_pg-stub.cjs') : load.call(this, request, ...rest);
  };
}
delete process.env.QUOTA_ALERT_CHANNEL;
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const s = D('p1CoverageSweep.js');
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

assert.equal(s.ownerOf('U0AF011R821'), 'U0AF011R821');
assert.equal(s.ownerOf(null), s.RULE.steward);
assert.equal(s.ownerOf('Jegan'), s.RULE.steward);
assert.match(s.summaryText({ day: '2027-01-01', marked: 3, watches: [] }), /3 loops marked P1, 0 with no milestone or exemption\. Nothing to flag\./);
assert.match(s.summaryText({ day: '2027-01-01', marked: 3, watches: [{ loop_id: 'LOOP-1', owner: 'U0AF011R821', watch_id: 'DW-1', created: true }] }), /LOOP-1: Jegan, governance watch DW-1 \(opened today\)/);
ok('the owner is the assignee or the steward, and the post says clean or names each gap and its watch');

(async () => {
  if (!WITH_DB) {
    console.log(`SKIPPED the database half: DATABASE_URL is not a local _test database. ${n} pure checks passed.`);
    process.exit(0);
  }
  const { migrate } = D('migrations.js');
  const { query, getPool } = D('pg.js');
  await migrate();
  const LOOP = 'LOOP-1700000000001-SWEP';
  const clean = async () => {
    await query(`DELETE FROM engine_events WHERE event_type IN ('p1_coverage_sweep','p1_coverage_sweep_failed')`);
    await query(`DELETE FROM engine_decision_watches WHERE record_id = $1`, [LOOP]);
    await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [LOOP]);
  };
  await clean();
  await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', $2::jsonb, 'engine', now()::text, now()::text)`, [LOOP, JSON.stringify({ loop_id: LOOP, Status: 'Open', Priority: 'P1', What: 'sweep test', 'Assignee Slack User ID': 'U0AF011R821' })]);
  const posts = [];
  const post = async (channel, text) => { posts.push({ channel, text }); return { ok: true }; };
  const day1 = new Date('2027-01-01T01:00:00Z');

  const dry = await s.run(day1, { dry_run: true, post });
  assert.ok(dry.ok && dry.uncovered.includes(LOOP));
  assert.equal(posts.length, 0);
  ok('a dry run lists the gap and writes nothing');

  const refused = await s.run(day1, { post: async () => ({ ok: false, error: 'channel_not_found' }) });
  assert.equal(refused.ok, false);
  assert.equal((await query(`SELECT 1 FROM engine_events WHERE event_type = 'p1_coverage_sweep'`)).rows.length, 0);
  ok('a refused post leaves the day unswept');

  const first = await s.run(day1, { post });
  const mine = first.watches.find((w) => w.loop_id === LOOP);
  assert.ok(first.ok && mine && mine.owner === 'U0AF011R821' && !mine.created, 'the retry reuses the watch the refused try opened');
  const w = await query(`SELECT auto_key, created_via, status FROM engine_decision_watches WHERE record_id = $1`, [LOOP]);
  assert.deepEqual(w.rows, [{ auto_key: `p1gov:${LOOP}`, created_via: 'p1-coverage-sweep', status: 'watching' }]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, 'C0ASMPYQLG3');
  assert.match(posts[0].text, new RegExp(mine.watch_id));
  assert.equal((await s.run(day1, { post })).already, true);
  assert.equal(posts.length, 1);
  ok('one watch per loop, one post and one event per day');

  await query(`UPDATE engine_decision_watches SET status = 'cancelled' WHERE record_id = $1`, [LOOP]);
  const second = await s.run(new Date('2027-01-02T01:00:00Z'), { post });
  assert.ok(second.watches.find((x) => x.loop_id === LOOP).created);
  ok('a gap that is still there after its watch was closed is watched again');

  const bad = await s.run(new Date('2027-01-03T01:00:00Z'), { post, read: async () => { throw new Error('read down'); } });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /read down/);
  assert.equal((await query(`SELECT 1 FROM engine_events WHERE dedupe_key = 'p1_coverage_sweep:2027-01-03'`)).rows.length, 0);
  ok('a failed read is never a swept day');

  await clean();
  await getPool().end();
  console.log(`p1-coverage-sweep: all ${n} checks passed.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
