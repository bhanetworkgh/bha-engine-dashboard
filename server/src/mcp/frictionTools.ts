/**
 * Self-Improvement Twin friction hook over MCP (20 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797785861.572699, Genie
 * Builder V1.5). ../friction.ts holds the rules.
 *   read_friction_events      read, both connections: the structured friction log, newest first.
 *   log_friction_event        write connection, Bays' and so Genie's scope: one row for friction the dashboard cannot see
 *                             (a harness block, an owner mismatch). The P1 intent check writes its own rows.
 *   propose_owner_correction  write connection, Bays' and so Genie's scope: for a Decision Watch whose owner is not its
 *                             closer, the proposed owner, the exact patch and the rule used; the rule use is logged as a
 *                             friction event. It changes no watch: the patch is applied by Destiny or Jason with
 *                             update_decision_watch.
 */
import * as friction from '../friction';
import { query } from '../pg';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const agentOf = (deps: { agent?: string | null }) => deps.agent || 'claude';

export const readFrictionEvents: ToolDefinition = {
  name: 'read_friction_events',
  description: 'The Self-Improvement Twin friction log, newest first: what failed, which rule or pattern was applied and the correction suggested for next time. Filter by kind (nudge_refused, owner_mismatch, p1_gate, harness_block, other), agent or subject_id. Read only. This log, not a loop decision_log, is the source of truth for how Genie evolves.',
  inputSchema: { type: 'object', properties: { kind: { type: 'string' }, agent: { type: 'string' }, subject_id: { type: 'string' }, limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read the friction log' },
  handler: async (args) => friction.list({ kind: typeof args.kind === 'string' ? args.kind : null, agent: typeof args.agent === 'string' ? args.agent : null, subject_id: typeof args.subject_id === 'string' ? args.subject_id : null, limit: Number(args.limit) || 20 }),
};

export const logFrictionEvent: ToolDefinition = {
  name: 'log_friction_event',
  description: 'Write one friction event to the Self-Improvement Twin log every time a P1 nudge or Decision Watch cleanup fails, an owner turns out not to be the closer, or a harness block stops you. Say what failed, which rule or pattern you applied and the correction you suggest for next time; all three are required. The dashboard already logs its own P1 intent-check refusals, so log what only you can see. Append-only. kind: nudge_refused, owner_mismatch, p1_gate, harness_block or other.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...friction.KINDS] },
      what_failed: { type: 'string' },
      rule_applied: { type: 'string', description: 'The rule or pattern you applied.' },
      suggested_correction: { type: 'string', description: 'What to do next time.' },
      subject_id: { type: 'string', description: 'The DW-, LOOP- or NUD- id it concerns.' },
      loop_id: { type: 'string' },
      source_ref: { type: 'string', description: 'A Slack link or audit id.' },
      dry_run: { type: 'boolean' },
    },
    required: ['kind', 'what_failed', 'rule_applied', 'suggested_correction'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Log a friction event' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'log_friction_event', args, access: deps.access, kind: 'friction', requester: null, dry_run: dry });
    const input: friction.FrictionInput = { kind: args.kind as friction.FrictionKind, agent: agentOf(deps), what_failed: String(args.what_failed ?? ''), rule_applied: String(args.rule_applied ?? ''), suggested_correction: String(args.suggested_correction ?? ''), subject_id: typeof args.subject_id === 'string' ? args.subject_id : null, loop_id: typeof args.loop_id === 'string' ? args.loop_id : null, source_ref: typeof args.source_ref === 'string' ? args.source_ref : null };
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: input.kind });
      return { ok: true, dry_run: true, would_write: input, audit_id: audit };
    }
    const r = await friction.record(input);
    await auditClose(audit, { outcome: r.ok ? 'created' : 'refused', detail: r.ok ? r.friction_id : r.reason, natural_id: r.ok ? r.friction_id : null });
    return { ...r, audit_id: audit };
  },
};

export const proposeOwnerCorrection: ToolDefinition = {
  name: 'propose_owner_correction',
  description: 'For a Decision Watch (DW-...) whose owner may not be the person who closes it: read what people wrote on it, name the closer, and return the proposed owner, the exact update_decision_watch patch and the rule used (R1 an explicit owner ruling, R2 closer-of-record, R3 a stated closer). It changes nothing and logs the rule as a friction event; applying the patch is for Destiny or Jason. When no one has written who closes it, it says so and proposes nobody: ask one question instead of guessing.',
  inputSchema: { type: 'object', properties: { watch_id: { type: 'string', description: 'DW-...' }, dry_run: { type: 'boolean', description: 'Propose without logging the friction event.' } }, required: ['watch_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Propose an owner correction' },
  handler: async (args, deps) => {
    const id = String(args.watch_id ?? '').trim();
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'propose_owner_correction', args, access: deps.access, kind: 'friction', requester: null, dry_run: dry });
    const r = await query<{ watch_id: string; owner_user_id: string; next_step: string | null; decision: string | null; history: Array<{ at?: string; what?: string }> | null }>(`SELECT watch_id, owner_user_id, next_step, decision, history FROM engine_decision_watches WHERE watch_id = $1`, [id]);
    if (!r.rows[0]) {
      await auditClose(audit, { outcome: 'refused', detail: 'not_found' });
      return { ok: false, reason: 'not_found', message: `No watch has the id "${id}".`, audit_id: audit };
    }
    const prop = friction.ownerCorrection(r.rows[0]);
    let frictionId: string | null = null;
    if (!dry && prop.action === 'Owner_Correction') {
      frictionId = await friction.recordQuietly({ kind: 'owner_mismatch', agent: agentOf(deps), what_failed: `${id} is owned by ${prop.current_owner}, who is not its closer.`, rule_applied: `Owner_Correction ${prop.rule}: "${prop.evidence}"`, suggested_correction: `Set the owner to ${prop.proposed_owner} with update_decision_watch owner_user_id (Destiny or Jason as requester).`, subject_id: id });
    }
    await auditClose(audit, { outcome: dry ? 'dry_run' : 'created', detail: `${prop.action} ${prop.proposed_owner ?? ''}`.trim(), natural_id: id });
    return { ...prop, friction_id: frictionId, audit_id: audit };
  },
};

export const FRICTION_READ_TOOLS: ToolDefinition[] = [readFrictionEvents];
export const FRICTION_WRITE_TOOLS: ToolDefinition[] = [logFrictionEvent, proposeOwnerCorrection];
