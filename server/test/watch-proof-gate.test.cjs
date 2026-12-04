// 28 Nov 2026: a proof-gated watch closes only by the person who set the gate (SOP 88f178e6). Pure; no database.
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) { if (request === 'pg') return require.resolve('./_pg-stub.cjs'); return realResolve.call(this, request, ...rest); };
const dw = require(path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src', 'decisionWatch.js'));
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const JASON = 'U0A9V97949F', DESTINY = 'U0AEW3TBYH1', GENIE = 'U0ADKG2A18B';
const gated = { watch_id: 'DW-X3UK', proof_gate: 'Freeze proof and the 938b24a7 review, both posted.', proof_gate_by: JASON };
ok(dw.gateRefusal(gated, JASON) === null, 'the setter closes it');
const r = dw.gateRefusal(gated, DESTINY);
ok(r && r.reason === 'proof_gated', 'the owner asking is refused');
ok(r.message.includes('88f178e6') && r.message.includes(JASON), 'the refusal names the SOP and who closes it');
ok(dw.gateRefusal(gated, GENIE).reason === 'proof_gated', 'an agent is refused');
ok(dw.gateRefusal({ ...gated, proof_gate: null }, DESTINY) === null, 'no gate, the old rule');
const w = { watch_id: 'DW-X3UK', status: 'watching', owner_name: 'Destiny', owner_user_id: DESTINY, thread_ts: '1.1', thread_link: 'https://x', record_id: 'LOOP-1', record_kind: 'loops', proof_gate: gated.proof_gate, proof_gate_by: JASON, reminders_sent: 0, max_reminders: 3, snoozed_until: null };
const t = dw.movesText(w, new Date(Date.now() + 3600e3));
ok(/does not close with it/.test(t) && /only they close it/.test(t), 'how_it_moves says the gate and that the loop does not close it');
// 29 Nov 2026: a leaver's open watch is not handed to someone who already holds one in the same slot.
const HARDIK = 'U0BKT6MAW2Y';
const leaver = { watch_id: 'DW-ORVU', status: 'watching', channel_id: 'C1', thread_ts: '10.1', record_id: null, owner_user_id: HARDIK };
const mine = { watch_id: 'DW-7RZT', status: 'watching', channel_id: 'C1', thread_ts: '10.1', record_id: null, owner_user_id: DESTINY };
ok(dw.heldSlot(leaver, DESTINY, [mine]) === 'DW-7RZT', 'the new owner holds an open watch on the same thread and record: named');
ok(dw.heldSlot(leaver, DESTINY, [{ ...mine, record_id: 'LOOP-1' }]) === null, 'a different linked record is a different slot');
ok(dw.heldSlot(leaver, DESTINY, [{ ...mine, status: 'answered' }]) === null, 'a closed watch never collides');
ok(dw.heldSlot(leaver, DESTINY, [{ ...mine, owner_user_id: JASON }]) === null, 'someone else holding one is no collision');
ok(dw.heldSlot(leaver, DESTINY, [{ ...mine, thread_ts: '10.2' }]) === null, 'another thread is no collision');
ok(dw.heldSlot({ ...leaver, status: 'escalated' }, DESTINY, [mine]) === null, 'a closed leaver watch moves freely');
ok(dw.heldSlot({ ...leaver, thread_ts: null }, DESTINY, [{ ...mine, thread_ts: null }]) === null, 'a watch with no thread has no slot');
// 4 Dec 2026: an escalated watch is closed by Destiny or Jason once they have ruled, by nobody else.
ok(dw.closableFrom('watching', GENIE) === null, 'an open watch closes as before');
ok(dw.closableFrom('escalated', JASON) === null && dw.closableFrom('escalated', DESTINY) === null, 'Jason or Destiny close an escalated watch');
ok(dw.closableFrom('escalated', GENIE).reason === 'escalated_needs_ruling', 'anyone else is told it needs their ruling');
ok(dw.closableFrom('answered', JASON).reason === 'already_closed', 'a settled watch stays settled');
console.log(`watch proof gate: ${n} checks passed`);
