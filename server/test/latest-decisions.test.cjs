'use strict';
const assert = require('node:assert');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { latestDecisions } = require(path.join(DIST, 'server/src/mcp/findRecords.js'));

assert.deepStrictEqual(latestDecisions(undefined), []);
assert.deepStrictEqual(latestDecisions('text'), []);
assert.deepStrictEqual(latestDecisions(['a', 'b', 'c', 'd', 'e', 'f']), ['f', 'e', 'd', 'c', 'b']);
const long = latestDecisions(['x'.repeat(700)])[0];
assert.ok(long.startsWith('x'.repeat(600)) && long.includes('cut: 100 more chars'));
console.log('latest-decisions: 4 checks passed');
