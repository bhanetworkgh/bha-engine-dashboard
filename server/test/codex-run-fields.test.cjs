// Pure checks for codexRunFields (no database, no network).
const assert = require('node:assert');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { rebuild, failureOf, WRITE_NODE } = require(path.join(DIST, 'server/src', 'codexRunFields.js'));
const item = (json) => [{ data: { main: [[{ json }]] } }];
const rd = {
  'Map Builder Table (Submit)': item({ 'Submission ID': 'S1', 'Builder User ID': 'U1', 'Builder Name': 'B', Summary: 'sum', Transcript: 't', Timestamp: '2026-12-16T10:00:00Z', tableId: 'tbl1' }),
  'Find Existing Codex Row · GET': item({ rows: [{ fields: { Paid: 'Yes', 'Jason Status': 'Approved', 'Jason Notes': 'ok', Timestamp: '2026-12-15T00:00:00Z' } }] }),
  'Evaluate Layer 0 Gate': item({ layer0Passed: false, missingFields: ['x'] }),
  'Merge for Jason DM': item({ redFlagName: ' rf ', logClass: 'new', workParts: '[1]' }),
  [WRITE_NODE]: [{ error: { httpCode: '503', message: 'Service unavailable' } }],
};
let r = rebuild(rd, '2026-12-16T11:00:00Z');
assert.ok(r.ok); assert.strictEqual(r.submission_id, 'S1');
assert.strictEqual(r.fields.Paid, 'Yes'); assert.strictEqual(r.fields['Jason Status'], 'Approved');
assert.strictEqual(r.fields['Red Flag Name'], 'rf'); assert.strictEqual(r.fields['Layer0 Missing'], '["x"]');
assert.strictEqual(r.fields['Codex Incomplete'], true); assert.strictEqual(r.fields.Timestamp, '2026-12-15T00:00:00Z');
assert.strictEqual(r.fields['Layer 1 Reviewed By'], 'n8n Layer 1 (Claude Sonnet 5)');
assert.deepStrictEqual(failureOf(rd), { status: 503, message: 'Service unavailable' });
delete rd['Merge for Jason DM'];
assert.strictEqual(rebuild(rd, 'x').ok, false);
assert.strictEqual(rebuild({}, 'x').ok, false);
console.log('codex-run-fields: 6 checks passed');
