/**
 * Slack alone never counts as proof (2 Dec 2026, Jason on DW-1795199802687-ISHV, SOP abc2b16d).
 * Pure: no database, no network. Run with: npm run test:decision-watch-proof
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const dw = require(path.join(DIST, 'server/src/decisionWatch.js'));

const base = { watch_id: 'DW-1-TEST', owner_user_id: 'U0BNQGG020Y', record_id: null, record_kind: null, next_step: null };
const kavin = { ...base, decision: "Kavin's 20 Nov session (submission U0BNQGG020Y_1795199474423, Codex row 540) is missing its Proof type." };

const r = dw.proofRecordOf(kavin);
assert.equal(r.kind, 'codex');
assert.equal(r.id, 'U0BNQGG020Y_1795199474423');
assert.match(r.url, /\/codex\/U0BNQGG020Y_1795199474423$/);
assert.equal(dw.proofRecordOf({ ...kavin, next_step: 'fill CODEX-20261120-UNDATED-kavin-g-n-relay-solder-fix.' }).id, 'CODEX-20261120-UNDATED-kavin-g-n-relay-solder-fix', 'a Codex id wins over a submission id');
assert.equal(dw.proofRecordOf({ ...base, decision: 'a decision', record_id: 'LOOP-1-ABCD', record_kind: 'loops' }).kind, 'loops');
assert.equal(dw.proofRecordOf({ ...base, decision: 'a plain decision' }), null, 'nothing named, nothing guessed');
console.log('ok - the record a watch\'s proof belongs on is read from the watch, never guessed');

const kavinReply = 'Proof type: live_natural\nEvidence:\n• UNO offline fix: commit f974078 (uno-bridge 1.3.1)';
assert.equal(dw.looksLikeProof(kavinReply), false, 'a "proof type:" reply is the Supervisor\'s to write onto the record');
assert.equal(dw.looksLikeProof('evidence: https://github.com/bhanetworkgh/bhavfarm/commit/3f9a2c1e'), false);
assert.equal(dw.looksLikeProof('Here is the proof, commit f974078 on uno-bridge 1.3.1, flash verified'), true);
assert.equal(dw.looksLikeProof('Flash verified, 22,562 bytes written and read back'), true);
assert.equal(dw.looksLikeProof('I will get to this tomorrow, sorry for the delay'), false);
assert.equal(dw.looksLikeProof('ok'), false);
console.log('ok - proof pasted in Slack is recognised, an ordinary reply is not');

const t = dw.proofPointerText(kavin);
assert.match(t, /^<@U0BNQGG020Y>/);
assert.match(t, /Slack alone does not count as proof/);
assert.match(t, /starting `proof type:`/);
assert.match(t, /starting `evidence:`/);
assert.match(t, /\/codex\/U0BNQGG020Y_1795199474423\|open it>/);
assert.match(t, /`DW-1-TEST` can close/);
assert.doesNotMatch(t, /—/, 'no em dashes');
console.log('ok - the answer says Slack does not count and names the exact record and field');

const w = { ...kavin, thread_ts: '1795199631.269379', quiet_since: new Date(Date.now() - 86_400_000), max_reminders: 3, sop_refs: null, ns_refs: null, fixture: false };
const rem = dw.reminderText(w, 1, new Date());
assert.match(rem, /A reply from you in this thread restarts the wait\./);
assert.match(rem, /Slack alone does not count as proof: the watch closes once what is owed is shown done on the Codex entry for submission/);
assert.doesNotMatch(rem, /post the link or result here/);
console.log('ok - the reminder no longer tells a builder the thread is the proof');

// 13 Dec 2026: three watches of one owner on one thread must get ONE reply naming all three, not three replies.
const three = ['DW-A', 'DW-B', 'DW-C'].map((id, i) => ({ ...base, watch_id: id, decision: 'd', record_id: `LOOP-${i}-ABCD`, record_kind: 'loops' }));
const one = dw.proofPointerText(three);
assert.equal((one.match(/Slack alone does not count/g) || []).length, 1, 'one message, said once');
for (const id of ['DW-A', 'DW-B', 'DW-C']) assert.match(one, new RegExp('`' + id + '`'));
assert.match(one, /these 3 watches/);
assert.equal(dw.proofPointerText([kavin]), dw.proofPointerText(kavin), 'a single watch reads as before');
console.log('ok - several watches on one thread are answered by one message');

// 30 Dec 2026: six closes with the evidence record named were refused proof_required.
for (const p of ['EV-1798605953685-Q66H', 'see EV-1798624914580-ZWYC', 'MS-1798200421314-0MPT', 'FA-1798624914580-AB12', 'LOOP-1797968491654-UFMM']) assert.equal(dw.hasProof(p), true, p);
for (const p of ['done, I checked it', 'EVERYTHING-is fine', '']) assert.equal(dw.hasProof(p), false, p);
console.log('ok - an evidence, milestone or file record id is proof; words alone are not');
