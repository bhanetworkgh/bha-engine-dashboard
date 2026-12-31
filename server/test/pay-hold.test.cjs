/*
 * Condition-sliced pay holds (31 Dec 2026, Jason in C0C24D5PZQE). Part 1 is pure; part 2 runs against a throwaway
 * database (DATABASE_URL on localhost, name ending _test) with Slack stood in.
 *
 * Run with:  npm run test:pay-hold
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
process.env.DATABASE_URL = url || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const load = (m) => require(path.join(DIST, 'server/src', m));
const ph = load('payHold.js');
let n = 0;
const ok = (x) => console.log(`  ok ${++n} ${x}`);
const throwsReason = (fn, reason) => assert.throws(fn, (e) => e.reason === reason, reason);

const JASON = 'U0A9V97949F';
const DESTINY = 'U0AEW3TBYH1';
const JEGAN = 'U0AF011R821';
const spec = () => structuredClone(ph.JEGAN_30.conditions);
const parts = spec().map((c) => c.linkage.part);

ph.checkSpec(spec(), parts);
ok('the Jegan split is equal thirds that add to 1');
throwsReason(() => ph.checkSpec(spec().map((c, i) => (i ? c : { ...c, den: 4 })), parts), 'fractions_not_one');
throwsReason(() => ph.checkSpec(spec().map((c, i) => (i ? c : { ...c, linkage: { ...c.linkage, evidence_ids: [] } })), parts), 'ambiguous_link');
throwsReason(() => ph.checkSpec(spec(), [...parts, 'a fourth part']), 'part_uncovered');
ok('fractions that miss 1, a missing link and an uncovered part are refused');

const proof = (id, over = {}) => ({ evidence_id: id, test: false, proof_type: 'live_natural', loop_id: null, author_id: JEGAN, superseded_by: null, text: 'DSR Systems, handed over 17 Dec 2026', ...over });
const hold = () => ({ id: 'PH-S1', submission_id: 'S1', builder_slack_id: JEGAN, held_share: 0.3, conditions: spec().map((c, i) => ({ ...c, id: i + 1, doctrine_tags: [], state: 'OPEN', state_why: null, proof_ref: null, released_share: null, released_at: null })) });
const good = () => new Map([
  ['EV-1798605953685-Q66H', proof('EV-1798605953685-Q66H')],
  ['EV-1797614959509-JEDV', proof('EV-1797614959509-JEDV', { loop_id: 'LOOP-1797361251290-R7OT' })],
  ['EV-1797659640489-FFLH', 'missing'], ['EV-1797577633990-YDAN', 'missing'],
  ['EV-1798716933706-255H', proof('EV-1798716933706-255H', { loop_id: 'LOOP-1794168643166-RS77' })],
]);
const note = { held_share: 0.3, released_parts: [] };
const states = (h, nt, p) => ph.judge(h, nt, p).map((v) => v.state);
assert.deepEqual(states(hold(), note, good()), ['MET', 'MET', 'MET']);
ok('each condition is met on its own record');
assert.deepEqual(states(hold(), note, new Map([...good(), ['EV-1797614959509-JEDV', proof('EV-1797614959509-JEDV', { loop_id: 'LOOP-1797361251290-R7OT', proof_type: 'test_forced' })]])), ['MET', 'OPEN', 'OPEN']);
ok('a forced test does not meet a live condition, and RS77 waits on R7OT');
assert.deepEqual(states(hold(), note, new Map([...good(), ['EV-1798605953685-Q66H', null]])), ['UNKNOWN', 'MET', 'MET']);
assert.deepEqual(states(hold(), null, good()), ['UNKNOWN', 'UNKNOWN', 'UNKNOWN']);
ok('a read that fails is UNKNOWN, never met');
assert.deepEqual(states(hold(), { held_share: 0.15, released_parts: [] }, good()), ['AWAITING_DECISION', 'AWAITING_DECISION', 'AWAITING_DECISION']);
ok('a lump changed outside the writer waits for a person');
const tagged = hold();
tagged.conditions[0].doctrine_tags = ph.doctrineTags({ ...tagged.conditions[0], description: 'missed narration' }, 'INSUFFICIENT_PROOF');
assert.equal(states(tagged, note, good())[0], 'AWAITING_DECISION');
ok('a behaviour condition is never released by a document');
assert.equal(ph.tranche(hold(), hold().conditions[0]), 0.1);
ok('a third of 30% is 10%');
assert.equal(ph.switchIn('<@U0ADAEB9JTH> go.\n*PAY HOLD WRITER ON*'), 'on');
assert.equal(ph.switchIn('do not say pay hold writer on yet'), null);
ok('only a whole line is a switch');

async function main() {
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
    console.log(`\n${n} checks passed (part 2 skipped: DATABASE_URL is not a local _test database)`);
    return;
  }
  await load('migrations.js').migrate();
  const { query, getPool } = load('pg.js');
  const pn = load('payNote.js');
  const SUB = 'PHT_1';
  await query(`DELETE FROM engine_codex_submissions WHERE fields->>'Submission ID' = $1`, [SUB]);
  await query(`TRUNCATE pay_hold_transitions, pay_hold_conditions, pay_hold`);
  await query(`DELETE FROM meta WHERE key = 'pay_hold.writer'`);
  await query(`DELETE FROM engine_pay_notes WHERE submission_id = $1`, [SUB]);
  await query(`INSERT INTO engine_codex_submissions (natural_id, fields, source, builder_id, first_seen_at, updated_at) VALUES ($1, $2, 'engine', 'jegan', now(), now())`, [SUB, JSON.stringify({ 'Submission ID': SUB, 'Codex Entry ID': ph.JEGAN_30.codex_entry_id, 'Builder User ID': JEGAN, 'Builder Name': 'Jeganathan', Timestamp: '2026-12-17T10:00:00Z', 'Jason Status': 'Approved' })]);
  const suggested = { parts: parts.map((what) => ({ what, status: 'held', score: 0, tag: 'INSUFFICIENT_PROOF' })) };
  await query(`INSERT INTO engine_pay_notes (submission_id, codex_entry_id, builder_slack_id, builder, session_month, pay_recommendation, credited_share, held_share, reason_tag, release_condition, decided_by, suggested, decided_at)
     VALUES ($1,$2,$3,'Jeganathan','2026-12','custom_fraction',0.7,0.3,'INSUFFICIENT_PROOF','three things',$4,$5,now())`, [SUB, ph.JEGAN_30.codex_entry_id, JEGAN, JASON, JSON.stringify(suggested)]);
  for (const [id, p] of good()) {
    const row = p === 'missing' ? proof(id, { loop_id: 'LOOP-1797361251290-R7OT' }) : p;
    await query(`DELETE FROM engine_evidence WHERE evidence_id = $1`, [id]);
    await query(`INSERT INTO engine_evidence (evidence_id, name, version, title, proves, loop_id, author_id, saved_by, via, source_kind, file_name, content_type, file_size, file_sha256, file_bytes, text, text_sha256, text_chars, proof_type, test)
       VALUES ($1,lower($1),1,'t',$2,$3,$4,$4,'test','text','t.md','text/markdown',1,$1,''::bytea,$2,$1,1,'live_natural',false)`, [id, row.text + ' proof for the condition', row.loop_id, JEGAN]);
  }
  await ph.boot();
  await ph.boot();
  assert.equal((await ph.holds()).length, 1);
  ok('the migration slices the hold once');
  await ph.run();
  const shadow = await ph.evaluate();
  assert.equal(shadow.mode, 'shadow');
  assert.equal(shadow.met_but_still_held.length, 3);
  assert.equal((await pn.get({ submission_id: SUB })).held_share, 0.3);
  ok('shadow mode marks all three met and moves nothing');
  const read = (user, text) => async () => ({ ok: true, messages: [{ ts: '1798700000.000001', user, text }] });
  const link = 'https://x.slack.com/archives/C0C24D5PZQE/p1798700000000001';
  await assert.rejects(ph.setWriter(link, read(DESTINY, ph.ON_LINE)), (e) => e.reason === 'not_permitted');
  ok('only Jason turns the writer on');
  await ph.setWriter(link, read(JASON, ph.ON_LINE));
  const said = [];
  const r = await ph.run({ say: async (t) => { said.push(t); return { ok: true }; } });
  assert.deepEqual([r.released, r.failed], [3, []]);
  const after = await pn.get({ submission_id: SUB });
  assert.deepEqual([after.held_share, after.released_share], [0, 0.3]);
  assert.equal(said.length, 3);
  ok('writer on releases the three tranches through the pay note, once each');
  assert.equal((await ph.run()).released, 0);
  assert.equal((await pn.history({ submission_id: SUB })).filter((h) => h.action === 'release').length, 3);
  ok('a second pass pays nothing again');
  await assert.rejects(query(`UPDATE pay_hold_transitions SET reason = 'x'`), /append-only/);
  ok('the transitions cannot be rewritten');
  await getPool().end();
  console.log(`\n${n} checks passed`);
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
