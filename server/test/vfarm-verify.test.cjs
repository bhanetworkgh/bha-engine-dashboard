/**
 * verify_vfarm_deploy (LOOP-1797861489159-3ACF, 23 Dec 2026). Part 1: both legs against GitHub and vFarm stand-ins, no
 * network and no database. Part 2 runs the tool against a LOCAL _test database: the evidence record, the audit line, and
 * nothing saved when a leg could not be read.
 * Run with:  npm run test:vfarm-verify   (part 2 needs DATABASE_URL)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
process.env.GITHUB_READ_TOKEN = 'gh-test';
process.env.VFARM_VERIFY_KEY = 'vfk_test_secret_value';
const vv = require(path.join(DIST, 'server/src', 'vfarmVerify.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const SHA = '0d6f31973d89c8e1ff1162fb3b9ae1f623661c8c';
const NOW = '4159830ddd6b0a71b1c55cffa44fee2dc6791775';
const DESTINY = 'U0AEW3TBYH1';
const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
const ciRun = { id: 45990756619, name: 'Deploy', head_sha: SHA, status: 'completed', conclusion: 'success', created_at: '2026-11-27T11:28:28Z', html_url: 'https://x', workflow_id: 1 };
// Longer than the 30,000 characters one GitHub read returns, as the real deploy is.
const jobs = Array.from({ length: 15 }, (_, i) => ({ name: `job ${i}`, conclusion: 'success', url: 'u'.repeat(3000), steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Backend suite', conclusion: 'success' }] }));
const farmRun = (o = {}) => ({ schema: 'vfarm.ops.verify_stats.v1', run_id: 'VR-1', audit_id: 2, commit: SHA, running_sha: NOW, commit_matches: false, freshness: { age_minutes: 6, missing_days: [], ok: true }, sweep: [{ sensor_id: 'rack1_ph', window: '30d', status: 200, latency_ms: 225 }, { sensor_id: 'rack1_ph', window: '90d', status: 200, latency_ms: 49 }], ok: true, ...o });

/** One stand-in for GitHub and vFarm; `o` changes one answer. */
function world(o = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    url = String(url);
    calls.push({ url, headers: init.headers || {}, method: init.method, redirect: init.redirect });
    if (url.includes('api.github.com')) {
      if (o.github) return json({ message: 'no' }, o.github);
      if (url.includes('/jobs')) return json({ total_count: o.total ?? jobs.length, jobs });
      if (url.includes('/actions/runs')) return json({ workflow_runs: o.runs ?? [ciRun] });
      if (url.includes('/compare/')) return json({ status: o.compare ?? 'ahead', ahead_by: 190 });
      if (url.includes('/commits/')) return json({ sha: SHA });
    }
    if (url.includes('/stats/runs/')) return json(o.back ?? farmRun(o.farm), o.backStatus ?? 200);
    if (url.includes('/ops/verify/stats')) return o.farmStatus ? json(o.farmBody ?? { detail: 'no' }, o.farmStatus) : json(farmRun(o.farm));
    throw new Error(`unexpected call ${url}`);
  };
  return { f, calls };
}
const legs = async (o) => {
  const w = world(o);
  const a = await vv.readLegA(SHA, w.f);
  const b = await vv.readLegB({ sha: SHA, farm: 'v-farm', sensors: [], on_behalf_of: DESTINY }, w.f);
  const build = b.readable ? await vv.runningBuild(SHA, b.run.running_sha, w.f) : null;
  return { a, b, build, c: vv.combine(a, b, build), calls: w.calls };
};

