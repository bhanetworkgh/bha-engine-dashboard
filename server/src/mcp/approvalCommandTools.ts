/**
 * The governed approval commands' tools (30 Dec 2026, Destiny; Jason in C0CMPB01EQN). The rules are in
 * ../approvalCommands.ts: the server reads the Slack message itself, so these take a link and nothing an agent could
 * turn into an approval.
 */
import * as ac from '../approvalCommands';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const applyApprovalCommand: ToolDefinition = {
  name: 'apply_approval_command',
  description: `Apply the governed approval command in one Slack message. Use it whenever Jason or Destiny approves, accepts or doctrinizes something, with message_link = the link of THAT message. The commands are ${ac.COMMANDS.join(', ')}. The message opens with the command word, then one field per line: loop_id, card_id, gleaning_id, milestone_id (those that apply), expected_status, new_status (${ac.STATES.join(', ')}), constraints, gates, why, and evidence (an EV- id) for DOCTRINIZED. APPROVE_ARCHITECTURE takes loop_id and/or card_id; SET_DOCTRINE_STATUS takes gleaning_id and the loop_id or card_id that holds it; APPROVE_MILESTONE_PATH takes milestone_id and loop_id, plus card_id and gleaning_id where they apply. The server reads the message from Slack and takes the approver from its author; every target must stand at expected_status or nothing is written. Report the answer's message exactly as it is, written or refused. An acceptance written as ordinary sentences changes nothing: answer "${ac.NO_CHANGE}" and give the command they could send. Never write an approval with update_record or a decision_log line instead. dry_run checks and writes nothing.`,
  inputSchema: {
    type: 'object',
    properties: { message_link: { type: 'string' }, dry_run: { type: 'boolean' } },
    required: ['message_link'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Apply an approval command' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'apply_approval_command', args, access: deps.access, kind: 'approvals', requester: null, dry_run: dry });
    const r = await ac.apply({ link: String(args.message_link ?? ''), dry_run: dry, auditId: audit });
    await auditClose(audit, { outcome: !r.ok ? 'refused' : dry ? 'dry_run' : r.already_applied ? 'unchanged' : 'updated', detail: r.ok ? r.message : r.reason, natural_id: r.ok ? r.command_id : undefined });
    return { ...r, written: r.ok && !dry && !r.already_applied, audit_id: audit };
  },
};

export const readApprovalState: ToolDefinition = {
  name: 'read_approval_state',
  description: 'What has been approved by governed command: the Architecture Status of loops and cards, each research gleaning\'s doctrine status, milestone approval status, and the commands applied, each PROPOSAL, APPROVED_NOT_IMPLEMENTED or DOCTRINIZED. id narrows it to one LOOP-, CARD-, RG- or MS- id; anything not listed is still a PROPOSAL. Read only.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read approval state' },
  handler: async (args) => ac.state(typeof args.id === 'string' ? args.id : null),
};
