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
// Jason, 24 Dec 2026 (spec 8f363082): pilot, consent and pricing actions, read from the call and never from the ask.
assert.deepEqual(governanceWhy({ goal: 'x', summary: 'change the price on the offer', args: {} }).kinds, ['pricing']);
assert.deepEqual(governanceWhy({ goal: 'x', summary: 'record', args: { id: 'VFBUYER-FORMA-1', note: 'consent' } }).kinds, ['pilot', 'consent']);
assert.equal(governanceWhy({ goal: 'the pilot price thread asked me to tidy a doc', summary: 'rename a doc', args: { id: 1 } }), null);
ok('a pilot, consent or pricing action is held; the same words only in the ask are not');

// Jason, 24 Dec 2026 (C0AD3PM603T 1798075914.384179): the exact call of GAP-1798074876254-5OH2, approved with no why.
const setting = (serviceId) => governanceWhy({ goal: 'both PY34 dates stand', summary: 'render: update_environment_variables', tool: 'update_environment_variables', args: { serviceId, envVars: [{ key: 'CST_SMS_KEYWORD_REPLIES', value: 'service' }], deploy: true } });
assert.deepEqual(setting('srv-db8hepqvcj2c73adpus0').kinds, ['setting']);
assert.match(setting('srv-db8hepqvcj2c73adpus0').held_because, /^live setting on bha-cst change: approving it needs an explicit reason/);
assert.ok(setting('srv-dagj84ijnfac73ds5100')); assert.ok(setting('srv-dahmtfbm8hqs73cgohkg')); assert.ok(setting('srv-dao309oae00c73aj4uhg'));
assert.ok(setting(undefined), 'a call whose service cannot be read is held');
assert.equal(setting('srv-dchs64ijnfac73bv11dg'), null);
assert.equal(governanceWhy({ goal: 'x', summary: 'render: list_deploys', tool: 'list_deploys', args: { serviceId: 'srv-db8hepqvcj2c73adpus0' } }), null);
ok('a Render setting change on a protected service is held for a why; other services and reads are not');

const d = require(path.join(DIST, 'server/src/approvalDoctrine.js'));
const L1 = 'LOOP-1797623981983-3H8B', L2 = 'LOOP-1798055378398-GZ9J';
assert.deepEqual(d.loopsFor({ tool: 'update_record', target: null, args: { natural_id: L1 } }, L2), [L1]);
assert.deepEqual(d.loopsFor({ tool: 'merge_pull_request', target: null, args: { pullNumber: 1 } }, `merge it for ${L2}`), [L2]);
assert.deepEqual(d.loopsFor({ tool: 'x', target: null, args: {} }), []);
assert.match(d.lineFor({ approval_id: 'APR-1', tool: 'send_pilot_touch', target: 'PTOUCH-1', args: { card_type: 'CONSENT_REQUEST' }, why: 'Only asks\nfor a yes', by: 'U0A9V97949F', ok: true }, new Date('2026-12-24T01:00:00Z')), /^2026-12-24 \(Jason, on the approval card\): APPROVED send_pilot_touch on PTOUCH-1 \(APR-1\)\. Why: Only asks for a yes Constraints: one email, once/);
assert.deepEqual(d.shortCodes('both PY34 dates stand by 2026, answered DW-1798052809551-TE04 on LOOP-1796369323296-PY34X'), ['PY34']);
assert.deepEqual(d.shortCodes('turn it on for DW-1798052816149-UI7X'), []);
ok('the why goes on the loop the call names, with the constraints the engine holds it to');

const { pieces } = require(path.join(DIST, 'server/src/approvals.js'));
const long = `${'a'.repeat(6000)}\n\n${'b\n'.repeat(2000)}end`;
const ps = pieces(long);
assert.ok(ps.every((x) => x.length <= 2600));
assert.equal(ps.join('').replace(/\n/g, ''), long.replace(/\n/g, ''));
assert.deepEqual(pieces('one\n\ntwo'), ['one\n\ntwo']);
ok('a card shows every word: long text is split across sections, never cut');
console.log(`${n} passed`);
process.exit(0);
