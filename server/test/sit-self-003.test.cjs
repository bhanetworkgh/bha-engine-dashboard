/**
 * SIT-SELF-003 (LOOP-1796547660588-094C): the start_build gate's four checks, run against the four SIT-SELF
 * proposals. No network, no database: what the dashboard holds is given.  Run with:  npm run test:sit-self-003
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const g = require(path.join(DIST, 'server/src', 'sitGate.js'));

const LOOPS = {
  'SIT-SELF-001': ['LOOP-1796547620895-DLT7', 'npm run test:sit-self-001'],
  'SIT-SELF-002': ['LOOP-1796547652988-N9UF', 'npm run test:si-decisions-5dec-db'],
  'SIT-SELF-003': ['LOOP-1796547660588-094C', 'npm run test:sit-self-003'],
  'SIT-SELF-004': ['LOOP-1796547670000-SG2N', 'server/test/fixtures/sit-self-004.json'],
};
const EV = 'EV-1798000000000-AAAA';
const lookup = async (ids) => new Set(ids.filter((i) => i === EV || Object.values(LOOPS).some(([l]) => l === i)));
const good = (done) => ({ evidence_ids: [EV], done_test: done, executor: 'U0AEW3TBYH1' });
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  for (const [id, [loop, done]] of Object.entries(LOOPS)) {
    assert.deepEqual(await g.check(good(done), loop, lookup), [], id);
  }
  ok('the four SIT-SELF proposals pass with real ids, a command or fixture path and a named executor');

  const loop = LOOPS['SIT-SELF-003'][0];
  const one = async (p) => (await g.check(p, loop, lookup)).map((f) => [f.check, f.item]);
  const done = 'npm run test:sit-self-003';
  assert.deepEqual(await one({ ...good(done), evidence_ids: [EV, 'EV-1-NOPE'] }), [['evidence', 'EV-1-NOPE']]);
  ok('an evidence id that does not resolve is named');
  assert.deepEqual(await one({ ...good("Genie's read and the view return the same five loops") }), [['done_test', "Genie's read and the view return the same five loops"]]);
  ok('a done test written as prose fails');
  assert.deepEqual(await one({ ...good(done), target_record_id: 'LOOP-1-GONE' }), [['target_record', 'LOOP-1-GONE']]);
  ok('a target record that is not held is named');
  assert.deepEqual(await one({ ...good(done), executor: 'Jason Bays' }), [['executor', 'Jason Bays']]);
  assert.deepEqual(await one({ ...good(done), executor: 'U0A9V97949F', executor_note: 'Jason chose to run it' }), []);
  ok('the lane owner as executor fails without a note, and passes with one');
  assert.deepEqual((await one(null)).map((f) => f[0]), ['evidence', 'done_test', 'executor']);
  ok('a SIT-SELF gate with no proposal names everything missing');
  assert.deepEqual(await one(JSON.stringify(good(done))), []);
  assert.deepEqual((await one('not json')).map((f) => f[0]), ['evidence', 'done_test', 'executor']);
  ok('a proposal sent as JSON text is read, and text that is not JSON still names what is missing');
  console.log(`${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
