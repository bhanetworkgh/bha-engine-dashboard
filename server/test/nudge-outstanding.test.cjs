/**
 * nudge_outstanding builds the whole list (4 Dec 2026): nothing cut, top items first, escalated apart,
 * long lists split into parts without breaking an item. Pure. Run with: npm run test:nudge-outstanding
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
try { require.resolve('pg'); } catch {
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (req, ...rest) { return req === 'pg' ? { Pool: class {}, types: { setTypeParser() {} } } : load.call(this, req, ...rest); };
}
const n = require(path.join(DIST, 'server/src/mcp/nudgeOutstandingTools.js'));

const w = (id, status, step) => ({ watch_id: id, status, decision: 'decide it', next_step: step, thread_link: `https://x.slack.com/archives/C1/p${id.length}`, record_id: null });
const l = (i) => ({ loop_id: `LOOP-${1000 + i}-AAAA`, status: i % 3 ? 'Open' : 'In Progress', what: `Loop number ${i} with a description of the work owed`, source_link: null, role: 'assignee' });

// 1. Every item is in the DM, escalated under its own heading, top first.
const watches = [w('DW-1-X4UM', 'watching', 'post the BOM'), w('DW-2', 'watching', 'old\nUpdate 2026-12-01 (Jason): new step'), w('DW-3', 'escalated', null)];
const loops = Array.from({ length: 145 }, (_, i) => l(i));
let r = n.buildMessages({ intro: 'Jason asked on 3 Dec.', watches, loops, top: ['DW-1-X4UM'] });
const all = r.parts.join('\n');
assert.deepEqual(r.counts, { open_watches: 2, escalated_watches: 1, loops: 145 });
for (const x of loops) assert.ok(all.includes(x.loop_id), `missing ${x.loop_id}`);
for (const x of watches) assert.ok(all.includes(x.watch_id), `missing ${x.watch_id}`);
assert.ok(all.indexOf('DW-1-X4UM') < all.indexOf('DW-2'), 'top item first');
assert.ok(all.indexOf('*Escalated, still owed (1)*') > 0);
assert.ok(all.includes('new step') && !all.includes('Update 2026-12-01'), 'the newest step, without its date tag');

// 2. A list too long for one message goes as parts, each under the cap, no item split.
const many = Array.from({ length: 600 }, (_, i) => l(i));
r = n.buildMessages({ intro: 'Hi.', watches: [], loops: many });
assert.ok(r.parts.length > 1);
for (const p of r.parts) assert.ok(p.length <= n.PART_CHARS + 40, `part of ${p.length}`);
assert.match(r.parts[0], /^_Part 1 of \d+_/);
assert.equal((r.parts.join('\n').match(/`LOOP-/g) || []).length, 600);
assert.ok(r.parts[1].includes('(continued)'));

// 3. Empty lists say none, never vanish.
r = n.buildMessages({ intro: 'Hi.', watches: [], loops: [] });
assert.equal(r.parts.length, 1);
assert.equal((r.parts[0].match(/• none/g) || []).length, 3);

console.log('test:nudge-outstanding: all checks passed');
