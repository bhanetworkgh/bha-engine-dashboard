/**
 * A press on the Self-Improvement proposal card, and the card saying it was decided (1 Jan 2027, Destiny: Accept was
 * pressed on MEDIA-CARD-COMPLETENESS-001 and nothing happened, and a decision recorded by a tool left the buttons up).
 * n8n's Bays — Front Door checks Slack's signature and sends si_* presses and the why pop-up here through Bays —
 * Approval Decision. Accept is recorded at once; Reject and Modify open the pop-up. Only the person the proposal was put
 * to, Destiny or Jason decides. Every decision, from a press or a tool, rewrites the card without its buttons.
 */
import * as card from './proposalCard';
import * as store from './decisionStore';
import * as slack from '../slack';
import { query } from '../pg';
import type { Queryable } from '../pg';

const DECIDERS = ['U0AEW3TBYH1', 'U0A9V97949F'];
export type SlackCall = (method: string, body: Record<string, unknown>, as?: 'json' | 'form') => Promise<{ ok?: boolean; error?: string; [k: string]: unknown }>;
const live: SlackCall = (m, b, as) => slack.botCall(m, b, as);

type Block = { type?: string; [k: string]: unknown };
const SAID = { accept: 'Accepted', reject: 'Rejected', modify: 'Modified and accepted' } as const;

/** Pure. The card's words as they stand, its buttons and hint replaced by who decided and when. */
export function decidedBlocks(blocks: Block[], row: { action: store.SiAction; asker_slack_id: string; why?: string | null; created_at: string | Date; decided_at?: string | Date | null }): Block[] {
  const at = new Date(row.decided_at ?? row.created_at);
  const unix = Math.floor(at.getTime() / 1000);
  const why = row.why ? `\nWhy: ${row.why.slice(0, 600)}` : '';
  return [
    ...blocks.filter((b) => b.type !== 'actions' && b.type !== 'context'),
    { type: 'context', elements: [{ type: 'mrkdwn', text: `*${SAID[row.action]}* by <@${row.asker_slack_id}> on <!date^${unix}^{date_short_pretty} at {time}|${at.toISOString().slice(0, 16).replace('T', ' ')} UTC>. Recorded for the Self-Improvement Twin.${why}` }] },
  ];
}

