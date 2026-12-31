/**
 * The intent check on Bays' writes (13 Nov 2026, Destiny; SOPs 4c413e97, 05ccd8ab): the pure parts.
 * The model call and the Slack read are proved live on Bays' token; this pins the parsing, the
 * refusal for a missing ask, which tools are covered and what Bays is shown.
 * Run with: npm run test:intent-check
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ic = require(path.join(DIST, 'server/src/intentCheck'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  assert.deepEqual(ic.parseVerdict('{"match": false, "reason": "wrong loop", "asked": "close 6I62"}'), { match: false, reason: 'wrong loop', asked: 'close 6I62' }); ok('a bare JSON verdict is read');
  assert.equal(ic.parseVerdict('Sure.\n```json\n{"match": true, "reason": "x", "asked": "y"}\n```').match, true); ok('a fenced verdict is read');
  assert.equal(ic.parseVerdict('I think it matches.'), null); ok('prose is never read as a verdict');
  assert.equal(ic.parseVerdict('{"match": "yes"}'), null); ok('a verdict whose match is not a boolean is refused');
  {
    const cut = ic.parseVerdict('{"match": false, "reason": "The entry writes \'Blocked By for both: Ahad (build)\', a blocker t');
    assert.equal(cut.match, false); assert.match(cut.reason, /Blocked By for both/); assert.match(cut.reason, /cut off/);
    ok('a verdict cut off mid-reason is read from its opening (IC-1796411756887-91B9)');
    assert.equal(ic.parseVerdict('```json\n{"match": true, "reason": "fits the ask but').match, true); ok('a cut verdict inside an open fence is read');
    assert.equal(ic.parseVerdict('{"reason": "looks fine", "match": tr'), null); ok('a cut answer whose match never arrived is not a verdict');
    assert.equal(ic.parseVerdict('{"match": maybe'), null); ok('a cut answer with no boolean match is not a verdict');
  }

  const tasks = ['Log review nudge -- Jason (every 6h)', 'Morning digest', 'Weekly sweep (Mon)', 'Weekly sweep (Fri)'];
  assert.equal(ic.matchTask(tasks, 'Log review nudge -- Jason'), tasks[0]); ok('a task named without its "(every 6h)" note is found (the 13 Nov 18:00 refusal)');
  assert.equal(ic.matchTask(tasks, 'log review nudge — jason'), tasks[0]); ok('case and dash style do not count');
  assert.equal(ic.matchTask(tasks, 'Morning digest'), tasks[1]); ok('an exact name still matches');
  assert.equal(ic.matchTask(tasks, 'Weekly sweep'), null); ok('a name that fits two tasks matches neither');
  assert.equal(ic.matchTask(tasks, 'Log review nudge -- Hardik'), null); ok('a different task is still refused');

  assert.equal(ic.uncheckedCrosses(2), false); assert.equal(ic.uncheckedCrosses(3), true); ok('the third unchecked pass in an hour opens the incident');

  for (const t of ['update_record', 'create_record', 'archive_record', 'move_loop', 'open_decision_watch', 'close_decision_watch', 'edit_sop']) assert.ok(ic.CHECKED.includes(t), t);
  ok('loop moves, watch openings and closes and SOP edits are all checked');
  {
    // 31 Dec 2026: BG-1798675697070-MWDJ, a rating of 5 recorded for Jason from the message that asked for the design.
    const jason = 'U0A9V97949F';
    const args = { gate_id: 'BG-x', used: true, usefulness_rating: 5, requester_user_id: jason };
    const chosen = '2026-12-31T00:08:32.000Z';
    const msg = (iso, text, over = {}) => ({ key: `slack:C1:${Date.parse(iso) / 1000}.000100`, source: 'slack', text, asker: jason, ...over });
    const no = (a, m, c, re) => assert.match(String(ic.ownAnswerRefusal(a, m, c)), re);
    assert.ok(ic.CHECKED.includes('record_build_outcome'));
    no(args, msg('2026-12-31T00:04:00Z', 'this needs to become a pattern'), chosen, /before the recommendation/);
    no(args, msg('2026-12-31T00:20:00Z', 'accepted as the design'), chosen, /gives no rating of 5/);
    no(args, msg('2026-12-31T00:20:00Z', 'order by 5 Jan, 5 lights'), chosen, /gives no rating of 5/);
    no(args, msg('2026-12-31T00:20:00Z', 'accepted', { asker: 'U0AEW3TBYH1' }), chosen, /not from the person/);
    no(args, msg('2026-12-31T00:20:00Z', 'accepted', { source: 'slack_thread_newest' }), chosen, /own message/);
    no(args, msg('2026-12-31T00:20:00Z', 'accepted'), null, /before the recommendation/);
    assert.equal(ic.ownAnswerRefusal(args, msg('2026-12-31T00:20:00Z', 'accepted, 5 out of 5'), chosen), null);
    assert.equal(ic.ownAnswerRefusal(args, msg('2026-12-31T00:20:00Z', 'I used it. Rating: 5'), chosen), null);
    assert.equal(ic.ownAnswerRefusal({ ...args, usefulness_rating: undefined }, msg('2026-12-31T00:20:00Z', 'accepted'), chosen), null);
    ok('a build answer and its rating are recorded only from the person\'s own later message');
  }
  assert.ok(!ic.CHECKED.includes('send_nudge')); ok('a nudge is never checked (Destiny, 20 Dec 2026)');
  {
    const g = await ic.gate('bays', 'send_nudge', { recipients: ['U0AEW3TBYH1'], text: 'P1 gate: look at the stale item', ask: { text: 'nudge Destiny' } });
    assert.equal(g.refusal, null); assert.ok(!('ask' in g.args)); ok('gate lets a nudge straight through with no check, even a P1 one with no loop id');
  }
  assert.ok(ic.CHECKED_AGENTS.has('bays') && !ic.CHECKED_AGENTS.has('research_twin')); ok('only Bays is checked');

  assert.equal(await ic.describe('update_record', { kind: 'patterns', fields: {} }), null); ok('a write to another kind is not checked');
  assert.equal(await ic.describe('create_record', { kind: 'loops', fields: { What: 'x' }, dry_run: true }), null); ok('a dry run is not checked');
  { // INC-BAYS.AGENT-379 (26 Dec 2026): a create whose fields came as a JSON string was shown as an empty loop.
    const d = await ic.describe('create_record', { kind: 'loops', fields: JSON.stringify({ What: 'PKU3 soil band reads OWNER_THRESHOLD_REQUIRED', lane_tag: 'BAYS', Assignee: 'U0AEW3TBYH1' }) });
    assert.match(d, /PKU3 soil band/); assert.match(d, /lane BAYS/); ok('a create sent as JSON text is read, never shown as an empty loop');
    assert.equal(ic.recordsHeader(d, '- LOOP-1: x'), `${ic.NEW_LOOP_RECORDS_NOTE}\n- LOOP-1: x`); assert.equal(ic.recordsHeader('Change loop x', 'r'), 'r'); assert.equal(ic.recordsHeader(d, ''), '');
    ok('records shown beside a new loop are marked as not a duplicate search');
  }
  { const d = await ic.describe('update_record', { kind: 'loops', fields: { Status: 'Closed' }, why: 'Merged PR 66 and proved it live', evidence: 'PR #66 commit 66c19f8', assumptions: 'none' });
    assert.match(d, /Close reason: "Merged PR 66 and proved it live"/); assert.match(d, /Evidence: "PR #66 commit 66c19f8"/); assert.match(d, /Assumptions: "none"/);
    const f = await ic.describe('update_record', { kind: 'loops', fields: { Status: 'Closed', 'Close Why': 'Decided and shipped' } });
    assert.match(f, /Close reason: "Decided and shipped"/);
    const m = await ic.describe('update_records', { natural_ids: [], fields: { Status: 'Closed' }, close_why: 'All done and proven' });
    assert.match(m, /Close reason: "All done and proven"/);
    assert.ok(!/Close reason/.test(await ic.describe('update_record', { kind: 'loops', fields: { What: 'x' } })));
    ok('a close shows its why, evidence and assumptions to the checker, on update_record and update_records (INC-BAYS.AGENT-278)'); }
  const nudge = await ic.describe('send_nudge', { recipients: ['U0AEW3TBYH1'], text: 'Is the summary broken?', cc: 'U0A9V97949F' });
  assert.match(nudge, /Destiny/); assert.match(nudge, /Jason/); assert.match(nudge, /Is the summary broken\?/); ok('a nudge is described by who it goes to and what it says');
  const long = 'Adding one more layer. '.repeat(120);
  const word = await ic.describe('send_nudge', { recipients: ['U0AEW3TBYH1'], text: long });
  assert.ok(word.includes(long.trim()), 'a 2,760-character DM is shown whole'); assert.ok(!word.includes('…')); ok('a word-for-word DM under 6,000 characters is shown to the check whole, never with "…" (INC-BAYS.AGENT-112, -113)');
  const huge = 'x'.repeat(7000);
  { const v = ic.shown('<@U0AEW3TBYH1>, Jason asked me to nudge you. cc <@U0AF011R821|Jegan>', 6000);
    assert.match(v, /<@U0AEW3TBYH1> \(Destiny Arupi\)/); assert.match(v, /<@U0AF011R821\|Jegan> \(Jegan\)/);
    ok('a tagged id in the text carries its name, so the check knows <@U0AEW3TBYH1> is Destiny (INC-BAYS.AGENT-134, -135)'); }
  assert.match(ic.shown(huge, 6000), /shortened for the check: the full text is 7000 characters and is sent whole/); ok('a longer one says it is shortened and sent whole');
  assert.match(ic.SYSTEM, /as it stands now, before this action/); assert.match(ic.SYSTEM, /never call it cut off/); ok('the check is told what is context and what is shortened');
  const add = await ic.describe('update_decision_watch', { watch_id: 'DW-1', next_step: 'Pilot 1 v1.0 spec' });
  assert.match(add, /gains, below everything it holds now \(which stays word for word\)/); ok('a watch next step is shown as added, not replaced (the OWYM refusal, check 438)');
  const rep = await ic.describe('update_decision_watch', { watch_id: 'DW-1', next_step: 'x', replace: true });
  assert.match(rep, /replaced with/); ok('replace: true is shown as a replace');
  const gate = await ic.describe('update_decision_watch', { watch_id: 'DW-1', proof_gate: 'a. 28 Nov freeze case, run 122112' });
  assert.match(gate, /proof_gate \(the proof the watch closes on\) set to/); assert.match(gate, /run 122112/); assert.doesNotMatch(gate, /nothing named/); ok('a proof gate change is named, not "nothing named" (IC-1796137421147-F904)');
  const lift = await ic.describe('update_decision_watch', { watch_id: 'DW-1', proof_gate: '' });
  assert.match(lift, /lifted/); ok('lifting a proof gate is named');
  const watch = await ic.describe('open_decision_watch', { owner_user_id: 'U0BKT6MAW2Y', decision: 'Update 6I62 with PR #24 state' });
  assert.match(watch, /Hardik/); assert.match(watch, /6I62/); ok('a watch is described by its owner and what they owe');

  assert.match(ic.fieldChanges({ What: 'x' }, { 'Progress Note': 'pointer' }), /Progress Note \(empty now\) -> "pointer"/);
  assert.match(ic.fieldChanges({ 'Progress Note': 'old line' }, { 'Progress Note': 'new' }), /now "old line"/);
  assert.match(ic.fieldChanges(null, { Status: null }), /current value not read\) -> removed/);
  {
    const old = '13 Nov (Jegan) -- Round 1 evidence record.\n\n21 Oct: Stopped the stuck RDS.';
    const desc = ic.fieldChanges({ 'Progress Note': old }, { 'Progress Note': '16 Nov (Jegan) -- Round 1 revision.\n\n' + old });
    assert.match(desc, /keeps all of it word for word and adds, above it: "16 Nov \(Jegan\) -- Round 1 revision\."/);
    assert.doesNotMatch(desc, /13 Nov/);
    assert.equal(ic.addedText(old, old + '\n\n17 Nov: more.').where, 'below it');
    assert.equal(ic.addedText(old, 'new text only'), null);
    assert.equal(ic.addedText(old, old.replace('stuck', 'hung') + ' extra'), null);
  }
  assert.match(ic.SYSTEM, /setting a field that is empty now adds to it/); ok('each field set shows what it holds now, so an append into an empty field reads as an append (INC-BAYS.AGENT-097)');
  const r = await ic.resolveAsk('update_record', { kind: 'loops', fields: {} });
  assert.equal(r.ok, false); assert.equal(r.reason, 'ask_required'); assert.match(r.message, /Nothing was written/); assert.match(r.message, /message_ts/);
  ok('a loop change with no ask is refused and told exactly what to send');
  const stated = await ic.resolveAsk('send_nudge', { ask: { text: 'nudge Destiny about the summary' } });
  assert.equal(stated.ok, true); assert.equal(stated.ask.source, 'agent_stated'); assert.match(stated.ask.key, /^text:/); ok('a non-Slack ask is taken as stated and marked so');

  const p = ic.prompt({ key: 'k', source: 'slack', text: 'Jason: close 6I62', context: '- Hardik: done', asker: null }, 'Close loop X', 'archive_record');
  assert.match(p, /The message that asked:/); assert.match(p, /for context only/); assert.match(p, /archive_record/); ok('the model is given the ask, the thread and the action');
  assert.equal(ic.ASK_PROPERTY.additionalProperties, false); assert.ok(ic.ASK_PROPERTY.properties.message_ts); ok('Bays is shown the ask argument with its shape');
  assert.deepEqual(ic.parseAnswer('{"answers": false, "reason": "says no request"}'), { answers: false, reason: 'says no request' }); ok('a reply verdict is read');
  const none = await ic.answerCheck({ ask: 'summarize this log', reply: "I don't have a new request in this turn, so there's nothing new to act on." });
  assert.equal(none.answers, false); assert.equal(none.checked, 'phrase'); ok('a "no new request" reply is a non-answer without asking a model');
  const empty = await ic.answerCheck({ ask: 'x', reply: '' });
  assert.equal(empty.answers, false); ok('an empty reply is a non-answer');
  assert.deepEqual(ic.parseCloses('{"loops":[{"loop_id":"LOOP-1","backed":false,"reason":"only planned"}]}'), [{ loop_id: 'LOOP-1', backed: false, reason: 'only planned' }]); ok('a loop close verdict is read');
  const nothing = await ic.loopCloseCheck({ closes: [], log: 'x' });
  assert.equal(nothing.checked, 'nothing_to_check'); assert.deepEqual(nothing.held, []); ok('a log that closes nothing is not checked');
  const nolog = await ic.loopCloseCheck({ closes: [{ loop_id: 'LOOP-1', what: 'x', evidence: 'y' }], log: '' });
  assert.equal(nolog.checked, 'unchecked'); assert.deepEqual(nolog.kept, ['LOOP-1']); ok('a close check with no log holds nothing back and says so');
  const noNote = await ic.rewriteCheck({ rewrites: [{ platform: 'x', note: '', old: 'a', new: 'b' }] });
  assert.equal(noNote.checked, 'nothing_to_check'); assert.deepEqual(noNote.missed, []); ok('a rewrite with no note to answer is not checked');
  const lines = ic.recordLines([{ natural_id: 'LOOP-1793620799001-3NBE', status: 'In Progress', lane: 'CST', builder_id: 'ahad', what: 'Sensor data still not reading on the burn-in cabinet' }]);
  assert.match(lines, /LOOP-1793620799001-3NBE: status In Progress, lane CST, owner ahad\. What: Sensor data still not reading/); ok('a named loop is shown with its title, status, lane and owner');
  const withRec = ic.prompt({ key: 'k', source: 'slack', text: 'notify jason and destiny about this loop', context: '', asker: null }, 'Send a DM about LOOP-1793620799001-3NBE (Sensor data still not reading)', 'send_nudge', lines);
  assert.match(withRec, /Records the action names, as the dashboard holds them/); assert.match(withRec, /burn-in cabinet/); ok('the model is given the records the action names (the 13 Nov audit 6314 refusal)');
  assert.doesNotMatch(ic.prompt({ key: 'k', source: 'slack', text: 'x', context: '', asker: null }, 'y', 'send_nudge'), /Records the action names/); ok('no records section when the action names none');
  assert.match(ic.SYSTEM, /A fact that matches a listed record/); assert.match(ic.SYSTEM, /neither the thread nor a listed record shows is a miss/); ok('a fact from a listed record is supported; an invented one is still a miss');
  assert.match(ic.SYSTEM, /Self-healing activation log/); assert.match(ic.SYSTEM, /LOOP-1796928360553-VR1E/); assert.match(ic.SYSTEM, /lane D \(drain and hardware fixes\) or lane E/); assert.match(ic.SYSTEM, /any switching of a lane on or off by the assistant, stays a miss/); ok('VR1E activation entries for lanes A to C are allowed to Genie within status, scope, time, runs and evidence; D, E and any switch stay a miss (Jason, 12 Dec 2026)');
  assert.match(ic.SYSTEM, /Work the message puts on a person/); assert.match(ic.SYSTEM, /even when every fact in it is right/); ok('work Jason put on a builder (a DK0O A/B/C map) is a miss when an agent posts it for them (INC-BAYS.AGENT-137)');
  assert.deepEqual('nudge LOOP-1793620799001-3NBE and loop-1793620799001-3nbe'.match(ic.LOOP_IN_ACTION), ['LOOP-1793620799001-3NBE']); ok('loop ids are read from the action');
  // 12 Dec 2026: the DM naming DGQ6 and its Rexnord fan row was refused as "row does not exist".
  const named = ic.loopIdsIn('DM Jegan the DGQ6 and X4UM checklist: Rexnord REC-22060 R B2 W row, Pi 15 W supply, USB-C; nudge LOOP-1795457002058-DGQ6');
  assert.deepEqual(named.ids, ['LOOP-1795457002058-DGQ6']); assert.deepEqual(named.codes, ['X4UM']); ok('a short code is read from the action; one already named by full id is not read twice');
  assert.deepEqual(ic.loopIdsIn('the BOM and the PSU rows need DONE by FRIDAY').codes, []); ok('plain words and four-letter words with no digit are never taken as a loop');
  assert.match(ic.recordLines([{ natural_id: 'LOOP-1795457002058-DGQ6', status: 'In Progress', lane: 'VFARM_HARDWARE', builder_id: 'jegan', what: 'Shibu mains BOM', log: '2026-12-10 (Jason): India fan row Rexnord REC-22060 R B2 W' }]), /Recent decision log: .*Rexnord REC-22060 R B2 W/); ok('a named loop is shown with its recent decision log, so a fact on it is supported');
  assert.match(ic.SYSTEM, /not shown to the check/); assert.match(ic.SYSTEM, /Never write that a row, part, loop or record "does not exist"/); ok('the check never says a record does not exist, only that it was not shown to it');
  {
    const { query } = require(path.join(DIST, 'server/src', 'pg.js'));
    await query(`DELETE FROM engine_loops WHERE natural_id = 'LOOP-1795457002058-DGQ6'`);
    await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ('LOOP-1795457002058-DGQ6', 'jegan', $1, 'engine', 'x', 'x')`, [JSON.stringify({ What: 'Shibu mains BOM', Status: 'In Progress', lane_tag: 'VFARM_HARDWARE', decision_log: ['2026-12-07 (Destiny): old entry', '2026-12-10 (Jason): India fan row Rexnord REC-22060 R B2 W'] })]);
    const got = await ic.recordsFor('DM Jegan the DGQ6 checklist: Rexnord REC-22060 R B2 W row');
    assert.match(got, /LOOP-1795457002058-DGQ6: status In Progress, lane VFARM_HARDWARE, owner jegan/); assert.match(got, /Rexnord REC-22060 R B2 W/); ok('a DM naming DGQ6 by its short code is shown the loop and its decision log (the 11 Dec Rexnord refusal)');
    await query(`DELETE FROM engine_loops WHERE natural_id = 'LOOP-1795457002058-DGQ6'`);
  }
  // 12 Dec 2026, IC-1797098785163-47C9: an EV Genie had just saved was cited in a decision_log line and refused as "not shown".
  assert.deepEqual(ic.evidenceIdsIn('Evidence on TLW9. EV-1797098770860-HE2Q: 0.4.7 report; also EV-1796927173241-HL7K and EV-1797098770860-HE2Q again, LOOP-1796930429032-TLW9'), ['EV-1797098770860-HE2Q', 'EV-1796927173241-HL7K']); ok('an EV id in the action is read once, however often it is named');
  assert.deepEqual(ic.evidenceIdsIn('the HE2Q and TLW9 loops need DONE'), []); ok('a short code or plain words are never taken as an evidence id');
  const evl = ic.evidenceLines([{ evidence_id: 'EV-1797098770860-HE2Q', name: 'uno-agent-0-4-7-forced-trip', version: 2, title: '0.4.7 forced-trip report', proof_type: 'test_forced', loop_id: 'LOOP-1796930429032-TLW9', test: false, supersedes: 'EV-1796992415390-K2ES', saved_at: '2026-12-12T18:06:10Z', notes: null }]);
  assert.match(evl, /EV-1797098770860-HE2Q: saved evidence record "0\.4\.7 forced-trip report", name uno-agent-0-4-7-forced-trip, version 2, replaces EV-1796992415390-K2ES, proof type test_forced, on loop LOOP-1796930429032-TLW9, not a test/); ok('a named EV is shown with its name, version, proof type, loop and test flag, so a line that cites it is supported');
  // 28 Nov 2026, INC-BAYS.AGENT-142: Jason's voice-note ask was read as blank.
  const voice = { user: 'U0A9V97949F', text: '', files: [{ id: 'F0VOICE1', mimetype: 'audio/webm', subtype: 'slack_audio' }], genie_transcript: 'Nudge Destiny and tell him what I tried and why it failed.' };
  assert.equal(ic.said(voice), '[voice note, transcribed: "Nudge Destiny and tell him what I tried and why it failed."]'); ok('a voice note is read as its transcript, never as blank');
  assert.match(ic.said({ text: '', files: [{ id: 'F1', mimetype: 'audio/mp4' }], genie_transcript_error: 'speech to text is not set up' }), /a voice note that could not be transcribed: speech to text/); ok('a voice note nobody could hear says so, not blank');
  assert.equal(ic.said({ text: 'see <@U0AEW3TBYH1>', files: [{ id: 'F2', mimetype: 'application/pdf' }] }).startsWith('see @'), true); ok('a message with a document and no voice note is its text');
  assert.equal(ic.audioFiles({ files: [{ id: 'F3', subtype: 'slack_audio' }, { id: 'F4', mimetype: 'image/png' }] }).length, 1); ok('only recordings count as voice notes');
  assert.match(ic.SYSTEM, /A voice note is shown as its transcript/); assert.match(ic.SYSTEM, /"nudge him" means what the messages just before it make clear/); ok('the model is told a transcript is the person\'s words and a short reply leans on the messages before it');
  const tried = ic.attemptLines([{ at: '2026-11-27 22:51:55.049+00', tool: 'post_channel_message', verdict: 'mismatch', reason: 'The message is blank.', action: 'Post a message in C0ASMPYQLG3.' }]);
  assert.match(tried, /22:51 UTC post_channel_message: refused by the check \(The message is blank\.\)/); ok('the agent\'s earlier attempt is shown with its outcome and reason');
  const withTried = ic.prompt({ key: 'slack:D0ADPRRQW5C:1', source: 'slack', text: 'x', context: '', asker: null }, 'y', 'send_nudge', '', tried);
  assert.match(withTried, /What the assistant already tried in this conversation/); ok('a DM reporting what was tried and why it failed has those facts to stand on');
  // 2 Dec 2026, Jason in C0ASMPYQLG3 1796142966.159259: anchor on "the latest Jason memo", never a pasted ts.
  const th = [
    { user: 'U0A9V97949F', ts: '1796142966.159259', text: 'Team, monitoring status please' },
    { bot_id: 'B1', ts: '1796143000.000001', text: 'baseline' },
    { user: 'U0A9V97949F', ts: '1796242702.098409', text: 'For vFarm P1 tomatoes, monitoring is still in progress' },
    { user: 'U0AF011R821', ts: '1796243000.000001', text: 'ok' },
    { bot_id: 'B1', ts: '1796244000.000001', text: 'no loops yet' },
  ];
  assert.equal(ic.pickAnchor(th, 'latest:Jason').idx, 2); ok('"latest:Jason" finds Jason\'s newest memo, past a builder\'s later reply and the bot posts');
  assert.equal(ic.pickAnchor(th, 'latest:U0A9V97949F').idx, 2); ok('a Slack id works the same');
  assert.equal(ic.pickAnchor(th, 'LATEST').idx, 3); ok('"latest" is the newest message from any person, never a bot post');
  assert.ok(ic.pickAnchor(th, 'latest:Nobody').idx < 0); ok('a name not on the roster is refused, never guessed');
  assert.ok(ic.pickAnchor([{ bot_id: 'B', ts: '1.1' }], 'latest:Jason').idx < 0); ok('a thread with no message from that person is refused');
  assert.ok(ic.pickAnchor(th, 'newest').idx < 0); ok('anything else is not an anchor');
  assert.match(ic.anchorHints(th), /^1796243000\.000001 .*; 1796242702\.098409 \(Jason/); ok('a refusal names the newest messages from people, with their ts, newest first');
  assert.ok(ic.ASK_PROPERTY.properties.latest_from && /latest:Jason/.test(ic.ASK_PROPERTY.description)); ok('the ask field tells the agent to anchor by name, not by a copied ts');
  assert.match(ic.SYSTEM, /Nudge lane close-outs/); assert.match(ic.SYSTEM, /8KZ0/); assert.match(ic.SYSTEM, /newer than the thread/); assert.match(ic.SYSTEM, /conflicts with a record shown to you/); ok('a nudge lane close-out DM or note may carry the assistant\'s own live readings; it is a miss only on a conflict with a shown record or a changed owner or step (13 Dec 2026)');
  assert.match(ic.SYSTEM, /Governance relays/); assert.match(ic.SYSTEM, /\[GOVERNANCE\], \[STAGE_1\] or \[MEDIA_TWIN\]/); assert.match(ic.SYSTEM, /does not have to be a near-exact copy/); assert.match(ic.SYSTEM, /adds a fact or a hold the ask, the thread and the listed records do not support/); ok('a governance nudge to Destiny may be reworded and kept short; it is a miss only when it adds an unsupported fact or changes the decision or option (HDVR, 13 Dec 2026)');
  {
    const ex = ic.patternLoopExemption;
    const pat = { What: 'PATTERN: EV checksum verification on close', lane_tag: 'GENIE', Status: 'Open' };
    const note = { kind: 'loops', natural_id: 'LOOP-1-AAAA', append: { decision_log: '2026-12-16 (Genie): checksum status' } };
    assert.ok(ex('update_record', note, pat)); ok('a decision_log note on a GENIE pattern loop is exempt (INC-BAYS.AGENT-294)');
    assert.ok(ex('update_record', { ...note, fields: { 'Progress Note': 'x' } }, { ...pat, lane_tag: 'BAYS' })); ok('a Progress Note on a BAYS pattern loop is exempt');
    assert.ok(ex('update_record', note, { What: 'R-DRAIN-2 baseline', lane_tag: 'GENIE', 'Pattern Loop': true })); ok('a loop a person marked Pattern Loop is exempt');
    assert.equal(ex('update_record', note, { What: 'R-DRAIN-2 baseline', lane_tag: 'GENIE' }), null); ok('an unmarked loop is not exempt');
    assert.equal(ex('update_record', note, { ...pat, lane_tag: 'CST' }), null); ok('a pattern loop outside GENIE and BAYS is not exempt');
    for (const f of ['Status', 'lane_tag', 'What', 'Assignee Slack User ID', 'Pattern Loop']) assert.equal(ex('update_record', { ...note, fields: { [f]: 'x' } }, pat), null, f);
    ok('status, lane, title, owner and the marker can never change under the exemption');
    assert.equal(ex('update_record', { ...note, fields: { 'Close Why': 'x' } , why: 'closing'}, pat) === null, false); ok('a note that only mentions closing is still a note');
    assert.equal(ex('archive_record', { kind: 'loops', natural_id: 'LOOP-1-AAAA' }, pat), null); ok('archive (a close) is never exempt');
    assert.equal(ex('update_record', { kind: 'loops', natural_id: 'LOOP-1-AAAA', fields: { Status: 'Closed' } }, pat), null); ok('a close is never exempt');
    assert.equal(ex('update_record', { ...note, kind: 'patterns' }, pat), null); ok('only loops are covered');
    assert.ok(ex('create_record', { kind: 'loops', fields: { What: 'PATTERN: x', lane_tag: 'GENIE' } }, null)); ok('a new PATTERN loop in GENIE is exempt');
    assert.equal(ex('create_record', { kind: 'loops', fields: { What: 'PATTERN: x', lane_tag: 'GENIE', 'Pattern Loop': true } }, null), null); ok('a create cannot mark itself');
    assert.equal(ex('create_record', { kind: 'loops', fields: { What: 'ordinary loop', lane_tag: 'GENIE' } }, null), null); ok('an ordinary new loop is checked');
    assert.equal(ex('update_record', note, null), null); ok('a loop that is not held is not exempt');
  }
  {
    const r = ic.p1LoopIdRefusal;
    assert.ok(r('send_nudge', { text: 'P1 gate update for Kavin' }, 'nudge Kavin about P1')); ok('a P1 DM with no loop id in the ask is refused');
    assert.equal(r('send_nudge', { text: 'P1 gate update' }, 'nudge Kavin about P1 on LOOP-1796622546767-PJET'), null); ok('a loop id in the ask passes');
    assert.equal(r('send_nudge', { text: 'lunch tomorrow' }, 'nudge Kavin'), null); ok('a non-P1 DM is untouched');
    assert.equal(r('update_record', { text: 'P1' }, 'x'), null); ok('only send tools are covered');
    const ctx = '- Jason Bays: the V1.5 loop is LOOP-1797781990673-V8DL\n- Bays or another bot: nudge LOOP-1797000000000-BOT1 sent';
    assert.equal(r('send_nudge', { text: 'P1 close-out' }, 'gently nudge Destiny on the close out list', ctx), null); ok('a loop a person named earlier in the thread passes');
    assert.ok(r('send_nudge', { text: 'P1 close-out' }, 'gently nudge Destiny', '- Bays or another bot: LOOP-1797000000000-BOT1'), 'a bot line never supplies the id'); ok('a loop id only a bot named does not pass');
    assert.deepEqual(ic.p1LoopIdFrom('see LOOP-1797781990673-V8DL', ctx), { id: 'LOOP-1797781990673-V8DL', where: 'ask' }); ok('the ask text wins over the thread');
    assert.deepEqual(ic.p1LoopIdFrom('nudge', ctx), { id: 'LOOP-1797781990673-V8DL', where: 'thread' }); ok('the thread id is found and labelled');
    assert.equal(ic.p1LoopIdFrom('nudge', '- Bays or another bot: LOOP-1797000000000-BOT1'), null); ok('no person id gives null');
  }
  {
    // 22 Dec 2026, IC-1797908653143-AA6C: the check must always see the change it judges.
    const note = { decision_log: ['2026-12-22 (Genie, per Jason): Blocker: US fan not chosen.'] };
    assert.deepEqual(ic.objectArg(JSON.stringify(note)), note); ok('an append sent as JSON text is read as the writer reads it');
    assert.equal(ic.objectArg('{broken'), null); assert.equal(ic.objectArg('[1]'), null); ok('text that is not a JSON object is not an object argument');
    const asText = ic.updateView({ kind: 'loops', append: JSON.stringify(note) }, '');
    assert.match(asText, /US fan not chosen/); assert.equal(asText, ic.updateView({ kind: 'loops', append: note }, '')); ok('a note sent as text is shown to the check the same as one sent as an object');
    assert.match(ic.updateView({ replace: { What: [{ find: 'old owner', with: 'new owner' }] } }, ''), /in What.*old owner.*new owner/); ok('an exact replace is shown to the check');
    assert.match(ic.updateView({ kind: 'loops', natural_id: 'LOOP-1-AAAA', append: '{broken' }, ''), /could not be read.*broken/); ok('a change that cannot be read is said to be unreadable, never shown blank');
    assert.match(ic.SYSTEM, /Blocker notes on P1 loops/); assert.match(ic.SYSTEM, /Blocked By, Blocked Tag, Blocked Why, Unblock Date/); assert.match(ic.SYSTEM, /calls an item done/); ok('the blocker rule and its limits are in the check');
  }
  {
    // 23 Dec 2026, IC-1798063980074-54AB and IC-1798064024494-8B3E: an approved close Genie handed back to Jason.
    const id = 'LOOP-1797861489159-3ACF';
    const jason = `Approve the close of ${id} on EV-1798049315297-NWZP.\n\n• Mark 3ACF as closed on that EV.\n• Treat the combined run as the reference pattern.`;
    const note = { kind: 'loops', natural_id: id, append: { decision_log: 'REFERENCE PATTERN' } };
    assert.match(ic.closeHint('update_record', note, jason), /ONE update_record.*"Status": "Closed".*Proof Type.*why, evidence, assumptions/); ok('a refused note on a loop the message closes names the one call that closes it');
    assert.equal(ic.closeHint('update_record', { ...note, fields: { Status: 'Closed' } }, jason), ''); ok('a call that already closes gets no hint');
    assert.equal(ic.closeHint('update_record', note, 'Add the reference line to 3ACF.'), ''); ok('a message that asks for no close gets no hint');
    assert.equal(ic.closeHint('update_record', note, 'Do not close 3ACF yet, add the line.'), ''); ok('"do not close" gets no hint');
    assert.equal(ic.closeHint('update_record', note, 'Close LOOP-1795519030420-S8F7. Add the reference line to 3ACF.'), ''); ok('a close of another loop gets no hint');
    assert.equal(ic.closeHint('send_nudge', note, jason), ''); assert.equal(ic.closeHint('update_record', { ...note, kind: 'codex' }, jason), ''); ok('only a loop update gets it');
    assert.match(ic.SYSTEM, /each thing may be its own call/); assert.match(ic.SYSTEM, /says or records that the part not done is done/); ok('one part of a several-part ask is a match, and claiming the rest done is not');
  }
  { // 28 Dec 2026: a pass whose write was refused (Genie's India loop) is not the ask carried out.
    assert.equal(ic.notWrittenWhy({ ok: false, written: false, reason: 'edvu_fields_missing' }), 'edvu_fields_missing'); ok('a refused write is read as unwritten');
    assert.equal(ic.notWrittenWhy({ ok: false, reason: 'already_closed' }), 'already_closed'); ok('a refusal with no written flag counts too');
    assert.equal(ic.notWrittenWhy({ ok: true, saved: true }), null); assert.equal(ic.notWrittenWhy({ ok: false, raise: true }), null); ok('a write that landed, or failed after writing, is left as done');
    assert.match(ic.attemptLines([{ at: '2026-12-28 11:01:43+00', tool: 'create_record', verdict: 'match', reason: 'x', action: 'y', not_written: 'edvu_fields_missing' }]), /NOTHING was written/); ok('the next check is told the passed write never landed');
  }
  console.log(`intent-check: ${n} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
