// Evidence Promotion (SOP 8800e110 s9): the bar is met only when every check passes; every blocker names its owner.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'x';
const dist = path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src');
const pp = require(path.join(dist, 'proofPromotion.js'));
let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const deps = (o = {}) => ({
  evidence: async (ids) => ids.filter((i) => !(o.missing || []).includes(i)).map((i) => ({ evidence_id: i, test: (o.test || []).includes(i) })),
  ci: async (repo, sha) => ({ verdict: (o.red || []).includes(sha) ? 'red' : 'green', says: (o.red || []).includes(sha) ? 'CI is not green' : 'CI is green' }),
  pr: async (repo, number) => ({ found: !(o.noPr || []).includes(number) }),
});
const pack = (x = {}) => ({ submission_id: 'U1_1', scope: '0.4.7 drain grace 60 s only', evs: ['EV-1', 'EV-2'], ci: [{ repo: 'vfarm-edge', sha: 'a'.repeat(40) }], prs: [{ repo: 'vfarm-edge', number: 79 }], loops: ['LOOP-1796844393745-XJOJ'], proof_types: [{ part: '0.4.7 trips', type: 'test_forced' }, { part: 'live drain', type: 'live_natural' }], contradictions: [], gaps: [{ text: '0.4.8 rack test owed', owner: 'Kavin', loop_id: 'LOOP-1796844393745-XJOJ' }], ...x });
(async () => {
  await ok('a complete pack with a documented gap is promotable', async () => {
    const r = await pp.evaluate(pack(), deps());
    assert.equal(r.promotable, true); assert.equal(r.blockers.length, 0);
  });
  await ok('a listed contradiction blocks and goes to Jason', async () => {
    const r = await pp.evaluate(pack({ contradictions: ['restart 12:35 in K2ES, 12:54 in 36AL'] }), deps());
    assert.equal(r.promotable, false); assert.equal(r.blockers[0].code, 'contradiction'); assert.equal(r.blockers[0].owner, 'jason');
  });
  await ok('a missing EV and a test EV both block', async () => {
    const r = await pp.evaluate(pack(), deps({ missing: ['EV-1'], test: ['EV-2'] }));
    assert.deepEqual(r.blockers.map((b) => b.code).sort(), ['ev_is_test', 'ev_not_held']);
  });
  await ok('CI that is not green blocks, and the sha is named', async () => {
    const r = await pp.evaluate(pack(), deps({ red: ['a'.repeat(40)] }));
    assert.equal(r.blockers[0].code, 'ci_not_green'); assert.match(r.blockers[0].detail, /aaaaaaa/);
  });
  await ok('a PR that does not resolve blocks', async () => {
    const r = await pp.evaluate(pack(), deps({ noPr: [79] }));
    assert.equal(r.blockers[0].code, 'pr_not_found');
  });
  await ok('a gap with no owner or loop is not a documented gap', async () => {
    const r = await pp.evaluate(pack({ gaps: [{ text: 'rack test', owner: '', loop_id: 'x' }] }), deps());
    assert.equal(r.blockers[0].code, 'gap_not_documented');
  });
  await ok('missing fields and an invented proof type are named, never guessed', async () => {
    const r = await pp.evaluate({ submission_id: 'U1_1', evs: [], ci: [], loops: [], proof_types: [{ part: 'x', type: 'hybrid' }] }, deps());
    const codes = r.blockers.map((b) => b.code);
    assert.ok(codes.includes('missing_field')); assert.ok(codes.includes('bad_proof_type'));
  });
  await ok('a pack with no scope is blocked, never guessed', async () => {
    const r = await pp.evaluate(pack({ scope: '' }), deps());
    assert.equal(r.promotable, false); assert.match(r.blockers[0].detail, /scope/);
  });
  await ok('the canonical summary states time, scope, types, evidence and each gap with owner and loop', async () => {
    const t = pp.canonicalSummary(pack(), '2026-12-12T09:17:05.000Z', 'U0AEW3TBYH1');
    for (const w of ['Engine-accepted 2026-12-12T09:17:05.000Z', 'Scope: 0.4.7 drain grace 60 s only', 'live drain: live_natural', 'EV-1, EV-2', 'vfarm-edge#79', '0.4.8 rack test owed (owner Kavin, LOOP-1796844393745-XJOJ)', 'Not claimed']) assert.ok(t.includes(w), w);
  });
  await ok('a gap note is the engine\'s, names the pack, and cannot be read as a decision', async () => {
    const note = pp.gapNote('U1_1', pack(), '2026-12-12T09:17:05.000Z', 'LOOP-1796844393745-XJOJ');
    assert.match(note, /documented gap, non-blocking for pack U1_1/); assert.match(note, /not closed by this entry/);
    assert.doesNotMatch(note, /DECISION /);
  });
  console.log(n, 'checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
