/**
 * The Decision Watch Supervisor, shadow mode (2 Dec 2026, watchSupervisor.ts). Pure; no database and no network.
 * Run with:  npm run test:watch-supervisor
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'pg') return require.resolve('./_pg-stub.cjs');
  return realResolve.call(this, request, ...rest);
};
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const s = require(path.join(DIST, 'server/src', 'watchSupervisor.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

assert.equal(s.RULE.auto_close, false);
ok('auto-close is off: shadow mode only');

// Kavin's 20 Nov log as DW-1795199802687-ISHV points at it (the parts as Layer 1 wrote them).
const kavin = {
  'Codex Entry ID': 'CODEX-20261120-UNDATED-kavin-g-n-relay-solder-fix',
  'Builder User ID': 'U0BNQGG020Y',
  'Layer0 Missing': '["proof_type"]',
  'Missing At Approval': 'proof_type',
  'Work Parts': [
    { what: 'Relay crosstalk root cause and resolder', evidence: 'Relay-by-relay test of all nine relays from the Pi (narrated, no output pasted)' },
    { what: 'Firmware 1.8.1 flashed', evidence: '22,562 bytes written and read back (narrated)' },
    { what: 'Bench 4-channel relay test', evidence: 'none stated (on the laptop, not committed)' },
  ],
};
let j = s.judge(kavin, []);
assert.equal(j.verdict, 'would_not_close');
assert.ok(j.missing[0].startsWith('a proof type'));
assert.ok(j.missing.some((m) => m.includes('narrated only')));
assert.ok(j.missing.some((m) => m.includes('not committed')));
assert.ok(j.missing.some((m) => m.startsWith('evidence for "Bench')));
ok('ISHV today: would not close, and names the proof type, the narrated parts and the uncommitted bench files');

const done = {
  ...kavin,
  'Proof Type Answer': 'live_natural: the rack ran on the new board',
  'Work Parts': [{ what: 'Relay resolder', evidence: 'Output saved as EV-1796000000000-ABCD and commit 3f9a2c1e' }],
};
j = s.judge(done, [{ id: 'EV-1796000000000-ABCD', resolved: true, how: 'an evidence record' }, { id: 'sha:3f9a2c1', resolved: true, how: 'a commit' }]);
assert.equal(j.verdict, 'would_close');
assert.deepEqual(j.missing, []);
ok('proof type set, evidence filled and every artefact resolving: would close');

j = s.judge(done, [{ id: 'sha:3f9a2c1', resolved: false, how: 'a commit in bhanetworkgh' }]);
assert.equal(j.verdict, 'would_not_close');
assert.match(j.missing[0], /sha:3f9a2c1 to resolve/);
ok('a named commit that does not exist is missing');

j = s.judge(done, [{ id: 'TASK-1', resolved: null, how: 'not a kind this dashboard can look up' }]);
assert.equal(j.verdict, 'cannot_tell');
ok('an artefact this dashboard cannot look up is cannot_tell, never would_close');

j = s.judge({ ...done, 'Work Parts': [{ what: 'x', evidence: 'done, see the log' }] }, []);
assert.ok(j.missing.some((m) => m.startsWith('at least one linked')));
ok('evidence with nothing linked is missing a linked artefact');

assert.equal(s.judge(null, [], 'a Codex log naming DW-1').missing[0], 'a Codex log naming DW-1');
ok('no Codex record: that is what is missing');

assert.equal(s.proofTypeOf({ 'Proof Type Answer': 'it worked' }), null);
assert.ok(s.proofTypeOf({ 'Proof Type Answer': 'test_forced, bench run' }));
ok('a proof type must name test_forced or live_natural');

assert.equal(s.parseProofReply('<@U0ADAEB9JTH> proof type: live_natural, ran on the rack since 21 Nov'), 'live_natural, ran on the rack since 21 Nov');
assert.equal(s.parseProofReply('Proof_type = test_forced (bench)'), 'test_forced (bench)');
assert.equal(s.parseProofReply('I will add the proof type tomorrow'), null);
assert.equal(s.parseProofReply('proof type: done'), null);
// Kavin's G3VH reply, 9 Dec 2026: tags, cc and a Loop line before it, and more paragraphs after.
assert.equal(s.parseProofReply('<@U0ADAEB9JTH> <@U0A9V97949F> cc <@U0AEW3TBYH1> <@U0AF011R821>\nLoop: LOOP-1796137546803-G3VH\n\nproof type: test_forced. The relay tests (30 Nov, 7 Dec) and the 8 Dec pH calibration were run by me on the Pilot 1 rack.\n\n_Files promised yesterday:_\n• Broker log'), 'test_forced. The relay tests (30 Nov, 7 Dec) and the 8 Dec pH calibration were run by me on the Pilot 1 rack.');
assert.equal(s.parseProofReply('Loop: X\nwe still need the proof type: live_natural later'), null);
ok('a "proof type:" reply is read only when it names test_forced or live_natural');

const w = { watch_id: 'DW-1', decision: 'Fill in the proof type', next_step: null, lane: null, owner_user_id: 'U0BNQGG020Y', channel_id: 'C1', thread_ts: '1.2', record_kind: null, record_id: null, created_at: '2026-11-20' };
assert.equal(s.scopeOf(w, true, null), 'session_log');
assert.equal(s.scopeOf({ ...w, decision: 'CST voice line answers' , lane: 'CST' }, false, null), 'cst');
assert.equal(s.scopeOf({ ...w, decision: 'Electrical safety check on the rack' }, false, null), 'safety');
assert.equal(s.scopeOf({ ...w, decision: 'Pick a launch date' }, false, null), null);
assert.equal(s.scopeOf({ ...w, owner_user_id: 'U0A9V97949F' }, true, null), null);
ok('scope: session logs, CST and safety; Jason\'s own decisions are not supervised');

assert.equal(s.scopeOf({ ...w, owner_user_id: 'U0BKT6MAW2Y' }, true, null), null);
ok('a former builder\'s watch is not supervised');
assert.equal(s.scopeOf({ ...w, decision: 'Merge the burn-in branch to develop' }, false, null), null);
assert.equal(s.scopeOf({ ...w, decision: 'Draft the auth leak and incidents contract' }, false, null), null);
assert.equal(s.scopeOf({ ...w, decision: 'Confirm the alert fires on the rack' }, false, null), null);
assert.equal(s.scopeOf({ ...w, decision: 'Fix the water leak under tray 2' }, false, null), 'safety');
ok('safety scope does not catch burn-in, an auth leak or an alert that fires');

assert.equal(s.parseEvidenceReply('evidence: https://github.com/bhanetworkgh/bhavfarm/commit/3f9a2c1e'), 'https://github.com/bhanetworkgh/bhavfarm/commit/3f9a2c1e');
assert.equal(s.parseEvidenceReply('evidence: I tested it all'), null);
assert.equal(s.parseEvidenceReply('here is my evidence: EV-1796000000000-ABCD'), null);
ok('an "evidence:" reply counts only when it links something');

const linked = { ...kavin, 'Proof Type Answer': 'live_natural, on the rack', 'Evidence Links': ['2026-12-03 link: https://github.com/bhanetworkgh/bhavfarm/commit/3f9a2c1e'] };
const ba = s.artefactsIn(s.builderText(linked));
assert.ok(ba.includes('gh:bhavfarm:commit:3f9a2c1e'));
j = s.judge(linked, [], null, [{ id: 'gh:bhavfarm:commit:3f9a2c1e', resolved: true, how: 'a commit' }]);
assert.equal(j.verdict, 'would_close');
j = s.judge(linked, [], null, [{ id: 'gh:bhavfarm:commit:3f9a2c1e', resolved: false, how: 'a commit' }]);
assert.equal(j.verdict, 'would_not_close');
assert.ok(j.missing.some((m) => m.includes('narrated only')));
ok('evidence the builder linked in the thread covers the narrated parts only when every link resolves');

const text = s.missingText(w, 'CODEX-X', s.judge(kavin, []), 'U0BNQGG020Y');
assert.match(text, /^<@U0BNQGG020Y> Supervisor check on DW-1 \(shadow mode/);
assert.match(text, /reply in this thread starting "proof type:"/);
assert.match(text, /reply in this thread starting "evidence:"/);
ok('the still-missing reply tags the builder, says shadow mode and how to set the proof type');
assert.doesNotMatch(text, /ready to close/);
assert.ok(text.includes('The watch still asks: ' + w.decision.slice(0, 40)));
ok('the reply never says the watch is ready to close, and repeats what the watch asks');

const arts = s.namedArtefacts({ 'Work Parts': [{ evidence: 'https://github.com/bhanetworkgh/bhavfarm/pull/115 and EV-1796000000000-ABCD, execution 99724' }] });
assert.ok(arts.includes('gh:bhavfarm:pull:115'));
assert.ok(arts.includes('EV-1796000000000-ABCD'));
assert.ok(arts.includes('execution:99724'));
ok('artefacts are read from the work parts\' evidence, GitHub links included');

{
  const a = s.artefactsIn('SOP 9369a5a3 and https://dashboard.bhanetwork.org/codex?view=sops&sop=578b08c6-362b-4340-b0b9-aa97b6965efe, version 2573ad6b-7a5c-4d87-b454-0c59146f6ca0, https://github.com/bhanetworkgh/bha-engine-dashboard/commit/05588bef4274823627ee61bdcc4aabe35e06e2ea, commit d95c0b2');
  assert.ok(!a.includes('sha:9369a5a') && !a.includes('sha:578b08c') && !a.includes('sha:2573ad6') && !a.includes('sha:aa97b69'), JSON.stringify(a));
  assert.ok(!a.includes('sha:05588be'), 'a commit URL is read once, as gh:');
  assert.ok(a.includes('gh:bha-engine-dashboard:commit:05588bef4274823627ee61bdcc4aabe35e06e2ea') && a.includes('sha:d95c0b2'));
  ok('SOP ids, UUIDs and commit URLs are not read as bare commit shas (G89F, 5 Dec 2026)');
}

{
  // DW-1798123025827-0DWP: the log names LPS9 only to say it is still silent; no work part is about it.
  const refs = ['DW-1798123025827-0DWP', 'LOOP-1797699463548-LPS9'];
  const silent = { Transcript: 'LPS9, 5FB9, KG5Z are still silent.', 'Work Parts': JSON.stringify([{ what: 'U.S. mains gate fixes (DGQ6)', evidence: 'DGQ6 post with sheet' }]) };
  assert.equal(s.reportsWorkOn(silent, refs), false);
  assert.equal(s.reportsWorkOn({ 'Work Parts': [{ what: 'LPS9 wet loop', evidence: 'none stated' }] }, refs), false);
  assert.equal(s.reportsWorkOn({ 'Work Parts': [{ what: 'Wet loop switched on (LPS9)', evidence: 'watering run in the pump log' }] }, refs), true);
  assert.equal(s.reportsWorkOn({ 'Work Parts': [{ what: 'Wet loop', evidence: 'posted on LOOP-1797699463548-LPS9' }] }, refs), true);
  ok('a log is a watch\'s record only when a work part with evidence is about it, not when it only mentions it');
}

console.log(`watch-supervisor: ${n} passed`);