/** Pure. A Slack permalink to its channel and message ts. */
export function fromLink(link: string | null | undefined): { channel: string; ts: string } | null {
  const m = /\/archives\/([CG][A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(String(link ?? ''));
  return m ? { channel: m[1], ts: `${m[2]}.${m[3]}` } : null;
}

async function proposal(proposal_id: string, db: Queryable) {
  const r = await db.query<{ decider_slack_id: string | null; source_link: string | null }>(`SELECT decider_slack_id, source_link FROM si_proposals WHERE proposal_id = $1`, [proposal_id]);
  return r.rows[0] ?? null;
}

export type Repaint = { ok: true } | { ok: false; reason: string };

/** Rewrites the posted card as decided. Never throws: a card that cannot be rewritten never undoes the decision. */
export async function repaint(row: store.DecisionRow, slackCall: SlackCall = live, db: Queryable = { query } as Queryable): Promise<Repaint> {
  try {
    const at = fromLink((await proposal(row.proposal_id, db))?.source_link);
    if (!at) return { ok: false, reason: 'no card link is held for this proposal' };
    const read = await slackCall('conversations.replies', { channel: at.channel, ts: row.thread_ts || at.ts, oldest: at.ts, latest: at.ts, inclusive: true, limit: 2 }, 'form');
    if (!read.ok) return { ok: false, reason: `Slack would not read the card: ${read.error}` };
    const msg = ((read.messages as Array<{ ts?: string; text?: string; blocks?: Block[] }>) ?? []).find((m) => m.ts === at.ts);
    if (!msg?.blocks) return { ok: false, reason: 'the card was not found in its thread' };
    const up = await slackCall('chat.update', { channel: at.channel, ts: at.ts, text: msg.text ?? `Self-Improvement proposal ${row.proposal_id}`, blocks: decidedBlocks(msg.blocks, row) });
    return up.ok ? { ok: true } : { ok: false, reason: `Slack refused the rewrite: ${up.error}` };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export interface Press {
  action_id?: unknown; value?: unknown; user_id?: unknown; channel_id?: unknown; message_ts?: unknown; trigger_id?: unknown;
  view?: { private_metadata?: string; state?: { values?: Record<string, Record<string, { value?: string | null }>> } } | null;
}
export interface Answer { status: number; body: { ok: boolean; reason?: string; message?: string; raise?: boolean; [k: string]: unknown } }

/** One press or pop-up submission. `slackCall`, `db` and `submit` are passed by a test only. */
export async function click(p: Press, slackCall: SlackCall = live, db: Queryable = { query } as Queryable, submit: typeof card.submitDecision = card.submitDecision): Promise<Answer> {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const user = s(p.user_id);
  const action_id = s(p.action_id);
  const modal = action_id === card.WHY_MODAL;
  const from = modal ? card.decisionFromView(p.view ?? {}, user) : null;
  const [value, gate] = s(p.value).split('|');
  const button = modal ? null : card.actionFromButton(action_id, value);
  const proposal_id = from ? from.input.proposal_id : button?.proposal_id ?? '';
  if (!user || !proposal_id || (!modal && !button)) return { status: 422, body: { ok: false, raise: true, reason: 'unreadable', message: `A Self-Improvement press could not be read (action ${action_id || 'missing'}). Nothing was decided.` } };

  const channel = (from?.channel_id ?? s(p.channel_id)) || null;
  const held = await proposal(proposal_id, db);
  const thread = from?.input.thread_ts ?? null;
  const tell = async (text: string) => { if (channel) await slackCall('chat.postEphemeral', { channel, user, thread_ts: thread ?? fromLink(held?.source_link)?.ts, text }); };
  if (![...DECIDERS, held?.decider_slack_id].includes(user)) {
    await tell(`Only the person ${proposal_id} was put to, Destiny or Jason can decide it. Nothing was changed.`);
    return { status: 200, body: { ok: false, reason: 'not_permitted' } };
  }

  if (button && button.action !== 'accept') {
    const m = card.buildModal(button.action, { proposal_id, channel_id: channel ?? undefined, thread_ts: fromLink(held?.source_link)?.ts, gate_id: gate || null });
    const r = await slackCall('views.open', { trigger_id: s(p.trigger_id), view: m });
    if (!r.ok) { await tell(`The pop-up for ${button.action} did not open (${r.error}). Press the button again.`); return { status: 200, body: { ok: false, raise: true, reason: 'popup_failed', message: `views.open refused: ${r.error}` } }; }
    return { status: 200, body: { ok: true, reason: 'popup_opened' } };
  }

  // The pop-up carries the thread; a button press does not, so the card's own link stands in for reading it back.
  const input = from ? from.input : { proposal_id, asker_slack_id: user, thread_ts: s(p.message_ts) && channel ? await threadOf(channel, s(p.message_ts), slackCall) : null, action: 'accept', why: null };
  const r = await submit(input, (from ? from.gate_id : gate || null), {}, db);
  if (!r.ok) {
    const prior = await store.get(proposal_id, db);
    if (prior) await repaint(prior, slackCall, db);
    await tell(r.message);
    return { status: 200, body: { ok: false, reason: r.reason, message: r.message } };
  }
  const painted = await repaint(r.decision, slackCall, db);
  if (!painted.ok) return { status: 200, body: { ok: true, raise: true, reason: 'card_not_rewritten', message: `${proposal_id} is recorded (${r.decision.action}) but its card still shows buttons: ${painted.reason}`, decision_id: r.decision.decision_id } };
  return { status: 200, body: { ok: true, reason: r.written ? 'recorded' : 'already_recorded', decision_id: r.decision.decision_id } };
}

/** The thread a message sits in, so the repaint can read it back. Null when Slack will not say. */
async function threadOf(channel: string, ts: string, slackCall: SlackCall): Promise<string | null> {
  const r = await slackCall('conversations.replies', { channel, ts, limit: 1 }, 'form');
  const m = ((r.messages as Array<{ ts?: string; thread_ts?: string }>) ?? [])[0];
  return r.ok && m ? m.thread_ts ?? m.ts ?? null : null;
}
