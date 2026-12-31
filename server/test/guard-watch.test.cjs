/**
 * The guard-change watcher (31 Dec 2026, guardWatch.ts). Pure: which files make a guard change, what names a pull
 * request, and what is owed. With a local `_test` database: one post per change however often it runs, nothing
 * posted for other code or a change Genie recorded first, a refused post retried, and the watch closed only on all
 * four records. No network either way.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const URL_ = process.env.DATABASE_URL || '';
const WITH_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(URL_) && /_test(\?|$)/.test(URL_);
if (!WITH_DB) {
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'pg' ? require('./_pg-stub.cjs') : load.call(this, request, ...rest);
  };
}
const ROOT = path.join(__dirname, '../..');
const g = require(path.join(process.env.SERVER_DIST || path.join(ROOT, 'server-dist'), 'server/src/guardWatch.js'));
let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`  ok  ${name}`);
};
const D = 'bha-engine-dashboard';

assert.deepEqual(g.guardFiles(D, [{ filename: 'server/src/p1Claim.ts' }, { filename: 'server/src/cab02Guard.ts' }, { filename: 'server/src/loopClosure.ts' }, { filename: 'server/src/google.ts' }, { filename: 'server/test/p1-guards.test.cjs' }]), ['server/src/p1Claim.ts', 'server/src/cab02Guard.ts', 'server/src/loopClosure.ts']);
ok('dedicated guard and close-check files count, tests and other files do not');

assert.deepEqual(g.guardFiles(D, [{ filename: 'server/src/intentCheck.ts', patch: "@@\n+      return { ok: false, reason: 'outcome_mismatch' };" }]), ['server/src/intentCheck.ts']);
assert.deepEqual(g.guardFiles(D, [{ filename: 'server/src/decisionWatch.ts', patch: '@@\n+  const dated = checkpoints.length;' }]), []);
ok('a shared file counts only when a refusal line changed');

assert.deepEqual(g.guardFiles('genie', [{ filename: 'src/context/l0Lock.ts' }, { filename: 'src/context/genieRules.ts' }, { filename: 'src/context/l0Lock.test.ts' }]), ['src/context/l0Lock.ts']);
ok('genie guard files by name');

assert.equal(g.namesPr('Recorded PR 242 (Destiny)', D, 242), true);
assert.equal(g.namesPr('https://github.com/bhanetworkgh/bha-engine-dashboard/pull/242', D, 242), true);
assert.equal(g.namesPr('PR 2421', D, 242), false);
assert.equal(g.namesPr('genie PR 212', D, 212), false);
assert.equal(g.namesPr('genie PR 212', 'genie', 212), true);
assert.equal(g.namesPr('PR 212', 'genie', 212), false);
ok('a pull request is named exactly, and genie and dashboard numbers are not mixed');

const at = (h) => new Date(`2027-01-01T${h}:00:00Z`);
const merged = '2027-01-01T12:00:00Z';
const none = { sop: null, memory: null, loop: null, proof: null, loop_id: null };
assert.deepEqual(g.judge({ ...none, sop: at('10'), memory: at('10'), loop: at('11') }, merged), { first: true, missing: [] });
assert.equal(g.judge(none, merged).missing.length, 4);
assert.deepEqual(g.judge({ ...none, sop: at('13'), memory: at('13'), loop: at('13') }, merged), { first: false, missing: ['proof-pack EV record'] });
assert.deepEqual(g.judge({ ...none, sop: at('10'), memory: at('13') }, merged).missing, ['Genie loop entry', 'proof-pack EV record']);
ok('through Genie first needs all three before the merge; after it, the proof too');

assert.match(g.flagText({ repo: D, number: 9, title: 'T', merged_at: merged, created_at: merged }, ['a.ts'], ['Genie SOP entry']), /PR 9.*\n.*\nOwed: Genie SOP entry/s);
ok('the flag says what is owed');

(async () => {
  if (!WITH_DB) {
    console.log(`guard watch: ${passed} checks passed (database half skipped: no local _test DATABASE_URL)`);
    return;
  }
  const req = (m) => require(path.join(process.env.SERVER_DIST || path.join(ROOT, 'server-dist'), 'server/src', m));
  delete process.env.SLACK_BAYS_BOT_TOKEN;
  const { migrate } = req('migrations.js');
  const { query } = req('pg.js');
  await migrate();

  const n = Math.floor(Math.random() * 800000) + 100000;
  const pr = (number, title) => ({ repo: D, number, title, merged_at: '2027-01-01T12:00:00Z', created_at: '2027-01-01T09:00:00Z' });
  const prs = [pr(n, 'not a guard'), pr(n + 1, 'guard, not recorded'), pr(n + 2, 'guard, Genie first'), { ...pr(n + 3, 'before the rule'), merged_at: '2026-12-31T10:00:00Z' }];
  const posts = [];
  let refuse = true;
  const sops = new Map();
  const deps = {
    merged: async (repo) => (repo === D ? prs : []),
    files: async (_repo, number) => [{ filename: number === n ? 'server/src/google.ts' : 'server/src/p1Claim.ts' }],
    sopText: async (id) => sops.get(id) ?? '',
    post: async (channel, text) => {
      if (refuse) return { ok: false, error: 'Genie could not be reached' };
      posts.push(text);
      return { ok: true, channel, ts: `${Math.floor(Date.now() / 1000)}.${posts.length}00100` };
    },
  };
  const genie = async (number, at) => {
    const sop = `sop-${number}`;
    sops.set(sop, `section: PR ${number}`);
    const write = (tool, natural, args) => query(`INSERT INTO engine_mcp_writes (at, tool, arguments, digest, outcome, agent, natural_id, dry_run) VALUES ($1, $2, $3::jsonb, 'guard-watch-test', 'updated', 'genie', $4, false)`, [at, tool, JSON.stringify(args), natural]);
    await write('append_sop', sop, { section: 'n characters' });
    await write('update_record', `LOOP-${number}-TEST`, { append: { decision_log: `PR ${number} recorded` } });
    await query(`INSERT INTO engine_shared_memory (id, note, written_by, created_at) VALUES ($1, $2, 'genie', $3)`, [`MEM-${number}`, `PR ${number} recorded`, at]);
  };
  const mine = async (number) => (await query(`SELECT event_type, detail FROM engine_events WHERE subject_id = $1 ORDER BY id`, [`${D}#${number}`])).rows;
  await genie(n + 2, '2027-01-01T11:00:00Z');

  await g.run(deps);
  assert.equal(posts.length, 0);
  assert.equal((await mine(n + 1)).length, 0, 'the claim is given back');
  ok('a refused post flags nothing and is tried again');

  refuse = false;
  await g.run(deps);
  await g.run(deps);
  assert.equal(posts.length, 1, 'one post for one change, however often it runs');
  assert.ok(posts[0].includes(`PR ${n + 1}`));
  assert.equal((await mine(n)).length, 0);
  assert.equal((await mine(n + 3)).length, 0);
  assert.deepEqual((await mine(n + 2)).map((e) => e.detail.through), ['genie_first']);
  ok('only the unrecorded guard change is posted, once');

  const flagged = (await mine(n + 1)).find((e) => e.event_type === 'guard_change_flagged');
  const watch = async () => (await query(`SELECT status, proof_gate_by FROM engine_decision_watches WHERE watch_id = $1`, [flagged.detail.watch_id])).rows[0];
  assert.deepEqual(await watch(), { status: 'watching', proof_gate_by: 'U0AEW3TBYH1' });
  await genie(n + 1, '2027-01-01T13:00:00Z');
  await g.run(deps);
  assert.equal((await watch()).status, 'watching', 'no proof yet');
  const ev = `EV-${Date.now()}-GW01`;
  await query(
    `INSERT INTO engine_evidence (evidence_id, name, version, title, proves, author_id, saved_by, via, source_kind, file_name, content_type, file_size, file_sha256, file_bytes, text, text_chars, text_sha256)
     VALUES ($1, $2, 1, 'proof', $3, 'U0AEW3TBYH1', 'U0AEW3TBYH1', 'test', 'text', 'p.txt', 'text/plain', 1, $1, '\\x78', 'run', 3, $1)`,
    [ev, `guard-proof-${n}`, `proof run of PR ${n + 1} on production`],
  );
  await g.run(deps);
  await g.run(deps);
  assert.equal((await watch()).status, 'answered');
  assert.equal((await mine(n + 1)).filter((e) => e.event_type === 'guard_change_encoded').length, 1);
  assert.equal(posts.length, 1);
  const done = (await mine(n + 1)).find((e) => e.event_type === 'guard_change_encoded').detail;
  assert.deepEqual([done.guard_id, done.loop_ids, done.ev_ids, done.proof_pack_status, done.genie_reviewed, done.merged_without_genie], [`${D}#${n + 1}`, [`LOOP-${n + 1}-TEST`], [ev], 'done', true, true]);
  ok('the watch closes once, only when SOP, memory, loop and proof name the change');

  // The job's other tests share this database: fixture audit lines dated ahead of now would be read as theirs.
  await query(`DELETE FROM engine_mcp_writes WHERE digest = 'guard-watch-test'`);
  console.log(`guard watch: ${passed} checks passed (with database)`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
