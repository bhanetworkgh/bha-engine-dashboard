/**
 * Codex self-heal K1/K2 (16 Dec 2026, SOP d4db78f8): classification, content hash and the replay/stop decision. Pure.
 * Run with:  npm run test:codex-self-heal
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const h = require(path.join(DIST, 'server/src', 'codexSelfHeal.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

assert.equal(h.classify({ status: 401 }), 'K1');
assert.equal(h.classify({ status: 403 }), 'K1');
assert.equal(h.classify({ message: 'x-dashboard-key missing or wrong' }), 'K1');
assert.equal(h.classify({ status: 502 }), 'K2');
assert.equal(h.classify({ status: 503, message: 'x' }), 'K2');
assert.equal(h.classify({ message: 'ETIMEDOUT while calling dashboard' }), 'K2');
ok('401, 403 and a missing key are K1; 5xx and timeouts are K2');
for (const s of [400, 404, 409, 422]) assert.equal(h.classify({ status: s, message: 'timeout' }), null);
assert.equal(h.classify({ status: 418 }), null);
assert.equal(h.classify({ message: 'something odd' }), null);
ok('400, 404, 409, 422 and anything unclassified do not match, whatever the message says');

assert.equal(h.contentHash({ a: 1, b: { c: 2, d: 3 } }), h.contentHash({ b: { d: 3, c: 2 }, a: 1 }));
assert.equal(h.contentHash({ a: 1 }), h.contentHash({ a: 1, 'Self Healed': true, 'Self Heal Attempts': 2 }));
assert.notEqual(h.contentHash({ a: 1 }), h.contentHash({ a: 2 }));
ok('the content hash ignores key order and the replay\'s own bookkeeping, and sees a real difference');

const base = () => ({ klass: 'K2', attempts_used: 0, probe: null, review_at: '2026-12-15T10:05:00Z', transcript_at: '2026-12-15T10:00:00Z', existing: null, payload_hash: 'H', log_pending: true });
assert.equal(h.decide(base()).action, 'replay');
ok('a K2 failure with a fresh review, no row and budget left is replayed');

let d = h.decide({ ...base(), klass: 'K1', probe: [true, true, true] });
assert.equal(d.action, 'replay');
for (const p of [null, [true, true], [true, false, true]]) { d = h.decide({ ...base(), klass: 'K1', probe: p }); assert.equal(d.action, 'stop'); assert.equal(d.code, 'probe_failing'); }
ok('K1 replays only after three passing probes; fewer or a failing one stops it');

d = h.decide({ ...base(), existing: { hash: 'H', pending: true } });
assert.equal(d.action, 'noop_success');
d = h.decide({ ...base(), existing: { hash: 'OTHER', pending: true } });
assert.equal(d.code, 'row_exists_different');
ok('a row with the same content is a no-op success; a row with different content is a safety stop');

assert.equal(h.decide({ ...base(), klass: null }).code, 'class_outside_k1_k2');
assert.equal(h.decide({ ...base(), review_at: null }).code, 'review_missing');
assert.equal(h.decide({ ...base(), review_at: '2026-12-15T09:00:00Z' }).code, 'review_older_than_transcript');
assert.equal(h.decide({ ...base(), log_pending: false }).code, 'log_not_pending');
assert.equal(h.decide({ ...base(), attempts_used: 3 }).code, 'budget_spent');
ok('every safety stop is named: outside class, review missing or older than the transcript, log no longer pending, budget spent');

const et = h.escalationText('K1', { reason: 'The key is still wrong.', submission: 'SUB-1', code: 'probe_failing', trace: { failed_run: '161000' } });
assert.match(et, /needs the architect/); assert.match(et, /SUB-1/); assert.match(et, /probe_failing/); assert.match(et, /161000/);
assert.match(h.escalationText(null, { reason: 'x', submission: 'S2' }), /outside K1\/K2/);
ok('a stop is escalated to Genie with the trace (class, stop code, reason, failed run)');
console.log(`${n} checks passed`);
