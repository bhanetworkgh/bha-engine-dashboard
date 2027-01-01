'use strict';
const assert = require('node:assert');
const { latestDecisions } = require('../dist/mcp/findRecords.js');

assert.deepStrictEqual(latestDecisions(undefined), []);
assert.deepStrictEqual(latestDecisions('text'), []);
assert.deepStrictEqual(latestDecisions(['a', 'b', 'c', 'd', 'e', 'f']), ['f', 'e', 'd', 'c', 'b']);
const long = latestDecisions(['x'.repeat(700)])[0];
assert.ok(long.startsWith('x'.repeat(600)) && long.includes('cut: 100 more chars'));
console.log('latest-decisions: 4 checks passed');
