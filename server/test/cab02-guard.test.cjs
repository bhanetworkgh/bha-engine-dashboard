/**
 * The CAB-02 fuse doctrine guard (29 Dec 2026). The pure rules always run; the database half needs a local _test
 * database. Slack is stood in for: nothing leaves this machine.
 * Run with:  npm run test:cab02-guard
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const g = D('cab02Guard.js');
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const r = (at, device_id = 'cab02_dht') => ({ at, device_id });
const link = 'https://bayshorizonnetwork.slack.com/archives/C0BN30RU3UK/p1798600000000000';

assert.equal(g.fitted(`fitted, ${link}`), true);
assert.equal(g.fitted('EV-1798000000000-AB12'), true);
for (const v of ['', null, 'yes', 'fitted 17 Jan', `not fitted yet ${link}`, `planned: ${link}`]) assert.equal(g.fitted(v), false, String(v));
ok('a fit counts only with a link or EV id, never with "not" or "planned" beside it');

const bench = g.benchSpan(`${link} until 2027-01-01T00:00:00Z`);
assert.equal(bench.from, 1798600000000);
assert.equal(g.benchSpan(link), null);
assert.equal(g.benchSpan('on the bench until 2027-01-01T00:00:00Z'), null);
assert.equal(g.judge([r('2026-12-31T00:00:00Z')], bench, null).alert, null);
assert.equal(g.judge([r(new Date(bench.from - 1000).toISOString())], bench, null).alert, 'new');
ok('a dry-bench post covers only the time after it was posted, up to its own end');

assert.equal(g.judge([r('2026-12-29T16:44:10Z')], null, null).alert, null);
const a = g.judge([r('2026-12-29T19:00:00Z'), r('2026-12-29T18:00:00Z')], null, null);
assert.equal(a.alert, 'new');
assert.equal(a.first, '2026-12-29T18:00:00Z');
const more = g.judge([r('2026-12-29T19:10:00Z')], null, a.episode);
assert.equal(more.alert, null);
assert.equal(g.judge([r('2026-12-29T20:00:00Z')], null, more.episode).alert, 'new');
assert.equal(g.judge([r('2026-12-30T01:05:00Z')], null, { ...a.episode, last: '2026-12-30T01:00:00Z' }).alert, 'reminder');
ok('one alert per power episode, a new one after 30 minutes of silence, a reminder every 6 hours');

assert.equal(g.hasPhoto({ files: [{ mimetype: 'image/jpeg' }] }), true);
for (const m of [null, {}, { files: [] }, { files: [{ mimetype: 'application/pdf' }] }]) assert.equal(g.hasPhoto(m), false);
assert.match(g.words(g.judge([r('2026-12-31T00:00:00Z')], null, null), 'The declared dry-bench post has no photo.').line, /has no photo/);
ok('a dry-bench post counts only when it carries a picture, and the alert says why it did not');

const url = process.env.DATABASE_URL || '';
if (!/^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url)) {
  console.log(`SKIPPED the database half: DATABASE_URL is not a local _test database. ${n} pure checks passed.`);
  process.exit(process.env.CI ? 1 : 0);
}

(async () => {
  delete process.env.DASHBOARD_INBOUND_KEY;
  process.env.SLACK_BAYS_BOT_TOKEN = 'test';
  const posts = [];
  let slackUp = false;
  global.fetch = async (u, o) => {
    if (!String(u).includes('slack.com')) throw new Error('no network in this test: ' + u);
    posts.push(JSON.parse(o.body));
    return new Response(JSON.stringify(slackUp ? { ok: true, ts: '1.1' } : { ok: false, error: 'channel_not_found' }), { status: 200 });
  };
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const [QA, MX, Q9] = g.RULE.loops;
  await query(`DELETE FROM engine_loops WHERE natural_id = ANY($1)`, [g.RULE.loops]);
  await query(`DELETE FROM engine_events WHERE dedupe_key LIKE 'cab02:%' OR event_type = $1`, [g.RULE.class]);
  await query(`DELETE FROM meta WHERE key = 'cab02_guard.state'`);
  await query(`DELETE FROM engine_monitoring_windows WHERE farm_id = 'farm-x'`);
  await query(`DELETE FROM engine_vfarm_readings WHERE device_id LIKE 'cab02%'`);
  await query(`DELETE FROM engine_vfarm_devices WHERE device_id LIKE 'cab02%'`);
  const engineWrite = D('engineWrite.js');
  for (const id of g.RULE.loops) {
    await engineWrite.postRecord('loops', { record_id: null, builder_id: 'kavin', fields: { loop_id: id, What: 'CAB-02 test loop', Status: 'Open', lane_tag: 'VFARM_HARDWARE' } }, { endpoint: 'test', method: 'POST', key_label: 'test', t0: Date.now() });
  }
  await query(`INSERT INTO engine_vfarm_devices (device_id, farm_id, fields, snapshot_at) VALUES ('cab02_dht', 'farm-x', '{}'::jsonb, now())`);
  const log = async (id) => (await query(`SELECT fields->'decision_log' AS l FROM engine_loops WHERE natural_id = $1`, [id])).rows[0].l ?? [];
  const reading = (at) => query(`INSERT INTO engine_vfarm_readings (farm_id, device_id, metric, value, read_at) VALUES ('farm-x', 'cab02_dht', 'temperature', 27, $1)`, [at]);

  let out = await g.run();
  assert.equal(out.alert, null);
  const w = (await query(`SELECT * FROM engine_monitoring_windows WHERE set_by = 'cab02-guard'`)).rows;
  assert.equal(w.length, 1);
  assert.deepEqual(w[0].devices, ['cab02*']);
  await g.run();
  assert.equal((await query(`SELECT count(*)::int AS c FROM engine_monitoring_windows WHERE set_by = 'cab02-guard'`)).rows[0].c, 1);
  ok('with nothing reporting it alerts nobody and keeps one planned window on cab02*');

  await query(`UPDATE engine_monitoring_windows SET set_by = 'U0AEW3TBYH1' WHERE window_id = $1`, [w[0].window_id]);
  await g.run();
  assert.equal((await query(`SELECT count(*)::int AS c FROM engine_monitoring_windows WHERE farm_id = 'farm-x' AND ended_at IS NULL`)).rows[0].c, 1);
  ok('a window a person already set on cab02* is kept, not doubled');

  await reading(new Date().toISOString());
  out = await g.run();
  assert.equal(out.alert, 'new');
  assert.match(out.errors.join(' '), /not posted/);
  for (const id of g.RULE.loops) assert.equal((await log(id)).length, 1, id);
  ok('a report is written on QA64, MX6S and 940Q, and a refused post is an error, not a quiet pass');

  slackUp = true;
  posts.length = 0;
  out = await g.run();
  assert.deepEqual(out.errors, []);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].thread_ts, g.RULE.thread);
  assert.match(posts[0].text, /U0BNQGG020Y.*safety violation.*cab02_dht/s);
  for (const id of g.RULE.loops) assert.equal((await log(id)).length, 1, id);
  ok('the next pass posts in the QA64 thread and writes nothing twice');

  out = await g.run();
  assert.equal(out.alert, null);
  assert.equal(posts.length, 1);
  ok('the same report never alerts again');

  posts.length = 0;
  const d = await g.drill();
  assert.equal(d.on_rack_forced.violation, true);
  assert.equal(d.on_rack_forced.proof_type, 'test_forced');
  assert.match(d.on_rack_forced.would_write, /SAFETY VIOLATION/);
  assert.equal(posts.length, 0);
  for (const id of g.RULE.loops) assert.equal((await log(id)).length, 1, id);
  ok('the drill judges a forced on-rack report without posting, writing a loop or storing a reading');

  const mx = async () => (await query(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1`, [MX])).rows[0];
  const patch = async (fields) => engineWrite.patchRecord('loops', (await mx()).id, fields, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() }, MX);
  const postTs = `${Math.floor(Date.now() / 1000) - 60}.000000`;
  await patch({ cab02_dry_bench: `https://bayshorizonnetwork.slack.com/archives/C0BN30RU3UK/p${postTs.replace('.', '')} until 2099-01-01T00:00:00Z` });
  let files = [];
  const stub = global.fetch;
  global.fetch = async (u, o) => (String(u).includes('conversations.replies') ? new Response(JSON.stringify({ ok: true, messages: [{ ts: postTs, files }] }), { status: 200 }) : stub(u, o));
  posts.length = 0;
  await query(`DELETE FROM meta WHERE key = 'cab02_guard.state'`);
  await query(`DELETE FROM engine_events WHERE dedupe_key LIKE 'cab02:%'`);
  out = await g.run();
  assert.equal(out.alert, 'new');
  assert.match(posts[0].text, /has no photo/);
  files = [{ mimetype: 'image/jpeg' }];
  await reading(new Date(Date.now() + 500).toISOString());
  await query(`DELETE FROM engine_vfarm_readings WHERE device_id LIKE 'cab02%' AND read_at < $1`, [new Date(Date.now() - 30_000).toISOString()]);
  out = await g.run();
  assert.equal(out.alert, null);
  assert.equal(out.reports, 0);
  global.fetch = stub;
  ok('a bench post with no photo lifts nothing; the same post with a photo does');

  const row = await mx();
  await engineWrite.patchRecord('loops', row.id, { cab02_f2_f3_fitted: link }, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() }, MX);
  await reading(new Date(Date.now() + 1000).toISOString());
  out = await g.run();
  assert.equal(out.state, 'fitted');
  assert.equal(out.alert, null);
  assert.equal((await query(`SELECT count(*)::int AS c FROM engine_monitoring_windows WHERE farm_id = 'farm-x' AND ended_at IS NULL`)).rows[0].c, 0);
  ok('once the fit is on MX6S it stops flagging and ends its planned window');

  await getPool().end();
  console.log(`cab02-guard: ${n} checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
