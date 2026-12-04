/**
 * Which model key each agent runs on (4 Dec 2026, Jason's 219J standard): the BHA key list,
 * a change of live key, and a key that is not BHA's. Pure, no database or network.
 * Run with: npm run test:model-keys
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
try { require.resolve('pg'); } catch {
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (req, ...rest) { return req === 'pg' ? { Pool: class {}, types: { setTypeParser() {} } } : load.call(this, req, ...rest); };
}
const mk = require(path.join(DIST, 'server/src/modelKeys.js'));

// 1. The two BHA keys the agents run on today are on the list, by provider.
assert.equal(mk.whose('Azyh6tmDAXXTUdPz').bha, true);
assert.equal(mk.whose('Azyh6tmDAXXTUdPz').provider, 'Anthropic');
assert.equal(mk.whose('obXfGhI1zrHGWcKo').provider, 'OpenRouter');

// 2. A key not on the list, or none at all, is not BHA's and says so.
assert.equal(mk.whose('someOtherOrgKey').bha, false);
assert.match(mk.whose('someOtherOrgKey').org, /not BHA/);
assert.equal(mk.whose(null).bha, false);
assert.equal(mk.whose(null).org, 'none declared');

// 3. The credential is read from the live version's config.
assert.equal(mk.credentialOf({ config: { credential: 'Azyh6tmDAXXTUdPz' } }), 'Azyh6tmDAXXTUdPz');
assert.equal(mk.credentialOf({ config: {} }), null);
assert.equal(mk.credentialOf({}), null);

// 4. The first read is not a change; a different key on a later read is.
assert.deepEqual(mk.judge(null, 'Azyh6tmDAXXTUdPz'), { changed: false, not_bha: false });
assert.deepEqual(mk.judge({ credential: 'Azyh6tmDAXXTUdPz', version: 'v1', at: 'x' }, 'Azyh6tmDAXXTUdPz'), { changed: false, not_bha: false });
// The 3 Dec case: a swap to another org's key is both a change and not BHA's.
assert.deepEqual(mk.judge({ credential: 'Azyh6tmDAXXTUdPz', version: 'v1', at: 'x' }, 'otherOrg'), { changed: true, not_bha: true });
// Back onto a BHA key: a change, and fine.
assert.deepEqual(mk.judge({ credential: 'otherOrg', version: 'v1', at: 'x' }, 'Azyh6tmDAXXTUdPz'), { changed: true, not_bha: false });

console.log('test:model-keys: all checks passed');
