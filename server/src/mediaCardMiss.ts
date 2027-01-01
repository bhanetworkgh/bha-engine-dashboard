/**
 * A Media Twin card that never reached review is a structured MISS (1 Jan 2027, Destiny; Jason's approval of
 * MEDIA-CARD-COMPLETENESS-001 in C0AFR4BH9UH 1798826028.413829, Builder gate BG-1798820935775-0PPT). On 1 Jan Slack
 * refused the CUYI LinkedIn card and nothing recorded it. Every five minutes:
 *   1. a platform with no card GRACE_MIN after its draft gets `miss` written on the draft;
 *   2. the steward is told with the Accept / Reject / Modify card in #bha-media-twin;
 *   3. accept or modify opens one loop for the change to the approval card workflow and links it on the miss;
 *      reject dismisses it with the why. Nothing changes a workflow by itself.
 */
import * as card from './selfImprovement/proposalCard';
import * as store from './selfImprovement/decisionStore';
import * as slack from './slack';
import * as timers from './timers';
import * as events from './events';
import { record } from './engineEvents';
import { noCardNote } from './mediaPosts';
import type { MediaPost, PlatformDraft } from './mediaPosts';
import { query, withTransaction } from './pg';
import { WRITE_TOOLS } from './mcp/writeTools';

const STEWARD = 'U0AEW3TBYH1';
const CHANNEL = process.env.MEDIA_TWIN_CHANNEL || 'C0AFR4BH9UH';
export const GATE = 'BG-1798820935775-0PPT';
const WORKFLOW = 'Media Twin — Approval Card (gsFnnxYz63oc4thE)';
export const GRACE_MIN = 20;
/** Drafts from before the route was built are not judged again; CUYI, the case it came from, is written once below. */
const SINCE = '2027-01-01T17:00:00';

export interface Miss {
  id: string;
  class: 'card_never_reached_review';
  detected_at: string;
  delivered_at?: string | null;
  steward: string;
  state: 'awaiting_steward' | 'accepted' | 'dismissed';
  gate_id: string;
  card_link?: string | null;
  posting_at?: string | null;
  decision_id?: string | null;
  proposal_id?: string | null;
  loop_id?: string | null;
  why?: string | null;
  source?: string | null;
}
type Draft = PlatformDraft & { miss?: Miss };
type Post = Pick<MediaPost, 'post_id' | 'status' | 'test' | 'created_at'> & { platforms: Partial<Record<string, Draft>> };

/** Pure. What this pass writes onto one draft's platforms: new misses, and misses whose card has since arrived. */
export function judge(post: Post, now: Date): Array<{ platform: string; miss: Miss }> {
  const out: Array<{ platform: string; miss: Miss }> = [];
  const age = (now.getTime() - Date.parse(post.created_at)) / 60_000;
  for (const [platform, d] of Object.entries(post.platforms)) {
    if (!d) continue;
    const id = `MEDIA-CARD-MISS-${post.post_id}-${platform}`;
    // A rewrite copies its parent's platforms, so only a miss bearing this draft's own id counts as recorded.
    const held = d.miss?.id === id || d.miss?.source ? d.miss : undefined;
    if (held) {
      if (!held.delivered_at && (d.slack_ts || d.posted_url)) out.push({ platform, miss: { ...held, delivered_at: now.toISOString() } });
    } else if (post.created_at >= SINCE && age >= GRACE_MIN && noCardNote(post, d)) {
      out.push({ platform, miss: { id, class: 'card_never_reached_review', detected_at: now.toISOString(), steward: STEWARD, state: 'awaiting_steward', gate_id: GATE } });
    }
  }
  return out;
}

const CUYI: Miss = {
  id: 'MEDIA-CARD-MISS-MTP-1798817628787-CUYI-linkedin', class: 'card_never_reached_review', detected_at: '2027-01-01T15:34:00.000Z',
  delivered_at: '2027-01-01T16:10:27.000Z', steward: STEWARD, state: 'accepted', gate_id: GATE, proposal_id: 'MEDIA-CARD-COMPLETENESS-001',
  decision_id: 'fb04d57f-efd3-4463-8a8d-52c7d2a484e5', source: 'n8n execution 194402: Slack refused the card, image download failed',
};

async function write(postId: string, platform: string, change: (d: Draft) => Miss | null): Promise<Miss | null> {
  return withTransaction(async (db) => {
    const r = await db.query<{ platforms: Record<string, Draft> }>(`SELECT platforms FROM engine_media_posts WHERE post_id = $1 FOR UPDATE`, [postId]);
    const d = r.rows[0]?.platforms?.[platform];
    const miss = d ? change(d) : null;
    if (!miss) return null;
    await db.query(`UPDATE engine_media_posts SET platforms = jsonb_set(platforms, ARRAY[$2::text, 'miss'], $3::jsonb), updated_at = now() WHERE post_id = $1`, [postId, platform, JSON.stringify(miss)]);
    events.changed('media_posts', postId, db);
    return miss;
  });
}

