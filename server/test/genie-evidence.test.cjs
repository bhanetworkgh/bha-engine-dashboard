/**
 * Genie's evidence entries (RE-2): the marker, every refusal, and (with a local _test DATABASE_URL) the whole tool
 * against a Slack stand-in. Run with: npm run test:genie-evidence
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const LOOP = 'LOOP-1796844393746-FKFO';
const JEGAN = 'U0AF011R821';
const DESTINY = 'U0AEW3TBYH1';
const URL1 = 'https://cad.onshape.com/documents/abc/w/def/e/ghi';
const ASK = `Air cooler V1, CAD design: <${URL1}|cad.onshape.com/documents/…>\n<@U0ADAEB9JTH> please link this as the CAD evidence`;
const thread = [
  { ts: '1798439335.520749', user: 'U0BNQGG020Y', text: `Loop: ${LOOP}\nPlan for the tank sensor` },
  { ts: '1798467227.409999', user: JEGAN, text: ASK },
  { ts: '1798467228.000001', user: 'UBOT', bot_id: 'B1', text: ASK },
  { ts: '1798467229.000001', user: JEGAN, text: `here is the CAD <${URL1}>` },
];
const slack = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: true, messages: thread })); }); });

async function main() {
  await new Promise((r) => slack.listen(0, '127.0.0.1', r));
  process.env.SLACK_API_URL = `http://127.0.0.1:${slack.address().port}`;
  process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-test';
  const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
  const ev = require(path.join(DIST, 'server/src/genieEvidence'));
  const { roleGap } = require(path.join(DIST, 'server/src/genieRole'));
  const { decisionsOf, byDecider } = require(path.join(DIST, 'server/src/decisionClose'));
  const { exemption } = require(path.join(DIST, 'server/src/infraEvidence'));
  let n = 0;
  const ok = (m) => { n += 1; console.log(`  ok  ${m}`); };

  const admins = [DESTINY, 'U0A9V97949F'];
  assert.match(roleGap({ 'Genie Role': 'steward' }, {}, DESTINY, 'genie', admins), /no agent/);
  assert.match(roleGap({ 'Genie Role': null }, { 'Genie Role': 'steward' }, DESTINY, 'bays', admins), /no agent/);
  assert.match(roleGap({ 'Genie Role': 'steward' }, {}, JEGAN, null, admins), /Only Destiny or Jason/);
  assert.match(roleGap({ 'Genie Role': 'owner' }, {}, DESTINY, null, admins), /steward/);
  assert.equal(roleGap({ 'Genie Role': 'steward' }, {}, DESTINY, null, admins), null);
  assert.equal(roleGap({ What: 'x' }, {}, JEGAN, 'genie', admins), null);
  ok('the marker is set only by Destiny or Jason, never through an agent token');

  const fields = { loop_id: LOOP, Status: 'In Progress', 'Genie Role': 'steward', 'Assignee Slack User ID': 'U0BNQGG020Y', decision_log: ['2026-12-28 (Kavin): built'] };
  const input = {
    message_link: 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1798467227409999?thread_ts=1798439335.520749',
    kind: 'cad', evidence_url: URL1, shows: 'The tank box, its lid and the submersible pump.',
    does_not_show: 'The probe, the 15 cm tip or any drain test.', verdict: 'DEFER', verdict_reason: 'No dynamic test is on record.', missing: ['video'],
  };
  const plan = (over = {}, f = {}) => ev.plan({ natural_id: LOOP, fields: { ...fields, ...f } }, { ...input, ...over }, { isBuilder: async (id) => id !== 'UNOBODY', today: '2026-12-28' });

  const good = await plan();
  assert.equal(good.ok, true);
  assert.equal(good.entries.length, 3);
  assert.deepEqual(Object.keys(good.patch).sort(), ['Evidence Links', 'decision_log']);
  assert.equal(good.patch.decision_log[0], '2026-12-28 (Kavin): built');
  assert.match(good.entries[0], /design only/);
  assert.equal(decisionsOf(good.patch).length, 0);
  assert.equal(good.entries.some(byDecider), false);
  assert.equal(exemption(good.entries), null);
  ok('a builder\'s ask writes three appended lines and two fields, none read as a decision');

  const again = await plan({}, { decision_log: good.patch.decision_log, 'Evidence Links': good.patch['Evidence Links'] });
  assert.equal(again.already_logged, true);
  assert.deepEqual(again.patch, {});
  ok('the same evidence from the same message is added once');

  const no = async (reason, over, f) => { const r = await plan(over, f); assert.equal(r.ok, false, reason); assert.equal(r.reason, reason); };
  await no('no_genie_role', {}, { 'Genie Role': undefined });
  await no('loop_closed', {}, { Status: 'Closed' });
  await no('not_a_persons_message', { message_link: input.message_link.replace('p1798467227409999', 'p1798467228000001') });
  await no('genie_not_asked', { message_link: input.message_link.replace('p1798467227409999', 'p1798467229000001') });
  await no('message_not_found', { message_link: input.message_link.replace('p1798467227409999', 'p1798400000000001') });
  await no('evidence_not_in_message', { evidence_url: 'https://cad.onshape.com/documents/abc' });
  await no('evidence_not_in_message', { evidence_url: null, evidence_file_id: 'F123' });
  await no('claims_proof_or_decision', { shows: 'This is live_natural proof of the cut-off.' });
  await no('claims_proof_or_decision', { verdict_reason: 'DECISION Closure Bar: met' });
  await no('readback_required', { does_not_show: '' });
  await no('unknown_kind', { kind: 'proof' });
  await no('bad_message_link', { message_link: 'https://example.com/x' });
  const stranger = await ev.plan({ natural_id: LOOP, fields }, input, { isBuilder: async () => false });
  assert.equal(stranger.reason, 'not_a_builder');
  thread[0].text = 'Another plan';
  await no('not_this_loops_thread');
  assert.equal((await plan({}, { 'Source Link': 'https://x.slack.com/archives/C0ASMPYQLG3/p1798439335520749' })).ok, true);
  thread[0].text = `Loop: ${LOOP}`;
  ok('every rule refuses by name, and a refusal writes nothing');

  const url = process.env.DATABASE_URL || '';
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
    console.log(`\n${n} checks passed (part 2 skipped: DATABASE_URL is not a local _test database)`);
    slack.close();
    return;
  }
  const { migrate } = require(path.join(DIST, 'server/src/migrations'));
  await migrate();
  const { query } = require(path.join(DIST, 'server/src/pg'));
  const { WRITE_TOOLS } = require(path.join(DIST, 'server/src/mcp/writeTools'));
  const { logLoopEvidence } = require(path.join(DIST, 'server/src/mcp/evidenceEntryTools'));
  const tool = (name) => WRITE_TOOLS.find((t) => t.name === name);
  const connector = { access: 'write' };
  const genie = { access: 'write', agent: 'genie' };
  await query(`DELETE FROM engine_loops WHERE natural_id = $1`, [LOOP]);
  await query(`INSERT INTO engine_builder_profiles (natural_id, fields, source, first_seen_at, updated_at) VALUES ($1, $2::jsonb, 'engine', now(), now()) ON CONFLICT DO NOTHING`, [JEGAN, JSON.stringify({ user_id: JEGAN, name: 'Jegan' })]);
  const made = await tool('create_record').handler({ kind: 'loops', requester_user_id: DESTINY, builder_id: 'kavin', confirmed_new: true, confirmed_assignee: true,
    fields: { loop_id: LOOP, What: 'Tank level switch on cooler V1', 'Raised By': 'Kavin', lane_tag: 'VFARM_HARDWARE', Status: 'In Progress', 'Assignee Slack User ID': 'U0BNQGG020Y' },
    not_a_build: 'a test fixture for the evidence entry rule', this_slips: 'nothing slips: a test fixture' }, connector);
  assert.equal(made.ok, true, JSON.stringify(made));

  const refusedMark = await tool('update_record').handler({ kind: 'loops', natural_id: LOOP, requester_user_id: DESTINY, fields: { 'Genie Role': 'steward' } }, genie);
  assert.equal(refusedMark.ok, false);
  const unmarked = await logLoopEvidence.handler({ loop_id: LOOP, ...input }, genie);
  assert.equal(unmarked.reason, 'no_genie_role');
  const marked = await tool('update_record').handler({ kind: 'loops', natural_id: LOOP, requester_user_id: DESTINY, fields: { 'Genie Role': 'steward' } }, connector);
  assert.equal(marked.ok, true, JSON.stringify(marked));
  const before = (await query(`SELECT fields FROM engine_loops WHERE natural_id = $1`, [LOOP])).rows[0].fields;
  const asJegan = await tool('update_record').handler({ kind: 'loops', natural_id: LOOP, requester_user_id: JEGAN, fields: { Status: 'Closed' } }, genie);
  assert.equal(asJegan.reason, 'not_permitted');
  const dry = await logLoopEvidence.handler({ loop_id: LOOP, ...input, dry_run: true }, genie);
  assert.equal(dry.would_append.length, 3);
  const done = await logLoopEvidence.handler({ loop_id: LOOP, ...input }, genie);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.read_back, true);
  const after = (await query(`SELECT fields FROM engine_loops WHERE natural_id = $1`, [LOOP])).rows[0].fields;
  const changed = Object.keys({ ...before, ...after }).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).sort();
  assert.deepEqual(changed, ['Evidence Links', 'decision_log']);
  ok('in the database: only Genie\'s two fields changed, and the old refusal still holds for update_record');

  console.log(`\n${n} checks passed`);
  slack.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