(async () => {
  let r = await legs();
  assert.equal(r.c.verification, 'verified');
  assert.equal(r.a.runs[0].jobs.length, 15);
  assert.deepEqual(r.a.runs[0].jobs[0].steps[1], { name: 'Backend suite', conclusion: 'success' });
  assert.ok(r.calls.filter((c) => c.url.includes('/jobs')).length > 1, 'a long answer is read in parts');
  ok('both legs read and passed is verified, with every job step, past the 30,000-character cut');
  assert.equal(r.b.run.commit_matches, false);
  assert.equal(r.build.contains_commit, true);
  ok('a later running build that contains the commit is not a fault');
  const farmCalls = r.calls.filter((c) => !c.url.includes('api.github.com'));
  assert.ok(farmCalls.every((c) => c.headers['x-farm-key'] === 'vfk_test_secret_value' && c.headers['x-on-behalf-of'] === DESTINY && c.method === 'GET' && c.redirect === 'error'));
  assert.ok(r.calls.filter((c) => c.url.includes('api.github.com')).every((c) => !JSON.stringify(c.headers).includes('vfk_')));
  assert.ok(!JSON.stringify([r.a, r.b, r.c]).includes('vfk_'));
  ok('the key goes to vFarm only, by GET, and is in no answer');

  assert.equal((await legs({ compare: 'diverged' })).c.verification, 'failed');
  assert.equal((await legs({ farm: { ok: false } })).c.verification, 'failed');
  assert.equal((await legs({ runs: [{ ...ciRun, conclusion: 'failure' }] })).c.verification, 'failed');
  assert.equal((await legs({ runs: [] })).c.verification, 'failed');
  ok('a leg that was read and did not pass is failed, never verified');

  for (const [o, leg, why] of [
    [{ github: 403 }, 'A', 'not_authorised'], [{ total: 16 }, 'A', 'jobs_incomplete'],
    [{ farmStatus: 401 }, 'B', 'not_authorised'], [{ farmStatus: 429, farmBody: { last_run_id: 'VR-0' } }, 'B', 'rate_limited'],
    [{ farmStatus: 500 }, 'B', 'upstream_error'], [{ backStatus: 404 }, 'B', 'read_back_failed'],
    [{ back: farmRun({ ok: false }) }, 'B', 'read_back_differs'], [{ farm: { commit: NOW } }, 'B', 'wrong_commit'],
    [{ farm: { audit_id: undefined } }, 'B', 'unexpected_answer'],
  ]) {
    r = await legs(o);
    assert.equal(r.c.verification, 'builder_verified', why);
    assert.deepEqual(r.c.unread_legs, [leg], why);
    assert.equal((leg === 'A' ? r.a : r.b).reason, why);
    assert.ok(r.c.says.startsWith('Not independently verified') && r.c.says.includes(`Leg ${leg}`));
  }
  ok('a leg that could not be read is builder_verified and named');
  const held = process.env.VFARM_VERIFY_KEY;
  delete process.env.VFARM_VERIFY_KEY;
  r = await legs();
  assert.equal(r.b.reason, 'not_configured');
  assert.ok(!r.calls.some((c) => c.url.includes('/ops/verify')));
  process.env.VFARM_VERIFY_KEY = held;
  ok('with no key vFarm is not called and the answer says so');

  const url = process.env.DATABASE_URL || '';
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
    console.log(`\n${n} checks passed (part 2 skipped: DATABASE_URL is not a local _test database)`);
    return;
  }
  const { migrate } = require(path.join(DIST, 'server/src', 'migrations.js'));
  const { query, closePool } = require(path.join(DIST, 'server/src', 'pg.js'));
  const tools = require(path.join(DIST, 'server/src/mcp', 'tools.js'));
  const real = globalThis.fetch;
  try {
    await migrate();
    await query('TRUNCATE engine_evidence');
    assert.equal(tools.toolByName('verify_vfarm_deploy', 'read'), null);
    const tool = tools.toolByName('verify_vfarm_deploy', 'write');
    const call = async (o, args = {}) => {
      const w = world(o);
      globalThis.fetch = w.f;
      return { out: await tool.handler({ sha: '0d6f3197', farm_id: 'v-farm', loop_id: 'LOOP-1797861489159-3ACF', requester_user_id: DESTINY, ...args }, { access: 'write', agent: 'bays' }), calls: w.calls };
    };
    const count = async () => Number((await query('SELECT count(*) AS n FROM engine_evidence')).rows[0].n);
    const { out } = await call();
    assert.equal(out.ok, true, out.message);
    assert.equal(out.verification, 'verified');
    const row = (await query('SELECT * FROM engine_evidence WHERE evidence_id = $1', [out.evidence_id])).rows[0];
    assert.equal(row.proof_type, 'live_natural');
    assert.equal(row.loop_id, 'LOOP-1797861489159-3ACF');
    const stored = JSON.parse(row.text);
    assert.deepEqual([stored.audit_id, stored.run_id, stored.commit, stored.checked_at], [out.audit_id, 'VR-1', SHA, out.checked_at]);
    const audit = (await query('SELECT outcome, natural_id FROM engine_mcp_writes WHERE id = $1', [out.audit_id])).rows[0];
    assert.deepEqual([audit.outcome, audit.natural_id], ['created', out.evidence_id]);
    ok('one call saves one evidence record holding the run id, the time and the audit id');
    const second = await call();
    assert.equal(second.out.ok, true, second.out.message);
    assert.equal(await count(), 2);
    ok('a later run of the same commit is its own record');
    const lost = await call({ farmStatus: 401 });
    assert.equal(lost.out.ok, false);
    assert.equal(lost.out.verification, 'builder_verified');
    assert.equal(await count(), 2);
    const dry = await call({}, { dry_run: true });
    assert.equal(dry.out.leg_a.readable, true);
    assert.ok(!dry.calls.some((c) => c.url.includes('/ops/verify')));
    for (const [args, why] of [[{ sha: '179' }, 'bad_sha'], [{ requester_user_id: '' }, 'requester_required'], [{ farm_id: 'a b' }, 'bad_farm'], [{ loop_id: '3ACF' }, 'bad_loop_id']]) {
      const x = await call({}, args);
      assert.equal(x.out.reason, why);
      assert.equal(x.calls.length, 0);
    }
    assert.equal(await count(), 2);
    ok('nothing is saved when a leg could not be read, on a dry run, or on a refusal');
    console.log(`\n${n} checks passed: verify_vfarm_deploy database half ran`);
  } finally {
    globalThis.fetch = real;
    await query('TRUNCATE engine_evidence').catch(() => undefined);
    await closePool();
  }
})().catch((e) => { console.error(e); process.exit(1); });
