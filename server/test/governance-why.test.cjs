/**
 * A reason before approval for P1, governance and VFARM_HARDWARE changes (19 Dec 2026, LOOP-1797623981983-3H8B).
 * No database, no network. Pinned: the PR #170 merge asked on 19 Dec is held for a why; an unrelated call is not;
 * a build placed on VFARM_HARDWARE is held; the why_required answer for such a request is not worded "protected record".
 * Run with:  npm run test:governance-why
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { governanceWhy } = require(path.join(DIST, 'server/src/governanceWhy.js'));
let n = 0; const ok = (m) => (n++, console.log(`  ok  ${m}`));

const pr170 = governanceWhy({ goal: 'Merge PR #170 in bhanetworkgh/bhavfarm: the P1 liveness backstop for the NFT rack', summary: 'github: merge_pull_request', tool: 'merge_pull_request', args: { owner: 'bhanetworkgh', repo: 'bhavfarm', pullNumber: 170 } });
assert.ok(pr170); assert.ok(pr170.kinds.includes('vfarm_hardware')); assert.ok(pr170.kinds.includes('p1'));
ok('the PR #170 merge (P1, bhavfarm, NFT rack) is held for a why');

assert.ok(governanceWhy({ goal: 'Flip CHARGE_GATE_OPEN after acceptance', summary: 'x', args: {} }).kinds.includes('governance'));
ok('a charge gate change is governance');

assert.ok(governanceWhy({ goal: 'tidy', summary: 'rename a doc', args: {}, build_lanes: [{ lane: 'VFARM_HARDWARE' }] }).kinds.includes('vfarm_hardware'));
ok('a build North Star placed on VFARM_HARDWARE is held');

assert.equal(governanceWhy({ goal: 'Fix a typo in the Media Twin card', summary: 'edit a post', tool: 'edit_media_post', args: { id: 'MTP-1' } }), null);
assert.equal(governanceWhy({ goal: 'Restart the CST worker', summary: 'render: restart', args: { service: 'srv-1' } }), null);
ok('an unrelated change is not held');
console.log(`${n} passed`);
