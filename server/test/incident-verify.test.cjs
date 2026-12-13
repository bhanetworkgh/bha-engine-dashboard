// OZDG: BHARAG decides an incident is closed. Pure, no database.
const assert = require('node:assert/strict');
const { judge } = require('../../server-dist/server/src/incidentVerify.js');
const { notInLedger } = require('../../server-dist/server/src/monitoringTwin.js');

assert.equal(judge({ incident: { resolution_status: 'self_healed' } }).state, 'verified_closed');
assert.equal(judge({ incident: { resolution_status: 'manually_resolved' } }).state, 'verified_closed');
assert.equal(judge({ incident: { resolution_status: 'wont_fix' } }).state, 'verified_closed');
assert.equal(judge({ incident: { resolution_status: 'open' } }).state, 'closed_unverified', 'closed here, still open there');
assert.equal(judge({ incident: { resolution_status: 'retrying' } }).state, 'closed_unverified');
assert.equal(judge({ error: { status: 404, message: 'INCIDENT_NOT_FOUND' } }).state, 'not_in_bharag');
assert.equal(judge({ error: { status: 500, message: 'boom' } }).state, 'unknown', 'a failed read is never a verdict');
assert.equal(judge({ incident: {} }).state, 'unknown');
assert.equal(judge({}).state, 'unknown');

assert.equal(notInLedger(new Error('INCIDENT_NOT_FOUND')), true);
assert.equal(notInLedger(new Error('timeout')), false);
console.log('incident-verify: ok');
