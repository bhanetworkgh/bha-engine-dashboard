/**
 * Self-Improvement Twin v1 over MCP (20 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797785861.572699, LOOP-1797795131792-7YOS).
 * ../selfImprovement/* holds the rules.
 *   read_si_decisions       read, both connections: the decisions and the proposal hit-rate (SIT-SELF-002).
 *   record_si_decision      write connection, Bays' and so Genie's scope: one accept / reject / modify with its why, written to
 *                           si_decisions and answered on the build gate with record_build_outcome's values.
 *   post_si_proposal_card   write connection, Bays' and so Genie's scope: the Accept / Reject / Modify card in the asker's thread.
 * Proposals only: nothing here runs an n8n workflow.
 */
import * as store from '../selfImprovement/decisionStore';
import * as card from '../selfImprovement/proposalCard';
import { repaint } from '../selfImprovement/cardClicks';
import * as slack from '../slack';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';
const sv = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

export const readSiDecisions: ToolDefinition = {
  name: 'read_si_decisions',
  description: 'The Self-Improvement Twin decision store: every accept, reject or modify on a Self-Improvement proposal with its why, newest first, and the proposal hit-rate (accept + modify share of decided proposals, per UTC week it was decided) and changed rate (modify share of those accepted) that SIT-SELF-002 reads. awaiting names every proposal put to a person that has no decision yet: never count one as accepted. decided_at and source_link, where present, are when and where the person decided, for a decision made before the store existed. Filter by proposal_id or action. Read only.',
  inputSchema: { type: 'object', properties: { proposal_id: { type: 'string' }, action: { type: 'string', enum: [...store.ACTIONS] }, limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read Self-Improvement decisions' },
  handler: async (args) => {
    const [l, h] = await Promise.all([store.list({ proposal_id: sv(args.proposal_id, 80) || null, action: sv(args.action, 10) || null, limit: Number(args.limit) || 20 }), store.readHitRate()]);
    return { ...l, hit_rate: { weeks: h.weeks, overall: h.overall }, awaiting: h.awaiting };
  },
};

export const recordSiDecision: ToolDefinition = {
  name: 'record_si_decision',
  description: 'Record the person\'s accept, reject or modify on a Self-Improvement proposal, with their why (required for reject and modify; modify also needs after_text, the proposal as they changed it). It writes one si_decisions row, then answers the proposal\'s build gate with record_build_outcome\'s values (accept = used / accepted, modify = used / modified, reject = not used / rejected) when gate_id is given. One proposal is decided once. Use the words the person wrote: never invent a why. asker_slack_id is the person deciding, not you.',
  inputSchema: {
    type: 'object',
    properties: {
      proposal_id: { type: 'string' },
      asker_slack_id: { type: 'string', description: 'The Slack id of the person who decided.' },
      action: { type: 'string', enum: [...store.ACTIONS] },
      why: { type: 'string' },
      before_text: { type: 'string' },
      after_text: { type: 'string' },
      thread_ts: { type: 'string' },
      gate_id: { type: 'string', description: 'BG-... build gate the proposal started through; the answer is written back to it.' },
      not_used_category: { type: 'string', enum: ['missing_tool', 'trust', 'too_slow', 'ux', 'not_applicable', 'other'] },
      usefulness_rating: { type: 'integer', minimum: 1, maximum: 5 },
      dry_run: { type: 'boolean' },
    },
    required: ['proposal_id', 'asker_slack_id', 'action'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Record a Self-Improvement decision' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'record_si_decision', args, access: deps.access, kind: 'si_decisions', requester: sv(args.asker_slack_id, 40) || null, dry_run: dry });
    const input = { proposal_id: args.proposal_id, asker_slack_id: args.asker_slack_id, thread_ts: args.thread_ts, action: args.action, why: args.why, before_text: args.before_text, after_text: args.after_text };
    if (dry) {
      const c = store.check(input);
      await auditClose(audit, { outcome: 'dry_run', detail: c.ok ? c.decision.action : c.reason });
      return { ...(c.ok ? { ok: true, would_write: c.decision } : c), dry_run: true, audit_id: audit };
    }
    const r = await card.submitDecision(input, sv(args.gate_id, 40) || null, { category: sv(args.not_used_category, 20) || null, usefulness_rating: args.usefulness_rating == null ? null : Number(args.usefulness_rating) });
    await auditClose(audit, { outcome: r.ok ? (r.written ? 'created' : 'unchanged') : 'refused', detail: r.ok ? `${r.decision.action} ${r.decision.decision_id}` : r.reason, natural_id: r.ok ? r.decision.proposal_id : null });
    // The posted card stops offering its buttons (1 Jan 2027: a decision recorded here left them up).
    return { ...r, ...(r.ok ? { card: await repaint(r.decision) } : {}), audit_id: audit };
  },
};

export const postSiProposalCard: ToolDefinition = {
  name: 'post_si_proposal_card',
  description: 'Post the Self-Improvement proposal card (Accept, Reject, Modify) in the asker\'s own Slack thread. Destiny or Jason as requester. Proposals only: the card runs nothing. A press on the card is recorded by itself (Reject and Modify open a why pop-up) and the card is rewritten as decided; record_si_decision is for an answer given in words. dry_run returns the card without posting.',
  inputSchema: {
    type: 'object',
    properties: {
      proposal_id: { type: 'string' }, title: { type: 'string' }, summary: { type: 'string' }, spec_text: { type: 'string' },
      asker_slack_id: { type: 'string' }, channel_id: { type: 'string' }, thread_ts: { type: 'string' }, gate_id: { type: 'string' },
      requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' },
    },
    required: ['proposal_id', 'title', 'summary', 'asker_slack_id', 'channel_id', 'thread_ts', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Post a Self-Improvement proposal card' },
  handler: async (args, deps) => {
    const requester = sv(args.requester_user_id, 40);
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'post_si_proposal_card', args, access: deps.access, kind: 'si_decisions', requester: requester || null, dry_run: dry });
    const refuse = async (reason: string, message: string) => { await auditClose(audit, { outcome: 'refused', detail: reason }); return { ok: false, reason, message, audit_id: audit }; };
    if (requester !== DESTINY && requester !== JASON) return refuse('not_permitted', 'Only Destiny or Jason can post a proposal card.');
    const p: card.Proposal = { proposal_id: sv(args.proposal_id, 80), title: sv(args.title, 200), summary: sv(args.summary, 3000), spec_text: sv(args.spec_text, 3000) || null, asker_slack_id: sv(args.asker_slack_id, 40), channel_id: sv(args.channel_id, 40), thread_ts: sv(args.thread_ts, 40), gate_id: sv(args.gate_id, 40) || null };
    const c = store.check({ proposal_id: p.proposal_id, asker_slack_id: p.asker_slack_id, action: 'accept' });
    if (!c.ok) return refuse(c.reason, c.message);
    if (!/^[CG][A-Z0-9]{8,}$/.test(p.channel_id) || !/^\d+\.\d+$/.test(p.thread_ts)) return refuse('bad_thread', 'channel_id (C... or G...) and thread_ts (1234567890.123456) are required: the card goes in the asker\'s thread.');
    if (dry) { await auditClose(audit, { outcome: 'dry_run', detail: p.proposal_id }); return { ok: true, dry_run: true, card: card.buildCard(p), audit_id: audit }; }
    const r = await card.post(p, (m, b) => slack.botCall(m, b) as Promise<{ ok?: boolean; error?: string; ts?: string }>);
    // The card is out either way; a proposal the store could not remember is said, never swallowed.
    let registered = false;
    if (r.ok) try { await store.propose({ proposal_id: p.proposal_id, decider_slack_id: p.asker_slack_id, source_link: r.ts ? `https://bayshorizonnetwork.slack.com/archives/${p.channel_id}/p${r.ts.replace('.', '')}` : null }); registered = true; } catch (e) { console.error('[si] proposal not registered', p.proposal_id, e); }
    await auditClose(audit, { outcome: r.ok ? 'created' : 'refused', detail: r.ok ? `ts ${r.ts}` : r.reason, natural_id: p.proposal_id });
    return { ...r, registered, audit_id: audit };
  },
};

export const SI_READ_TOOLS: ToolDefinition[] = [readSiDecisions];
export const SI_WRITE_TOOLS: ToolDefinition[] = [recordSiDecision, postSiProposalCard];
