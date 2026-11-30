/**
 * The Media Twin backup approver and daily log (30 Nov 2026, Y31Y), pinned on their pure parts: no database.
 *
 *   - APPROVERS is the one list: Jason, Destiny and Ahad (backup); OWNERS (edit, mark, link) stay Jason and Destiny;
 *   - migration 174's CHECK names exactly the APPROVERS ids plus the retired reviewer, so the list and the table agree;
 *   - decide() refuses anyone else before reading the database, and names Ahad as backup in its refusal;
 *   - the daily log per platform: the text the Media Twin wrote (before any edit), each edit, each decision with its
 *     reason (an Approve says it carries none), the final text and link only once live;
 *   - the week's counts: drafts, originals and rewrites, blocked by a person, human edits before approval, approvals,
 *     went live, per platform and per approver; the retired reviewer and test drafts counted apart.
 *
 * Run with:  npm run test:media-log
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const posts = require(path.join(DIST, 'server/src', 'mediaPosts.js'));
const log = require(path.join(DIST, 'server/src', 'mediaLog.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));

(async () => {
  // 1. the one list, and the table's CHECK
  assert.deepEqual(Object.keys(posts.APPROVERS).sort(), ['U0A9V97949F', 'U0AC6RFNP3P', 'U0AEW3TBYH1']);
  assert.equal(posts.APPROVERS.U0AC6RFNP3P, 'Ahad');
  assert.deepEqual([...posts.BACKUP_APPROVERS], ['U0AC6RFNP3P']);
  assert.deepEqual(Object.keys(posts.OWNERS).sort(), ['U0A9V97949F', 'U0AEW3TBYH1']);
  ok('APPROVERS is Jason, Destiny and Ahad (backup); OWNERS stay Jason and Destiny');

  const src = fs.readFileSync(path.join(__dirname, '../src/migrations.ts'), 'utf8');
  const m = src.match(/id: 174,[\s\S]*?CHECK \(decided_by IN \(([^)]*)\)\)/);
  assert.ok(m, 'migration 174 sets the decided_by CHECK');
  const ids = m[1].split(',').map((x) => x.trim().replace(/'/g, '')).sort();
  assert.deepEqual(ids, [...Object.keys(posts.APPROVERS), posts.REVIEWER_ID].sort());
  ok('migration 174\'s CHECK holds exactly the APPROVERS ids and the retired reviewer');

  await assert.rejects(() => posts.decide('MTP-X', { platform: 'x', decision: 'approve', by: 'U0AF011R821' }), (e) => e.reason === 'not_permitted' && /Ahad as backup approver/.test(e.message));
  ok('decide refuses anyone not on the list, before the database, naming Ahad as backup');

  await assert.rejects(() => posts.markPattern({ pattern_ref: 'CODEX-1', by: 'U0AC6RFNP3P', reason: 'test' }), (e) => e.reason === 'not_permitted');
  await assert.rejects(() => posts.setPattern('MTP-X', { pattern_ref: 'CODEX-1', by: 'U0AC6RFNP3P' }), (e) => e.reason === 'not_permitted');
  ok('a backup approver cannot mark a pattern or put a draft on one');

  // 2. one draft, platform by platform
  const at = (d, h) => `2026-11-${d}T${String(h).padStart(2, '0')}:00:00.000Z`;
  const draft = {
    post_id: 'MTP-1',
    platforms: {
      linkedin: { text: 'Final LinkedIn', thread: [], decision: 'approved', claim_check_status: 'clean', posted_url: 'https://linkedin.com/p/1', posted_at: at(24, 16), edits: [{ at: at(24, 14), by: 'U0AEW3TBYH1', reason: 'tightened the opener', before_text: 'Drafted LinkedIn', before_thread: [] }] },
      x: { text: 'X rejected', thread: ['part 2'], decision: 'rejected', claim_check_status: 'clean', posted_url: null, posted_at: null },
    },
  };
  const decisions = [
    { post_id: 'MTP-1', platform: 'linkedin', decision: 'approve', decided_by: 'U0AC6RFNP3P', note: null, via: 'slack', at: at(24, 15) },
    { post_id: 'MTP-1', platform: 'x', decision: 'reject', decided_by: 'U0A9V97949F', note: 'Too salesy', via: 'slack', at: at(24, 15) },
  ];
  const [li, x] = log.shape(draft, decisions);
  assert.equal(li.draft_text, 'Drafted LinkedIn', 'the text the Media Twin wrote, before the edit');
  assert.equal(li.edits[0].human, true);
  assert.equal(li.edits[0].reason, 'tightened the opener');
  assert.equal(li.decisions[0].by_name, 'Ahad (backup approver)');
  assert.match(li.decisions[0].reason, /Approve carries no note/);
  assert.equal(li.final_text, 'Final LinkedIn');
  assert.equal(li.posted_url, 'https://linkedin.com/p/1');
  assert.equal(li.state, 'live');
  assert.equal(x.draft_text, 'X rejected\n\npart 2');
  assert.equal(x.decisions[0].reason, 'Too salesy');
  assert.equal(x.final_text, null, 'no final text until it goes live');
  assert.match(x.state, /rejected/);
  ok('per platform: drafted text, edits, decisions with reason (Ahad named as backup), final text and link once live');

  // 3. the week
  const posts3 = [
    { post_id: 'MTP-1', parent_post_id: null, test: false, created_at: at(24, 11), platforms: draft.platforms },
    { post_id: 'MTP-2', parent_post_id: 'MTP-1', test: false, created_at: at(24, 18), platforms: { x: { text: 'X again', decision: 'pending', claim_check_status: 'clean', edits: [{ at: at(25, 9), by: 'engine', reason: 'Tagged /vfarm link added', before_text: 'X agin', before_thread: [] }] } } },
    { post_id: 'MTP-T', parent_post_id: null, test: true, created_at: at(25, 11), platforms: { x: { text: 't', decision: 'approved', claim_check_status: 'clean' } } },
    { post_id: 'MTP-OLD', parent_post_id: null, test: false, created_at: at(10, 11), platforms: { x: { text: 'old', decision: 'approved', claim_check_status: 'clean', posted_at: at(10, 12), posted_url: 'u' } } },
  ];
  const decisions3 = [...decisions, { post_id: 'MTP-OLD', platform: 'x', decision: 'approve', decided_by: 'media-twin-reviewer', note: null, via: 'review', at: at(25, 10) }, { post_id: 'MTP-T', platform: 'x', decision: 'approve', decided_by: 'U0AEW3TBYH1', note: null, via: 'slack', at: at(25, 12) }];
  const w = log.weekOf('2026-11-25');
  assert.deepEqual(w, { from: '2026-11-23', to: '2026-11-29' });
  const c = log.count(w.from, w.to, posts3, decisions3);
  assert.equal(c.drafts, 2);
  assert.equal(c.originals, 1);
  assert.equal(c.rewrites, 1);
  assert.equal(c.platform_drafts, 3);
  assert.equal(c.blocked_by_human, 1);
  assert.equal(c.approved_by_human, 1);
  assert.equal(c.human_edits_before_approval, 1, 'the engine\'s retag is not a human edit');
  assert.equal(c.went_live, 1);
  assert.equal(c.by_reviewer_retired, 1);
  assert.equal(c.test_drafts_left_out, 1);
  assert.equal(c.by_platform.x.blocked_by_human, 1);
  assert.equal(c.by_platform.linkedin.human_edits, 1);
  assert.deepEqual(c.by_approver, { 'Ahad (backup approver)': { approved: 1, blocked: 0 }, Jason: { approved: 0, blocked: 1 } });
  ok('the week: drafts, rewrites, blocked by a person, human edits, approvals, went live; reviewer and tests apart');

  assert.match(log.REVIEWER_NOTE, /retired on 26 Nov 2026/);
  ok('the log says plainly the AI reviewer path is gone');

  console.log(`\ntest:media-log: ${passed} checks passed`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
