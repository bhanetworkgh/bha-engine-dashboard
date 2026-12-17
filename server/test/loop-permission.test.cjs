/** Loop update permission: admin, assignee, working builder, unassigned. Run with: npm run test:loop-permission */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { loopPermission } = require(path.join(DIST, 'server/src/writeGuards'));
const row = { id: 1, fields: { loop_id: 'LOOP-X', 'Assignee Slack User ID': 'UJEGAN', working_builder: 'UKAVIN' } };
const t = (who, r = row) => loopPermission(r, who, []);
assert.equal(t('UJEGAN'), null);
assert.equal(t('UKAVIN'), null);
assert.equal(t('U0AEW3TBYH1'), null);
assert.equal(t('U0A9V97949F'), null);
assert.equal(t('USTRANGER').reason, 'not_permitted');
assert.equal(t('UKAVIN', { id: 2, fields: { 'Assignee Slack User ID': 'UJEGAN' } }).reason, 'not_permitted');
assert.equal(t('USTRANGER', { id: 3, fields: {} }), null);
console.log('  ok  loop permission: admin, assignee, working builder, unassigned');
