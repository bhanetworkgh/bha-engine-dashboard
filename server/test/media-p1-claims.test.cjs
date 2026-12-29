// SOP aa3a0f96 enforcement (20 Dec 2026, LOOP-1797781990673-V8DL, Jason in C0AFR4BH9UH 1797781774.147079).
// 1. a Pilot 1 claim that is stale or false against the live board blocks publish;
// 2. a transient send failure is retried once and succeeds; a permanent one is not retried; a second failure escalates.
// Runs the real code from server-dist with no database and no network.
const assert = require('node:assert');
const path = require('node:path');
process.env.DATABASE_URL = 'postgresql://nobody@127.0.0.1:1/none';
const dist = path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src');
const p1 = require(path.join(dist, 'mediaP1Claims.js'));

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log('ok', name); };

const row = (id, status, passed) => ({
  object_id: id, status,
  fields: Object.fromEntries(['canopy_climate_check', 'root_zone_moisture_check', 'airflow_velocity_check', 'early_disease_detection_check'].map((c, i) => [c, { status: i < passed ? 'passed' : 'pending' }])),
});
const board = (passedByRecord, stage1 = 'in_progress') =>
  p1.snapshotFrom(passedByRecord.map((k, i) => row(`WC6T-${i}`, stage1, k)), new Date('2026-12-20T17:10:00Z'));

const LINKEDIN = "That's the direction, not where we are today. We're still in Stage 1 testing on our own rack, and as of yesterday's integration check, zero of the four pilot checks have cleared yet.";

