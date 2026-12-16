/**
 * Codex alerting (16 Dec 2026, Destiny, LOOP-1797432590288-AOGZ, SOP d4db78f8): K1/K2 classification, the 30-minute
 * stuck rule, builder resolution and the DM text. Pure, no network, no database.
 * Run with:  npm run test:codex-alerting
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const c = require(path.join(DIST, 'server/src', 'codexAlerting.js'));
let n = 0; const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const now = new Date('2026-12-16T12:00:00Z');

assert.equal(c.classifyError('Request failed with status code 401'), 'K1');
assert.equal(c.classifyError('dashboard key missing or wrong'), 'K1');
assert.equal(c.classifyError('The service refused: 403 Forbidden'), 'K1');
assert.equal(c.classifyError('Request failed with status code 502'), 'K2');
assert.equal(c.classifyError('timeout of 30000ms exceeded'), 'K2');
assert.equal(c.classifyError('Request failed with status code 422 schema validation'), null);
assert.equal(c.classifyError(''), null);
ok('K1 (401/403/key) and K2 (5xx/timeout) are matched; any other code is not');

const runs = [
  { execution_id: '1', status: 'waiting', started_at: '2026-12-16T11:20:00Z', builder: 'U0AAAAAAAAA' },
  { execution_id: '2', status: 'running', started_at: '2026-12-16T11:45:00Z' },
  { execution_id: '3', status: 'success', started_at: '2026-12-16T10:00:00Z' },
];
let a = c.detect({ runs, incidents: [], now });
assert.deepEqual(a.map((x) => x.key), ['a1:1']);
ok('a run not finished after 30 minutes is A1; a younger one and a finished one are not');

a = c.detect({ runs: [], now, incidents: [
  { id: 'INC-1', summary: 'Bays — Submit Actions / Save to Codex failing', error: 'status code 401', node: 'Save to Codex', at: null, builder: 'U0AAAAAAAAA' },
  { id: 'INC-2', summary: 'Bays — Submit Actions / Layer 1', error: 'schema validation failed', node: 'Layer 1', at: null },
] });
assert.deepEqual(a.map((x) => [x.key, x.kind]), [['a2:INC-1', 'K1']]);
ok('an incident with a K1 error is A2; one with another error is left to the normal handler');

const known = new Map([['U0AAAAAAAAA', 'Kavin'], ['U0AEW3TBYH1', 'Destiny']]);
assert.equal(c.builderIn('{"Builder User ID":"U0AAAAAAAAA"}', known), 'U0AAAAAAAAA');
assert.equal(c.builderIn('paged U0AEW3TBYH1 and U0AAAAAAAAA', known), 'U0AAAAAAAAA');
assert.equal(c.builderIn('no ids here U0ZZZZZZZZZ', known), null);
ok('the builder is read from a Builder User ID or a known Slack id, never guessed, and Destiny is never the builder');

const t = c.dmText(a[0], 'Kavin', true);
assert.match(t, /K1/); assert.match(t, /Kavin/); assert.match(t, /not lost/);
assert.match(c.dmText({ ...a[0], builder: null }, null, false), /Destiny alone/);
ok('the DM names the kind, the builder and the next step; with no builder it says so');
console.log(`\n${n} checks passed`);
