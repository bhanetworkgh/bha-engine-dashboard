// PUD6 (29 Dec 2026, Jason): a loop with a proof type closes only with a proof_id that can be opened. Pure checks.
const assert = require('assert');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const rule = require(path.join(DIST, 'server/src/proofRule.js'));
const guard = require(path.join(DIST, 'server/src/loopCloseGuard.js'));
let n = 0; const ok = (m) => { n += 1; console.log(`ok ${n} ${m}`); };
const open = { Status: 'Open' };
const close = (more) => ({ Status: 'Closed', ...more });

assert(rule.proofIdGap(open, close({ 'Proof Type': 'live_natural' }))); ok('a proof type with no proof_id is refused');
assert(rule.proofIdGap(open, close({ 'Proof Type': 'test_forced', proof_id: '' }))); ok('an empty proof_id is refused');
assert(rule.proofIdGap({ ...open, 'Proof Type': 'live_natural' }, close())); ok('a proof type already on the record counts');
for (const bad of ['<link to 18:20 post>', 'the DSR invoice and photos', 'EV-…', 'CODEX-', 'https://bayshorizonnetwork.slack.com/archives/C0AFEAEHWR2/p1798557594039889', 'audit 23259']) {
  assert(rule.proofIdGap(open, close({ 'Proof Type': 'live_natural', proof_id: bad })), bad);
}
ok('a placeholder, a sentence, a bare prefix, an audit number and a Slack message are refused');
for (const good of ['EV-1798535979468-2YLL', 'CODEX-20261228-jeganathan-stage-one', 'FA-1798535979468-AB12', 'https://files.slack.com/files-pri/T1-F1/board.pdf', 'EV-1798535979468-2YLL, https://example.org/board.jpg']) {
  assert.strictEqual(rule.proofIdGap(open, close({ 'Proof Type': 'live_natural', proof_id: good })), null, good);
}
ok('an EV, CODEX, file asset or media link passes');
assert.strictEqual(rule.proofIdGap(open, close()), null); ok('a close with no proof type is not asked');
assert.strictEqual(rule.proofIdGap({ Status: 'Closed', 'Proof Type': 'live_natural' }, close()), null); ok('an already closed loop is not asked again');
const full = close({ 'Proof Type': 'live_natural', 'Close Why': 'Jason directed the close on the builder package.', 'Close Evidence': 'audit 23259', 'Close Assumptions': 'none' });
for (const mode of ['warn', 'refuse']) assert.strictEqual(guard.decide('/api/engine/loops/1', open, full, mode).action, 'refuse');
ok('the n8n door refuses it in warn and in refuse mode');

// An id of the right shape must name a held record; the stand-in database holds one of each.
const pg = require(path.join(DIST, 'server/src/pg.js'));
const HELD = new Set(['ev-1798535979468-2yll', 'codex-20261228-jeganathan-stage-one', 'fa-1798535979468-ab12']);
pg.query = async (_sql, [ref]) => ({ rows: HELD.has(String(ref).toLowerCase()) ? [{}] : [] });
const held = require(path.join(DIST, 'server/src/proofHeld.js'));
(async () => {
  const typed = (proof_id) => close({ 'Proof Type': 'live_natural', proof_id });
  for (const made of ['EV-1798535979468-ZZZZ', 'CODEX-20261228-nobody-1', 'FA-1798535979468-ZZZZ']) {
    assert((await held.heldGap(open, typed(made))).includes(made), made);
  }
  ok('a made-up EV, CODEX or file id is refused');
  assert.strictEqual(await held.heldGap(open, typed('EV-1798535979468-2YLL, CODEX-20261228-jeganathan-stage-one, FA-1798535979468-AB12, https://example.org/board.jpg')), null);
  ok('held ids and a media link pass');
  console.log(`proof-id-required: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
