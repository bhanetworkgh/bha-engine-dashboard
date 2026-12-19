/**
 * A Genie approval pop-up that did not open is reported, never silent (19 Dec 2026, Destiny; Jason in C0ASMPYQLG3
 * 1797654893.956489, GAP-1797654609920-HPD6). Pure: no database, no network.
 *
 * Run with:  npm run test:genie-popup-failed
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ga = require(path.join(DIST, 'server/src/genieApprovals.js'));
const gc = require(path.join(DIST, 'server/src/genieControl.js'));
const fs = require('node:fs');
let n = 0;
const ok = (m) => console.log(`ok ${++n} - ${m}`);

assert.equal(typeof ga.popupFailed, 'function');
assert.deepEqual(ga.POPUP_KINDS, ['reason', 'close', 'edit', 'parameters']);
ok('the report function exists and names the four pop-ups');

assert.ok(ga.APPROVAL_EVENTS.includes('genie_approval_popup_failed'));
ok('a failed pop-up is an engine event');

const src = fs.readFileSync(path.join(__dirname, '../src/genieControl.ts'), 'utf8');
assert.ok(src.includes("case 'approval_popup_failed':"));
assert.ok(src.includes('approval_popup_failed, approval_expire'));
ok('genie-control routes the op and lists it in its refusal text');

console.log(`\n${n} checks passed`);
