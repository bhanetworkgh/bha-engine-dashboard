/*
 * Dropped by ruling (11 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796929741.917869). Pure: the database is stood in.
 * Prints "N dropped-by-ruling checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const stub = { query: async () => ({ rows: [{ id: 1 }] }), withTransaction: async (fn) => fn({ query: stub.query }) };
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: stub };
const d = require(path.join(DIST, 'server/src/droppedByRuling.js'));

let passed = 0;
const ok = (n) => (passed++, console.log(`  ok  ${n}`));
const DESTINY = 'U0AEW3TBYH1';
const AHAD = 'U0AC6RFNP3P';

(async () => {
  const hardening = { What: 'Bind test server to 127.0.0.1 in a shared helper (supertest), optional hardening' };
  const replay = { What: 'Capture the colliding listener response so the failure can be replayed' };
  const unrelated = { What: 'Reply to Shibu about the site visit date' };
  const loopback = { What: 'Open the camera feed on 127.0.0.1 port 8080 for the kiosk' };

  assert.equal(d.matchDropped(hardening).key, 'supertest-127-helper');
  assert.equal(d.matchDropped(replay).key, 'supertest-127-helper');
  assert.equal(d.matchDropped(unrelated), null);
  assert.equal(d.matchDropped(loopback), null);
  assert.equal(d.matchDropped({}), null);
  ok('a matching loop is found; an unrelated one, one that only names 127.0.0.1, and an empty one are not');

  const refused = d.judgeCreate(hardening, AHAD);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'dropped_by_ruling');
  assert.match(refused.message, /Jason/);
  assert.match(refused.ruling, /10 Dec 2026/);
  assert.equal(d.judgeCreate(unrelated, AHAD).ok, true);
  ok('the MCP create rail refuses a match and names the ruling');

  assert.equal(d.judgeCreate({ ...hardening, ruling_override: 'short' }, DESTINY).ok, false);
  assert.equal(d.judgeCreate({ ...hardening, ruling_override: 'Jason re-commissioned this on 14 Dec under a new loop id' }, AHAD).ok, false);
  assert.equal(d.judgeCreate({ ...hardening, ruling_override: 'Jason re-commissioned this on 14 Dec under a new loop id' }, DESTINY).ok, true);
  ok('only Destiny or Jason can bring it back, and only with a reason of 20 characters or more');

  const tagged = d.tagFromLog({ What: hardening.What, Status: 'Open', decision_log: ['earlier entry'] });
  assert.equal(tagged.Status, 'Closed');
  assert.equal(tagged.dropped_by_ruling, 'supertest-127-helper');
  assert.equal(tagged.decision_log.length, 2);
  assert.equal(tagged.decision_log[0], 'earlier entry');
  assert.match(tagged.decision_log[1], /dropped by ruling/);
  assert.equal(d.tagFromLog(unrelated), null);
  assert.equal(d.tagFromLog({ ...hardening, ruling_override: 'brought back by Jason' }), null);
  ok('the log door writes a match Closed and tagged, keeps the earlier log, and leaves others alone');

  const out = await d.readDroppedByRuling.handler({}, { access: 'read' });
  assert.equal(out.ok, true);
  assert.equal(out.count, d.DROPPED.length);
  assert.ok(out.items[0].closed_loops.includes('LOOP-1796753727220-WDOE'));
  assert.ok(out.items[0].closed_loops.includes('LOOP-1796850927616-MTSR'));
  assert.ok(out.items[0].closed_loops.includes('LOOP-1796849949823-RPF4'));
  ok('the read tool lists the item with its ruling and its three closed loops');

  const n1 = d.judgeNudge({ text: 'Please create the helper that binds supertest to 127.0.0.1' }, AHAD);
  assert.equal(n1.ok, false);
  assert.equal(n1.reason, 'dropped_by_ruling');
  assert.match(n1.message, /Not sent/);
  assert.equal(d.judgeNudge({ text: 'Status on your loop', loop_ids: ['LOOP-1796850927616-MTSR'] }, AHAD).ok, false);
  assert.equal(d.judgeNudge({ text: 'Reply to Shibu', loop_ids: 'LOOP-1111-ABCD' }, AHAD).ok, true);
  assert.equal(d.judgeNudge({ text: 'Open the feed on 127.0.0.1 port 8080\nand a helper script for the kiosk' }, AHAD).ok, true);
  assert.equal(d.judgeNudge({ text: 'bind supertest to 127.0.0.1 helper', ruling_override: 'Jason re-commissioned this on 14 Dec under a new loop id' }, DESTINY).ok, true);
  assert.equal(d.judgeNudge({ text: 'bind supertest to 127.0.0.1 helper', ruling_override: 'Jason re-commissioned this on 14 Dec under a new loop id' }, AHAD).ok, false);
  ok('the nudge rail refuses dropped work by text or closed loop id, judges lines separately, and honours only Destiny or Jason overrides');

  console.log(`${passed} dropped-by-ruling checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