(async () => {
  await ok('the "zero of four" line and the Stage 1 line are read as claims', () => {
    const c = p1.claimsIn([LINKEDIN]);
    assert.ok(c.some((x) => x.kind === 'checks_cleared' && x.count === 0));
    assert.ok(c.some((x) => x.kind === 'stage1_not_passed'));
  });
  await ok('a post with no Pilot 1 claim is not checked at all', () => {
    const r = p1.check(['Join vFarm Early Access. One of four renders is on our site.'], null);
    assert.equal(r.applies, false);
    assert.equal(r.ok, true);
  });
  await ok('P1-EVID-1: plant vision presented as live evidence is blocked, whatever the board says', () => {
    for (const line of ['Our plant cameras monitor the Pilot 1 rack around the clock.', 'The vFarm camera spots leaf disease early.', 'Vision checks confirm the plants on our rack are healthy.']) {
      const r = p1.check([line], board([4]));
      assert.equal(r.ok, false, line);
      assert.equal(r.findings[0].rule, 'p1_vision_sensor_only');
      assert.match(p1.blockMessage(r), /experimental, not P1 claim/);
      assert.doesNotMatch(p1.blockMessage(r), /match the board/);
    }
    assert.deepEqual(p1.check(['Our camera watches the rack.'], null).findings.map((f) => f.rule), ['p1_vision_sensor_only']);
  });
  await ok('P1-EVID-1: a labelled, negated, planned or non-vision line passes', () => {
    for (const line of ['Our camera watches the rack (experimental, not P1 claim).', 'No plant camera is reporting yet, so the rack runs on sensors only.', 'We are building a camera check for the plants.', 'Sensors monitor the rack water and air.', 'Watch Jegan explain the rack on camera.', 'The office camera shows the front door.']) {
      assert.equal(p1.check([line], null).ok, true, line);
    }
  });
  await ok('board still zero of four: the drafts pass', () => {
    const r = p1.check([LINKEDIN], board([0, 0, 0]));
    assert.equal(r.applies, true);
    assert.equal(r.ok, true);
  });
  await ok('STALE BOARD BLOCKS PUBLISH: a check has cleared since, so "zero of four" is refused with the real numbers', () => {
    const r = p1.check([LINKEDIN], board([0, 2, 0]));
    assert.equal(r.ok, false);
    assert.equal(r.findings[0].rule, 'p1_count_mismatch');
    assert.match(p1.blockMessage(r), /shows 2 of 4/);
  });
  await ok('the corrected number then passes', () => {
    assert.equal(p1.check(['As of today, 2 of the 4 pilot checks have cleared.'], board([0, 2, 0])).ok, true);
  });
  await ok('"Stage 1 has not passed" is refused once a real Stage 1 record has passed', () => {
    const r = p1.check(['Stage 1 has not passed yet.'], board([4], 'passed'));
    assert.equal(r.ok, false);
    assert.equal(r.findings[0].rule, 'p1_stage1_now_passed');
  });
  await ok('a board that cannot be read blocks any Pilot 1 claim instead of letting it through', () => {
    const r = p1.check([LINKEDIN], null);
    assert.equal(r.ok, false);
    assert.equal(r.findings[0].rule, 'p1_board_unreadable');
  });
  await ok('fixtures never count: an empty board reads zero cleared', () => {
    assert.equal(p1.snapshotFrom([]).best_passed, 0);
  });

  const transient = new Error('n8n answered 503: upstream slow');
  const noSleep = async () => {};
  await ok('TRANSIENT X FAILURE IS AUTO-RETRIED and the retry succeeds', async () => {
    let calls = 0;
    const out = await p1.sendWithOneRetry({ attempt: async () => { calls++; if (calls === 1) throw transient; return 'https://x.com/bha_vfarm/status/1'; }, alreadyPosted: async () => null, sleep: noSleep });
    assert.equal(calls, 2);
    assert.equal(out.sent, true);
    assert.equal(out.retried, true);
    assert.equal(out.live, 'https://x.com/bha_vfarm/status/1');
  });
  await ok('a timeout and a network reset count as transient', () => {
    assert.equal(p1.isTransient('The operation was aborted due to timeout'), true);
    assert.equal(p1.isTransient('fetch failed'), true);
    assert.equal(p1.isTransient('n8n answered 429: slow down'), true);
  });
  await ok('a permanent failure is not retried', async () => {
    for (const msg of ['n8n answered 401: unauthorized', 'LinkedIn refused the post: duplicate content', 'token revoked', 'n8n answered 500: Facebook permission denied']) {
      let calls = 0;
      const out = await p1.sendWithOneRetry({ attempt: async () => { calls++; throw new Error(msg); }, alreadyPosted: async () => null, sleep: noSleep });
      assert.equal(calls, 1, msg);
      assert.equal(out.sent, false);
      assert.equal(out.retried, false);
    }
  });
  await ok('an unknown failure is not retried either', async () => {
    let calls = 0;
    const out = await p1.sendWithOneRetry({ attempt: async () => { calls++; throw new Error('the run ended with no x link'); }, alreadyPosted: async () => null, sleep: noSleep });
    assert.equal(calls, 1);
    assert.equal(out.sent, false);
  });
  await ok('a retry that fails too escalates to a person after exactly one retry', async () => {
    let calls = 0;
    const out = await p1.sendWithOneRetry({ attempt: async () => { calls++; throw transient; }, alreadyPosted: async () => null, sleep: noSleep });
    assert.equal(calls, 2);
    assert.equal(out.sent, false);
    assert.equal(out.retried, true);
    assert.match(out.error, /after one automatic retry/);
  });
  await ok('the retry never posts twice: a post recorded in between counts as sent', async () => {
    let calls = 0;
    const out = await p1.sendWithOneRetry({ attempt: async () => { calls++; throw new Error('timeout'); }, alreadyPosted: async () => 'https://x.com/bha_vfarm/status/9', sleep: noSleep });
    assert.equal(calls, 1);
    assert.equal(out.sent, true);
    assert.equal(out.live, 'https://x.com/bha_vfarm/status/9');
  });
  await ok('if the first attempt cannot be confirmed, nothing is sent again', async () => {
    let calls = 0;
    const out = await p1.sendWithOneRetry({ attempt: async () => { calls++; throw new Error('timeout'); }, alreadyPosted: async () => { throw new Error('db down'); }, sleep: noSleep });
    assert.equal(calls, 1);
    assert.equal(out.sent, false);
  });
  await ok('TEST HOOK is off by default, X only, needs the exact post id and a SYSTEM TEST label, and fires once', async () => {
    const base = { postId: 'MTP-1', platform: 'x', texts: ['SYSTEM TEST: ignore this post.'] };
    p1.resetForcedTransient();
    assert.equal(p1.forcedTransientFor({ ...base, env: undefined }), null);
    assert.equal(p1.forcedTransientFor({ ...base, env: '' }), null);
    assert.equal(p1.forcedTransientFor({ ...base, env: 'MTP-2' }), null);
    assert.equal(p1.forcedTransientFor({ ...base, env: 'MTP-1', platform: 'linkedin' }), null);
    assert.equal(p1.forcedTransientFor({ ...base, env: 'MTP-1', texts: ['A normal post'] }), null);
    assert.equal(p1.forcedTransientFor({ ...base, env: 'MTP-1' }), p1.FORCED_TRANSIENT_MESSAGE);
    assert.equal(p1.forcedTransientFor({ ...base, env: 'MTP-1' }), null);
  });
  await ok('TEST HOOK failure is transient: forced first send, one retry succeeds, exactly two sends, no double post', async () => {
    p1.resetForcedTransient();
    let sends = 0;
    const attempt = async () => {
      const f = p1.forcedTransientFor({ env: 'MTP-9', postId: 'MTP-9', platform: 'x', texts: ['SYSTEM TEST post'] });
      if (f) throw new Error(f);
      sends++;
      return 'https://x.com/bha_vfarm/status/77';
    };
    const out = await p1.sendWithOneRetry({ attempt, alreadyPosted: async () => null, sleep: noSleep });
    assert.equal(out.sent, true);
    assert.equal(out.retried, true);
    assert.equal(sends, 1);
    assert.equal(p1.isTransient(p1.FORCED_TRANSIENT_MESSAGE), true);
  });
  console.log(`${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
