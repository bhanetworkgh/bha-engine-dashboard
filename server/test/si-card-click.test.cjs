/**
 * A press on the Self-Improvement card (1 Jan 2027: Accept did nothing). No network, no database: Slack and the store
 * are stood in. Run with:  npm run test:si-card-click
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused@localhost:1/unused';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const src = (f) => require(path.join(DIST, 'server/src', f));
const clicks = src('selfImprovement/cardClicks.js');
const card = src('selfImprovement/proposalCard.js');
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const LINK = 'https://bayshorizonnetwork.slack.com/archives/C0AFR4BH9UH/p1798820981725019';
const db = { query: async (sql) => ({ rows: /si_proposals/.test(sql) ? [{ decider_slack_id: 'U0A9V97949F', source_link: LINK }] : [] }) };
const posted = card.buildCard({ proposal_id: 'P-1234', title: 't', summary: 's', asker_slack_id: 'U0A9V97949F', channel_id: 'C0AFR4BH9UH', thread_ts: '1798818124.458319', gate_id: 'BG-1' });
const slackWith = (calls, fail = {}) => async (m, b) => {
  calls.push([m, b]);
  if (fail[m]) return { ok: false, error: fail[m] };
  if (m === 'conversations.replies') return { ok: true, messages: [{ ts: '1798820981.725019', thread_ts: '1798818124.458319', text: posted.text, blocks: posted.blocks }] };
  return { ok: true };
};
const submits = [];
const submit = async (input, gate) => {
  submits.push([input, gate]);
  return { ok: true, written: true, duplicate: false, write_back: { ok: true }, decision: { ...input, decision_id: 'd1', created_at: '2027-01-01T16:34:03Z' } };
};

(async () => {
  assert.equal(posted.blocks.find((b) => b.type === 'actions').elements[0].value, 'P-1234|BG-1');
  ok('the button carries the proposal and its gate');

  let calls = [];
  let r = await clicks.click({ action_id: 'si_accept', value: 'P-1234|BG-1', user_id: 'U0AEW3TBYH1', channel_id: 'C0AFR4BH9UH', message_ts: '1798820981.725019' }, slackWith(calls), db, submit);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.raise, undefined);
  assert.equal(submits[0][1], 'BG-1');
  assert.equal(submits[0][0].thread_ts, '1798818124.458319');
  const up = calls.find((c) => c[0] === 'chat.update')[1];
  assert.equal(up.ts, '1798820981.725019');
  assert.ok(!up.blocks.some((b) => b.type === 'actions'));
  assert.match(JSON.stringify(up.blocks), /\*Accepted\* by <@U0AEW3TBYH1>/);
  ok('Accept records once and the card loses its buttons and says who');

  calls = [];
  r = await clicks.click({ action_id: 'si_accept', value: 'P-1234', user_id: 'U0OTHER0001', channel_id: 'C0AFR4BH9UH' }, slackWith(calls), db, submit);
  assert.equal(r.body.reason, 'not_permitted');
  assert.equal(submits.length, 1);
  assert.deepEqual(calls.map((c) => c[0]), ['chat.postEphemeral']);
  ok('someone else is told, and nothing is recorded');

  calls = [];
  r = await clicks.click({ action_id: 'si_reject', value: 'P-1234|BG-1', user_id: 'U0A9V97949F', channel_id: 'C0AFR4BH9UH', trigger_id: 'T1' }, slackWith(calls), db, submit);
  assert.equal(r.body.reason, 'popup_opened');
  assert.equal(calls[0][0], 'views.open');
  assert.equal(submits.length, 1);
  ok('Reject opens the why pop-up and records nothing yet');

  const meta = calls[0][1].view.private_metadata;
  calls = [];
  r = await clicks.click({ action_id: card.WHY_MODAL, user_id: 'U0A9V97949F', view: { private_metadata: meta, state: { values: { why: { why_text: { value: 'not now' } } } } } }, slackWith(calls), db, submit);
  assert.equal(r.body.ok, true);
  assert.equal(submits[1][0].action, 'reject');
  assert.equal(submits[1][0].why, 'not now');
  assert.equal(submits[1][1], 'BG-1');
  ok('the pop-up submission records the reject with its why and gate');

  calls = [];
  r = await clicks.click({ action_id: 'si_accept', value: 'P-1234', user_id: 'U0A9V97949F', channel_id: 'C0AFR4BH9UH' }, slackWith(calls, { 'chat.update': 'cant_update_message' }), db, submit);
  assert.equal(r.body.raise, true);
  assert.equal(r.body.reason, 'card_not_rewritten');
  ok('a card Slack will not rewrite is raised, the decision kept');

  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
