/**
 * The first tagged buyer watch (RAEI v0, 9 Dec 2026): the counts, the untagged live posts and the seven fields.
 * Pure: firstBuyerWatch.build only, no network, no database.  Run with:  npm run test:first-buyer
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const w = require(path.join(DIST, 'server/src', 'firstBuyerWatch.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const row = (id, platforms, tagged, live, leads = []) => ({
  asset: id, revisions: 1, what: { title: id, status: live.length ? 'approved' : 'pending', platforms },
  points_to: { tagged_platforms: tagged, tagged_in_text: tagged },
  did: { live: live.map((p) => ({ post_id: id, platform: p, posted_url: `https://x/${id}/${p}` })) },
  brought_in: { signups: leads.length, leads: leads.map((b) => ({ buyer_intake_id: b })) },
});
const measure = { rows: [
  row('MTP-1-AAAA', ['linkedin', 'x'], ['linkedin', 'x'], ['linkedin'], ['VFBUYER-1']),
  row('MTP-2-BBBB', ['linkedin', 'facebook'], [], ['facebook']),
  row('MTP-3-CCCC', ['instagram'], [], []),
  { asset: 'hero', revisions: 0, what: { title: 'planned' }, points_to: { tagged_platforms: [] }, did: { live: [] }, brought_in: { leads: [] } },
] };
const leads = [
  { buyer_intake_id: 'VFBUYER-1', created_at: '2026-12-08T10:00:00Z', stage: 2, closed: false, campaign: 'MTP-1-AAAA', source: 'linkedin', content: 'image', arrival_label: 'tagged:linkedin' },
  { buyer_intake_id: 'VFBUYER-2', created_at: '2026-12-08T11:00:00Z', stage: 1, closed: false, campaign: 'early_vfarm_space_drip', source: 'email', content: null, arrival_label: 'tagged:email' },
  { buyer_intake_id: 'VFBUYER-3', created_at: '2026-12-08T12:00:00Z', stage: 1, closed: false, campaign: null, source: null, content: null, arrival_label: 'direct' },
];
const runs = [{ execution_id: '140001', started_at: '2026-12-08T10:00:20Z', status: 'success' }, { execution_id: '139000', started_at: '2026-12-08T08:00:00Z', status: 'success' }];
const out = w.build(measure, leads, runs, null);

assert.equal(out.counts.posts, 3, 'a planned asset with no draft is not a post');
assert.equal(out.counts.posts_with_tagged_link, 1);
assert.equal(out.counts.posts_live_untagged, 1, 'MTP-2 went live on facebook with no tagged link');
assert.equal(out.counts.posts_waiting_untagged, 1, 'MTP-3 waits untagged');
ok('post counts split tagged, live untagged and waiting untagged');

assert.equal(out.counts.signups_non_team, 3);
assert.equal(out.counts.signups_tagged_by_a_post, 1);
assert.equal(out.counts.signups_named_campaign, 1, 'the drip is a named campaign, never a post');
assert.equal(out.counts.signups_no_campaign, 1);
ok('signups split by post tag, named campaign and none');

assert.equal(out.candidates.length, 1);
const c = out.candidates[0];
assert.equal(c.fields.intake_execution, '140001', 'one intake run within 10 minutes is filled');
assert.equal(c.fields.lead_id, 'VFBUYER-1');
assert.match(c.fields.pilot_1_state, /^Stage 2/);
assert.deepEqual(c.missing, []);
assert.equal(c.meets_bar_on_record, true);
assert.equal(out.first_tagged_buyer.lead_id, 'VFBUYER-1');
ok('a tagged signup past Interest has all seven fields filled from the records');

const early = w.build(measure, [{ ...leads[0], stage: 1 }], [], null);
assert.equal(early.candidates[0].meets_bar_on_record, false, 'still at Interest');
assert.ok(early.candidates[0].missing.includes('The intake execution id'), 'no run near it is named missing, never guessed');
assert.equal(early.first_tagged_buyer, null);
ok('a tagged signup at Interest, or with no single intake run, does not meet the bar');

assert.equal(w.FIELDS.length, 7);
assert.equal(w.build(measure, leads, runs, null, { limit: 2 }).posts_page.next_offset, 2);
ok('the checklist has seven fields and the posts page');

console.log(`\n${n} checks passed`);
