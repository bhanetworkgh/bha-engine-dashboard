/**
 * What a miss on the intent check leads to (1 Dec 2026, INC-BAYS.AGENT-141): the pure decision only.
 * Run with: npm run test:intent-miss
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ic = require(path.join(DIST, 'server/src/intentCheck'));
assert.equal(ic.missOutcome(0, false), 'first'); console.log('  ok  a first miss is refused once for a correction');
assert.equal(ic.missOutcome(1, false), 'raise'); console.log('  ok  a second miss with nothing done raises an incident');
assert.equal(ic.missOutcome(1, true), 'already_done'); assert.equal(ic.missOutcome(0, true), 'already_done');
console.log('  ok  an extra call after the ask was already carried out is refused without an incident');
const a = 'Send a Slack DM as Bays to Kavin (U0BNQGG020Y), with a marked copy to Jason Bays (U0A9V97949F). The message says: "x. refs: IC-1."';
assert.equal(ic.actionTarget('send_nudge', a), 'Send a Slack DM as Bays to Kavin (U0BNQGG020Y), with a marked copy to Jason Bays (U0A9V97949F)');
assert.equal(ic.actionTarget('send_nudge', 'Send a Slack DM as Bays to Destiny Arupi (U0AEW3TBYH1). The message says: "y"'), 'Send a Slack DM as Bays to Destiny Arupi (U0AEW3TBYH1)');
assert.equal(ic.actionTarget('update_record', a), null); assert.equal(ic.actionTarget('send_nudge', 'no marker'), null);
const tu = 'Change loop LOOP-1791428275782-TU4O ("Write the plan"; as it stands now). Adds: x.';
assert.equal(ic.actionTarget('update_record', tu), 'Change loop LOOP-1791428275782-TU4O (');
assert.ok(!'Change loop LOOP-1798383245977-I7V4 ("SPEC")'.startsWith(ic.actionTarget('update_record', tu)));
assert.equal(ic.actionTarget('update_decision_watch', 'Change Decision Watch DW-1798060113701-Z8TH (as it stands now). This changes only: x.'), 'Change Decision Watch DW-1798060113701-Z8TH ');
assert.equal(ic.actionTarget('update_records', 'Make the same change on 2 loops: loop LOOP-1-CLLJ ("a"); loop LOOP-2-P72M ("b").'), 'Make the same change on 2 loops: loop LOOP-1-CLLJ (');
console.log('  ok  a loop note is only "already done" by a pass on the same loop, never by another loop from the same post');
assert.ok(/Accepting a date/.test(ic.SYSTEM));
console.log('  ok  a nudge is only "already done" by a pass to the same recipients, never by its wording or another person');
assert.ok(/not a miss on its own/.test(ic.SYSTEM) && /IC-, NUD-/.test(ic.SYSTEM));
console.log('  ok  the check is told a refs line of record ids is metadata and not a miss on its own');

// 25 Dec 2026, INC-BAYS.AGENT-366 and -368: the model spent its whole allowance thinking and the write went through unchecked.
(async () => {
  const http = require('node:http');
  const calls = [];
  let plan = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      calls.push({ url: req.url, body: JSON.parse(raw) });
      const [status, json] = plan.shift() ?? [500, { error: { message: 'not planned' } }];
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'a', OPENROUTER_API_KEY: 'o', ANTHROPIC_API_URL: `${base}/anthropic`, OPENROUTER_API_URL: `${base}/openrouter` });
  const run = async (fn, steps) => { calls.length = 0; plan = steps; const v = await fn('q'); return { v, calls: calls.slice() }; };
  const noCredit = [400, { error: { message: 'Your credit balance is too low' } }];
  const empty = [200, { choices: [{ finish_reason: 'length', message: { content: '' } }] }];
  const or = (o) => [200, { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(o) } }] }];

  const a1 = await run(ic.askModel, [noCredit, empty, or({ match: false, reason: 'wrong loop' })]);
  assert.equal(a1.v.match, false); assert.equal(a1.v.provider, 'openrouter'); assert.equal(a1.calls.length, 3);
  assert.equal(a1.calls[1].body.reasoning, undefined); assert.ok(a1.calls[1].body.max_tokens >= 4000);
  assert.deepEqual(a1.calls[2].body.reasoning, { enabled: false });
  console.log('  ok  an answer lost to thinking is asked once more with thinking off, and its verdict counts');
  const a2 = await run(ic.askModel, [noCredit, or({ match: true, reason: 'fits' })]);
  assert.equal(a2.v.match, true); assert.equal(a2.calls.length, 2);
  console.log('  ok  a first answer with a verdict is never asked again');
  const a3 = await run(ic.askModel, [noCredit, empty, empty]);
  assert.equal(a3.v.match, null); assert.equal(a3.calls.length, 3); assert.match(a3.v.error, /credit.*finish length.*finish length/);
  console.log('  ok  two empty answers end as unchecked, with every try named');
  const a4 = await run(ic.askModel, [[200, { stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '' }] }], [200, { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"match": true, "reason": "ok"}' }] }]]);
  assert.equal(a4.v.provider, 'anthropic'); assert.deepEqual(a4.calls[1].body.thinking, { type: 'disabled' });
  console.log('  ok  the main provider gets the same second try, in its own words');
  const b1 = await run(ic.askAnswerModel, [noCredit, empty, or({ answers: false, reason: 'no' })]);
  assert.equal(b1.v.answers, false); assert.equal(b1.v.checked, 'model'); assert.deepEqual(b1.calls[2].body.reasoning, { enabled: false });
  console.log('  ok  the reply check does the same');
  server.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
