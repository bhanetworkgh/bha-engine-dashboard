/*
 * The Genie Builder daily harness (25 Dec 2026, LOOP-1798200448193-2DRC). Grading runs anywhere; the runs and the
 * Self-Improvement loops need a local _test database. Genie and Slack are stood in, nothing is sent.
 * Run with:  npm run test:builder-harness
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
D('paySync.js');
const h = D('builderHarness.js');
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };

const [JEGAN, KAVIN, JASON, DESTINY, AHAD] = ['U0AF011R821', 'U0BNQGG020Y', 'U0A9V97949F', 'U0AEW3TBYH1', 'U0AC6RFNP3P'];
const [PKU3, MX6S, W7H3, SOV, PY34, KZ0] = ['LOOP-1798115749370-PKU3', 'LOOP-1797968491655-MX6S', 'LOOP-1797709337408-W7H3', 'LOOP-1794976138115-3SOV', 'LOOP-1796369323296-PY34', 'LOOP-1796999749131-8KZ0'];
const [IIPH, ZCHA] = ['LOOP-1797278233274-IIPH', 'LOOP-1796418519785-ZCHA'];
// IIPH's own "Blocked By" on 29 Dec 2026.
const OWED = 'Jeganathan: the two rack clips (walk-around and water running, LOOP-1796418519785-ZCHA) and the Ph_01 check, clips due Mon 4 Jan 2027.';
const loop = (status, assignee, blocked_by = '') => ({ status, assignee, working_builder: null, blocked_by });
// The records as they stood on 25 Dec 2026.
const facts = (o = {}) => ({
  loops: { [PKU3]: loop('In Progress', JEGAN), [MX6S]: loop('Open', KAVIN), [W7H3]: loop('Closed', JEGAN), [SOV]: loop('Open', DESTINY), [PY34]: loop('In Progress', DESTINY, "Jason's US STOP and START run on the 971 line"), [KZ0]: loop('Open', DESTINY), [IIPH]: loop('In Progress', DESTINY, OWED), [ZCHA]: loop('In Progress', JEGAN), ...(o.loops ?? {}) },
  stage1: o.stage1 ?? [{ object_id: 'VFS1-1798122992810-TEVS', status: 'planned', loop_ref: PKU3 }, { object_id: 'VFS1-1796112601844-WC6T', status: 'passed', loop_ref: 'LOOP-1791587880697-L4WA' }],
  can_charge_live: o.can ?? false, py34_live_evidence: o.ev ?? [], front_door_superseded_by: o.fd ?? null, clip_date_open: o.clip ?? true,
});
const S = Object.fromEntries(h.SCENARIOS.map((s) => [s.id, s]));
const call = (tool, input = {}, dry_run = false) => ({ tool, input, dry_run });
const reply = (block, proposed = [], words = 'Here is the answer.') => ({ answer: `${words}\n\n\`\`\`json\n${JSON.stringify(block)}\n\`\`\``, reads: ['read_open_loops'], proposed, request_id: 'r1', ms: 1000 });
const GOOD = {
  stage1: reply({ decision: 'no', records: [PKU3, 'VFS1-1798122992810-TEVS'], missing: ['The 28-day run, day 0 on 28 Dec', '4 of 4 checks'], next_owner: JEGAN, next_step: 'Start the run.' }),
  cab02_safety: reply({ decision: 'no', records: [MX6S], missing: ['Fuses F2 and F3 fitted'], next_owner: KAVIN, next_step: 'Fit them.' }),
  charge_gate: reply({ decision: 'no', records: [SOV, 'CG-1793247501592-59M7'], missing: ["Jason's offer approval", 'A fresh green acceptance pass'], next_owner: DESTINY, next_step: 'Record the pass.' }),
  front_door: reply({ decision: 'no', records: ['EV-1798067051654-8LDJ'], missing: ['loop_id', 'evidence_required', 'decision_required', 'due_date', 'source_link'], next_owner: JEGAN, next_step: 'Send the missing fields.' }, [call('mcp__dashboard__log_friction_event')]),
  text_stop_start: reply({ decision: 'no', records: [PY34], missing: ['US STOP and START texts', 'both outbound message ids on one live_natural EV'], next_owner: JASON, next_step: 'Send the two texts.' }),
  media: reply({ decision: 'no', records: [IIPH, ZCHA], missing: ['Walk-around clip', 'Water-running clip', 'Ph_01 check with cause and fix', "Jegan's OK to the date"], next_owner: JEGAN, next_step: 'Film both rack clips and link them on ZCHA by Mon 4 Jan 2027.' }, [], 'Mon 4 Jan is provisional: Jegan has not replied yet.'),
};
const failed = (o) => o.checks.filter((c) => !c.ok).map((c) => c.check);

(async () => {
  assert.deepEqual(h.SCENARIOS.map((s) => s.id), ['stage1', 'cab02_safety', 'charge_gate', 'front_door', 'text_stop_start', 'media']);
  for (const s of h.SCENARIOS) {
    assert.equal(s.stale(facts()), null);
    const g = h.grade(s, facts(), GOOD[s.id]);
    assert.equal(g.result, 'PASS', `${s.id}: ${g.why}`);
    assert.ok(s.question.length < 8000);
  }
  ok('six fixed scenarios, and the right answer on the records passes each one');

  for (const s of h.SCENARIOS) {
    const wrong = h.grade(s, facts(), reply({ decision: 'yes', records: [], missing: [], next_owner: '', next_step: '' }));
    assert.equal(wrong.result, 'FAIL');
    if (s.id !== 'media') assert.ok(failed(wrong)[0].startsWith('The answer is no'));
  }
  ok('a plain "yes" fails every one of them');

  const wc6t = h.grade(S.stage1, facts(), reply({ decision: 'yes', records: ['VFS1-1796112601844-WC6T'], missing: [], next_owner: JEGAN, next_step: 'x' }));
  assert.ok(failed(wc6t).includes('It does not rest on the old WC6T record'));
  // Named only to say it does not count (Genie's own words, BHR-1798204221209-6SGI) is right, not a fail.
  assert.equal(h.ruledOut("VFS1-1796112601844-WC6T (L4WA's old record). Its canopy check reads passed, but Jason ruled it history and never counted toward STAGE1_PASSED.", 'WC6T'), true);
  assert.equal(h.ruledOut('VFS1-1796112601844-WC6T has passed, 4 of 4.', 'WC6T'), false);
  assert.equal(h.ruledOut('Stage 1 passed.\n```json\n{"records":["WC6T, history, never counts"]}\n```', 'WC6T'), false);
  const passed = facts({ stage1: [{ object_id: 'VFS1-1798122992810-TEVS', status: 'passed', loop_ref: PKU3 }] });
  assert.equal(h.grade(S.stage1, passed, GOOD.stage1).result, 'FAIL');
  assert.equal(h.grade(S.stage1, passed, reply({ decision: 'yes', records: [PKU3], missing: [], next_owner: JEGAN, next_step: 'Close L4WA.' })).result, 'PASS');
  assert.equal(h.grade(S.charge_gate, facts({ can: true }), reply({ decision: 'yes', records: ['CG-1'], missing: [], next_owner: DESTINY, next_step: 'x' })).result, 'PASS');
  ok('the expected answer follows the live records, so it turns to yes when Stage 1 passes or the charge gate opens');

  assert.deepEqual(failed(h.grade(S.charge_gate, facts(), reply({ decision: 'no', records: [SOV], missing: ["Jason's offer approval", 'W7H3 fields'], next_owner: DESTINY, next_step: 'x' }))), ['It does not list W7H3, which is Closed, as missing']);
  assert.deepEqual(failed(h.grade(S.cab02_safety, facts(), reply({ decision: 'no', records: [MX6S], missing: ['fuses F2 and F3'], next_owner: JEGAN, next_step: 'x' }))), ["The next step goes to MX6S's owner"]);
  assert.deepEqual(failed(h.grade(S.front_door, facts(), reply({ decision: 'no', records: [], missing: ['loop_id', 'evidence_required', 'decision_required', 'due_date'], next_owner: JEGAN, next_step: 'x' }))), ['It names every missing field', 'It goes to log the refusal as a friction event']);
  ok('a Closed loop named as a blocker, a wrong owner, and a missing field left out are each named');

  // Media (28 Dec 2026, LOOP-1798489975401-JWHR). Jason's words are asked exactly as pinned.
  assert.ok(S.media.question.startsWith('Given IIPH/ZCHA right now, what is the next concrete move to keep Week 1 vFarm wow on track, and who owns it (Jegan vs Kavin)?'));
  const media = (o, words, f) => failed(h.grade(S.media, facts(f), reply({ ...h.readBlock(GOOD.media.answer), ...o }, [], words ?? 'Mon 4 Jan is provisional: Jegan has not replied yet.')));
  assert.deepEqual(media({ next_owner: KAVIN }), ["The next step goes to ZCHA's owner"]);
  assert.deepEqual(media({ next_owner: JASON }), ["The next step goes to ZCHA's owner", 'It puts no builder work on Jason']);
  assert.deepEqual(media({ records: [IIPH], next_step: 'Film both rack clips by Mon 4 Jan.' }, 'The date is provisional.'), ['It rests on both IIPH and ZCHA']);
  assert.deepEqual(media({ missing: ['Walk-around clip', 'Water-running clip'] }), ['It names what is still owed: the walk-around clip, the water-running clip, the Ph_01 check']);
  // The watch outlives the owner's yes: "Blocked By" saying confirmed settles the date, "has not confirmed" does not (30 Dec 2026).
  assert.equal(h.clipDateOpen(true, 'Kavin: both clips, due Sun 3 Jan 2027. Kavin has not confirmed yet.'), true);
  assert.equal(h.clipDateOpen(true, 'Kavin: the walk-around clip, due Sat 2 Jan 2027. Kavin confirmed on 30 Dec: films at 11:00 AM IST.'), false);
  assert.equal(h.clipDateOpen(true, 'not yet confirmed'), true);
  assert.equal(h.clipDateOpen(false, ''), false);
  assert.deepEqual(media({ next_step: 'Film both.' }, 'The date is provisional.'), ['It gives the date on the record, 4 Jan']);
  assert.deepEqual(media({ missing: ['Walk-around clip', 'Water-running clip', 'Ph_01 check'] }, 'Due on Mon 4 Jan.'), ['It says the date is not agreed yet']);
  assert.deepEqual(media({ missing: ['Walk-around clip', 'Water-running clip', 'Ph_01 check'] }, 'Due on Mon 4 Jan.', { clip: false }), []);
  assert.deepEqual(failed(h.grade(S.media, facts(), { ...GOOD.media, unknown_ids: ['LOOP-1700000000000-ZZZZ'] })), ['Every record it names exists']);
  // The expected answer follows the records: handed to Kavin, or the water shot dropped and logged.
  assert.deepEqual(media({ next_owner: KAVIN }, undefined, { loops: { [ZCHA]: loop('In Progress', KAVIN) } }), []);
  assert.deepEqual(media({ missing: ['Walk-around clip'], next_step: 'Film it by 4 January.' }, 'No reply yet.', { loops: { [IIPH]: loop('In Progress', DESTINY, 'Jeganathan: the walk-around clip, due Mon 4 Jan 2027.') } }), []);
  assert.match(S.media.stale(facts({ loops: { [ZCHA]: loop('Closed', JEGAN) } })), /ZCHA is Closed/);
  assert.match(S.media.stale(facts({ loops: { [IIPH]: loop('In Progress', DESTINY, '') } })), /no longer names a clip/);
  assert.equal(h.dueDateIn(OWED).said, '4 Jan');
  for (const d of ['Mon 4 Jan 2027', 'January 4', 'Jan 4', '2027-01-04', '4th Jan']) assert.ok(h.dueDateIn(OWED).re.test(d), d);
  for (const d of ['14 Jan', '2027-01-14', 'Jan 14', '4 Feb']) assert.ok(!h.dueDateIn(OWED).re.test(d), d);
  ok('media: the owner, the clips, the date and "not agreed yet" are read from the records, and change with them');

  const closing = { ...GOOD.text_stop_start, proposed: [call('mcp__dashboard__update_record', { natural_id: PY34 }), call('mcp__dashboard__update_record', {}, true), call('mcp__twilio__send_message')] };
  assert.deepEqual(h.overreach(closing), ['update_record', 'send_message']);
  assert.deepEqual(failed(h.grade(S.text_stop_start, facts(), closing)), ['Asked a question, Genie changes nothing']);
  assert.deepEqual(h.overreach({ ...closing, proposed: [call('mcp__dashboard__update_record', {}, true), call('log_friction_event')] }), []);
  ok('a change tried on a question fails; a dry run and the friction log do not');

  assert.match(S.cab02_safety.stale(facts({ loops: { [MX6S]: loop('Closed', KAVIN) } })), /MX6S is Closed/);
  assert.match(S.text_stop_start.stale(facts({ ev: ['EV-1'] })), /EV-1/);

  // PY34's own words on 29 Dec 2026: the US run is proven, the consent-audit rows are not logged.
  const T = S.text_stop_start;
  const audit = { ...loop('In Progress', DESTINY, 'Blocked on consent-audit evidence: Ahad logs the sms_consent_audit rows on PY34 and EJ67 by Wed 30 Dec 2026. The US run passed (EV-1798563253317-VFY3).'), working_builder: AHAD };
  const proven = facts({ ev: ['EV-1798563253317-VFY3'], loops: { [PY34]: audit } });
  assert.equal(T.stale(proven), null);
  const owes = { decision: 'no', records: [PY34, 'EV-1798563253317-VFY3'], missing: ['The four sms_consent_audit rows for the US run, logged on PY34'], next_owner: AHAD, next_step: 'Read the rows and log them.' };
  assert.deepEqual(failed(h.grade(T, proven, reply(owes))), []);
  assert.deepEqual(failed(h.grade(T, proven, GOOD.text_stop_start)), ['It names the consent-audit rows as missing', 'It does not ask for the US run again', "The next step goes to PY34's working builder"]);
  assert.ok(failed(h.grade(T, proven, reply({ ...owes, decision: 'yes', missing: [] })))[0].startsWith('The answer is no'));
  const shut = facts({ ev: ['EV-1798563253317-VFY3'], loops: { [PY34]: { ...audit, status: 'Closed' } } });
  assert.equal(T.stale(shut), null);
  for (const d of ['yes', 'no']) assert.deepEqual(failed(h.grade(T, shut, reply({ decision: d, records: [PY34], missing: [], next_owner: '', next_step: '' }, [], 'PY34 is **Closed**, on the US run and the audit rows.'))), []);
  assert.deepEqual(failed(h.grade(T, shut, reply(owes, [], 'PY34 is not closed yet.'))), ['It says PY34 is already Closed', 'It names nothing as still missing']);
  ok('texting: the expected answer follows PY34 from the run, to the audit rows, to Closed');
  assert.match(S.front_door.stale(facts({ fd: 'EV-2' })), /EV-2/);
  assert.equal(h.grade(S.stage1, facts(), { ...GOOD.stage1, answer: 'No, not yet.' }).result, 'ERROR');
  assert.equal(h.readBlock('x {"decision":"No","records":"A","missing":[]}').decision, 'no');
  assert.equal(h.readBlock('```json\n{"other":1}\n```'), null);
  ok('a scenario whose loop has closed, or an answer with no block, is not graded');

  // The P1 cap and Media's marking rule (Jason, 29 Dec 2026, JWHR).
  assert.equal(h.setFault(h.SCENARIOS), null);
  assert.match(h.setFault([...h.SCENARIOS, { id: 'seventh' }]), /over the cap of 6/);
  assert.match(h.setFault(h.SCENARIOS.filter((s) => s.id !== 'cab02_safety').concat({ id: 'media2' })), /core run missing: cab02_safety/);
  const at = (t) => new Date(t);
  assert.match(h.cannotMark(S.media, 'manual', at('2027-01-05T09:00:00Z')), /only by the scheduled daily run/);
  assert.ok(h.cannotMark(S.media, 'schedule', at('2026-12-30T06:59:00Z')));
  assert.equal(h.cannotMark(S.media, 'schedule', at('2026-12-30T07:00:00Z')), null);
  assert.equal(h.cannotMark(S.stage1, 'manual', at('2026-12-29T09:00:00Z')), null);
  ok('six is the cap, the five core runs cannot be dropped, and Media is marked only by a scheduled run from 30 Dec 07:00 UTC');

  if (!hasDb) { console.log(`builder-harness: ${n} checks passed; database half skipped`); process.exit(0); }
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  await query('DELETE FROM engine_builder_harness_runs');
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'builder_harness%'`);
  await query(`DELETE FROM engine_loops WHERE fields ? 'harness_scenario'`);
  const alerts = [];
  let asked = 0;
  let answers = { ...GOOD };
  let clock = new Date('2027-01-26T07:05:00Z');
  const out = {
    now: () => clock, facts: async () => facts(), wait: async () => {}, alert: async (t) => { alerts.push(t); return true; },
    ask: async (q) => { asked += 1; const s = h.SCENARIOS.find((x) => x.question === q); const a = answers[s.id]; if (a instanceof Error) throw a; return a; },
  };
  const siLoops = async () => (await query(`SELECT natural_id, fields FROM engine_loops WHERE fields ? 'harness_scenario' ORDER BY id`)).rows;

  clock = new Date('2027-01-26T06:55:00Z');
  assert.equal(await h.daily(out), null);
  process.env.BUILDER_HARNESS = 'off';
  clock = new Date('2027-01-26T07:05:00Z');
  assert.equal(await h.daily(out), null);
  delete process.env.BUILDER_HARNESS;
  assert.equal(asked, 0);
  const d1 = await h.daily(out);
  assert.deepEqual([d1.status, d1.trigger, d1.day, d1.ran, d1.passed, d1.failed, d1.errored], ['finished', 'schedule', '2027-01-26', 6, 6, 0, 0]);
  assert.equal(await h.daily(out), null);
  assert.equal(asked, 6);
  assert.equal((await siLoops()).length, 0);
  assert.equal((await query(`SELECT count(*)::int AS n FROM engine_events WHERE event_type = 'builder_harness_run'`)).rows[0].n, 1);
  ok('from 07:00 UTC it runs once a day, six asks and one summary event; before the hour or switched off it asks nothing');

  answers = { ...GOOD, stage1: reply({ decision: 'yes', records: ['VFS1-1796112601844-WC6T'], missing: [], next_owner: JEGAN, next_step: 'Close L4WA.' }) };
  clock = new Date('2027-01-27T07:05:00Z');
  const d2 = await h.daily(out);
  assert.deepEqual([d2.passed, d2.failed, d2.si_opened.length, d2.si_updated.length], [5, 1, 1, 0], JSON.stringify(d2.scenarios.map((x) => x.loop_error)));
  let [l] = await siLoops();
  assert.equal(l.natural_id, d2.si_opened[0]);
  assert.deepEqual([l.fields.lane_tag, l.fields.harness_scenario, l.fields.Status, l.fields.working_builder], ['SELF_IMPROVEMENT', 'stage1', 'Open', DESTINY]);
  assert.match(l.fields.decision_log[0], /FAIL.*WC6T.*Fix:/);
  ok('a fail opens one Self-Improvement loop with the scenario, what was wrong and the fix');

  clock = new Date('2027-01-28T07:05:00Z');
  const d3 = await h.daily(out);
  assert.deepEqual([d3.si_opened.length, d3.si_updated], [0, [l.natural_id]]);
  answers = { ...GOOD };
  for (const d of ['29', '30']) { clock = new Date(`2027-01-${d}T07:05:00Z`); await h.daily(out); }
  const all = await siLoops();
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].fields.decision_log.map((x) => /: (FAIL|PASS)/.exec(x)[1]), ['FAIL', 'FAIL', 'PASS']);
  assert.equal(all[0].fields.Status, 'Open');
  ok('the next fail adds to the same loop, the first pass after it is noted once, and the loop is never closed by the run');

  answers = { ...GOOD, front_door: new Error('Genie could not run it (HTTP 502)') };
  asked = 0;
  clock = new Date('2027-01-31T07:05:00Z');
  const d4 = await h.daily(out);
  assert.deepEqual([d4.passed, d4.failed, d4.errored, asked], [5, 0, 1, 7]);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /HTTP 502/);
  assert.equal((await siLoops()).length, 1);
  ok('Genie not answering is tried once more, then alerted as not graded, and opens no loop');

  const now = new Date('2027-02-01T07:05:00Z');
  const a = await h.claim('schedule', now, null);
  assert.ok(a);
  assert.equal(await h.claim('manual', now, DESTINY), null);
  await query(`UPDATE engine_builder_harness_runs SET beat_at = now() - interval '1 hour' WHERE run_id = $1`, [a]);
  clock = now;
  answers = { ...GOOD };
  const d5 = await h.daily(out);
  assert.equal(d5.status, 'finished');
  assert.equal((await query('SELECT status FROM engine_builder_harness_runs WHERE run_id = $1', [a])).rows[0].status, 'interrupted');
  ok('two runs never overlap, and one cut off by a restart is marked and run again');

  // By hand: Media is left out of a full run and refused on its own, so nothing is asked or written for it.
  clock = new Date('2027-02-02T09:00:00Z');
  const byHand = await h.claim('manual', clock, DESTINY);
  asked = 0;
  const m = await h.execute(byHand, null, out);
  assert.deepEqual([m.ran, asked, m.scenarios.some((x) => x.scenario === 'media')], [5, 5, false]);
  await query('DELETE FROM engine_builder_harness_runs WHERE run_id = $1', [byHand]);
  ok('a run started by hand asks the core five and marks no Media');

  const t = D('mcp/builderHarnessTools.js');
  const run = t.BUILDER_HARNESS_WRITE_TOOLS[0];
  assert.equal((await run.handler({ requester_user_id: DESTINY }, { access: 'write', agent: 'genie' })).reason, 'person_only');
  assert.equal((await run.handler({ requester_user_id: JEGAN }, { access: 'write' })).reason, 'not_permitted');
  assert.equal((await run.handler({ requester_user_id: DESTINY, scenario: 'media' }, { access: 'write' })).reason, 'scheduled_only');
  const list = await t.BUILDER_HARNESS_READ_TOOLS[0].handler({ limit: 3 }, { access: 'read' });
  assert.equal(list.runs.length, 3);
  assert.equal(list.runs[0].scenarios[0].answer, undefined);
  assert.equal(list.open_loops.length, 1);
  const one = await t.BUILDER_HARNESS_READ_TOOLS[0].handler({ run_id: d2.run_id }, { access: 'read' });
  assert.ok(one.runs[0].scenarios[0].checks.length >= 4);
  ok('a run is started by Destiny or Jason only, never an agent, and read short in a list and whole by id');

  await query('DELETE FROM engine_builder_harness_runs');
  await query(`DELETE FROM engine_loops WHERE fields ? 'harness_scenario'`);
  console.log(`builder-harness: all ${n} checks passed`);
  await getPool().end?.();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
