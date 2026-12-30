/*
 * The shared connector is an agent to the loop proof rules (30 Dec 2026, PUD6), Destiny's or Jason's instruction
 * overrules them on the record, and a loop with no parts list can pass its invoice check.
 * Pure: no database, no network. Prints "agent-connector: N checks passed." when every check passes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const stubQuery = async (sql) => {
  if (/FROM engine_events/.test(sql)) return { rows: [{ detail: { check_id: 'DC-1-AAAA', outcome: 'gaps', next: ['no parts list was given'] } }] };
  return { rows: [] };
};
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: stubQuery, withTransaction: async (fn) => fn({ query: stubQuery }), afterCommit: () => {}, tx: async (fn) => fn({ query: stubQuery }) } };
const guards = require(path.join(DIST, 'server/src/writeGuards.js'));
const doc = require(path.join(DIST, 'server/src/documentCheck.js'));

const DESTINY = 'U0AEW3TBYH1';
const fields = { loop_id: 'LOOP-1-AAAA', Status: 'In Progress', lane_tag: 'VFARM_HARDWARE', What: 'Withdraw one of two board return dates', 'Assignee Slack User ID': 'U0AF011R821', decision_log: ['kept'] };
const row = { id: '1', natural_id: 'LOOP-1-AAAA', fields };
const close = { Status: 'Closed', 'Close Why': 'The board came back soldered and the invoice is on record.', 'Close Evidence': 'DC-1-AAAA, audit 12345', 'Close Assumptions': 'none' };
const plan = (opts, requester = DESTINY, f = close) => guards.planUpdate('loops', row, { ...f }, requester, opts);
const SAID = 'finish PUD6 yourself please, close it';

let n = 0;
const ok = (name) => (n++, console.log(`  ok  ${name}`));

(async () => {
  let p = await plan({});
  assert.equal(p.ok, false); assert.equal(p.reason, 'proof_required'); assert.match(p.message, /overrule/);
  ok('the shared connector is refused by the document check, and told the one way past');

  p = await plan({ agent: 'genie' });
  assert.equal(p.ok, false); assert.doesNotMatch(p.message, /send the same call with "overrule"/);
  ok('an agent token is refused and offered no overrule');

  p = await plan({ agent: 'genie', overrule: SAID });
  assert.equal(p.reason, 'overrule_refused');
  p = await plan({ overrule: SAID }, 'U0AF011R821');
  assert.equal(p.reason, 'overrule_refused');
  p = await plan({ overrule: 'yes' });
  assert.equal(p.reason, 'overrule_refused');
  ok('an overrule from an agent token, a builder, or with no instruction is refused');

  p = await plan({ overrule: SAID });
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.fields.decision_log.length, 2); assert.equal(p.fields.decision_log[0], 'kept');
  assert.match(p.fields.decision_log[1], /\(Claude, per Destiny\): OVERRULE .*document_check.*finish PUD6 yourself/);
  assert.ok(p.checks.some((c) => c.guard === 'document_check' && c.result === 'skipped' && /overruled by/.test(c.note)));
  ok('Destiny’s instruction lifts it and is written on the loop as an overrule');

  p = await plan({}, DESTINY, { 'Due Date': '2027-01-09' });
  assert.equal(p.ok, false); assert.equal(p.reason, 'sop_rule_refused');
  ok('the shared connector needs a named decision to move a date, like any agent');

  assert.equal(doc.partsListRefusal(fields, 0, 'one board, one invoice'), null);
  assert.match(doc.partsListRefusal({ What: 'Reimburse Jegan for the parts list' }, 0, 'none'), /needs its parts list/);
  assert.match(doc.partsListRefusal(fields, 1, 'none'), /cannot both/);
  const claim = [{ claim: { part: 'board', vendor: 'DSR', invoice_no: '141', amount: 1475 }, outcome: 'pass', why: [], read: null }];
  assert.equal(doc.settleAll(claim, [], null).outcome, 'gaps');
  assert.equal(doc.settleAll(claim, [], null, 'one board, one invoice').outcome, 'pass');
  ok('a loop with no parts list can pass, and one that speaks of a parts list cannot skip it');

  console.log(`agent-connector: ${n} checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
