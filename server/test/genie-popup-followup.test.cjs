/**
 * A Genie approval whose box failed and is still pending 15 minutes later is followed up in its thread (P0L0, 19 Dec 2026).
 * Pure: no database, no network.
 *
 * Run with:  npm run test:genie-popup-followup
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const ga = require(path.join(DIST, 'server/src/genieApprovals.js'));
let n = 0;
const ok = (m) => console.log(`ok ${++n} - ${m}`);

assert.equal(ga.POPUP_FOLLOWUP_MINUTES, 15);
const t = ga.popupFollowupText({ id: 'GAP-1', tool: 'update_workflow' });
assert.ok(t.includes('GAP-1') && t.includes('update_workflow') && t.includes('nothing was approved'));
ok('the follow-up names the request and says nothing was approved');

assert.ok(ga.APPROVAL_EVENTS.includes('genie_approval_popup_followup'));
ok('a follow-up is an engine event');

const src = fs.readFileSync(path.join(__dirname, '../src/genieApprovals.ts'), 'utf8');
assert.ok(src.includes("followUpFailedPopups().catch"), 'the 15-minute sweep runs it');
assert.ok(src.includes("NOT EXISTS (SELECT 1 FROM engine_events f WHERE f.subject_id = a.id AND f.event_type = 'genie_approval_popup_followup')"), 'once per request');
assert.ok(src.includes("a.status = 'pending'"), 'only a request still waiting');
ok('the sweep runs it, once per request, only while pending');

assert.ok(ga.APPROVAL_EVENTS.includes('genie_approval_card_reposted'));
assert.ok(src.includes('genieSlack.repostApprovalCard('), 'the sweep reposts a fresh card first');
assert.ok(src.includes('falling back to the thread reminder'), 'and falls back to the thread reminder');
const gs = fs.readFileSync(path.join(__dirname, '../src/genieSlack.ts'), 'utf8');
assert.ok(gs.includes('/api/genie/repost-approval-card'), 'it calls the Genie route');
ok('the sweep reposts a fresh card, recorded once, with the thread reminder as fallback');

console.log(`\n${n} checks passed`);
