/**
 * OERU on Genie's Approve card (12 Dec 2026, LOOP-1796991238287-OERU). An approved call that closes a loop carries
 * why, evidence and assumptions: what it already has is kept, what the approver types fills the rest, and a gap is
 * refused by name. Pure: no database, no network.
 *
 * Run with:  npm run test:genie-approval-close
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ga = require(path.join(DIST, 'server/src/genieApprovals.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const close = { kind: 'loops', natural_ids: ['LOOP-1-ABCD'], requester_user_id: 'U1', fields: { Status: 'Closed' }, append: { decision_log: 'x' } };
assert.equal(ga.closesLoop('dashboard', 'update_records', close), true);
assert.equal(ga.closesLoop('dashboard', 'update_record', { ...close, natural_id: 'LOOP-1-ABCD' }), true);
assert.equal(ga.closesLoop('dashboard', 'archive_record', { kind: 'loops', natural_id: 'LOOP-1-ABCD', reason: 'r' }), true);
ok('a loop close by update_record, update_records or archive_record is recognised');

assert.equal(ga.closesLoop('dashboard', 'update_records', { ...close, fields: { Status: 'In Progress' } }), false);
assert.equal(ga.closesLoop('dashboard', 'update_records', { ...close, kind: 'codex' }), false);
assert.equal(ga.closesLoop('slack', 'update_records', close), false);
assert.equal(ga.closesLoop('dashboard', 'create_record', close), false);
ok('other updates, other kinds, other servers and other tools are left alone');

const bare = ga.withCloseRationale('update_records', close, {});
assert.equal(bare.ok, false);
assert.match(bare.message, /Close Why/);
assert.match(bare.message, /Close Evidence/);
assert.match(bare.message, /Close Assumptions/);
ok('a close with nothing is refused naming all three fields');

const partial = ga.withCloseRationale('update_records', close, { why: 'Jegan closed it on the 0.4.7 proof, as Jason directed.' });
assert.equal(partial.ok, false);
assert.doesNotMatch(partial.message, /Close Why/);
ok('a gap names only what is still missing');

const full = ga.withCloseRationale('update_records', close, { why: 'Jegan closed it on the 0.4.7 proof, as Jason directed.', evidence: 'EV-1796990162977-99MP and PR #74', assumptions: 'none' });
assert.equal(full.ok, true);
assert.deepEqual(full.added.sort(), ['assumptions', 'evidence', 'why']);
assert.equal(full.args.why.startsWith('Jegan'), true);
assert.equal(full.args.evidence, 'EV-1796990162977-99MP and PR #74');
assert.equal(close.why, undefined);
ok('the approver\'s three fields join the call as why, evidence and assumptions, and the stored call is not mutated');

const carried = ga.withCloseRationale('update_records', { ...close, why: 'The 0.4.7 proof is on the loop and Jason directed it.', evidence: 'PR #74', assumptions: 'none' }, {});
assert.equal(carried.ok, true);
assert.deepEqual(carried.added, []);
ok('a call that already carries all three needs nothing from the pop-up');

const own = ga.withCloseRationale('update_records', { ...close, why: 'The call already says why, in full.' }, { why: 'typed later and ignored', evidence: 'run 48860753898', assumptions: 'none' });
assert.equal(own.ok, true);
assert.equal(own.args.why, 'The call already says why, in full.');
assert.deepEqual(own.added.sort(), ['assumptions', 'evidence']);
ok('what the call carries wins over what is typed');

const arch = ga.withCloseRationale('archive_record', { kind: 'loops', natural_id: 'LOOP-1-ABCD', reason: 'Duplicate of LOOP-2-WXYZ, kept there.' }, { evidence: 'LOOP-2-WXYZ', assumptions: 'none' });
assert.equal(arch.ok, true);
assert.equal(arch.args.why, undefined);
ok('on archive_record the reason is the why');

assert.equal(ga.withCloseRationale('update_records', close, { why: 'long enough reason text here', evidence: 'no reference at all', assumptions: 'none' }).ok, false);
ok('evidence with nothing to open is refused');

console.log(`\n${n} checks passed`);
