/**
 * read_ci_status (IHWH, 9 Dec 2026): CI is green only when runs exist for the exact head SHA and the newest run of every
 * workflow concluded success. Pure judge plus the read against a GitHub stand-in; no network, no database.
 * Run with:  npm run test:ci-status
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.GITHUB_READ_TOKEN = process.env.GITHUB_READ_TOKEN || 'test-token';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ci = require(path.join(DIST, 'server/src', 'ciStatus.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const SHA = '0c3e4112d5195997b7c8039dc38dc7343815caad';
const run = (o) => ({ id: 1, name: 'CST Continuous Integration', head_sha: SHA, status: 'completed', conclusion: 'success', created_at: '2026-12-07T19:52:47Z', html_url: 'https://x', workflow_id: 7, ...o });

(async () => {
  assert.equal(ci.judge(SHA, []).verdict, 'no_runs');
  assert.equal(ci.judge(SHA, [run({ head_sha: 'f'.repeat(40) })]).verdict, 'no_runs', 'a run on another SHA does not count');
  ok('no run for the exact SHA is not green');
  assert.equal(ci.judge(SHA, [run({ id: 1 }), run({ id: 2, created_at: '2026-12-07T19:52:48Z' })]).verdict, 'green');
  assert.equal(ci.judge(SHA, [run({ id: 1, conclusion: 'failure' }), run({ id: 2, created_at: '2026-12-08T00:00:00Z' })]).verdict, 'green', 'a later re-run that passed decides');
  assert.equal(ci.judge(SHA, [run({ id: 1 }), run({ id: 2, workflow_id: 8, name: 'Lint', conclusion: 'failure' })]).verdict, 'red', 'every workflow must pass');
  assert.equal(ci.judge(SHA, [run({ status: 'in_progress', conclusion: null })]).verdict, 'pending');
  ok('green, red and pending are judged on the newest run of each workflow');

  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url.includes('/pulls/125')) return new Response(JSON.stringify({ state: 'open', merged: false, draft: false, head: { sha: SHA } }), { status: 200 });
    if (url.includes('/actions/runs')) return new Response(JSON.stringify({ workflow_runs: [run({ id: 47904640995 })] }), { status: 200 });
    return new Response('{}', { status: 404 });
  };
  const out = await ci.read({ repo: 'bha_cst', pr: 125 }, fetcher);
  assert.equal(out.verdict, 'green');
  assert.equal(out.head_sha, SHA);
  assert.ok(calls.some((u) => u.includes(`head_sha=${SHA}`)), 'runs are read for the exact head SHA');
  ok('a PR is read at its current head, through /actions/runs');

  const denied = await ci.read({ repo: 'bha_cst', sha: SHA }, async () => new Response('{"message":"nope"}', { status: 403 }));
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'not_authorised');
  assert.ok(!('verdict' in denied), 'a refused read is never a red verdict');
  ok('a refused read says CI could not be read, never red');
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
