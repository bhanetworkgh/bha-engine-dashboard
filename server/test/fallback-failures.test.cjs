/**
 * What the backup said when the primary failed (4 Dec 2026, Destiny — execution 131528, where the alert named
 * Anthropic's out-of-credit error while the OpenRouter backup had failed three times with 402). Pure.
 *
 * Run with:  npm run test:fallback-failures
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ff = require(path.join(DIST, 'server/src/fallbackFailures'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const or402 = (t) => ({ startTime: t, executionStatus: 'error', error: { message: 'Payment required - perhaps check your payment details?', description: "This request's maximum cost exceeds your available credits. Add credits, or lower max_tokens or prompt size." } });
const run131528 = { data: { resultData: { runData: {
  'Claude Sonnet — Code Review (Anthropic primary)': [{ executionStatus: 'error', error: { message: 'Bad request - please check your parameters' } }],
  'Claude Sonnet — Code Review (OpenRouter fallback)': [or402(1), or402(2), or402(3)],
  'Code Review Input': [{ executionStatus: 'success' }],
} } } };

const f = ff.findFallbackFailures(run131528);
assert.equal(f.length, 1); assert.equal(f[0].node, 'Claude Sonnet — Code Review (OpenRouter fallback)'); assert.equal(f[0].runs, 3);
assert.match(f[0].message, /exceeds your available credits/);
ok('the 131528 shape: the OpenRouter fallback is found, three tries, its own reason rather than n8n\'s wrapper');
assert.match(ff.sentence(f), /^The backup also failed: .*\(3 tries\): .*available credits/);
ok('one line for the alert names the backup, the tries and the reason');

assert.deepEqual(ff.findFallbackFailures({ data: { resultData: { runData: { 'Match Loops — OpenRouter (backup HTTP)': [{ executionStatus: 'success' }] } } } }), []);
ok('a backup that answered is not a failure');
assert.deepEqual(ff.findFallbackFailures({ data: { resultData: { runData: { 'Code Review': [{ executionStatus: 'error', error: { message: 'x' } }] } } } }), []);
ok('a failed node that is not a backup is left to the alert as it is');
assert.deepEqual(ff.findFallbackFailures(null), []); assert.equal(ff.sentence([]), null);
ok('no run, or no backup failed, says nothing');
const bare = ff.findFallbackFailures({ data: { resultData: { runData: { 'Ask OpenRouter (backup HTTP)': [{ executionStatus: 'error' }] } } } });
assert.equal(bare[0].message, 'failed (n8n recorded no message)');
ok('a backup that failed with no message is still named, never dropped');

console.log(`\n${n} passed`);
