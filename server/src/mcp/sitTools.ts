/**
 * `check_sit_draft` (8 Dec 2026, Destiny; SIT-SELF-001, LOOP-1796547620895-DLT7): the Self-Improvement Twin's
 * compliance guard over MCP. The rules are ../sitCompliance.ts. It refuses a draft that names a forbidden item or
 * an executor who is not an active builder, and logs each refusal as a `sit_draft_refused` engine event. It
 * writes no record and changes no gate, Stage 1, relay, SOP or pay.
 */
import * as sit from '../sitCompliance';
import * as mirror from '../mirror';
import type { ToolDefinition } from './tools';

const draftSchema = {
  type: 'object',
  properties: {
    proposal_id: { type: 'string' },
    target_record_id: { type: 'string', description: 'The loop, watch, card or SOP the draft would change.' },
    proposed_change: { type: 'string', description: 'What the draft proposes, in its own words.' },
    executor: { type: 'string', description: 'Who would carry it out: a Slack id or name.' },
    action: { type: 'string', description: 'The tool the draft would call, when it names one.' },
  },
  required: ['target_record_id', 'proposed_change', 'executor'],
  additionalProperties: true,
};

export const checkSitDraft: ToolDefinition = {
  name: 'check_sit_draft',
  description:
    "SIT-SELF-001 compliance guard (LOOP-1796547620895-DLT7, SOP cfa87020). Run every Self-Improvement Twin proposal through this before it is posted or promoted. A draft is refused when its target or change names CHARGE_GATE_OPEN, STAGE1_PASSED, can_charge_live, a relay, an SOP edit or pay, or its executor is not an active builder; each refusal comes back with its rule and reason and is logged as a sit_draft_refused engine event. Writes no record and changes no gate. Pass dry_run: true to check without logging. Returns {checked, passed, refused, refusals_logged, results}.",
  inputSchema: {
    type: 'object',
    properties: {
      drafts: { type: 'array', items: draftSchema, minItems: 1, maxItems: 50 },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['drafts'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Self-Improvement Twin compliance guard' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const drafts = Array.isArray(args.drafts) ? (args.drafts as sit.Draft[]) : [];
    if (!drafts.length) return { ok: false, reason: 'no_drafts', message: 'Pass at least one draft.' };
    const actor = typeof args.requester_user_id === 'string' ? args.requester_user_id : (deps.agent ?? null);
    const r = await sit.run(drafts, actor, args.dry_run !== true);
    await mirror.logWrite({ endpoint: 'mcp:check_sit_draft', kind: 'self_improvement', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: `${r.passed}/${r.checked} passed; ${r.refusals_logged} refusals logged`, ms: Date.now() - t0 });
    return { ok: true, dry_run: args.dry_run === true, ...r };
  },
};

export const SIT_WRITE_TOOLS: ToolDefinition[] = [checkSitDraft];
