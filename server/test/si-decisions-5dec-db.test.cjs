/**
 * SIT-SELF-002's done test (22 Dec 2026, LOOP-1796547652988-N9UF): the six proposals of 5 Dec load with the status Jason
 * gave them, and the weekly rates equal a hand count of his message (C0ASMPYQLG3 1796494087.182689). The hand count below
 * is typed from that message, not computed. Needs a local _test database.
 *
 * Run with:  npm run test:si-decisions-5dec-db
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
if (!/^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url)) {
  console.log('SKIPPED: DATABASE_URL is not a local _test database.');
  process.exit(process.env.CI ? 1 : 0);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const JASON = 'U0A9V97949F';
const HAND = { OVYI: 'accept', ZDF5: 'accept', '70X6': 'accept', DQ1P: 'awaiting', '2JA5': 'accept', WFJO: 'accept' };
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const store = D('selfImprovement/decisionStore.js');

  const h = await store.readHitRate();
  for (const [id, want] of Object.entries(HAND)) {
    const d = await store.get(id);
    const waits = h.awaiting.some((a) => a.proposal_id === id);
    assert.equal(d ? d.action : waits ? 'awaiting' : 'missing', want, id);
    if (d) { assert.equal(d.asker_slack_id, JASON); assert.equal(d.why, null); assert.match(d.source_link, /p1796494087182689/); }
  }
  ok('the six load with the status Jason gave: five accepts by him, with no why invented, and DQ1P awaiting him');

  const w = h.weeks.find((x) => x.week === '2026-11-30');
  assert.deepEqual(w, { week: '2026-11-30', decided: 5, accepted: 5, modified: 0, rejected: 0, hit_rate: 1, changed_rate: 0 });
  ok('the week of 30 Nov equals the hand count: 5 decided, 5 accepted, 0 changed, 0 rejected; DQ1P is not counted');

  await assert.rejects(query(`UPDATE si_decisions SET decided_at = now() WHERE proposal_id = 'OVYI'`), /append-only/);
  await assert.rejects(query(`UPDATE si_proposals SET note = 'x' WHERE proposal_id = 'DQ1P'`), /append-only/);
  await assert.rejects(query(`INSERT INTO si_decisions (decision_id, proposal_id, asker_slack_id, action, decided_at) VALUES (gen_random_uuid(), 'NOSRC-1', $1, 'accept', '2026-12-01')`, [JASON]), /si_decisions_backdate_has_source/);
  ok('neither table can be edited, and an earlier date without the message it came from is refused');

  // A proposal put to a person is awaiting until it is answered, once.
  const id = `T-${Date.now()}`;
  await store.propose({ proposal_id: id, decider_slack_id: JASON });
  await store.propose({ proposal_id: id, decider_slack_id: JASON });
  assert.equal((await store.readHitRate()).awaiting.filter((a) => a.proposal_id === id).length, 1);
  const rec = await store.record({ proposal_id: id, asker_slack_id: JASON, action: 'accept' });
  assert.equal(rec.ok, true); assert.equal(rec.row.decided_at, null);
  await store.setOutcomeId(rec.row.decision_id, 'BG-T');
  assert.equal((await store.get(id)).record_build_outcome_id, 'BG-T');
  assert.equal((await store.readHitRate()).awaiting.some((a) => a.proposal_id === id), false);
  ok('a posted proposal is named as awaiting until its one decision is recorded');

  console.log(`\n${n} checks passed`);
  await getPool().end();
})().catch((e) => { console.error(e); process.exit(1); });
