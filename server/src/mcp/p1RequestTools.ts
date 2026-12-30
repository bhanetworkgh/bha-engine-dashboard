/** The P1 front door's two tools, Phase 1.1 (30 Dec 2026, 8KZ0). Rules: server/src/p1Request.ts. */
import * as p1 from '../p1Request';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export const readP1Requests: ToolDefinition = {
  name: 'read_p1_requests',
  description:
    'The P1 front door requests: which builder opened one, on which loop, before the work or late, confirmed or still waiting, with counts per builder. Use it to grade the front door or to answer "did X send a P1 request". Late means work landed on a covered loop with no request and Genie drafted one. Read only.',
  inputSchema: { type: 'object', properties: { loop_id: { type: 'string' }, builder_user_id: { type: 'string', description: 'Slack id.' }, since: { type: 'string', description: 'YYYY-MM-DD.' }, limit: { type: 'number', description: 'Default 20, at most 100.' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read P1 requests' },
  handler: async (args) => {
    const since = s(args.since);
    if (since && !/^\d{4}-\d{2}-\d{2}/.test(since)) return { ok: false, reason: 'bad_since', message: 'since is YYYY-MM-DD.' };
    return p1.read({ loop_id: s(args.loop_id).toUpperCase() || undefined, builder: s(args.builder_user_id) || undefined, since: since || undefined, limit: Number(args.limit) || undefined });
  },
};

export const draftP1Request: ToolDefinition = {
  name: 'draft_p1_request',
  description:
    `Write a builder's P1 request for them. Use it when a builder says they are starting, or reports, work on one of the front door's loops (${p1.COVERED.map((x) => x.split('-').pop()).join(', ')}) and has not sent a P1 REQUEST. Never ask them to type the eight fields: take them from their message and the loop. The dashboard fills the owner and the due date from the loop, posts the draft in their thread, and logs it on the loop once they reply "confirm" with its last four. Do not log the P1 REQUEST yourself and do not repeat the draft in your reply: say it is waiting for their confirm and give the link. If claim or evidence_required is not in what they said, ask for that one thing. It records a request, it approves nothing. already_requested means one from the last seven days covers it. dry_run returns the draft and posts nothing.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'LOOP-… in full.' },
      builder_user_id: { type: 'string', description: 'Slack id of the builder doing the work.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person who wrote the message.' },
      change_type: { type: 'string', enum: [...p1.CHANGE_TYPES], description: 'code_change: code, a workflow, firmware or a live setting. doctrine_change: an SOP, gate or rule. reporting: a status, measurement, parts rows, handover or test result.' },
      claim: { type: 'string', description: 'One sentence, in their words: what is or will be true.' },
      evidence_required: { type: 'string', description: 'What the record must show, and who owes it.' },
      decision_required: { type: 'string', description: '"no", or "yes, by <name>".' },
      due_date: { type: 'string', description: 'Only a date they gave. Left out, the loop\'s own is used.' },
      source_link: { type: 'string', description: 'The Slack link of their message.' },
      dry_run: { type: 'boolean' },
    },
    required: ['loop_id', 'builder_user_id', 'requester_user_id', 'change_type', 'claim', 'evidence_required', 'decision_required', 'source_link'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Draft a P1 request for a builder' },
  handler: async (args, deps) => {
    const requester = s(args.requester_user_id);
    if (!/^[UW][A-Z0-9]{6,}$/.test(requester)) return { ok: false, reason: 'requester_required', message: '"requester_user_id" must be the Slack id (U…) of the person who wrote the message. Nothing was posted.' };
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'draft_p1_request', args, access: deps.access, kind: 'loops', requester, dry_run: dry });
    try {
      const r = await p1.draft({
        loop_id: s(args.loop_id).toUpperCase(), builder: s(args.builder_user_id), change_type: s(args.change_type) as p1.ChangeType, claim: s(args.claim),
        evidence_required: s(args.evidence_required), decision_required: s(args.decision_required), due_date: s(args.due_date), source_link: s(args.source_link),
      }, { dry });
      await auditClose(audit, { outcome: dry ? 'dry_run' : r.posted ? 'posted' : 'refused', natural_id: s(args.loop_id).toUpperCase(), detail: r.posted ? r.link : `${r.reason}: ${r.message.slice(0, 600)}` });
      return { ...r, audit_id: audit };
    } catch (e) {
      await auditClose(audit, { outcome: 'failed', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};

export const P1_REQUEST_READ_TOOLS: ToolDefinition[] = [readP1Requests];
export const P1_REQUEST_WRITE_TOOLS: ToolDefinition[] = [draftP1Request];
