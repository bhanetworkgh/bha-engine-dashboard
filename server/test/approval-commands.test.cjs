/*
 * Governed approval commands (30 Dec 2026, Jason in C0CMPB01EQN). Part 1 is pure; part 2 runs against a throwaway
 * database (DATABASE_URL on localhost, name ending _test) with Slack stood in.
 *
 * Run with:  npm run test:approval-commands
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
process.env.DATABASE_URL = url || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const load = (m) => require(path.join(DIST, 'server/src', m));
const ac = load('approvalCommands.js');
let n = 0;
const ok = (x) => console.log(`  ok ${++n} ${x}`);

const LOOP = 'LOOP-1788044070655-TT7K';
const RG = 'RG-20261230-02';
const MS = 'MS-1798641653236-5EYH';
const JASON = 'U0A9V97949F';
const msgText = (over = {}) => {
  const f = { loop_id: LOOP, gleaning_id: RG, milestone_id: MS, expected_status: 'PROPOSAL', new_status: 'APPROVED_NOT_IMPLEMENTED', constraints: 'no doctrinized until the tests are logged', gates: 'Research Twin stays DEFER', why: 'the guard family needs a recorded approval', ...over };
  return `<@U0ADAEB9JTH> *APPROVE_MILESTONE_PATH*\n${Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n')}`;
};

const good = ac.parse(msgText());
assert.equal(good.ok, true);
assert.deepEqual(good.command.targets, { loop_id: LOOP, gleaning_id: RG, milestone_id: MS });
ok('a command with its targets, statuses, constraints, gates and why is read');
for (const t of ['I approve this as canonical. Go ahead.', 'Approved: RG-20261230-02 is canonical', 'please run APPROVE_MILESTONE_PATH later', '']) {
  const r = ac.parse(t);
  assert.equal(r.reason, 'no_command', t);
  assert.equal(r.message, ac.NO_CHANGE);
}
ok('narrative acceptance is no command and answers the fixed sentence');
assert.equal(ac.parse(msgText({ why: null })).reason, 'fields_missing');
assert.equal(ac.parse(msgText({ gates: null })).reason, 'fields_missing');
assert.equal(ac.parse(msgText({ loop_id: null })).reason, 'targets_required');
assert.equal(ac.parse(msgText({ loop_id: 'TT7K' })).reason, 'bad_target');
assert.equal(ac.parse(msgText({ new_status: 'approved' })).reason, 'bad_status');
assert.equal(ac.parse(msgText({ new_status: 'DOCTRINIZED' })).reason, 'not_approved_first');
assert.equal(ac.parse(msgText({ expected_status: 'APPROVED_NOT_IMPLEMENTED', new_status: 'DOCTRINIZED' })).reason, 'evidence_required');
assert.equal(ac.parse(`SET_DOCTRINE_STATUS\nloop_id: ${LOOP}\nexpected_status: PROPOSAL\nnew_status: APPROVED_NOT_IMPLEMENTED\nconstraints: a\ngates: b\nwhy: because it was reviewed`).reason, 'targets_required');
assert.equal(ac.parse(`APPROVE_ARCHITECTURE\nloop_id: ${LOOP}\nand also the other thing`).reason, 'unreadable_line');
ok('a missing or wrong field refuses the whole command');
assert.deepEqual(ac.parseLink('https://x.slack.com/archives/C0CMPB01EQN/p1798639736557759'), { channel: 'C0CMPB01EQN', ts: '1798639736.557759', thread: '1798639736.557759' });
assert.equal(ac.parseLink('https://x.slack.com/archives/C0CMPB01EQN/p1798640000000001?thread_ts=1798639736.557759&cid=C0').thread, '1798639736.557759');
ok('message links are read, replies included');
assert.equal(ac.guardFields({ 'Architecture Status': 'PROPOSAL' }, { 'Architecture Status': 'DOCTRINIZED' }, false).reason, 'use_approval_command');
assert.equal(ac.guardFields(null, { 'Architecture Status': 'APPROVED_NOT_IMPLEMENTED' }, false).reason, 'use_approval_command');
assert.deepEqual(ac.guardFields({ 'Architecture Status': 'APPROVED_NOT_IMPLEMENTED' }, { What: 'x' }, true).fields, { What: 'x', 'Architecture Status': 'APPROVED_NOT_IMPLEMENTED' });
ok('no other door writes the approval field, and a whole-record write keeps it');

async function main() {
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
    console.log(`\n${n} checks passed (part 2 skipped: DATABASE_URL is not a local _test database)`);
    return;
  }
  await load('migrations.js').migrate();
  const { query, getPool } = load('pg.js');
  const mirror = load('mirror.js');
  const engineWrite = load('engineWrite.js');
  await query(`DELETE FROM engine_approval_commands; DELETE FROM engine_gleanings`);
  await query(`DELETE FROM engine_events WHERE event_type = 'approval_command_applied'`);
  await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [LOOP]);
  // A milestone is never deleted, so this half runs once per database (CI's is fresh).
  await mirror.upsert('loops', { fields: { loop_id: LOOP, What: 'closed loop', Status: 'Closed', decision_log: [`2026-12-30 (Destiny): gleaning ${RG}.`] }, builder_id: 'destiny' }, 'engine');
  await query(`INSERT INTO engine_milestones (milestone_id, name, type, target_kind, target_date, owner_slack_id, linked_loops, status, created_by, proof_condition)
               VALUES ($1, 'approval test', 'runway_deliverable', 'date', '2027-01-14', 'U0AEW3TBYH1', $2, 'planned', 'U0AEW3TBYH1', 'three tests on record and logged')`, [MS, [LOOP]]);
  const loop = async () => (await query(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1`, [LOOP])).rows[0];
  const ms = async () => (await query(`SELECT approval_status, status FROM engine_milestones WHERE milestone_id = $1`, [MS])).rows[0];
  const LINK = 'https://x.slack.com/archives/C0CMPB01EQN/p1798700000000100?thread_ts=1798639736.557759';
  const slackWith = (text, user = JASON, extra = {}) => async () => ({ ok: true, messages: [{ ts: '1798700000.000100', user, text, ...extra }] });
  const before = JSON.stringify((await loop()).fields);
  const untouched = async () => { assert.equal(JSON.stringify((await loop()).fields), before); assert.equal((await ms()).approval_status, null); };

  assert.equal((await ac.apply({ link: LINK }, slackWith('Approved, go ahead with all three.'))).message, ac.NO_CHANGE);
  assert.equal((await ac.apply({ link: LINK }, slackWith(msgText(), 'U0AF011R821'))).reason, 'not_permitted');
  assert.equal((await ac.apply({ link: LINK }, slackWith(msgText(), JASON, { bot_id: 'B1' }))).reason, 'not_permitted');
  assert.equal((await ac.apply({ link: LINK }, slackWith(msgText({ expected_status: 'APPROVED_NOT_IMPLEMENTED', new_status: 'PROPOSAL' })))).reason, 'status_mismatch');
  assert.equal((await ac.apply({ link: LINK }, slackWith(msgText({ gleaning_id: 'RG-20261230-09' })))).reason, 'gleaning_not_found');
  assert.equal((await ac.apply({ link: LINK }, slackWith(msgText({ milestone_id: 'MS-1798641653236-ZZZZ' })))).reason, 'not_found');
  assert.equal((await ac.apply({ link: LINK }, async () => ({ ok: false, error: 'channel_not_found' }))).reason, 'unreadable');
  await untouched();
  ok('narrative, another author, a bot, a wrong expected status and a bad target write nothing');

  const dry = await ac.apply({ link: LINK, dry_run: true }, slackWith(msgText()));
  assert.equal(dry.ok, true);
  assert.equal(dry.written.length, 3);
  await untouched();
  ok('a dry run names all three changes and writes none');

  const done = await ac.apply({ link: LINK }, slackWith(msgText()));
  assert.equal(done.ok, true, done.message);
  const l = await loop();
  assert.equal(l.fields['Architecture Status'], 'APPROVED_NOT_IMPLEMENTED');
  assert.equal(l.fields.Status, 'Closed');
  assert.match(l.fields.decision_log.at(-1), /\(Jason\): APPROVE_MILESTONE_PATH .*PROPOSAL -> APPROVED_NOT_IMPLEMENTED.*Why: .*Constraints: .*Gates: /);
  assert.deepEqual(await ms(), { approval_status: 'APPROVED_NOT_IMPLEMENTED', status: 'planned' });
  const s = await ac.state(RG);
  assert.equal(s.gleanings[0].doctrine_status, 'APPROVED_NOT_IMPLEMENTED');
  const again = await ac.apply({ link: LINK }, slackWith(msgText()));
  assert.equal(again.already_applied, true);
  assert.equal((await loop()).fields.decision_log.length, l.fields.decision_log.length);
  assert.equal(Number((await query(`SELECT count(*) AS c FROM engine_events WHERE event_type = 'approval_command_applied'`)).rows[0].c), 1);
  ok('the command moves loop, gleaning and milestone together, logs it once, and a repeat writes nothing');

  const ctx = { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() };
  await assert.rejects(engineWrite.patchRecord('loops', l.id, { 'Architecture Status': 'DOCTRINIZED' }, ctx), /use_approval_command/);
  await engineWrite.patchRecord('loops', l.id, { What: 'edited' }, ctx);
  assert.equal((await loop()).fields['Architecture Status'], 'APPROVED_NOT_IMPLEMENTED');
  ok('the engine write door refuses the field and leaves it through other edits');

  // The other two commands' passing paths. The loop goes back to PROPOSAL through the database, which no door allows.
  await query(`UPDATE engine_loops SET fields = fields - 'Architecture Status' WHERE natural_id = $1`, [LOOP]);
  const other = (command, f, ts) => async () => ({ ok: true, messages: [{ ts, user: JASON, text: `${command}\n${Object.entries({ ...f, constraints: 'test only', gates: 'test only', why: 'passing path of this command' }).map(([k, v]) => `${k}: ${v}`).join('\n')}` }] });
  const linkAt = (ts) => `https://x.slack.com/archives/C0CMPB01EQN/p${ts.replace('.', '')}?thread_ts=1798639736.557759`;
  const arch = await ac.apply({ link: linkAt('1798700000.000200') }, other('APPROVE_ARCHITECTURE', { loop_id: LOOP, expected_status: 'PROPOSAL', new_status: 'APPROVED_NOT_IMPLEMENTED' }, '1798700000.000200'));
  assert.equal(arch.ok, true, arch.message);
  assert.equal((await loop()).fields['Architecture Status'], 'APPROVED_NOT_IMPLEMENTED');
  ok('APPROVE_ARCHITECTURE moves the loop');

  await query(`DELETE FROM engine_gleanings`);
  const set = await ac.apply({ link: linkAt('1798700000.000300') }, other('SET_DOCTRINE_STATUS', { gleaning_id: RG, loop_id: LOOP, expected_status: 'PROPOSAL', new_status: 'APPROVED_NOT_IMPLEMENTED' }, '1798700000.000300'));
  assert.equal(set.ok, true, set.message);
  assert.deepEqual(set.written.map((c) => c.target), ['gleaning_id']);
  assert.equal((await ac.state(RG)).gleanings[0].doctrine_status, 'APPROVED_NOT_IMPLEMENTED');
  ok('SET_DOCTRINE_STATUS moves the gleaning only');

  console.log(`\n${n} checks passed`);
  await getPool().end();
}
main().catch((e) => { console.error(e); process.exit(1); });
