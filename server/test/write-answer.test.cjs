/** A write's answer keeps its audit id readable. Run with: npm run test:write-answer */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { writeAnswer } = require(path.join(DIST, 'server/src/mcp/writeAnswer'));

const log = Array.from({ length: 40 }, (_, i) => `entry ${i} ${'x'.repeat(1200)}`);
const big = { ok: true, saved: true, before: { What: 'w', decision_log: log }, row: { id: 7, fields: { What: 'w', decision_log: [...log, 'new note, commit 24f4166'] } }, checks: [], audit_id: 26346 };
const a = writeAnswer(big, 'genie');
assert.ok(JSON.stringify(a).indexOf('"audit_id":26346') < 60);
assert.ok(JSON.stringify(a).length < 10_000);
assert.equal(a.changed_fields.decision_log.at(-1), 'new note, commit 24f4166');
assert.ok(!('What' in a.changed_fields)); assert.ok(!('before' in a));
console.log('  ok  a large agent write answer leads with its audit id and shows what changed');
const person = writeAnswer(big, null);
assert.ok('before' in person && Object.keys(person)[2] === 'audit_id');
console.log('  ok  a person\'s answer keeps everything, audit id still first');
assert.equal(writeAnswer('text', 'genie'), 'text');
assert.deepEqual(writeAnswer({ rows: [] }, 'genie'), { rows: [] });
console.log('  ok  reads are left alone');
console.log('\n3 passed');
