/*
 * A note on a record is not a build (11 Dec 2026, Destiny; Jason could not approve Genie's note on XJ5X,
 * GAP-1796929926816-SMR5). Pure: no database, no network.
 *
 * Run with:  npm run test:genie-note-only
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ga = require(path.join(DIST, 'server/src/genieApprovals.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const note = { kind: 'loops', natural_id: 'LOOP-1796837246946-XJ5X', requester_user_id: 'U0A9V97949F', append: { decision_log: ['2026-12-10 (Genie): Google sign-in is fix deployed, not proven.'] }, ask: { channel_id: 'C0ASMPYQLG3', thread_ts: '1.2' } };
assert.equal(ga.isNoteOnly('dashboard', 'update_record', note), true);
ok('an append to a record is a note, not a build');

assert.equal(ga.isNoteOnly('dashboard', 'update_record', { ...note, fields: { Status: 'Closed' } }), false);
assert.equal(ga.isNoteOnly('dashboard', 'update_record', { ...note, replace: { What: [{ find: 'a', with: 'b' }] } }), false);
assert.equal(ga.isNoteOnly('dashboard', 'update_record', { ...note, fields: {} }), true);
ok('a note that also changes a field or replaces text is judged as the change it is; an empty fields object is still a note');

assert.equal(ga.isNoteOnly('dashboard', 'update_record', { kind: 'loops', natural_id: 'X', fields: { What: 'x' } }), false);
assert.equal(ga.isNoteOnly('dashboard', 'update_record', { kind: 'loops', natural_id: 'X', append: {} }), false);
assert.equal(ga.isNoteOnly('dashboard', 'update_record', { kind: 'loops', natural_id: 'X', append: [] }), false);
assert.equal(ga.isNoteOnly('dashboard', 'update_record', undefined), false);
ok('no append, an empty append and no arguments are not notes');

assert.equal(ga.isNoteOnly('github', 'update_record', note), false);
assert.equal(ga.isNoteOnly('dashboard', 'create_record', note), false);
assert.equal(ga.isNoteOnly('dashboard', 'archive_record', note), false);
assert.equal(ga.isNoteOnly('render', 'trigger_deploy', note), false);
ok('only the dashboard update_record tool counts; a deploy, a create or another server never does');

// 20 Dec 2026, GAP-1797795420388-JSRN: a watch update is bookkeeping, so the build gate (revenue path, asset plan) never asks for it.
const watch = { watch_id: 'DW-1793637499997-GR8U', owner_user_id: 'U0AEW3TBYH1', requester_user_id: 'U0A9V97949F', next_step: 'Track the close-out.', replace: true };
for (const tool of ['update_decision_watch', 'open_decision_watch', 'snooze_decision_watch', 'reopen_decision_watch', 'set_watch_upstream']) {
  assert.equal(ga.isNoteOnly('dashboard', tool, watch), true, tool);
}
assert.equal(ga.isNoteOnly('github', 'update_decision_watch', watch), false);
assert.equal(ga.isNoteOnly('dashboard', 'close_decision_watch', watch), false);
ok('a decision-watch update, open, snooze or reopen is bookkeeping on the dashboard only; closing a watch and other servers are not');

console.log(`${n} genie-note-only checks passed.`);
