/*
 * The timers that find a few rows among every log or snapshot use an index, and find the same rows as before
 * (24 Dec 2026, Destiny: the 0.1 CPU database was overloaded and Media Twin's reads timed out).
 * The queries are taken from the real sweeps as they run, so a reworded predicate that no longer matches its index
 * fails here. Needs a local _test database; nothing outside it is called.
 * Run with:  npm run test:sweep-indexes
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
if (!/^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url)) { console.log('sweep-indexes: skipped, no local _test database'); process.exit(0); }
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
let c = 0;
const ok = (s) => { c += 1; console.log('  ok  ' + s); };
global.fetch = async (u) => { throw new Error(`nothing may be called: ${u}`); };

(async () => {
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const usage = D('modelUsage.js');
  await query('TRUNCATE engine_codex_submissions, engine_vfarm_snapshots, engine_execution_runs, engine_model_usage_scans');
  const add = (fields, n = 1, from = 0) => query(
    `INSERT INTO engine_codex_submissions (natural_id, builder_id, created_time, fields, source, first_seen_at, updated_at)
     SELECT 'S' || g, 'U1', '2026-11-20T10:00:00.000Z', jsonb_build_object('Submission ID', 'S' || g, 'Review Card TS', '17.' || g, 'Review Card Channel', 'C1') || $1::jsonb, 'test', 'x', 'x'
       FROM generate_series($2::int, $3::int) g`, [JSON.stringify(fields), from, from + n - 1]);
  // Settled logs, each with a long transcript as in production: no sweep has anything to do with them.
  const settled = { 'Jason Status': 'Approved', 'SOP Check': { ok: true }, Timestamp: '2026-11-20T10:00:00Z', 'Jason Reviewed At': '2026-12-10T00:00:00Z', Transcript: Array.from({ length: 600 }, (_, i) => `word${i * 7919}`).join(' ') };
  await add(settled, 1500);
  await query(`INSERT INTO engine_vfarm_snapshots (taken_at, synthetic, pipeline, history, farms, devices, open_alerts)
    SELECT now() - g * interval '3 minutes', g > 2950, '{"a":1}', CASE WHEN g > 1500 AND g <= 2950 THEN '{"sections":{}}'::jsonb END, 0, 0, 0 FROM generate_series(1, 3000) g`);
  await query('ANALYZE engine_codex_submissions'); await query('ANALYZE engine_vfarm_snapshots');

  // Every statement the real sweeps send.
  const pool = getPool(); const real = pool.query.bind(pool); const sent = [];
  pool.query = (t, v) => { if (typeof t === 'string') sent.push([t, v]); return real(t, v); };
  await D('sopCheck.js').sweep();
  await D('approvedGaps.js').sweep();
  await D('proofWatch.js').cardSweep({ dry: true });
  await D('monitoringTwin.js').monitoringData();
  pool.query = real;
  const pick = (re) => { const s = sent.find(([t]) => re.test(t)); assert.ok(s, `the sweep still sends ${re}`); return s; };
  const reviewCard = require('node:fs').readFileSync(path.join(__dirname, '../src/watchSupervisor.ts'), 'utf8').match(/`(SELECT id::text, fields FROM engine_codex_submissions WHERE fields->>'Review Card Channel'[^`]+)`/)[1];
  const Q = [
    ['engine_codex_sop_unchecked', pick(/NOT \(fields \? 'SOP Check'\)/)],
    ['engine_codex_sop_conflict_open', pick(/NOT \(fields \? 'SOP Deviation Reason'\)/)],
    ['engine_codex_gaps_unasked', pick(/'Missing After Approval Ask'->>'ok'\)::boolean, false\) = false/)],
    ['engine_codex_gaps_open', pick(/'Missing After Approval Ask'->>'ok'\)::boolean = true/)],
    ['engine_codex_gaps_batch', pick(/WHERE \(fields->'Missing After Approval Ask'->>'batch'\)::boolean = true/)],
    ['engine_codex_pending', pick(/'Jason Status',''\),'Pending'\) = 'Pending'/)],
    ['engine_codex_review_card_ts', [reviewCard, ['C1', '17.7']]],
    ['engine_codex_merged', [D('sameDay.js').MERGED_SUBMISSIONS_SQL, []]],
    ['engine_vfarm_snapshots_synthetic_taken', pick(/synthetic, pipeline,/)],
    ['engine_vfarm_snapshots_ledger', pick(/ledger_writes IS NOT NULL/)],
    ['engine_vfarm_snapshots_history', pick(/history IS NOT NULL ORDER BY/)],
  ];
  for (const [index, [sql, v]] of Q) {
    const plan = (await query(`EXPLAIN ${sql}`, v)).rows.map((r) => r['QUERY PLAN']).join('\n');
    assert.ok(new RegExp(`\\b${index}\\b`).test(plan), `${index} is not used:\n${plan}`);
    assert.doesNotMatch(plan, /Seq Scan/, `${index}: something is still read whole:\n${plan}`);
  }
  ok(`${Q.length} sweep queries each use the index made for them`);

  // Now rows each sweep must find, beside near misses it must not.
  const ask = (o) => ({ 'Missing At Approval': 'relog', 'Missing After Approval Ask': { at: new Date().toISOString(), ...o } });
  await add({ Timestamp: '2026-12-01T10:00:00Z', 'Jason Status': 'Approved' }, 2, 5000);
  await add({ Timestamp: '2026-10-01T10:00:00Z', 'Jason Status': 'Approved' }, 1, 5010);
  await add({ ...settled, 'SOP Conflict': 'SOP_CONFLICT' }, 2, 5020);
  await add({ ...settled, 'SOP Conflict': 'SOP_CONFLICT', 'SOP Deviation Reason': 'said why' }, 1, 5030);
  await add({ ...settled, 'Missing At Approval': 'relog' }, 2, 5040);
  await add({ ...settled, 'Jason Status': 'input added', ...ask({ ok: false }) }, 1, 5050);
  await add({ ...settled, ...ask({ ok: true }) }, 3, 5060);
  await add({ ...settled, ...ask({ ok: true }), 'Missing After Approval Answer': 'new' }, 1, 5070);
  await add({ ...settled, ...ask({ ok: true, batch: true }) }, 2, 5080);
  await add({ ...settled, Timestamp: '2026-12-20T10:00:00Z', 'Jason Status': '' }, 2, 5090);
  await add({ ...settled, 'Merged Into Day': true }, 2, 5100);
  await query(`UPDATE engine_vfarm_snapshots SET ledger_writes = '{"lanes":[]}' WHERE id IN (SELECT id FROM engine_vfarm_snapshots WHERE synthetic = false ORDER BY taken_at LIMIT 5)`);
  const want = { engine_codex_sop_unchecked: 2, engine_codex_sop_conflict_open: 2, engine_codex_gaps_unasked: 3, engine_codex_gaps_open: 3, engine_codex_gaps_batch: 2, engine_codex_pending: 2, engine_codex_review_card_ts: 1, engine_codex_merged: 2, engine_vfarm_snapshots_synthetic_taken: 2, engine_vfarm_snapshots_ledger: 1, engine_vfarm_snapshots_history: 1 };
  const db = await pool.connect();
  const key = (r) => r.rows.map((x) => JSON.stringify(x)).sort();
  for (const [index, [sql, v]] of Q) {
    const fast = key(await db.query(sql, v));
    await db.query('SET enable_indexscan = off; SET enable_bitmapscan = off; SET enable_indexonlyscan = off');
    const slow = key(await db.query(sql, v));
    await db.query('RESET enable_indexscan; RESET enable_bitmapscan; RESET enable_indexonlyscan');
    assert.deepEqual(fast, slow, index);
    assert.equal(fast.length, want[index], `${index} finds ${fast.length}`);
  }
  const old = key(await db.query(`SELECT DISTINCT ON (synthetic) synthetic, pipeline, to_char(taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS taken_at FROM engine_vfarm_snapshots ORDER BY synthetic, taken_at DESC`));
  assert.deepEqual(key(await db.query(...pick(/synthetic, pipeline,/))), old);
  db.release();
  ok('each finds exactly the rows a full read finds, and the newest snapshot of each kind is the one DISTINCT ON gave');

  await query(`INSERT INTO engine_execution_runs (execution_id, workflow_id, status, day, started_at, first_seen_at, updated_at)
    SELECT g, 'w', CASE WHEN g = 9999 THEN 'running' ELSE 'success' END, '2026-12-01', '2026-12-01T00:00:00Z', 'x', 'x' FROM generate_series(1, 10000) g`);
  await query(`INSERT INTO engine_model_usage_scans (execution_id, available) SELECT g, true FROM generate_series(1, 9990) g WHERE g NOT IN (50, 9000)`);
  const ids = async (whole) => (await query(usage.pendingSql(whole))).rows.map((r) => Number(r.execution_id));
  const fresh = [9991, 9992, 9993, 9994, 9995, 9996, 9997, 9998, 10000];
  assert.deepEqual(await ids(false), [9000, ...fresh]);
  assert.deepEqual(await ids(true), [50, 9000, ...fresh]);
  await query('TRUNCATE engine_model_usage_scans');
  assert.equal((await ids(false)).length, 40);
  ok('the minute pass finds new runs and a late one near the front; the hourly whole pass finds one far behind');
  console.log(`sweep-indexes: all ${c} checks passed`);
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
