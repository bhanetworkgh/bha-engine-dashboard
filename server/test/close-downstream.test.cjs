// What a close moves downstream (28 Dec 2026, Jason after 6I43). Pure: the sources are handed in.
const assert = require('assert');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const c = require(path.join(DIST, 'server/src/closeDownstream.js'));
let n = 0; const ok = (m) => { n += 1; console.log(`ok ${n} ${m}`); };
const ME = 'LOOP-1796989712991-6I43';
const src = (o = {}) => ({ openLoops: async () => o.loops ?? [], milestones: async () => o.ms ?? [], board: async () => o.board ?? [], watches: async () => o.watches ?? [] });

(async () => {
  assert.strictEqual(c.describe(await c.scan(ME, src())), c.NONE);
  ok('nothing waiting gives Jason\'s first sentence, word for word');

  assert.strictEqual(c.mentions('waits on 6I43.', ME), true);
  assert.strictEqual(c.mentions('X6I43 and 6I43-loop-ev.pdf', ME), false);
  ok('a loop is named by its id or its last four as a word');

  const loops = [
    { loop_id: 'LOOP-1-AAAA', fields: { 'Blocked By': '6I43 close', working_builder: 'U0BNQGG020Y', 'Next Action': 'Run the rack test' } },
    { loop_id: 'LOOP-1796000000000-BBBB', fields: { 'Blocked By': '6I43 and LOOP-1796000000000-CCCC' } },
    { loop_id: 'LOOP-1796000000000-CCCC', fields: {} },
    { loop_id: 'LOOP-1-DDDD', fields: { Parent: ME, What: 'Child work', 'Assignee Slack User ID': 'U0AF011R821' } },
  ];
  const s = await c.scan(ME, src({ loops, ms: [{ milestone_id: 'MS-1', name: 'Twin', status: 'planned', owner_slack_id: 'U0AEW3TBYH1', linked_loops: [ME], proof_condition: 'EV on the rack' }] }));
  const line = c.describe(s);
  assert.ok(line.startsWith(c.ELIGIBLE), line);
  assert.ok(line.includes('LOOP-1-AAAA: Run the rack test (Kavin)'), line);
  assert.ok(line.includes('milestone MS-1 Twin: mark it met on proof: EV on the rack (Destiny)'), line);
  assert.ok(/still waits on other work: LOOP-1796000000000-BBBB.*also waits on LOOP-1796000000000-CCCC/.test(line), line);
  assert.ok(line.includes('Child loops still open: LOOP-1-DDDD: Child work (Jegan).'), line);
  ok('dependents are named with next action and owner; one still held is said apart; an open child is named');

  assert.strictEqual(c.quote('rerun after PR 45, EV-1797314157785-WJEY and https://github.com/a/b/pull/9', 160), 'rerun after (ref), (ref) and (link)');
  ok('another record\'s proof ids are never quoted onto this log');

  const broken = src(); broken.milestones = async () => { throw new Error('db down'); };
  const b = c.describe(await c.scan(ME, broken));
  assert.ok(b.includes('Not read: milestones (db down).') && !b.includes(c.NONE), b);
  ok('a source that cannot be read is named and "no gates depend" is never claimed');

  const r = await c.onClose(ME, 'older entry', '2026-12-28', src());
  assert.deepStrictEqual(r.decision_log, ['older entry', `2026-12-28 (engine, downstream scan at close): ${c.NONE}`]);
  ok('the line is appended to the log, never replacing it');
})().catch((e) => { console.error(e); process.exit(1); });
