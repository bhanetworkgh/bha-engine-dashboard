/**
 * reject_approval (7 Dec 2026, Destiny — Jason in C0CPX8TMR1B 1796655595.458059: "apr_reject(apr_id, reason) tool
 * for Jason/Destiny"). Write connection, in Bays' and so Genie's scope, intent-checked.
 *
 * Denies one engine approval card (APR-…) with a written reason, through approvals.decide, the function the card's
 * Deny button reaches: the same one-statement claim, the card rewritten without its buttons and showing the reason,
 * the asker told where they asked, one approval_decided event. Nothing the card held is run. Only Destiny or Jason
 * may be the requester, checked in approvals.decide. A Genie change request (GAP-…) is denied on Genie's own card.
 */
import * as approvals from '../approvals';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const MIN_REASON = 8;

export const rejectApproval: ToolDefinition = {
  name: 'reject_approval',
  description: `Deny one engine approval card (APR-...) with a written reason, the card's own Deny: nothing it held is run, the card is rewritten without its buttons and shows the reason, and the asker is told. Only when Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) asks, in this conversation: pass them as requester_user_id; anyone else is refused and nothing changes. reason is required (${MIN_REASON} characters or more), in their words. An approval already decided or expired is refused and named. A Genie change request (GAP-...) is not an engine approval: it is denied on Genie's own card. Audited on engine_mcp_writes (kind approvals).`,
  inputSchema: {
    type: 'object',
    properties: {
      approval_id: { type: 'string', description: 'APR-...' },
      reason: { type: 'string', description: 'Why it is rejected, in the requester\'s words.' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason, the person who asked.' },
      channel_id: { type: 'string' },
      thread_ts: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['approval_id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Reject an approval card' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const id = typeof args.approval_id === 'string' ? args.approval_id.trim() : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
    const audit = await auditOpen({ tool: 'reject_approval', args, access: deps.access, kind: 'approvals', requester: requester || null, dry_run: dry });
    const refuse = async (code: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: code });
      return { ok: false, reason: code, message, audit_id: audit };
    };
    if (!/^APR-\d{10,}-[A-Z0-9]{4}$/.test(id)) return refuse(/^GAP-/.test(id) ? 'genie_request' : 'bad_id', /^GAP-/.test(id) ? `${id} is a Genie change request; deny it on Genie's own card.` : 'approval_id is an engine approval id, APR-<ms>-<4>.');
    if (!approvals.APPROVERS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can reject an approval. Nothing was changed.');
    if (reason.length < MIN_REASON) return refuse('reason_required', `A reason of ${MIN_REASON} characters or more is required. Nothing was changed.`);
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: id });
      return { ok: true, dry_run: true, would: `deny ${id} as ${requester} with the reason given`, audit_id: audit };
    }
    try {
      const r = await approvals.decide({ approval_id: id, user_id: requester, decision: 'deny', why: reason, channel_id: typeof args.channel_id === 'string' ? args.channel_id : null });
      const body = r.body as Record<string, unknown>;
      await auditClose(audit, { outcome: body.ok === true ? 'applied' : 'refused', detail: String(body.ok === true ? `${id} denied` : body.reason) });
      return { ...body, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

export const APPROVAL_WRITE_TOOLS: ToolDefinition[] = [rejectApproval];
