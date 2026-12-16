/**
 * One engine event per ruling of a compiled SOP rule (NV64): sop_rule_allowed or sop_rule_refused, lane GENIE, naming
 * the rule and its sources. The first enforcement EV for a rule is read from these. Never able to fail the write.
 */
import * as engineEvents from './engineEvents';

export async function recordRuling(opts: {
  outcome: 'allowed' | 'refused';
  rule: string;
  sources: string[];
  subject: string;
  tool: string;
  agent: string | null | undefined;
  requester?: string | null;
  detail?: Record<string, unknown>;
}): Promise<void> {
  await engineEvents
    .record({
      event_type: opts.outcome === 'allowed' ? 'sop_rule_allowed' : 'sop_rule_refused',
      subject_id: opts.subject,
      lane: 'GENIE',
      actor: opts.agent || opts.requester || 'unknown',
      source_ref: `mcp:${opts.tool}`,
      detail: { rule: opts.rule, sources: opts.sources, outcome: opts.outcome, tool: opts.tool, requester: opts.requester ?? null, agent: opts.agent ?? null, ...(opts.detail || {}) },
    })
    .catch((e) => console.error(`[sopRules] could not record the ruling: ${e instanceof Error ? e.message : e}`));
}
