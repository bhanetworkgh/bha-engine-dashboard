/**
 * SE8L claim-use recorder (Jason, 3 Dec 2026): the engine writes doctrine_claim_used in process when a
 * real revenue surface acts on a claim. Pure checks with the resolver and the event log stood in.
 * Run with: npm run test:claim-use
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
// The same load order test:se8l-episode uses, which the module graph needs outside index.ts.
require(path.join(DIST, 'server/src/doctrineGap.js'));
require(path.join(DIST, 'server/src/doctrineEpisodes.js'));
const consumer = require(path.join(DIST, 'server/src/doctrineConsumer.js'));
const events = require(path.join(DIST, 'server/src/engineEvents.js'));
const systemFeeds = require(path.join(DIST, 'server/src/systemFeeds.js'));

(async () => {
  // 1. vFarm Assist joined the list; the open route still refuses a use.
  assert.ok(consumer.VERIFIED_CONSUMER_WRITERS.includes('vfarm-assist'));
  assert.ok(consumer.VERIFIED_CONSUMER_WRITERS.includes('monitoring-twin'));
  assert.ok(consumer.externalUseRefusal('doctrine_claim_used'));

  // 2. Which claims a reply speaks to is decided from its own words.
  assert.deepEqual(consumer.assistClaims('Thanks, this is Early Access interest only.'), ['EA-1']);
  assert.deepEqual(consumer.assistClaims('Is this for a Household or an Industrial / Building Owner site?'), ['EA-2']);
  assert.deepEqual(consumer.assistClaims('We will reach out about Stage 1 greens pilots.'), ['EA-3']);
  assert.deepEqual(consumer.assistClaims('Household only'), []);
  assert.deepEqual(consumer.assistClaims('Hello, how can I help?'), []);
  assert.deepEqual(consumer.assistClaims(null), []);

  // 3. An actor not on the list is refused before anything is read or written.
  let wrote = [];
  events.record = async (e) => { wrote.push(e); return { recorded: true, id: 7 }; };
  const off = await consumer.recordUse({ actor: 'someone-else', doctrine_id: 'VFARM-EA', claim_id: 'EA-1', surface: 'vfarm', ref: 't1' });
  assert.equal(off.written, false);
  assert.equal(wrote.length, 0);

  // 4. A claim in force is written once, with its allowed flag; a claim not in force is refused.
  const claim = (id, vfarm) => ({ doctrine_id: 'VFARM-EA', doctrine_version: 'v1', claim_id: id, maturity_state: 'PROVEN_NOW', fail_closed: { needs_evidence: false }, allowed_use: { vfarm, media_twin: vfarm, genie_ns: true } });
  systemFeeds.doctrineClaims = async (f) => ({ claims: [claim('EA-1', true), claim('EA-3', false)].filter((c) => !f.claim_id || c.claim_id === f.claim_id) });
  const ok = await consumer.recordUse({ actor: 'vfarm-assist', doctrine_id: 'VFARM-EA', claim_id: 'EA-1', surface: 'vfarm', ref: 'turn-1', lane: 'CST' });
  assert.equal(ok.written, true);
  assert.equal(wrote[0].event_type, 'doctrine_claim_used');
  assert.equal(wrote[0].actor, 'vfarm-assist');
  assert.equal(wrote[0].detail.schema, 'doctrine.claim.use.v1');
  assert.equal(wrote[0].detail.allowed, true);
  assert.equal(wrote[0].dedupe_key, 'claim_use:vfarm-assist:VFARM-EA:EA-1:vfarm:turn-1');
  const misuse = await consumer.recordUse({ actor: 'vfarm-assist', doctrine_id: 'VFARM-EA', claim_id: 'EA-3', surface: 'vfarm', ref: 'turn-2' });
  assert.equal(misuse.written, true);
  assert.equal(wrote[1].detail.allowed, false);
  const gone = await consumer.recordUse({ actor: 'monitoring-twin', doctrine_id: 'VFARM-EA', claim_id: 'EA-9', surface: 'vfarm', ref: 'x' });
  assert.equal(gone.written, false);
  assert.equal(wrote.length, 2);

  // 5. A failure is answered, never thrown.
  systemFeeds.doctrineClaims = async () => { throw new Error('db down'); };
  const err = await consumer.recordUse({ actor: 'monitoring-twin', doctrine_id: 'B93H', claim_id: '1.1/1.2', surface: 'vfarm', ref: 'inc' });
  assert.equal(err.written, false);
  assert.match(err.reason, /db down/);

  console.log('claim-use: 5 checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
