/**
 * The Form 2 send post (10 Dec 2026, Destiny). Pure: no database or network.
 *   SERVER_DIST=<built server> node server/test/form2-send-notice.test.cjs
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
const n = require(path.join(DIST, 'server/src', 'form2SendNotice.js'));
let c = 0;
const ok = (m) => { c++; console.log('  ok  ' + m); };
const LINK = 'https://dash.test/intake/abcDEF0123456789abcDEF0123456789abcd';
const base = { name: 'Ama Mensah', buyer: 'VFBUYER-FORMA-1A2B', leadUrl: 'https://dash.test/vfarm?tab=early-access&lead=9' };
const sent = { send_id: 'VFINT2-SEND-FORMA-1A2B-1', at: '2026-12-10T10:05:00.000Z', to: 'ama@example.org', outcome: 'sent', gmail_message_id: 'gm-1', error: null };
const failed = { ...sent, outcome: 'failed', gmail_message_id: null, error: `n8n answered 500: Gmail refused ${LINK} invalid_grant` };

let t = n.noticeText({ ...base, kind: 'invite', send: sent, sendNumber: 1 });
for (const s of ['*Form 2 invite sent*', 'Ama Mensah', 'VFBUYER-FORMA-1A2B', 'ama@example.org', 'VFINT2-SEND-FORMA-1A2B-1', 'gm-1', '2026-12-10 10:05 UTC', 'Interest only']) assert.ok(t.includes(s), s);
assert.ok(!t.includes('/intake/'));
assert.ok(n.noticeText({ ...base, kind: 'invite', send: sent, sendNumber: 2 }).includes('sent again'));
ok('a sent invite says who, the address, send id, Gmail id and time, and "Interest only"');

t = n.noticeText({ ...base, kind: 'invite', send: failed });
assert.ok(t.includes('*Form 2 invite NOT delivered*') && t.includes('invalid_grant') && t.includes('*Reason:*'));
assert.ok(!t.includes('/intake/') && !t.includes('abcDEF'), 'the link is scrubbed from the reason');
ok('a failed invite says NOT delivered with the reason, and the buyer link is scrubbed out of it');

t = n.noticeText({ ...base, kind: 'followup_2', send: { ...sent, send_id: 'VFINT2-FU2-FORMA-1A2B-1' } });
assert.ok(t.startsWith('*Form 2 reminder 2 sent*') && t.split("\n").length <= 4);
assert.ok(n.noticeText({ ...base, kind: 'followup_1', send: { ...failed, send_id: 'VFINT2-FU1-FORMA-1A2B-2' } }).includes('reminder 1 NOT delivered'));
ok('reminders are compact, sent or not delivered');

assert.equal(n.kindOfSendId('VFINT2-SEND-X-1'), 'invite');
assert.equal(n.kindOfSendId('VFINT2-FU1-X-1'), 'followup_1');
assert.equal(n.kindOfSendId('VFINT2-FU2-X-3'), 'followup_2');
assert.equal(n.kindOfSendId('VFINT2-RCV-X'), null);
assert.equal(n.kindOfSendId('VFPROP-X'), null);
assert.equal(n.noticeKey('A'), 'form2_send_notice:A');
ok('only invite and reminder send ids are announced; one claim key per send id');

const now = Date.parse('2026-12-10T12:00:00Z');
assert.equal(n.noticeDue(sent, { ts: null, attempts: 1 }, now), true);
assert.equal(n.noticeDue(sent, { ts: '1.2', attempts: 1 }, now), false, 'already posted');
assert.equal(n.noticeDue(sent, { ts: null, attempts: 3 }, now), false, 'at the try limit');
assert.equal(n.noticeDue({ ...sent, at: '2026-12-09T10:00:00Z' }, undefined, now), false, 'before the start: history is never announced');
assert.equal(n.noticeDue(sent, undefined, now + 25 * 3600000), false, 'too old to retry');
ok('retries only for young sends after the start, under the try limit, never twice');
console.log(`form2-send-notice: ${c} passed`);
