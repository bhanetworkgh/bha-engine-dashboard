/**
 * Edit before approve (D5, 5 Dec 2026; Jason in C0ASMPYQLG3 1796385562.991359). Destiny or Jason change a Genie
 * proposal's words, and only its words, before approving. Pure: no database, no network.
 *
 * Run with:  npm run test:genie-approval-edit
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ga = require(path.join(DIST, 'server/src/genieApprovals.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const call = { kind: 'loops', natural_id: 'LOOP-1-ABCD', requester_user_id: 'U0A9V97949F', fields: { What: 'Old title', Status: 'Open', 'Blocked By': 'Jegan' }, append: { decision_log: '2026-12-05 (Jason): GO' }, ask: { channel_id: 'C1', thread_ts: '1.2' }, dry_run: false };
const paths = ga.editableFields(call).map((f) => f.path.join('.'));
assert.deepEqual(paths, ['fields.What', 'fields.Blocked By', 'append.decision_log']);
ok('only text fields are offered; ids, the ask, the requester and switches are not');

const post = { channel_id: 'C0ATTFED35E', text: 'Hello team', thread_ts: '1.2' };
assert.deepEqual(ga.editableFields(post).map((f) => f.path.join('.')), ['text']);
ok('a message offers its text, never its channel or thread');

const a = ga.applyEdits(call, [{ path: ['fields', 'What'], value: 'New title' }, { path: ['fields', 'Blocked By'], value: 'Jegan' }]);
assert.equal(a.ok, true);
assert.equal(a.args.fields.What, 'New title');
assert.equal(call.fields.What, 'Old title');
assert.deepEqual(a.changed, [{ path: ['fields', 'What'], before: 'Old title', after: 'New title' }]);
ok('an edit changes that field only, keeps the original, and skips an unchanged value');

assert.equal(ga.applyEdits(call, [{ path: ['natural_id'], value: 'LOOP-2-XXXX' }]).ok, false);
assert.equal(ga.applyEdits(call, [{ path: ['ask', 'channel_id'], value: 'C9' }]).ok, false);
assert.equal(ga.applyEdits(call, [{ path: ['fields', 'Nope'], value: 'x' }]).ok, false);
ok('what the call acts on, where it was asked and a field that is not there are refused');

assert.equal(ga.applyEdits(call, [{ path: ['fields', 'What'], value: '   ' }]).ok, false);
assert.equal(ga.applyEdits(call, [{ path: ['fields', 'What'], value: 'x'.repeat(ga.EDIT_MAX + 1) }]).ok, false);
assert.equal(ga.applyEdits(call, []).ok, false);
ok('emptying a field, text past the limit and no edits are refused');

assert.deepEqual(ga.editableFields({ serviceId: 'srv-1', workflowId: 'w', threadTs: '1.2', name: 'Digest' }).map((f) => f.path.join('.')), ['name']);
ok('camelCase ids are never offered');

assert.deepEqual(ga.editableFields({ method: 'create', owner: 'bhanetworkgh', repo: 'r', title: 'T', body: 'B', fields: { Status: 'Open', What: 'W' } }).map((f) => f.path.join('.')), ['title', 'body', 'fields.What']);
ok('what a call acts on (method, owner, repo, status) is never offered');

assert.ok(ga.APPROVAL_EVENTS.includes('genie_approval_edited'));
ok('every edit is an engine event');

console.log(`\n${n} checks passed`);
