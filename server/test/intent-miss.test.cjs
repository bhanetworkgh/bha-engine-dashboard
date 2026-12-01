/**
 * What a miss on the intent check leads to (1 Dec 2026, INC-BAYS.AGENT-141): the pure decision only.
 * Run with: npm run test:intent-miss
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ic = require(path.join(DIST, 'server/src/intentCheck'));
assert.equal(ic.missOutcome(0, false), 'first'); console.log('  ok  a first miss is refused once for a correction');
assert.equal(ic.missOutcome(1, false), 'raise'); console.log('  ok  a second miss with nothing done raises an incident');
assert.equal(ic.missOutcome(1, true), 'already_done'); assert.equal(ic.missOutcome(0, true), 'already_done');
console.log('  ok  an extra call after the ask was already carried out is refused without an incident');
process.exit(0);
