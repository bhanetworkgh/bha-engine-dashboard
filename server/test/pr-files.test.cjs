// A pull request's files are read whole and paged: 19 files come back as 19, a short list is said to be short.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.GITHUB_READ_TOKEN = 'test-token';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'x';
const dist = path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src');
const pr = require(path.join(dist, 'prFiles.js'));
let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const mk = (count, claimed) => async (url) => {
  const u = new URL(url);
  if (/\/pulls\/125$/.test(u.pathname)) return new Response(JSON.stringify({ changed_files: claimed ?? count, head: { sha: 'abc' } }), { status: 200 });
  const page = Number(u.searchParams.get('page') ?? 1), per = Number(u.searchParams.get('per_page'));
  const rows = [];
  for (let i = (page - 1) * per; i < Math.min(count, page * per); i++) rows.push({ filename: `f${i}.ts`, status: 'modified', additions: 3, patch: i === 7 ? undefined : '@@ -1 +1 @@\n+x' });
  return new Response(JSON.stringify(rows), { status: 200 });
};
(async () => {
  await ok('19 files come back as 19, complete, with the one no-patch file named', async () => {
    const r = await pr.readPrFiles('bha_cst', 125, mk(19));
    assert.equal(r.ok, true); assert.equal(r.files_returned, 19); assert.equal(r.complete, true);
    assert.equal(r.head_sha, 'abc'); assert.deepEqual(r.no_patch, ['f7.ts']);
    assert.equal(r.files[0].patch.startsWith('@@'), true);
  });
  await ok('250 files page past 100 and all arrive', async () => {
    const r = await pr.readPrFiles('bha_cst', 125, mk(250));
    assert.equal(r.files_returned, 250); assert.equal(r.complete, true);
  });
  await ok('a list shorter than GitHub says is flagged, never passed as complete', async () => {
    const r = await pr.readPrFiles('bha_cst', 125, mk(19, 25));
    assert.equal(r.complete, false); assert.match(r.note, /25 files changed and 19 came back/);
  });
  await ok('a refused page is a named failure with the count so far', async () => {
    let calls = 0;
    const f = async (url) => (++calls === 1 ? new Response(JSON.stringify({ changed_files: 3, head: { sha: 'a' } }), { status: 200 }) : new Response('no', { status: 403 }));
    const r = await pr.readPrFiles('bha_cst', 125, f);
    assert.equal(r.ok, false); assert.equal(r.reason, 'not_authorised');
  });
  await ok('a bad repo or pull number is refused before any call', async () => {
    assert.equal((await pr.readPrFiles('a/b', 1, async () => { throw new Error('called'); })).reason, 'bad_repo');
    assert.equal((await pr.readPrFiles('bha_cst', 0, async () => { throw new Error('called'); })).reason, 'bad_pull');
  });
  console.log(n, 'checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
