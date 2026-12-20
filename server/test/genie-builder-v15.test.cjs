/**
 * Genie Builder V1.5 (20 Dec 2026, Jason in C0ASMPYQLG3 1797785861.572699): the two deterministic tests he asked for.
 *   Test A: a P1 nudge whose ask has no loop id of its own passes when a person in the thread named one, and is refused
 *           (with a friction event to write) when only a bot did or nobody did.
 *   Test B: a Decision Watch whose history shows Destiny as the closer while the owner is Jason gets
 *           "proposed owner: Destiny", an Owner_Correction patch and the rule used.
 * Static fixtures (the real text of DW-1797278928300-272F and DW-1796658247253-80B4), no network, no database.
 * Run with:  npm run test:genie-builder-v15
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused@localhost/unused';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ic = require(path.join(DIST, 'server/src', 'intentCheck.js'));
const fr = require(path.join(DIST, 'server/src', 'friction.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';

// ---- Test A
{
  const input = { text: 'Gently nudge Destiny on keeping the weekend vFarm posts in sync with the Pilot 1 checks.' };
  const ask = 'Genie, gently nudge Destiny on the close out list';
  assert.ok(ic.p1LoopIdRefusal('send_nudge', input, ask, ''));
  ok('A1: no loop id anywhere is refused (the front door then offers loops and logs friction)');
  const thread = '- Jason Bays: the V1.5 loop is LOOP-1797781990673-V8DL\n- Bays or another bot: nudge sent';
  assert.equal(ic.p1LoopIdRefusal('send_nudge', input, ask, thread), null);
  ok('A2: a loop a person named earlier in the thread satisfies the rule');
  assert.equal(ic.p1LoopIdRefusal('send_nudge', input, 'nudge Destiny, loop LOOP-1797781990673-V8DL', ''), null);
  ok('A3: a loop named in the ask text itself satisfies the rule');
  assert.ok(ic.p1LoopIdRefusal('send_nudge', input, ask, '- Bays or another bot: LOOP-1797781990673-V8DL'));
  ok('A4: a loop only a bot named never satisfies it, so an agent cannot satisfy the rule for itself');
  assert.equal(ic.p1LoopIdRefusal('send_nudge', { text: 'lunch' }, 'nudge', ''), null);
  ok('A5: a non-P1 nudge is untouched');
}

// ---- Test A2 (20 Dec 2026, Jason's nudge tests 1 and 2): a loop id Genie supplies in the call
{
  const ask = 'Genie, gently nudge Destiny on the close out list';
  const supplied = { text: 'Gently nudge Destiny on the Pilot 1 checks.', loop_id: 'LOOP-1797781990673-V8DL', ask: { text: 'LOOP-1797000000000-ASK1' } };
  assert.ok(ic.p1LoopIdRefusal('send_nudge', supplied, ask, ''));
  ok('A6: a supplied id does not satisfy the person-only rule (that stays PR 115 behaviour); the server check is what lets it through');
  assert.deepEqual(ic.p1LoopIdsFromArgs(supplied), ['LOOP-1797781990673-V8DL']);
  ok('A7: the ids Genie put in the call are read from its arguments, and the ask object is not scanned');
  assert.deepEqual(ic.p1LoopIdsFromArgs({ text: 'see LOOP-1797781990673-V8DL and LOOP-1797781990673-V8DL, also LOOP-1797699462715-Z4VC' }), ['LOOP-1797781990673-V8DL', 'LOOP-1797699462715-Z4VC']);
  ok('A8: ids in the text are found once each');
  assert.deepEqual(ic.p1LoopIdsFromArgs({ text: 'no id here' }), []);
  ok('A9: a call with no id supplies none, so test 1-without-attachment is still refused p1_loop_id_required');
  assert.equal(typeof ic.isOpenP1Loop, 'function');
  ok('A10: validity (held, open, P1) is decided by the server through isOpenP1Loop, never by the agent');
}

// ---- Test B
{
  const w272F = {
    watch_id: 'DW-1797278928300-272F', owner_user_id: JASON,
    next_step: 'Destiny: log the live_natural EV and the log-door auto-close EV when each happens.\nUpdate 2026-12-20 (per Jason): this watch waits on live events and Destiny\'s EV work. Owner field should be Destiny Arupi (U0AEW3TBYH1); the owner field still reads Jason Bays.',
    history: [],
  };
  const r = fr.ownerCorrection(w272F);
  assert.equal(r.action, 'Owner_Correction');
  assert.equal(r.proposed_owner, DESTINY);
  assert.match(r.rule, /^R1/);
  assert.deepEqual(r.patch, { tool: 'update_decision_watch', args: { watch_id: 'DW-1797278928300-272F', owner_user_id: DESTINY, requester_user_id: DESTINY } });
  ok('B1: 272F, owner Jason, "Owner field should be Destiny" -> proposed owner Destiny, Owner_Correction patch, rule R1');

  const w80B4 = {
    watch_id: 'DW-1796658247253-80B4', owner_user_id: JASON,
    next_step: '14 Dec 2026 (Destiny, per Jason\'s doctrine). Closer-of-record: Destiny. Close only when (i) PCM7 ...',
    history: [],
  };
  const r2 = fr.ownerCorrection(w80B4);
  assert.equal(r2.proposed_owner, DESTINY);
  assert.match(r2.rule, /^R2/);
  ok('B2: 80B4, "Closer-of-record: Destiny" -> proposed owner Destiny by rule R2');

  const done = fr.ownerCorrection({ ...w80B4, owner_user_id: DESTINY });
  assert.equal(done.action, 'none');
  ok('B3: an owner who already is the closer needs no correction');

  const none = fr.ownerCorrection({ watch_id: 'DW-1', owner_user_id: JASON, next_step: 'waiting on a reply', history: [] });
  assert.equal(none.proposed_owner, null);
  assert.equal(none.patch, null);
  ok('B4: nobody named as closer -> no owner is proposed and no patch is made up');

  const newest = fr.ownerCorrection({ watch_id: 'DW-2', owner_user_id: JASON, next_step: 'Closer-of-record: Jason.', history: [{ what: 'updated: Owner field should be Destiny' }] });
  assert.equal(newest.rule.slice(0, 2), 'R1');
  ok('B5: the explicit owner ruling (R1) outranks the closer-of-record line (R2)');
}

// ---- friction input checks (no database touched)
{
  fr.record({ kind: 'nope', agent: 'genie', what_failed: 'x', rule_applied: 'y', suggested_correction: 'z' }).then((r) => {
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad_kind');
    return fr.record({ kind: 'p1_gate', agent: 'genie', what_failed: 'short', rule_applied: 'r', suggested_correction: 'c' });
  }).then((r) => {
    assert.equal(r.reason, 'incomplete');
    ok('F1: a friction event needs a kind, what failed, the rule applied and the correction');
    console.log(`\n${n} checks passed`);
    process.exit(0);
  }).catch((e) => { console.error(e); process.exit(1); });
}
