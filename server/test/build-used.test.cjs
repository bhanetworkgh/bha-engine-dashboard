// HRUS: inference-first build-done reminders. Pure, no database.
const assert = require('assert');
const u = require(require('path').join(process.env.SERVER_DIST || require('path').join(__dirname, '../../server-dist'), 'server/src/buildUsed.js'));
const T = 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1797655846921119';
assert.strictEqual(u.approvalThread(`see ${T} ok`), T);
assert.strictEqual(u.approvalThread('no link'), null);
// C1: no approval thread -> never inferred
assert.strictEqual(u.inferUsed({ merged_pr: 'https://github.com/x/y/pull/1' }).used_status, 'UNKNOWN');
// C2: thread but no merged/config state -> never inferred
assert.strictEqual(u.inferUsed({ approval_thread: T }).used_status, 'UNKNOWN');
// C3: thread + merged PR / config
assert.strictEqual(u.inferUsed({ approval_thread: T, merged_pr: 'pr' }).used_status_source, 'INFERRED_FROM_PR');
assert.strictEqual(u.inferUsed({ approval_thread: T, config_ref: 'cfg' }).used_status_source, 'INFERRED_FROM_CONFIG');
const now = new Date('2026-12-20T12:00:00Z');
const p1 = { scope_why: 'Pilot 1 build', text: 'fix LOOP-1797616981988-HRUS', chosen_at: '2026-12-19T10:00:00Z' };
// C4: inside 24h -> hold
assert.strictEqual(u.reminderAction({ gate: { ...p1, chosen_at: '2026-12-20T00:00:00Z' }, now }), 'hold_wait');
// 24h clock starts at last_relevant_change_at, not chosen_at
assert.strictEqual(u.reminderAction({ gate: p1, loop: { last_relevant_change_at: '2026-12-20T06:00:00Z' }, now }), 'hold_wait');
// C5: P1 past wait -> ask on the loop, never DM
assert.strictEqual(u.reminderAction({ gate: p1, now }), 'ask_on_loop');
assert.strictEqual(u.reminderAction({ gate: { ...p1, text: 'P1 thing' }, now }), 'no_loop');
// non-P1 -> link-only DM
assert.strictEqual(u.reminderAction({ gate: { scope_why: 'dashboard', text: 'x', chosen_at: '2026-12-01T00:00:00Z' }, now }), 'dm_link');
// answered -> skip
assert.strictEqual(u.reminderAction({ gate: { ...p1, outcome: 'used' }, now }), 'skip_answered');
assert.strictEqual(u.reminderAction({ gate: p1, loop: { used_status: 'USED' }, now }), 'skip_answered');
assert.ok(/LOOP|answer here/.test(u.loopLine({ date: '2026-12-20', gate_id: 'BG-1', lead: '<@U1>', link: 'L' })));
// C6: the write path's pure parts
assert.strictEqual(u.prUrlOf('merged: https://github.com/bhanetworkgh/bha-engine-dashboard/pull/106 ok'), 'https://github.com/bhanetworkgh/bha-engine-dashboard/pull/106');
assert.strictEqual(u.prUrlOf('no link here'), null);
const uf = u.usedFields(u.inferUsed({ approval_thread: T, merged_pr: 'https://github.com/o/r/pull/1' }), now, 'BG-1');
assert.strictEqual(uf.used_status, 'USED');
assert.strictEqual(uf.used_status_source, 'INFERRED_FROM_PR');
assert.strictEqual(uf.used_gate_id, 'BG-1');
assert.strictEqual(uf.used_checked_at, '2026-12-20T12:00:00.000Z');
console.log('build-used: all checks passed');
