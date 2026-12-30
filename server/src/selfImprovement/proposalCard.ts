/**
 * Self-Improvement Twin v1 proposal card (20 Dec 2026, Destiny; LOOP-1797795131792-7YOS). A Self-Improvement proposal is
 * shown in the asker's own thread with Accept, Reject and Modify. Slack allows a text input only inside a modal, so Reject
 * and Modify open a modal with the why field (Accept's why is optional and asked for the same way); the modal's submission
 * becomes one decision through `decisionFromView`, then `submitDecision` writes the si_decisions row and the
 * record_build_outcome answer. All builders are pure; `post` takes the Slack caller as an argument so no test touches Slack.
 *
 * NOT wired in v1: Slack's interactivity request reaches Bays — Front Door in n8n, which is not changed in this phase
 * (proposals only, no n8n execution). Until it forwards si_* actions here, a decision arrives through the write tool
 * `record_si_decision`, which runs the same `submitDecision`.
 */
import * as store from './decisionStore';
import * as outcome from './buildOutcome';
import type { Queryable } from '../pg';
import { query } from '../pg';

export const ACTION_IDS = { accept: 'si_accept', reject: 'si_reject', modify: 'si_modify' } as const;
export const WHY_MODAL = 'si_decision_why';

export interface Proposal {
  proposal_id: string;
  title: string;
  summary: string;
  asker_slack_id: string;
  channel_id: string;
  thread_ts: string;
  gate_id?: string | null;
  spec_text?: string | null;
}

const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);

/** Pure. The card's blocks: what is proposed, then Accept, Reject, Modify. Every button carries the proposal id. */
export function buildCard(p: Proposal) {
  const text = `Self-Improvement proposal ${p.proposal_id}: ${clip(p.title, 150)}`;
  const blocks: unknown[] = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${text}*\n${clip(p.summary, 2400)}` } },
    ...(p.spec_text ? [{ type: 'section', text: { type: 'mrkdwn', text: '```' + clip(p.spec_text, 2400).replace(/```/g, "'''") + '```' } }] : []),
    {
      type: 'actions',
      block_id: `si:${p.proposal_id}`,
      elements: [
        { type: 'button', action_id: ACTION_IDS.accept, style: 'primary', text: { type: 'plain_text', text: 'Accept' }, value: p.proposal_id },
        { type: 'button', action_id: ACTION_IDS.reject, style: 'danger', text: { type: 'plain_text', text: 'Reject' }, value: p.proposal_id },
        { type: 'button', action_id: ACTION_IDS.modify, text: { type: 'plain_text', text: 'Modify' }, value: p.proposal_id },
      ],
    },
    { type: 'context', elements: [{ type: 'mrkdwn', text: 'Reject and Modify ask for your why. Every answer is recorded for the Self-Improvement Twin. Proposal only: nothing runs.' }] },
  ];
  return { text, blocks };
}

/** Pure. The pop-up: a why field always, and the changed text for Modify. */
export function buildModal(action: store.SiAction, p: { proposal_id: string; channel_id?: string; thread_ts?: string; gate_id?: string | null; before_text?: string | null }) {
  const blocks: unknown[] = [
    { type: 'input', block_id: 'why', optional: action === 'accept', label: { type: 'plain_text', text: action === 'accept' ? 'Why accept? (optional)' : action === 'reject' ? 'Why reject?' : 'Why change it?' }, element: { type: 'plain_text_input', action_id: 'why_text', multiline: true, max_length: 2000 } },
  ];
  if (action === 'modify') blocks.push({ type: 'input', block_id: 'after', label: { type: 'plain_text', text: 'The proposal as you want it' }, element: { type: 'plain_text_input', action_id: 'after_text', multiline: true, max_length: 3000, initial_value: clip(p.before_text, 3000) || undefined } });
  return {
    type: 'modal',
    callback_id: WHY_MODAL,
    private_metadata: [action, p.proposal_id, p.channel_id ?? '', p.thread_ts ?? '', p.gate_id ?? ''].join('|'),
    title: { type: 'plain_text', text: `${action[0].toUpperCase()}${action.slice(1)} proposal` },
    submit: { type: 'plain_text', text: action[0].toUpperCase() + action.slice(1) },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks,
  };
}

/** Pure. A view_submission payload to a decision input plus the gate it answers. */
export function decisionFromView(view: { private_metadata?: string; state?: { values?: Record<string, Record<string, { value?: string | null }>> } }, userId: string) {
  const [action, proposal_id, channel_id, thread_ts, gate_id] = String(view.private_metadata ?? '').split('|');
  const v = view.state?.values ?? {};
  return { input: { proposal_id, asker_slack_id: userId, thread_ts: thread_ts || null, action, why: v.why?.why_text?.value ?? null, after_text: v.after?.after_text?.value ?? null }, channel_id: channel_id || null, gate_id: gate_id || null };
}

/** Pure. The proposal id and action a card button press names, or null for any other action. */
export function actionFromButton(action_id: string, value: string): { action: store.SiAction; proposal_id: string } | null {
  const hit = (Object.entries(ACTION_IDS) as Array<[store.SiAction, string]>).find(([, id]) => id === action_id);
  return hit && value ? { action: hit[0], proposal_id: value } : null;
}

export type Submitted = { ok: true; decision: store.DecisionRow; written: boolean; duplicate: boolean; write_back: outcome.WriteBack } | { ok: false; reason: string; message: string };

/** One decision: the si_decisions row first (it is the Twin's record), then the record_build_outcome answer. */
export async function submitDecision(input: store.DecisionInput, gate_id: string | null, opts: { category?: string | null; usefulness_rating?: number | null; outcomeFn?: outcome.OutcomeFn } = {}, db: Queryable = { query } as Queryable): Promise<Submitted> {
  const rec = await store.record(input, db);
  if (!rec.ok) return { ok: false, reason: rec.reason, message: rec.message };
  const wb = await outcome.writeBack(rec.row, gate_id, opts, db, opts.outcomeFn);
  return { ok: true, decision: rec.row, written: rec.written, duplicate: rec.duplicate, write_back: wb };
}

/** Posts the card in the asker's thread. `slackCall` is slack.botCall in production. */
export async function post(p: Proposal, slackCall: (method: string, body: Record<string, unknown>) => Promise<{ ok?: boolean; error?: string; ts?: string }>) {
  const card = buildCard(p);
  const r = await slackCall('chat.postMessage', { channel: p.channel_id, thread_ts: p.thread_ts, text: card.text, blocks: card.blocks });
  if (r.ok) return { ok: true as const, ts: r.ts ?? null };
  const error = r.error ?? 'unknown';
  // The card posts as the Bays bot, not as whoever asked: "channel_not_found" alone read as the asking agent being absent.
  const why = error === 'channel_not_found' || error === 'not_in_channel'
    ? ` The card is posted by the Bays bot, and the Bays bot is not in channel ${p.channel_id} (or that id is wrong). This says nothing about the agent that asked. Someone in the channel can add Bays with /invite, then send this again.`
    : '';
  return { ok: false as const, reason: 'slack_refused', message: `Slack refused the card: ${error}.${why}` };
}
