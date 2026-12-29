/**
 * The P1 guard rollout (29 Dec 2026, p1Guards.ts).
 *
 *   Pure: which surfaces are left, what counts as evidence on the loop, the three things that make a guard live,
 *   the line written, and that every p1_ refusal code and every surface is wired.
 *
 *   With a local Postgres and a Slack stand-in: one pass asks once, Approve writes the line, the watch opens once
 *   and closes only after a real hit on every surface. Without a local `_test` DATABASE_URL that half is skipped.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.join(__dirname, '../..');
const DIST = process.env.SERVER_DIST || path.join(ROOT, 'server-dist');
const URL_ = process.env.DATABASE_URL || '';
const WITH_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(URL_) && /_test(\?|$)/.test(URL_);
if (!WITH_DB) {
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'pg' ? require('./_pg-stub.cjs') : load.call(this, request, ...rest);
  };
}

const req = (m) => require(path.join(DIST, 'server/src', m));
let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`  ok  ${name}`);
};

/** Refusal codes that are P1 record rules, not guards on what goes out: they need no rollout entry. */
const NOT_GUARDS = ['p1_board_unreadable', 'p1_count_mismatch', 'p1_loop_id_required', 'p1_loop_id_unknown', 'p1_loop_needs_milestone', 'p1_stage1_now_passed'];

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));

const fakeReader = (over = {}) => ({
  pr: async () => ({ merged: true, head: 'h'.repeat(40), merge: 'm'.repeat(40), base: 'main' }),
  ci: async () => ({ verdict: 'green', runs: [{ id: 111 }], says: 'green' }),
  deploys: async () => [{ commit: 'm'.repeat(40), deploy: 'dep-1', service: 'bha-engine-dashboard', at: '2026-12-29T17:00:00Z' }],
  contains: async () => false,
  ...over,
});

