// 29 Nov 2026 (LOOP-1795831817336-S0AD): a leaver's open loops go to active owners. Pure; no database.
// Run with: npm run test:reassign-loops
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) { if (request === 'pg') return require.resolve('./_pg-stub.cjs'); return realResolve.call(this, request, ...rest); };
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused@127.0.0.1:1/unused';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const h = require(path.join(DIST, 'server/src', 'loopHandover.js'));
const { LANE_OWNERS } = require(path.join(DIST, 'server/src', 'writeGuards.js'));
const { FORMER_BUILDERS, SLACK_TO_BUILDER } = require(path.join(DIST, 'server/src', 'sources.js'));
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const row = (id, loop, builder, status, lane, what = 'x') => ({ id, natural_id: loop, builder_id: builder, status, lane, what });

// Who is a leaver, and where a lane's loops go.
ok(h.isLeaverTable('hardik') && h.isLeaverTable('kaiqi'), 'hardik and kaiqi are leavers\' tables');
ok(!h.isLeaverTable('destiny') && !h.isLeaverTable('jegan') && !h.isLeaverTable('nobody'), 'an active builder, or no builder, is not');
ok(h.heirTable('VFARM_HARDWARE') === 'jegan' && h.heirTable('CST') === 'destiny' && h.heirTable('KIOSK') === 'kavin', 'a lane goes to its owner\'s table');
ok(h.heirTable('MEDIA') === 'destiny' && h.heirTable('CAD_API') === 'destiny' && h.heirTable('GENIE') === 'destiny', 'the lanes Hardik and Kaiqi held go to Destiny');
ok(h.heirTable('') === 'destiny' && h.heirTable(null) === 'destiny' && h.heirTable('UNASSIGNED') === 'destiny' && h.heirTable('CAPITAL') === 'destiny', 'no lane, UNASSIGNED and an ownerless lane go to Destiny');
for (const lane of Object.keys(LANE_OWNERS)) ok(!h.isLeaverTable(h.heirTable(lane)), `${lane} never goes to a leaver's table`);
ok(FORMER_BUILDERS.every((id) => !Object.keys(LANE_OWNERS).some((l) => h.heirTable(l) === SLACK_TO_BUILDER[id])), 'no lane resolves to a former builder');

// The plan.
const rows = [
  row(1, 'LOOP-1-AAAA', 'hardik', 'Open', 'MEDIA', 'media loop'),
  row(2, 'LOOP-2-BBBB', 'hardik', 'In Progress', 'VFARM_HARDWARE'),
  row(3, 'LOOP-3-CCCC', 'hardik', 'Closed', 'MEDIA'),
  row(4, 'LOOP-4-DDDD', 'hardik', 'Open', null),
  row(5, 'LOOP-5-EEEE', 'hardik', 'Open', 'CST'),
  row(6, 'LOOP-6-FFFF', 'hardik', 'Open', 'MEDIA'),
  row(7, 'LOOP-6-FFFF', 'destiny', 'In Progress', 'MEDIA'),
  row(8, null, 'hardik', 'Open', 'MEDIA'),
  row(9, 'LOOP-9-GGGG', 'hardik', 'Closed', 'BAYS'),
  row(10, 'LOOP-9-GGGG', 'destiny', 'Closed', 'BAYS'),
  row(11, 'LOOP-11-HHHH', 'jegan', 'Open', 'MEDIA'),
  row(12, '', 'hardik', 'Closed', 'MEDIA'),
];
const p = h.plan(rows, 'hardik');
const to = Object.fromEntries(p.moves.map((m) => [m.loop_id, m.to]));
ok(p.moves.length === 4, 'four open loops held once move');
ok(to['LOOP-1-AAAA'] === 'destiny' && to['LOOP-2-BBBB'] === 'jegan' && to['LOOP-4-DDDD'] === 'destiny' && to['LOOP-5-EEEE'] === 'destiny', 'each goes to its lane owner, else Destiny');
ok(!('LOOP-3-CCCC' in to), 'a closed loop is history and stays');
ok(!('LOOP-11-HHHH' in to), 'a loop on someone else\'s table is not touched');
ok(p.moves.find((m) => m.loop_id === 'LOOP-1-AAAA').row_id === '1' && p.moves.find((m) => m.loop_id === 'LOOP-4-DDDD').lane === '(none)', 'a move names its row, and a loop with no lane says so');
const twice = p.not_moved.find((x) => x.loop_id === 'LOOP-6-FFFF');
ok(twice && twice.reason === 'held_twice' && twice.rows.length === 2 && /will not pick one/.test(twice.message), 'a loop held twice is listed with both rows, never picked between');
ok(!p.not_moved.some((x) => x.loop_id === 'LOOP-9-GGGG'), 'two closed copies are history, not a fault to raise');
const noId = p.not_moved.filter((x) => x.reason === 'no_loop_id');
ok(noId.length === 1 && noId[0].rows[0].id === '8', 'an open row with no loop_id is listed and not moved; a closed one is left alone');
ok(p.by_new_owner.destiny === 3 && p.by_new_owner.jegan === 1 && !p.by_new_owner.ahad, 'counts by new owner');
ok(p.by_lane.MEDIA === 1 && p.by_lane['(none)'] === 1, 'counts by lane');
ok(p.moves.length + p.not_moved.length === 6, 'every open loop on the table is either moved or named as not moved');

// One destination for all.
const all = h.plan(rows, 'hardik', 'jason');
ok(all.moves.length === 4 && all.moves.every((m) => m.to === 'jason'), 'to_builder sends every one to that table');
const bad = h.plan([row(1, 'LOOP-1-AAAA', 'hardik', 'Open', 'MEDIA')], 'hardik', 'kaiqi');
ok(bad.moves.length === 0 && bad.not_moved[0].reason === 'no_destination', 'a leaver\'s table is never a destination');
const self = h.plan([row(1, 'LOOP-1-AAAA', 'hardik', 'Open', 'MEDIA')], 'hardik', 'hardik');
ok(self.moves.length === 0 && self.not_moved[0].reason === 'no_destination', 'nor is the table it is leaving');
ok(h.plan([], 'hardik').moves.length === 0 && h.plan(rows, 'kaiqi').moves.length === 0, 'an empty table, or one with no rows of its own, plans nothing');

// The same input gives the same plan, in a fixed order.
ok(JSON.stringify(h.plan(rows, 'hardik')) === JSON.stringify(h.plan([...rows].reverse(), 'hardik')), 'the plan does not depend on row order');

// The dated line.
const line = h.handoverLine('Hardik', 'Destiny', 'Destiny', '  Hardik left BHA on 25 Nov;\n  loops go to the lane owner. ', new Date('2026-11-29T18:00:00Z'));
ok(line === "2026-11-29 (Destiny): handed from Hardik's table (left BHA) to Destiny's. Hardik left BHA on 25 Nov; loops go to the lane owner.", 'the line is dated, names both tables and carries the reason on one line');
ok(!/<@/.test(line), 'it tags nobody');
console.log(`reassign loops: ${n} checks passed`);
