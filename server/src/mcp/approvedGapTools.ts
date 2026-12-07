/**
 * Approved logs still missing parts (7 Dec 2026, Destiny — Jason in C0AUKTND199 1796668875.416499). ../approvedGaps.ts
 * holds the rules. read_approved_gaps: read, both connections, Bays' and so Genie's scope. chase_approved_gaps: write
 * connection, no agent's scope, Destiny or Jason, a preview unless dry_run is false.
 */
import * as gaps from '../approvedGaps';
import * as approvals from '../approvals';
import { auditClose, auditOpen } from './writeTools';
import { currentAgent } from './caller';
import type { ToolDefinition } from './tools';

export const readApprovedGaps: ToolDefinition = {
  name: 'read_approved_gaps',
  description: `Every approved Codex log still missing parts it lacked at approval ("approved but missing required fields"), with counts by builder and each log's state: not_asked, asked (the builder was asked and has not answered), no_answer (asked over ${gaps.RULE.give_up_after_d} days ago, never answered) or resolved. Answers with the exact filter it uses, so quote it when asked how the count is made. Reads only.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Approved logs still missing parts' },
  handler: async () => gaps.report(),
};

export const chaseApprovedGaps: ToolDefinition = {
  name: 'chase_approved_gaps',
  description: `Chase the backlog of logs approved with missing parts before ${gaps.RULE.since.slice(0, 10)}: one message per builder in their log channel, as Bays, listing only that builder's missing parts by log number and date. Replies in that thread are saved on the logs they name; one reminder after ${gaps.RULE.remind_after_h} hours, nothing after ${gaps.RULE.give_up_after_d} days. No new cards, no pay change. A preview unless dry_run is false. Destiny or Jason only. builder_user_id narrows it to one builder.`,
  inputSchema: {
    type: 'object',
    properties: {
      requester_user_id: { type: 'string' },
      builder_user_id: { type: 'string' },
      dry_run: { type: 'boolean', description: 'Default true: shows each message and sends nothing.' },
    },
    required: ['requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Chase approved logs missing parts' },
  handler: async (args, deps) => {
    const requester = String(args.requester_user_id ?? '');
    const dry = args.dry_run !== false;
    const audit = await auditOpen({ tool: 'chase_approved_gaps', args, access: deps.access, kind: 'codex', requester, dry_run: dry });
    if (deps.agent || currentAgent() || !approvals.APPROVERS.includes(requester)) {
      await auditClose(audit, { outcome: 'refused', detail: 'not_permitted' });
      return { ok: false, reason: 'not_permitted', message: 'Destiny or Jason, on the connector. Nothing was sent.', audit_id: audit };
    }
    const r = await gaps.chaseBacklog({ builder_user_id: args.builder_user_id, dry_run: dry });
    await auditClose(audit, { outcome: dry ? 'dry_run' : r.ok ? 'applied' : 'failed', detail: `${r.builders} builder(s), ${r.logs} log(s)` });
    return { ...r, audit_id: audit };
  },
};

export const APPROVED_GAP_READ_TOOLS: ToolDefinition[] = [readApprovedGaps];
export const APPROVED_GAP_WRITE_TOOLS: ToolDefinition[] = [chaseApprovedGaps];
