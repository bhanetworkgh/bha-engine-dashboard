/**
 * Condition-sliced pay holds over MCP (31 Dec 2026; the rules are ../payHold.ts).
 *
 * `evaluate_pay_holds` reads and writes nothing. `set_pay_hold_writer` takes only a Slack message link: the server
 * reads the message and its author decides. `slice_pay_hold` and `decide_pay_hold_condition` are refused on any agent
 * token.
 */
import * as payHold from '../payHold';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition, ToolDeps } from './tools';

const str = (args: Record<string, unknown>, key: string): string => (typeof args[key] === 'string' ? (args[key] as string).trim() : '');

async function audited(tool: string, args: Record<string, unknown>, deps: ToolDeps, personOnly: boolean, run: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const dry = args.dry_run === true;
  const audit = await auditOpen({ tool, args, access: deps.access, kind: 'pay_sessions', requester: str(args, 'requester_user_id') || null, dry_run: dry });
  if (personOnly && deps.agent) {
    const message = `An agent (${deps.agent}) may not change a pay hold: Destiny or Jason does.`;
    await auditClose(audit, { outcome: 'refused', detail: `agent_not_permitted: ${message}` });
    return { ok: false, written: false, reason: 'agent_not_permitted', message, audit_id: audit };
  }
  try {
    const r = await run();
    await auditClose(audit, { outcome: dry ? 'dry_run' : 'updated', detail: String(r.message ?? tool).slice(0, 500) });
    return { ok: true, ...r, audit_id: audit };
  } catch (e) {
    const reason = e instanceof payHold.PayHoldError ? e.reason : 'error';
    const message = e instanceof Error ? e.message : String(e);
    await auditClose(audit, { outcome: reason === 'error' ? 'failed' : 'refused', detail: `${reason}: ${message}` });
    return { ok: false, written: false, reason, message: `${message} Nothing was changed.`, raise: reason === 'error', audit_id: audit };
  }
}

const evaluateTool: ToolDefinition = {
  name: 'evaluate_pay_holds',
  description:
    'Condition-sliced pay holds, judged now, in shares of a day (no money). For each sliced hold: every condition with its state (OPEN, MET, AWAITING_DECISION, WAIVED, UNKNOWN), why, the proof that met it, its share, and what is missing; met_but_still_held is the first batch a person would review before the writer is on; composite_holds_not_sliced lists other holds with more than one part. Says whether the mode is shadow or writer_on. Reads only: it moves no balance. Never say a share was released unless released_share is set.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Judge pay holds (shadow)' },
  handler: async () => ({ ok: true, ...(await payHold.evaluate()) }),
};

const writerTool: ToolDefinition = {
  name: 'set_pay_hold_writer',
  description: `Turn the pay-hold writer on or off from the Slack message that says so. message_link is the link of THAT message. A line reading ${payHold.ON_LINE} turns it on and only Jason's message counts; ${payHold.OFF_LINE} turns it off (Jason or Destiny). The server reads the message itself. Use it only when the person wrote that line; never suggest the writer is on unless the answer says so.`,
  inputSchema: { type: 'object', properties: { message_link: { type: 'string' } }, required: ['message_link'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Set the pay-hold writer' },
  handler: (args, deps) => audited('set_pay_hold_writer', args, deps, false, () => payHold.setWriter(str(args, 'message_link'))),
};

const sliceTool: ToolDefinition = {
  name: 'slice_pay_hold',
  description: 'Split one untouched held share into conditions, each {key, description, num, den, required_proof_type, linkage:{part, evidence_ids, must_mention?, loop_id?, depends_on?}}. The fractions must add to exactly 1, linkage.part must name each held part once, and every EV- id must be held. Moves no balance. Destiny or Jason (requester_user_id); refused on any agent token.',
  inputSchema: {
    type: 'object',
    properties: { codex_entry_id: { type: 'string' }, submission_id: { type: 'string' }, conditions: { type: 'array', items: { type: 'object' } }, reason: { type: 'string' }, requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' } },
    required: ['conditions', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Slice a pay hold' },
  handler: (args, deps) =>
    audited('slice_pay_hold', args, deps, true, () =>
      payHold.slice({ codex_entry_id: str(args, 'codex_entry_id'), submission_id: str(args, 'submission_id'), conditions: args.conditions as payHold.ConditionSpec[], by: str(args, 'requester_user_id'), reason: str(args, 'reason') }, { dry_run: args.dry_run === true })),
};

const decideTool: ToolDefinition = {
  name: 'decide_pay_hold_condition',
  description: "A person's call on one condition of a sliced hold: waive (its share then releases like a met one, only with the writer on) or clear_doctrine (it is judged on proof again). reason and proof_link (the message that records the decision) required. Destiny or Jason; refused on any agent token.",
  inputSchema: {
    type: 'object',
    properties: { hold_id: { type: 'string' }, key: { type: 'string' }, decision: { type: 'string', enum: ['waive', 'clear_doctrine'] }, reason: { type: 'string' }, proof_link: { type: 'string' }, requester_user_id: { type: 'string' } },
    required: ['hold_id', 'key', 'decision', 'reason', 'proof_link', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Decide a pay-hold condition' },
  handler: (args, deps) =>
    audited('decide_pay_hold_condition', args, deps, true, () =>
      payHold.decide({ hold_id: str(args, 'hold_id'), key: str(args, 'key'), decision: str(args, 'decision') as 'waive', by: str(args, 'requester_user_id'), reason: str(args, 'reason'), proof_link: str(args, 'proof_link') })),
};

export const PAY_HOLD_WRITE_TOOLS: ToolDefinition[] = [evaluateTool, writerTool, sliceTool, decideTool];
