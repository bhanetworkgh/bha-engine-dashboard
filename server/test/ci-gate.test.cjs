/*
 * The CI gate, SOP 081b6e04 (24 Dec 2026), on Jason's reference case G3VH: PR 45's head never ran CI, its merge commit is
 * in 02ddd54, CI is green there and the Pi record shows 0.4.9 running. Pure half runs anywhere; the doors need a local
 * _test database. Run with:  npm run test:ci-gate
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
process.env.INFRA_CLOSE_GUARD = 'warn';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const g = D('ciGate.js');
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };

const HEAD = 'f7d493403c4b625776b8cb9b07762b9e23cb746b';
const MERGE = 'bc7a435fdd68f8f17a816929ffad56d6099eaca8';
const C = '02ddd545705bba3337fe7b19a71f170038df2fa3';
const OTHER = 'aaaa1115705bba3337fe7b19a71f170038df2fa3';
const P = { repo: 'vfarm-edge', number: 45 };
const RUN = 49258905003;
const REC = { id: 'EV-1797314157785-WJEY', date: '2026-12-14', text: 'Pi: 192.168.0.13 (vfarm-pi). CheckExpectedResultPass Agent0.4.9, no override' };
const NONE = { verdict: 'no_runs', says: 'No GitHub Actions run is recorded', runs: [] };
const GREEN = (id) => ({ verdict: 'green', says: 'CI is green', runs: [{ id, conclusion: 'success' }] });
const LINE = '2026-12-24 (Destiny): run 49258905003, success on 02ddd54, whose history contains PR 45\'s merge bc7a435';
/** G3VH as GitHub, Render and the evidence store hold it. */
const world = (o = {}) => ({
  pr: async () => ({ head: HEAD, merge: MERGE, merged: true, merged_at: '2026-12-01T11:01:11Z', base: 'develop', state: 'closed' }),
  ci: async (_r, sha) => (sha === C ? GREEN(RUN) : NONE),
  contains: async (_r, inner, outer) => outer === C && (inner === HEAD || inner === MERGE),
  commit: async (_r, s) => [HEAD, MERGE, C, OTHER].find((x) => x.startsWith(s)) ?? null,
  runCommit: async (_r, id) => (id === RUN ? C : null),
  later: async () => [],
  deploys: async () => [],
  files: async () => ['pi/uno-agent/agent.py', 'pi/uno-agent/CHANGELOG.md'],
  versions: async (_p, sha) => (sha === C ? [{ component: 'pi/commands', version: '1.5.4' }, { component: 'pi/uno-agent', version: '0.4.9' }] : []),
  ...o,
});
const run = (o, hints = { shas: ['02ddd54'], runs: [] }, recs = [REC]) => g.gate(P, hints, recs, world(o));