async function tell(postId: string, platform: string): Promise<void> {
  // Claimed on the draft before Slack, so two passes never post two cards.
  const miss = await write(postId, platform, (d) => (!d.miss || d.miss.card_link || (d.miss.posting_at && Date.now() - Date.parse(d.miss.posting_at) < 600_000) ? null : { ...d.miss, posting_at: new Date().toISOString() }));
  if (!miss) return;
  const c = card.buildCard({
    proposal_id: miss.id, asker_slack_id: STEWARD, channel_id: CHANNEL, thread_ts: '',
    title: `${platform} card for ${postId} never reached review`,
    summary: `<@${STEWARD}> the ${platform} draft of ${postId} has no review card ${GRACE_MIN} minutes after it was written, so nobody has been asked to approve it. Recorded on the draft as a MISS. Accept opens a loop to change ${WORKFLOW} so it cannot recur (Builder gate ${GATE}); Reject dismisses it with your why.`,
  });
  const r = await slack.botCall('chat.postMessage', { channel: CHANNEL, text: c.text, blocks: c.blocks });
  if (!r.ok) {
    await write(postId, platform, (d) => (d.miss ? { ...d.miss, posting_at: null } : null));
    throw new Error(`Slack refused the card for ${miss.id}: ${r.error}`);
  }
  const link = `https://bayshorizonnetwork.slack.com/archives/${CHANNEL}/p${String(r.ts).replace('.', '')}`;
  await store.propose({ proposal_id: miss.id, decider_slack_id: STEWARD, source_link: link });
  await write(postId, platform, (d) => (d.miss ? { ...d.miss, card_link: link, posting_at: null } : null));
}

async function openLoop(miss: Miss, change: string | null): Promise<string> {
  const held = await query<{ natural_id: string }>(`SELECT natural_id FROM engine_loops WHERE fields->>'miss_id' = $1 LIMIT 1`, [miss.id]);
  if (held.rows[0]) return held.rows[0].natural_id;
  const tool = WRITE_TOOLS.find((t) => t.name === 'create_record')!;
  const a = (await tool.handler({
    kind: 'loops', requester_user_id: STEWARD, confirmed_new: true,
    fields: {
      What: `Change ${WORKFLOW} so this miss cannot recur: ${miss.id}.${change ? ` The steward's wording: ${change.slice(0, 600)}` : ''}`,
      'Raised By': 'Media card miss route', 'Date Raised': new Date().toISOString(), lane_tag: 'MEDIA', Status: 'Open', working_builder: STEWARD,
      miss_id: miss.id, build_gate: miss.gate_id,
      not_a_build: 'A delivery fault in an existing workflow, to be corrected in that workflow.',
      'Closure Bar': 'The change is published with a test of the failure it corrects, and the card arrives on a real draft.',
    },
  }, { access: 'write' } as Parameters<typeof tool.handler>[1])) as { ok?: boolean; natural_id?: string; reason?: string; message?: string };
  if (!a.natural_id || a.ok === false) throw new Error(`loop not opened for ${miss.id}: ${a.reason ?? ''} ${a.message ?? ''}`);
  return a.natural_id;
}

async function settle(postId: string, platform: string, miss: Miss): Promise<void> {
  const d = await store.get(miss.id);
  if (!d) return;
  const accepted = d.action !== 'reject';
  const loop_id = accepted ? await openLoop(miss, d.after_text) : null;
  await write(postId, platform, (x) => (x.miss ? { ...x.miss, state: accepted ? 'accepted' : 'dismissed', decision_id: d.decision_id, proposal_id: d.proposal_id, loop_id, why: d.why } : null));
  await record({ event_type: 'media_card_miss_settled', subject_id: postId, lane: 'MEDIA', actor: d.asker_slack_id, source_ref: miss.card_link ?? null, detail: { miss_id: miss.id, platform, action: d.action, loop_id, gate_id: miss.gate_id }, dedupe_key: `media_card_miss_settled:${miss.id}` });
}

/** One pass. A failure on one miss is logged and raised in the pass's answer; the rest still run. */
export async function sweep(now = new Date()): Promise<{ recorded: string[]; failed: string[] }> {
  const recorded: string[] = [];
  const failed: string[] = [];
  await write('MTP-1798817628787-CUYI', 'linkedin', (d) => (d.miss ? null : CUYI));
  const r = await query<Post & { created_at: Date | string }>(
    `SELECT post_id, status, test, created_at, platforms FROM engine_media_posts
      WHERE NOT test AND (created_at >= $1 OR EXISTS (SELECT 1 FROM jsonb_each(platforms) x WHERE x.value->'miss'->>'state' = 'awaiting_steward'))`,
    [SINCE + 'Z'],
  );
  for (const row of r.rows) {
    const post: Post = { ...row, created_at: new Date(row.created_at).toISOString() };
    for (const j of judge(post, now)) {
      const opened = !post.platforms[j.platform]?.miss || post.platforms[j.platform]?.miss?.id !== j.miss.id;
      await write(post.post_id, j.platform, (d) => (opened ? j.miss : d.miss ? { ...d.miss, delivered_at: j.miss.delivered_at } : null));
      post.platforms[j.platform]!.miss = j.miss;
      if (opened) {
        recorded.push(j.miss.id);
        await record({ event_type: 'media_card_missed', subject_id: post.post_id, lane: 'MEDIA', actor: 'engine', source_ref: null, detail: { miss_id: j.miss.id, platform: j.platform, gate_id: GATE }, dedupe_key: `media_card_missed:${j.miss.id}` });
      }
    }
    for (const [platform, d] of Object.entries(post.platforms)) {
      if (d?.miss?.state !== 'awaiting_steward') continue;
      try {
        if (!d.miss.card_link) await tell(post.post_id, platform);
        else await settle(post.post_id, platform, d.miss);
      } catch (e) {
        failed.push(`${d.miss.id}: ${e instanceof Error ? e.message : String(e)}`);
        console.error('[media-card-miss]', d.miss.id, e);
      }
    }
  }
  return { recorded, failed };
}

export function startSweeping(): void {
  timers.every(() => void sweep().catch((e) => console.error('[media-card-miss] pass failed', e)), 5 * 60_000).unref?.();
}