(async () => {
  // Slack's address is read when the module loads, so the stand-in is up before anything is required.
  let slack;
  const posts = [];
  if (WITH_DB) {
    let ts = 1798000000;
    slack = http.createServer((q, res) => {
      const chunks = [];
      q.on('data', (c) => chunks.push(c));
      q.on('end', () => {
        const t = Buffer.concat(chunks).toString('utf8');
        let b;
        try {
          b = JSON.parse(t);
        } catch {
          b = Object.fromEntries(new URLSearchParams(t));
        }
        const u = new URL(q.url, 'http://x');
        let out = { ok: true, channel: b.channel, ts: b.ts };
        if (u.pathname === '/chat.postMessage') {
          out = { ok: true, channel: b.channel, ts: `${++ts}.000100` };
          posts.push(b);
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out));
      });
    });
    const port = await new Promise((r) => slack.listen(0, '127.0.0.1', () => r(slack.address().port)));
    process.env.SLACK_API_URL = `http://127.0.0.1:${port}`;
    process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-test';
    delete process.env.DASHBOARD_INBOUND_KEY;
  }
  const p1 = req('p1Guards.js');
  const g = p1.GUARDS.find((x) => x.key === 'p1_vision_claim');

  /* pure */
  {
    assert.deepEqual(p1.unhit(g, []), Object.keys(g.surfaces));
    assert.deepEqual(p1.unhit(g, [{ surface: 'media_post' }, { surface: 'pilot_email' }]), ['sop_spec']);
    assert.deepEqual(p1.unhit(g, Object.keys(g.surfaces).map((surface) => ({ surface }))), []);
    ok('the watch waits until every surface has a hit');

    assert.equal(p1.hasEvidence({ decision_log: ['2026-12-29: DEPLOY EVIDENCE, guard (PR 209). merged'] }, 209), true);
    assert.equal(p1.hasEvidence({ decision_log: '2026-12-29: DEPLOY EVIDENCE PR 209' }, 209), true);
    assert.equal(p1.hasEvidence({ decision_log: ['DEPLOY EVIDENCE PR 2090'] }, 209), false);
    assert.equal(p1.hasEvidence({ decision_log: ['PR 209 merged'] }, 209), false);
    assert.equal(p1.hasEvidence({}, 209), false);
    ok('evidence is a DEPLOY EVIDENCE line naming this pull request');

    const live = await p1.confirmLive(g, fakeReader());
    assert.equal(live.deploy, 'dep-1');
    assert.deepEqual(live.runs, [111]);
    assert.match(await p1.confirmLive(g, fakeReader({ pr: async () => ({ merged: false, head: 'h', merge: null }) })), /not merged/);
    assert.match(await p1.confirmLive(g, fakeReader({ ci: async () => ({ verdict: 'red', runs: [], says: 'failed' }) })), /CI .* is red/);
    assert.match(await p1.confirmLive(g, fakeReader({ deploys: async () => 'no key' })), /Render could not be read/);
    assert.match(await p1.confirmLive(g, fakeReader({ deploys: async () => [{ commit: 'x'.repeat(40), deploy: 'd', service: 's', at: 'a' }] })), /no live deploy holds/);
    const later = await p1.confirmLive(g, fakeReader({ deploys: async () => [{ commit: 'x'.repeat(40), deploy: 'dep-2', service: 's', at: 'a' }], contains: async () => true }));
    assert.equal(later.deploy, 'dep-2');
    ok('live means merged, CI green on the head and a live deploy holding the merge');

    const line = p1.evidenceLine(g, live, '2026-12-29');
    assert.equal(p1.hasEvidence({ decision_log: [line] }, g.pr), true);
    assert.ok(line.includes('111') && line.includes('dep-1') && line.includes(g.limits));
    ok('the line written is itself read as the evidence');

    const src = files(path.join(ROOT, 'server/src'))
      .filter((f) => !f.endsWith('p1Guards.ts'))
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('\n');
    const codes = [...new Set([...src.matchAll(/(?:refuse\(|rule: |reason: |code: )'(p1_[a-z0-9_]+)'/g)].map((m) => m[1]))];
    const listed = new Set(p1.GUARDS.flatMap((x) => x.codes));
    const unlisted = codes.filter((c) => !listed.has(c) && !NOT_GUARDS.includes(c));
    assert.deepEqual(unlisted, [], `P1 refusal codes with no rollout entry in p1Guards.ts: ${unlisted.join(', ')}`);
    for (const c of listed) assert.ok(src.includes(`'${c}'`), `${c} is listed but no code answers with it`);
    for (const x of p1.GUARDS) for (const s of Object.keys(x.surfaces)) assert.ok(src.includes(`'${x.key}', '${s}'`), `${x.key}/${s} has no hit call, so its watch could never close`);
    ok('every P1 refusal code has a rollout entry and every surface is counted');
  }

  if (!WITH_DB) {
    console.log(`p1 guards: ${passed} checks passed (database half skipped: no local _test DATABASE_URL)`);
    return;
  }

  /* database */
  const { migrate } = req('migrations.js');
  const { query } = req('pg.js');
  req('mcp/tools.js'); // sets the approval executor
  const approvals = req('approvals.js');
  await migrate();

  const key = `p1_test_${Date.now()}`;
  const loop = `LOOP-${Date.now()}-P1GT`;
  const guard = { ...g, key, loop, watch_id: undefined, thread: `${Math.floor(Date.now() / 1000)}.000100` };
  await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', $2::jsonb, 'engine', now(), now())`, [loop, JSON.stringify({ loop_id: loop, What: 'P1 guard rollout test', Status: 'In Progress', lane_tag: 'BAYS', decision_log: ['2026-12-28 (Jason): DECISION'] })]);
  const fields = async () => (await query(`SELECT fields FROM engine_loops WHERE natural_id = $1`, [loop])).rows[0].fields;
  const eventsOf = async () => (await query(`SELECT event_type, detail FROM engine_events WHERE subject_id = $1 AND event_type <> 'p1_guard_hit' ORDER BY id`, [key])).rows;

  const first = await p1.run(guard, { reader: () => fakeReader({ ci: async () => ({ verdict: 'pending', runs: [], says: 'running' }) }), ask: approvals.request });
  assert.match(first.join(' '), /not live yet/);
  assert.equal(posts.length, 0);
  ok('nothing is asked while CI is not green');

  const deps = { reader: () => fakeReader(), ask: approvals.request };
  const did = await p1.run(guard, deps);
  const evs = await eventsOf();
  assert.deepEqual(evs.map((e) => e.event_type), ['p1_guard_evidence_asked', 'p1_guard_watch_opened'], did.join('; '));
  const approvalId = evs[0].detail.approval_id;
  const watchId = evs[1].detail.watch_id;
  const cards = posts.length;
  await p1.run(guard, deps);
  assert.equal(posts.length, cards, 'a second pass posts nothing');
  assert.equal((await eventsOf()).length, 2);
  ok('one card and one watch, and a second pass does neither again');

  assert.equal(p1.hasEvidence(await fields(), guard.pr), false, 'nothing is written before Approve');
  const r = await approvals.decide({ approval_id: approvalId, decision: 'approve', user_id: 'U0AEW3TBYH1' });
  assert.equal(r.body.done, true, JSON.stringify(r.body));
  const f = await fields();
  assert.equal(p1.hasEvidence(f, guard.pr), true);
  assert.equal(f.decision_log.length, 2, 'the line is added, never written over');
  assert.match((await p1.run(guard, deps)).join(' '), /evidence is on the loop/);
  ok('Approve writes the evidence line on the loop');

  const status = async () => (await query(`SELECT status FROM engine_decision_watches WHERE watch_id = $1`, [watchId])).rows[0].status;
  await p1.hit(key, 'media_post', 'allowed', 'MTP-1:x:send');
  await p1.hit(key, 'pilot_email', 'blocked', 'PT-1');
  await p1.run(guard, deps);
  assert.equal(await status(), 'watching');
  await p1.hit(key, 'sop_spec', 'blocked', 'log_sop:audit 1');
  assert.match((await p1.run(guard, deps)).join(' '), /closed/);
  assert.equal(await status(), 'answered');
  await p1.run(guard, deps);
  assert.equal((await eventsOf()).filter((e) => e.event_type === 'p1_guard_watch_closed').length, 1);
  ok('the watch closes once, and only after every surface has a real hit');

  console.log(`p1 guards: ${passed} checks passed (with database)`);
  slack.close();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
