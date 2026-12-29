/**
 * The credit-out alert (2026-10-10), pinned against a real local database and
 * a Slack stand-in.
 *
 *   - nothing failing on credit posts nothing;
 *   - a Failed ask whose error is a credit refusal posts one alert, naming it;
 *   - more credit failures while the alert stands post nothing more;
 *   - a Failed ask with another error, and an Answered ask that only talks
 *     about credits, are not credit failures;
 *   - an incident classed BILLING_QUOTA and an eval result carrying the error both count;
 *   - an alert Slack refuses is kept as failed with the reason and lands on the next look;
 *   - after 60 quiet minutes the episode is over, and a new failure alerts again;
 *   - 15 Oct 2026: a BILLING_QUOTA label alone is not a credit failure, and OpenRouter's
 *     "could not verify available credits ... in time" is never one: it is the second
 *     watch, "OpenRouter is not responding", which advises against topping up.
 *
 * Run with:  npm run test:credit-out   (needs a LOCAL DATABASE_URL)
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('test:credit-out writes rows, so it only runs against a local DATABASE_URL (localhost or 127.0.0.1).');
  process.exit(1);
}
let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));

const posts = [];
let refuse = false;
const slack = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    const body = JSON.parse(b || '{}');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (refuse) return res.end(JSON.stringify({ ok: false, error: 'not_in_channel' }));
    posts.push(body);
    res.end(JSON.stringify({ ok: true, channel: body.channel, ts: `17917${posts.length}.000100` }));
  });
});

const HANG = 'Bays (Agent) failed to answer: Agent execution failed: Failed after 3 attempts. Last error: AI_APICallError: OpenRouter could not verify available credits for this request in time. Retry shortly. [line 9]';
const CREDIT = 'Agent execution failed: This request would exceed your available credits given your current in-flight requests. Retry after in-flight requests settle, or add credits.';

(async () => {
  const port = await new Promise((r) => slack.listen(0, '127.0.0.1', () => r(slack.address().port)));
  process.env.SLACK_API_URL = `http://127.0.0.1:${port}`;
  process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-test';
  process.env.QUOTA_ALERT_CHANNEL = 'C0ALERTS001';
  process.env.QUOTA_ALERT_MENTIONS = 'U0AEW3TBYH1,U0A9V97949F';
  const req = (m) => require(path.join(DIST, 'server/src', m));
  const creditOut = req('creditOut.js');
  const { migrate } = req('migrations.js');
  const { query } = req('pg.js');
  await migrate();

  const T = Date.now();
  const clean = async () => {
    for (const t of ['engine_bays_asks', 'engine_ns_asks', 'engine_rt_asks', 'engine_eval_runs', 'engine_incidents']) await query(`DELETE FROM ${t} WHERE natural_id LIKE 'CREDTEST-%'`);
    await query(`DELETE FROM meta WHERE key = ANY($1)`, [[creditOut.STATE_KEY, creditOut.PROVIDER_STATE_KEY, creditOut.ANTHROPIC_STATE_KEY]]);
    await query(`DELETE FROM engine_events WHERE event_type IN ('openrouter_credit_out', 'openrouter_not_responding', 'anthropic_credit_out') AND subject_id LIKE 'CREDTEST-%'`);
    await query(`DELETE FROM engine_events WHERE event_type = 'ai_provider_fallback' AND subject_id LIKE 'CREDTEST-%'`);
  };
  await clean();
  // The clock the test runs on: every row and every look is placed against it.
  let now = new Date();
  const row = async (table, id, fields, minsAgo = 1) => {
    const at = new Date(now.getTime() - minsAgo * 60_000).toISOString();
    await query(`INSERT INTO ${table} (natural_id, fields, source, created_time, first_seen_at, updated_at) VALUES ($1, $2::jsonb, 'engine', $3, $3, $3)`, [`CREDTEST-${T}-${id}`, JSON.stringify(fields), at]);
  };

  let r = await creditOut.check(now);
  assert.equal(r.outcome, 'quiet');
  assert.equal(posts.length, 0);
  ok('nothing failing on credit posts nothing');

  await row('engine_bays_asks', 'other', { Outcome: 'Failed', Error: 'Agent execution failed: tool timed out', Source: 'slack_direct' });
  await row('engine_bays_asks', 'talk', { Outcome: 'Answered', Error: '', Question: 'what does exceed your available credits mean', Answer: 'It means payment required.' });
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'quiet');
  assert.equal(posts.length, 0);
  ok('another error, and an answered ask that only talks about credits, are not credit failures');

  await row('engine_bays_asks', 'a1', { Outcome: 'Failed', Error: CREDIT, Source: 'slack_direct' });
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'alerted');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, 'C0ALERTS001');
  assert.match(posts[0].text, /OpenRouter credit is out/);
  assert.match(posts[0].text, /<@U0AEW3TBYH1> <@U0A9V97949F>/);
  assert.match(posts[0].text, new RegExp(`bays ask CREDTEST-${T}-a1 \\(slack_direct\\)`));
  const ev = await query(`SELECT source_ref FROM engine_events WHERE event_type = 'openrouter_credit_out' AND subject_id = $1`, [`CREDTEST-${T}-a1`]);
  assert.equal(ev.rows.length, 1);
  ok('a failed ask whose error is a credit refusal posts one alert, tags both people, and writes one event');

  await row('engine_ns_asks', 'a2', { Outcome: 'Failed', Error: 'Payment required - perhaps check your payment details?' });
  await row('engine_incidents', 'i1', { payload: { error_class: 'BILLING_QUOTA', error_message: CREDIT, workflow_or_scenario: 'Bays — Submit Actions' } });
  // 15 Oct 2026: a BILLING_QUOTA label with no refusal text, and the provider hang the model labelled
  // BILLING_QUOTA on 15 Oct, are not credit failures.
  await row('engine_incidents', 'i2', { payload: { error_class: 'BILLING_QUOTA', error_message: 'Eval run not started: OpenRouter credit is $3.93, below the $15 a run needs.', workflow_or_scenario: 'Agent Evals — Runner' } });
  await row('engine_incidents', 'label', { payload: { error_class: 'BILLING_QUOTA', error_message: 'something about a quota', workflow_or_scenario: 'Bays — Submit Actions' } });
  await row('engine_incidents', 'hang', { payload: { error_class: 'BILLING_QUOTA', error_message: HANG, workflow_or_scenario: 'Bays — Agent Delivery' } });
  await row('engine_eval_runs', 'e1', { 'Run ID': 'EVAL-TEST', Passed: false, Checks: JSON.stringify([{ name: 'answered', ok: false, detail: CREDIT }]) });
  const found = await creditOut.hits(new Date(now.getTime() - 15 * 60_000).toISOString());
  const mine = found.filter((h) => h.id.startsWith(`CREDTEST-${T}-`)).map((h) => h.source).sort();
  assert.deepEqual(mine, ['bays ask', 'eval result', 'incident', 'incident', 'north star ask']);
  ok('an incident carrying a refusal, the eval runner\'s own low-credit refusal, a North Star ask and an eval result all count; a bare BILLING_QUOTA label and the provider hang do not');

  r = await creditOut.check(now);
  assert.equal(r.outcome, 'standing');
  assert.equal(posts.length, 1);
  assert.equal(r.state.failures, 5);
  ok('more credit failures while the alert stands post nothing more');

  // 61 minutes later, nothing new: the episode is over.
  now = new Date(now.getTime() + 61 * 60_000);
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'episode_over');
  assert.equal(r.state, null);
  ok('60 quiet minutes ends the episode');

  // A new failure, and Slack refuses the post.
  refuse = true;
  await row('engine_rt_asks', 'a3', { Outcome: 'Failed', Error: CREDIT });
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'failed');
  assert.match(r.state.error, /not_in_channel/);
  assert.equal(posts.length, 1);
  ok('an alert Slack refuses is kept as failed, with Slack\'s reason');

  // Twenty minutes on the failure is out of the window, and the alert is still owed.
  refuse = false;
  now = new Date(now.getTime() + 20 * 60_000);
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'alerted');
  assert.equal(posts.length, 2);
  assert.match(posts[1].text, new RegExp(`research twin ask CREDTEST-${T}-a3`));
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'standing');
  assert.equal(posts.length, 2);
  ok('the owed alert lands on the next look, once, and a new episode alerts again');

  // The second watch: OpenRouter not responding.
  r = await creditOut.checkProvider(now);
  assert.equal(r.outcome, 'quiet');
  assert.equal(posts.length, 2);
  ok('the provider-down watch is quiet when only the hours-old hang is in the database');

  await row('engine_bays_asks', 'h1', { Outcome: 'Failed', Error: HANG, Source: 'slack_mention' }, 2);
  await row('engine_incidents', 'h2', { payload: { error_class: 'NETWORK_TIMEOUT', error_message: HANG, workflow_or_scenario: 'Bays — Agent Delivery' } });
  const credit = (await creditOut.hits(new Date(now.getTime() - 15 * 60_000).toISOString())).filter((h) => h.id.startsWith(`CREDTEST-${T}-h`));
  assert.equal(credit.length, 0);
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'standing');
  assert.equal(posts.length, 2);
  ok('the hang posts nothing on the credit watch');

  r = await creditOut.checkProvider(now);
  assert.equal(r.outcome, 'alerted');
  assert.equal(posts.length, 3);
  assert.match(posts[2].text, /OpenRouter is not responding/);
  assert.match(posts[2].text, /not a credit problem: do not top up/);
  assert.doesNotMatch(posts[2].text, /credit is out/);
  assert.match(posts[2].text, new RegExp(`bays ask CREDTEST-${T}-h1 \\(slack_mention\\)`));
  assert.match(posts[2].text, /2 failures like this/);
  const pev = await query(`SELECT 1 FROM engine_events WHERE event_type = 'openrouter_not_responding' AND subject_id = $1`, [`CREDTEST-${T}-h1`]);
  assert.equal(pev.rows.length, 1);
  r = await creditOut.checkProvider(now);
  assert.equal(r.outcome, 'standing');
  assert.equal(posts.length, 3);
  ok('the hang posts one "OpenRouter is not responding" alert, says not to top up, writes one event, and posts nothing more');

  // 30 Nov 2026: Anthropic is the primary; its credit ran out, the OpenRouter backup answered every run,
  // nothing failed, and this watch read nought. A fallback whose primary error is Anthropic's credit text counts.
  await clean();
  posts.length = 0;
  const fb = async (id, primary_error, minsAgo = 1) =>
    query(`INSERT INTO engine_events (event_type, at, subject_id, detail) VALUES ('ai_provider_fallback', $1, $2, $3::jsonb)`, [
      new Date(now.getTime() - minsAgo * 60_000).toISOString(),
      `CREDTEST-${T}-${id}`,
      JSON.stringify({ workflow: 'Bays — Scheduled Run Watch', execution_id: `CREDTEST-${T}-${id}`, fallback_ok: true, primary_error }),
    ]);
  await fb('f0', 'Agent execution failed: rate limited', 2);
  r = await creditOut.checkAnthropic(now);
  assert.equal(r.outcome, 'quiet');
  assert.equal(posts.length, 0);
  await fb('f1', 'Agent execution failed: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.', 3);
  await fb('f2', 'Agent execution failed: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.', 1);
  await fb('f3', 'Old one: Your credit balance is too low to access the Anthropic API.', 40);
  r = await creditOut.checkAnthropic(now);
  assert.equal(r.outcome, 'alerted');
  assert.equal(posts.length, 1);
  assert.match(posts[0].text, /Anthropic credit is out/);
  assert.match(posts[0].text, /OpenRouter backup answered instead/);
  assert.match(posts[0].text, new RegExp(`fallback CREDTEST-${T}-f1 \\(Bays — Scheduled Run Watch\\)`));
  assert.match(posts[0].text, /2 runs hit Anthropic's credit/);
  r = await creditOut.check(now);
  assert.equal(r.outcome, 'quiet', 'an Anthropic fallback is never an OpenRouter credit failure');
  r = await creditOut.checkAnthropic(now);
  assert.equal(r.outcome, 'standing');
  assert.equal(posts.length, 1);
  ok('a fallback on Anthropic credit posts one "Anthropic credit is out" alert, counts only that text in the window, and never trips the OpenRouter watch');

  delete process.env.ANTHROPIC_OUT_ALERT;
  assert.equal(creditOut.anthropicWatchOn(), false, 'the Anthropic alert is off unless it is switched on');
  process.env.ANTHROPIC_OUT_ALERT = 'on';
  assert.equal(creditOut.anthropicWatchOn(), true);
  delete process.env.ANTHROPIC_OUT_ALERT;
  ok('the Anthropic watch runs only when ANTHROPIC_OUT_ALERT=on');

  await clean();
  console.log(`\n${passed} checks passed.`);
  slack.close();
  process.exit(0);
})().catch((e) => {
  console.error('\nFAILED:', e);
  process.exit(1);
});
