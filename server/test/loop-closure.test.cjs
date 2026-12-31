/*
 * The loop-closure helper (23 Dec 2026, JQBA), on Jason's reference loop TLW9. The rules run anywhere; the second half
 * (propose, answer, close through update_record) needs a local _test database.
 * Run with:  npm run test:loop-closure
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
process.env.INFRA_CLOSE_GUARD = 'warn'; // its own test covers it, and its default changes with the date
process.env.CI_CLOSE_GUARD = 'off'; // the doors are in ci-gate.test.cjs
delete process.env.SLACK_BAYS_BOT_TOKEN;
delete process.env.SLACK_NORTH_STAR_BOT_TOKEN;
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const m = D('loopClosure.js');
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };

const LOOP = 'LOOP-1796930429032-TLW9';
const KAVIN = 'U0BNQGG020Y', JASON = 'U0A9V97949F', JEGAN = 'U0AF011R821';
const [HL7K, K2ES, JX5] = ['EV-1796927173241-HL7K', 'EV-1796992415390-K2ES', 'EV-1797098419288-8JX5'];
const WATCH = 'DW-1796993280888-U850';
const pull = (x) => `https://github.com/bhanetworkgh/vfarm-edge/pull/${x}`;
// TLW9's own log, shortened.
const EVIDENCE = `2026-12-11 (Genie, for Kavin G N): Evidence. 0.4.6 forced trip: ${HL7K} with PR #80 (${pull(80)}). 0.4.7 forced trip: ${K2ES} with PR #81 (${pull(81)}). HJG7 sign-off ${WATCH} is open with Jason.`;
const DECISION = `2026-12-14 (Genie, per Jason): DECISION TLW9 forced-trip close (60 s override): TLW9 is complete for forced-trip behaviour under the 60 s override. HJG7 stays separate; its sign-off waits on Jason under ${WATCH}.`;
const tlw9 = (log = [EVIDENCE, DECISION]) => ({ loop_id: LOOP, Status: 'Open', What: 'Post the forced-trip test report and close message, then open a pull request for the report branch.', 'Assignee Slack User ID': KAVIN, lane_tag: 'VFARM_HARDWARE', decision_log: log, 'Source Link': 'https://bayshorizonnetwork.slack.com/archives/C0BN30RU3UK/p1796930429232239' });
const pr = (number, o = {}) => ({ repo: 'vfarm-edge', number, read: true, merged: true, state: 'closed', ci: 'green', says: 'CI is green', runs: [number * 10], ...o });
const ev = (id, o = {}) => ({ id, held: true, test: false, proof_type: 'test_forced', proves: 'the forced trip stopped the pump', superseded_by: null, ...o });
const EVS = [ev(HL7K), ev(K2ES, { superseded_by: JX5 }), ev(JX5)];
const WS = [{ id: WATCH, open: true, own: false, decision: 'HJG7 sign-off' }];

const refs = m.refsOf({ ...tlw9(), 'Close Evidence': `EV-1799999999999-ZZZZ ${pull(99)}` });
assert.deepEqual(refs.prs.map((p) => p.number), [80, 81]);
assert.deepEqual(refs.evs, [HL7K, K2ES]);
ok('every pull request and evidence id on the loop is read, and a close is never its own proof');

let v = m.judge(tlw9(), [pr(80), pr(81)], EVS, WS);
assert.equal(v.ready, true, v.missing.join('; '));
assert.deepEqual(v.evs.map((e) => e.id), [HL7K, JX5]);
assert.equal(v.sign_off.by, 'Jason');
ok('TLW9 as it stood on 15 Dec is ready: two merged PRs, green CI, current evidence, Jason\'s decision');

const lacks = (re, f, prs, evs, ws = []) => { const r = m.judge(f, prs, evs, ws); assert.equal(r.ready, false); assert.match(r.missing.join('; '), re); };
lacks(/PR 81 is not merged/, tlw9(), [pr(80), pr(81, { merged: false, state: 'open' })], EVS);
lacks(/not green/, tlw9(), [pr(80), pr(81, { ci: 'red', says: 'CI is not green on 0062032' })], EVS);
lacks(/could not be read/, tlw9(), [pr(80, { read: false, says: 'not_authorised' }), pr(81)], EVS);
lacks(/no merged pull request/, tlw9(), [], EVS);
lacks(/no evidence record/, tlw9(), [pr(80)], [ev(HL7K, { test: true }), ev(JX5, { proof_type: null })]);
lacks(/not in the evidence store/, tlw9(), [pr(80)], [...EVS, ev('EV-1790000000000-NOPE', { held: false })]);
lacks(/no sign-off/, tlw9([EVIDENCE]), [pr(80)], EVS);
lacks(/no sign-off/, tlw9([EVIDENCE, '2026-12-14 (Kavin): DECISION TLW9: complete']), [pr(80)], EVS);
lacks(/decisions still owed: Fix 2/, { ...tlw9(), 'Decisions Needed': ['Fix 2'] }, [pr(80)], EVS);
lacks(/U850 is still open/, tlw9([DECISION, EVIDENCE]), [pr(80)], EVS, WS);
ok('take away the merge, the CI, the evidence, the sign-off or the decision and it is not ready, each named');

// Jason, 29 Dec: an invoice-only hardware loop needs no pull request; anything outside the pattern still does.
const BUY = '2026-12-29 (Genie, per Destiny): DECISION Destiny: rows 1-4 accepted; rows 5-7 cash-exception, not paid by default.';
const hw = (o = {}) => ({ ...tlw9([BUY]), scope: 'hardware', ...o });
assert.equal(m.judge(hw(), [], [ev(HL7K)], [], 'pass').ready, true);
for (const [f, prs, check] of [[hw(), [], null], [hw(), [], 'gaps'], [hw({ scope: 'software' }), [], 'pass'], [hw({ lane_tag: 'GENIE' }), [], 'pass'],
  [hw({ decision_log: ['2026-12-29 (Destiny): DECISION Destiny: paid in cash, accepted.'] }), [], 'pass']]) lacks(/no merged pull request/, f, prs, [ev(HL7K)]);
assert.match(m.judge(hw(), [pr(80, { merged: false, state: 'open' })], [ev(HL7K)], [], 'pass').missing.join('; '), /PR 80 is not merged/);
{
  const W = '2026-12-30 (Jason): measurement_only_waiver: LOOP-1-AAAA is measurement-only, no-code.';
  const f = (o = {}) => ({ ...hw(), loop_id: 'LOOP-1-AAAA', proof_id: HL7K, decision_log: [...[].concat(hw().decision_log ?? []), W], ...o });
  const LIVE = [ev(HL7K, { proof_type: 'live_natural' })];
  assert.equal(m.judge(f(), [], LIVE, []).ready, true);
  assert.match(m.judge(f(), [], [ev(HL7K)], []).missing.join('; '), /no merged pull request/);
  assert.match(m.judge(f({ proof_id: '' }), [], LIVE, []).missing.join('; '), /no merged pull request/);
  assert.match(m.judge(f({ decision_log: hw().decision_log }), [], LIVE, []).missing.join('; '), /no merged pull request/);
  assert.match(m.judge(f(), [pr(80, { merged: false, state: 'open' })], LIVE, []).missing.join('; '), /PR 80 is not merged/);
}
for (const c of [null, 'gaps']) assert.equal(m.judge(hw(), [], [ev(HL7K)], [], c).ready, false);
ok('an invoice-only hardware loop needs no pull request; software, other lanes, untagged cash or no passing invoice check still do');

for (const by of ['Jason', 'Jason Bays', 'Destiny Arupi', 'U0A9V97949F', '<@U0AEW3TBYH1>']) assert.ok(m.signOff({ signoff_by: by, signoff_ref: 'https://x' }), by);
for (const by of ['Claude, for this sandbox test only (not a sign-off by Destiny or Jason)', 'Genie, per Jason', 'Kavin', '']) assert.equal(m.signOff({ signoff_by: by, signoff_ref: 'https://x' }), null, by);
assert.ok(m.MODEL_TOKENS >= 1500, 'the model needs room to think and still answer (23 Dec 2026)');
assert.match(m.SYSTEM, /paperwork of closing[^;]*;\s*the work itself always needs its own proof/, 'TLW9 asked for its own close message; a sign-off settles that and nothing else');
assert.match(m.SYSTEM, /is not being asked for is settled: never list it/, 'PY34: a US run a later line said was not asked for again was still listed as owed');
assert.match(m.SYSTEM, /never add a requirement of your own/);
assert.match(m.SYSTEM, /blocked_by is the loop's own statement[^.]*passed or is done is settled/);
assert.equal(m.parseMeaning('{"delivered": true, "accepted": true, "owed": []}').ok, true);
for (const t of ['{"delivered": true, "accepted": true, "owed": ["the pH log"]}', '{"delivered": "true", "accepted": true}', 'yes', '{"delivered": true']) assert.equal(m.parseMeaning(t).ok, false, t);
ok('the finished-work check passes only on two plain trues with nothing owed');

const A = (t, only = true) => m.readAnswer(t, LOOP, only);
for (const t of ['close TLW9', '*Close TLW9*', '<@U1234567> yes, close it', 'Yes. Close TLW9 please', 'approved, close LOOP-1796930429032-TLW9.']) assert.equal(A(t), 'close', t);
for (const t of ['keep TLW9 open, the pH log is owed', "don't close it", 'please do not close TLW9', 'no, keep it open']) assert.equal(A(t), 'keep', t);
for (const t of ['close TLW9 once PR 90 merges', 'close TLW9?', 'should we close TLW9 now']) assert.equal(A(t), 'unclear', t);
for (const t of ['yes', 'ok', 'close the valve', 'close 6I43', 'close it with a clamp? no idea', 'I already closed the valve']) assert.notEqual(A(t), 'close', t);
assert.equal(A('close it', false), null);
assert.equal(A('close TLW9', false), 'close');
ok('only a reply naming this loop closes it; a bare yes, a condition or a question never does');

if (!hasDb) {
  console.log(`loop-closure: ${n} checks passed; database half skipped`);
  process.exit(0);
}

(async () => {
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'loop_clos%'`);
  await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [LOOP]);
  await query('ALTER TABLE engine_evidence DISABLE TRIGGER USER');
  await query('DELETE FROM engine_evidence WHERE evidence_id = ANY($1)', [[HL7K, K2ES, JX5]]);
  await query('ALTER TABLE engine_evidence ENABLE TRIGGER USER');
  const engineWrite = D('engineWrite.js');
  await engineWrite.postRecord('loops', { builder_id: 'kavin', fields: tlw9([EVIDENCE]) }, { endpoint: 'test', method: 'POST', key_label: 'test', t0: Date.now() });
  const evidence = D('evidence.js');
  const cols = (await query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'engine_evidence' AND is_nullable = 'NO' AND column_default IS NULL`)).rows;
  assert.ok(evidence);
  const put = async (id, name, version, supersedes) => {
    const val = { evidence_id: id, name, version, supersedes, proves: 'the forced trip stopped the pump', proof_type: 'test_forced', test: false };
    for (const c of cols) if (!(c.column_name in val)) val[c.column_name] = /int|numeric/.test(c.data_type) ? 1 : /time|date/.test(c.data_type) ? new Date().toISOString() : c.data_type === 'bytea' ? Buffer.from(id) : c.data_type === 'boolean' ? false : /sha/.test(c.column_name) ? require('node:crypto').createHash('sha256').update(id).digest('hex') : /_id$|by$/.test(c.column_name) ? KAVIN : c.data_type === 'jsonb' ? '{}' : 'text';
    const k = Object.keys(val);
    await query(`INSERT INTO engine_evidence (${k.join(',')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(',')})`, k.map((x) => val[x]));
  };
  await put(HL7K, 'tlw9-046', 1, null);
  await put(K2ES, 'tlw9-047', 1, null);
  await put(JX5, 'tlw9-047', 2, K2ES);

  const posts = [];
  let thread = [];
  let meaning = { ok: true, owed: [] };
  let slackOk = true;
  const prs = {};
  const out = {
    pr: async (p) => pr(p.number, { repo: p.repo, ...prs[p.number] }),
    meaning: async () => meaning,
    post: async (channel, text, ts) => { if (!slackOk) return { ok: false, error: 'not_in_channel' }; posts.push({ channel, text, ts }); return { ok: true, ts: `${1798000000 + posts.length}.000100` }; },
    replies: async (_c, _r, after) => thread.filter((x) => Number(x.ts) > Number(after)),
  };
  const status = async () => (await query(`SELECT fields FROM engine_loops WHERE natural_id = $1`, [LOOP])).rows[0].fields;

  let p = await m.propose(LOOP, 'test', { out });
  assert.equal(p.reason, 'not_ready');
  assert.match(p.message, /no sign-off/);
  assert.equal(posts.length, 0);
  ok('with Jason\'s decision missing nothing is proposed, and the answer says what is missing');

  const row = await m.newestRow(LOOP);
  await engineWrite.patchRecord('loops', String(row.id), { decision_log: [EVIDENCE, DECISION] }, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() });
  meaning = { ok: false, owed: ['the close message was not posted'] };
  assert.equal((await m.propose(LOOP, 'test', { out })).reason, 'not_ready');
  // 31 Dec 2026: the model's list is marked as its reading, beside the loop's own Blocked By (PY34).
  await engineWrite.patchRecord('loops', String(row.id), { 'Blocked By': 'Consent rows only. The US run passed.' }, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() });
  const read = await m.check(LOOP, out);
  assert.equal(read.read_by_model, true);
  assert.equal(read.blocked_by, 'Consent rows only. The US run passed.');
  assert.match(read.says, /model's reading of the loop's log.*The loop's Blocked By says: "Consent rows only\. The US run passed\."/);
  await engineWrite.patchRecord('loops', String(row.id), { 'Blocked By': null }, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() });
  meaning = { ok: true, owed: [] };
  const fine = await m.check(LOOP, out);
  assert.equal(fine.read_by_model, false);
  assert.doesNotMatch(fine.says, /model's reading/);
  slackOk = false;
  assert.equal((await m.propose(LOOP, 'test', { out })).reason, 'post_refused');
  slackOk = true;
  assert.ok((await m.candidates()).includes(LOOP));
  p = await m.propose(LOOP, 'test', { out });
  assert.equal(p.posted, true, p.message);
  assert.deepEqual([posts[0].channel, posts[0].ts], ['C0BN30RU3UK', '1796930429.232239']);
  for (const x of [HL7K, JX5, pull(80), pull(81), '800, 810', 'close TLW9', KAVIN]) assert.ok(posts[0].text.includes(x), x);
  assert.equal((await status()).Status, 'Open');
  assert.equal((await m.propose(LOOP, 'test', { out })).reason, 'already_proposed');
  assert.equal(posts.length, 1);
  ok('ready, it asks the owner once in the loop\'s own thread with the whole proof list, and the loop stays Open; a post Slack refuses can be tried again');

  // What the CI gate says of a pull request is what the check says (SOP 081b6e04; the gate itself is ci-gate.test.cjs).
  prs[81] = { ci: 'red', says: 'no deployed-chain proof for commit 06cb458 (need deploy or VERSION record with date)', runs: [] };
  assert.match((await m.check(LOOP, out)).missing.join(), /PR 81: no deployed-chain proof for commit 06cb458/);
  prs[81] = { runs: [49780025747], by_commit: 'CI GATE: vfarm-edge PR 81 head 12ff8c9 contained in 06cb458; CI run 49780025747 green on 06cb458; deployed: EV-1' };
  const c = await m.check(LOOP, out);
  assert.equal(c.ready, true, c.missing.join('; '));
  assert.match(c.close.evidence, /pull\/81 merged, CI GATE: .*contained in 06cb458/);
  assert.match(m.proposalText(c, 'x'), /CI run 49780025747 green on 06cb458/);
  delete prs[81];
  ok('a pull request the CI gate blocks is named with its missing proof, and one it passes on a later commit says which');

  thread = [{ ts: '1798000050.000100', user: JEGAN, text: 'close TLW9' }];
  await m.readAnswers(out);
  assert.equal((await status()).Status, 'Open');
  assert.match(posts.at(-1).text, /only the loop's owner/);
  thread.push({ ts: '1798000060.000100', user: KAVIN, text: 'yes' }, { ts: '1798000061.000100', user: KAVIN, text: 'close TLW9 after the pH log' });
  await m.readAnswers(out);
  assert.equal((await status()).Status, 'Open');
  ok('somebody else\'s yes, a bare yes and a condition close nothing');

  thread.push({ ts: '1798000070.000100', user: KAVIN, text: 'yes, close TLW9' });
  const [a, b] = await Promise.all([m.readAnswers(out), m.readAnswers(out)]);
  const f = await status();
  assert.equal(f.Status, 'Closed', posts.at(-1).text);
  assert.equal(a.closed.length + b.closed.length, 1);
  for (const x of [HL7K, JX5, 'test_forced', pull(80), 'run 810']) assert.ok(f['Close Evidence'].includes(x), x);
  assert.match(f['Close Why'], /Accepted by Jason/);
  assert.match(f.decision_log.at(-2), new RegExp(`approved by <@${KAVIN}>`));
  assert.match(f.decision_log.at(-1), /\(engine, downstream scan at close\): /);
  const w = (await query(`SELECT requester_user_id, outcome FROM engine_mcp_writes WHERE natural_id = $1 AND tool = 'update_record' ORDER BY id DESC LIMIT 1`, [LOOP])).rows[0];
  assert.deepEqual(w, { requester_user_id: KAVIN, outcome: 'updated' });
  ok('the owner\'s yes closes it once, through update_record, with the proof and the approval on the record');

  const again = await m.check(LOOP, out);
  assert.equal(again.ready, true);
  assert.equal((await m.propose(LOOP, 'test', { out })).reason, 'already_closed');
  ok('a Closed loop reads as meeting the criteria and is never proposed again');

  await query(`DELETE FROM engine_events WHERE event_type LIKE 'loop_clos%'`);
  await engineWrite.patchRecord('loops', String(row.id), { Status: 'Open' }, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() });
  thread = [];
  await m.propose(LOOP, 'test', { out });
  // The check is a model and can change its mind; the same record asked twice keeps its answer (6I43, 24 Dec 2026).
  meaning = { ok: false, owed: ['the report was withdrawn'] };
  const same = await m.check(LOOP, out);
  assert.equal(same.ready, true);
  assert.ok(same.notes.some((x) => /nothing has changed since/.test(x)));
  await engineWrite.patchRecord('loops', String(row.id), { 'Next Step': 'the report was withdrawn' }, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() });
  assert.equal((await m.check(LOOP, out)).ready, false);
  ok('a loop already put to its owner stays ready while nothing on it changes, and is checked afresh after any write');

  thread = [{ ts: '1799000070.000100', user: JASON, text: 'close TLW9' }];
  const r = await m.readAnswers(out);
  assert.deepEqual(r.failed, [LOOP]);
  assert.equal((await status()).Status, 'Open');
  assert.match(posts.at(-1).text, /was not closed.*report was withdrawn/);
  ok('a yes to a loop whose record no longer holds up is refused, and says why in the thread');

  meaning = { ok: true, owed: [] };
  assert.equal((await m.propose(LOOP, 'test', { out })).posted, true, 'asked again once it holds up');
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'loop_clos%'`);
  const noon = new Date('2026-12-24T12:00:00Z');
  assert.equal((await m.daily(new Date('2026-12-26T12:00:00Z'), out)).ran, false);
  assert.equal((await m.daily(new Date('2026-12-23T12:00:00Z'), out)).ran, false);
  process.env.LOOP_CLOSE_PROPOSALS = 'off';
  assert.equal((await m.daily(noon, out)).ran, false);
  delete process.env.LOOP_CLOSE_PROPOSALS;
  assert.deepEqual((await m.daily(noon, out)).proposed, [LOOP]);
  assert.equal((await m.daily(noon, out)).ran, false);
  ok('the daily pass runs once a weekday, proposes what is ready, and has an off switch');

  console.log(`loop-closure: all ${n} checks passed`);
  await getPool().end();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