(async () => {
  let r = await run({});
  assert.equal(r.ok, true, r.missing);
  assert.equal(r.commit, C);
  assert.deepEqual(r.runs, [RUN]);
  for (const x of ['PR 45 head f7d4934', 'merged as bc7a435', 'contained in 02ddd54', 'run 49258905003 green on 02ddd54', 'EV-1797314157785-WJEY, 2026-12-14', '0.4.9']) assert.ok(r.line.includes(x), x);
  assert.match(r.notes.join(), /pi\/commands \(1\.5\.4 at 02ddd54\).*no record on the loop shows running/);
  ok('G3VH passes: the merge is in 02ddd54, CI is green there, the Pi record shows it running, and the part no record covers is named');

  r = await run({ ci: async (_x, sha) => (sha === HEAD ? GREEN(7) : NONE), deploys: async () => { throw new Error('not needed'); } });
  assert.deepEqual([r.ok, r.by, r.runs], [true, 'head', [7]]);
  ok('green CI on the head is enough on its own');

  r = await run({ files: async () => ['docs/plans/rack.md', 'docs/rack.svg'] }, { shas: [], runs: [] }, []);
  assert.deepEqual([r.ok, r.by], [true, 'documents']);
  assert.equal((await run({ files: async () => [] }, { shas: [], runs: [] }, [])).ok, false, 'files that could not be read are not documents');
  ok('a pull request that changed only documents has no code to prove');

  r = await run({}, { shas: [], runs: [] });
  assert.match(r.missing, /^no green CI on head or on any containing commit/);
  r = await run({ later: async () => [OTHER, C] }, { shas: [], runs: [] });
  assert.equal(r.ok, true, 'found without being told where to look');
  ok('with nothing named, the commits CI ran on after the merge are searched');

  r = await run({ contains: async () => false }, { shas: [], runs: [RUN] });
  assert.equal(r.missing, 'no containment proof for PR head f7d4934 in commit 02ddd54');
  r = await run({ ci: async (_x, sha) => (sha === C ? { verdict: 'red', says: 'x', runs: [{ id: RUN, conclusion: 'failure' }] } : NONE) });
  assert.equal(r.missing, 'CI on 02ddd54 not green (run 49258905003, failure)');
  r = await run({}, undefined, []);
  assert.equal(r.missing, 'no deployed-chain proof for commit 02ddd54 (need deploy or VERSION record with date)');
  ok('take away containment, green CI or the deploy record and it blocks, naming that proof in the SOP\'s words');

  for (const text of ['Pi runs 0.4.8', 'Pi runs 10.4.9', 'Pi runs 0.4.90', 'unit tests for pi/uno-agent 0.4.9']) assert.equal((await run({}, undefined, [{ ...REC, text }])).ok, false, text);
  assert.equal((await run({}, undefined, [{ ...REC, date: '' }])).ok, false, 'no date, no proof');
  ok('another version, a test report that never touched the device, or a record with no date is not a deploy record');

  r = await run({ deploys: async () => [{ service: 'bha-cst', deploy: 'dep-1', commit: C, at: '2026-12-20T00:00:00Z' }] }, undefined, []);
  assert.match(r.deployed, /^Render deploy dep-1 \(bha-cst\), live since 2026-12-20 on 02ddd54/);
  r = await run({ deploys: async () => [{ service: 'x', deploy: 'dep-2', commit: OTHER, at: '2026-12-20T00:00:00Z' }] }, undefined, []);
  assert.match(r.missing, /no deployed-chain proof/);
  ok('a live Render deploy counts when it holds the commit, and not when it does not');

  assert.match((await run({ pr: async () => 'github answered 403' })).missing, /could not be read/);
  assert.match((await run({ contains: async () => null }, { shas: [], runs: [RUN] })).missing, /could not be read from GitHub/);
  assert.match((await run({ ci: async () => ({ verdict: 'unread', says: '403', runs: [] }) })).missing, /CI could not be read/);
  assert.match((await run({ deploys: async () => 'render answered 500' }, undefined, [])).missing, /Render could not be read/);
  ok('something that could not be read blocks, and is said to be unread, never red');

  assert.deepEqual(g.prsIn('https://github.com/bhanetworkgh/vfarm-edge/pull/45', '["vfarm-edge #79", "vfarm-edge#87"]').map((p) => p.number), [45, 79, 87]);
  const h = g.hintsOf({ ci_run_ids: '49258905003', decision_log: [LINE, 'unrelated deadbeef1 line'] }, P);
  assert.deepEqual([h.runs, h.shas.includes('02ddd54'), h.shas.includes('deadbeef1')], [[RUN], true, false]);
  const ev = 'https://github.com/bhanetworkgh/vfarm-edge/pull/45';
  assert.equal(g.restsOn({ Status: 'Open' }, { Status: 'Closed', 'Close Evidence': ev }).length, 1);
  assert.equal(g.restsOn({ Status: 'Open', decision_log: [ev], ci_run_ids: '49258905003' }, { Status: 'Closed' }).length, 1);
  for (const [b, f] of [[{ Status: 'Closed' }, { Status: 'Closed', 'Close Evidence': ev }], [{ Status: 'Open' }, { Status: 'In Progress', 'Close Evidence': ev }], [{ Status: 'Open', decision_log: [ev] }, { Status: 'Closed', 'Close Evidence': 'EV-1797314157785-WJEY' }]]) assert.equal(g.restsOn(b, f).length, 0);
  ok('only a close that rests on a pull request is judged: named in its evidence or pr_ids, or a loop carrying ci_run_ids');

  const f = { Status: 'Closed', 'Close Evidence': ev, decision_log: [LINE] };
  let v = await g.judgeClose('LOOP-1-TEST', { Status: 'Open' }, f, { reader: world(), records: [REC], mode: 'refuse' });
  assert.equal(v.ok, true); assert.match(v.lines[0], /^CI GATE: vfarm-edge PR 45/);
  v = await g.judgeClose('LOOP-1-TEST', { Status: 'Open' }, f, { reader: world(), records: [], mode: 'refuse' });
  assert.equal(v.ok, false); assert.match(v.message, /Missing: vfarm-edge PR 45: no deployed-chain proof for commit 02ddd54.*Nothing was written/);
  assert.deepEqual([g.mode({}), g.mode({ CI_CLOSE_GUARD: 'warn' }), g.mode({ CI_CLOSE_GUARD: 'off' })], ['refuse', 'warn', 'off']);
  ok('a close is refused with the missing proof, and the guard refuses unless it is switched back');

  if (!hasDb) { console.log(`ci-gate: ${n} checks passed; database half skipped`); process.exit(0); }

  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const ew = D('engineWrite.js');
  const LOOP = 'LOOP-1798133479330-CIGT';
  await query('DELETE FROM engine_loops WHERE natural_id = $1', [LOOP]);
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'ci_close_%'`);
  // GitHub stood in at the network, so the real reads run: PR 45 as it is, with CI on the head only when asked.
  process.env.GITHUB_READ_TOKEN = 'test'; process.env.RENDER_READ_KEY = 'test';
  let headGreen = false;
  const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => {
    const s = String(u);
    const j = (b, status = 200) => new Response(JSON.stringify(b), { status });
    if (s.includes('api.render.com')) return j([]);
    if (!s.includes('api.github.com')) return real(u, o);
    if (/\/pulls\/45$/.test(s)) return j({ state: 'closed', merged: true, merged_at: '2026-12-01T11:01:11Z', merge_commit_sha: MERGE, head: { sha: HEAD }, base: { ref: 'develop' } });
    if (s.includes('/actions/runs') && s.includes('head_sha=')) return j({ workflow_runs: headGreen && s.includes(HEAD) ? [{ id: 7, name: 't', head_sha: HEAD, status: 'completed', conclusion: 'success', created_at: 'x', html_url: 'x', workflow_id: 1, pad: 'x'.repeat(40000) }] : [] });
    if (s.includes('/actions/runs')) return j({ workflow_runs: [] });
    return j({}, 404);
  };
  const ctx = (endpoint) => ({ endpoint, method: 'PATCH', key_label: 'test', t0: Date.now() });
  await ew.postRecord('loops', { builder_id: 'kavin', fields: { loop_id: LOOP, Status: 'Open', What: 'ci gate test', 'Assignee Slack User ID': 'U0BNQGG020Y', lane_tag: 'GENIE' } }, ctx('test'));
  const row = async () => (await query('SELECT id, fields FROM engine_loops WHERE natural_id = $1', [LOOP])).rows[0];
  const close = { Status: 'Closed', 'Close Why': 'the fix is merged and was checked by its owner', 'Close Evidence': ev, 'Close Assumptions': 'none' };
  const id = String((await row()).id);
  await assert.rejects(ew.patchRecord('loops', id, { ...close }, ctx('test')), /ci_gate_missing: .*no green CI on head or on any containing commit/);
  await assert.rejects(ew.postRecord('loops', { builder_id: 'kavin', fields: { loop_id: LOOP, What: 'ci gate test', ...close } }, ctx('n8n')), /ci_gate_missing/);
  await assert.rejects(D('store.js').editLoop(`row-${id}`, { status: 'closed' }, 'Destiny', { why: close['Close Why'], evidence: ev, assumptions: 'none' }), /ci_gate_missing/);
  assert.equal((await row()).fields.Status, 'Open');
  const plan = await D('writeGuards.js').planUpdate('loops', { fields: (await row()).fields, natural_id: LOOP, id }, { ...close }, 'U0AEW3TBYH1', {});
  assert.deepEqual([plan.ok, plan.reason], [false, 'ci_gate_missing']);
  assert.equal((await query(`SELECT 1 FROM engine_events WHERE event_type = 'ci_close_refused'`)).rows.length, 1);
  ok('every door refuses: the write tools, an engine patch, an n8n post and the page; the loop stays Open and one event is kept');

  headGreen = true;
  await ew.patchRecord('loops', id, { ...close, 'Close Evidence': `${ev} (rerun)` }, ctx('test'));
  const done = (await row()).fields;
  assert.equal(done.Status, 'Closed');
  assert.match(done.decision_log.at(-1), /\(engine, SOP 081b6e04\): CI GATE: vfarm-edge PR 45, CI green on its head f7d4934; CI run 7\./);
  ok('once the proof is there it closes, and the gate\'s own line is on the loop (a run list past 30,000 characters is read whole)');

  await query('DELETE FROM engine_loops WHERE natural_id = $1', [LOOP]);
  console.log(`ci-gate: all ${n} checks passed`);
  await getPool().end();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
