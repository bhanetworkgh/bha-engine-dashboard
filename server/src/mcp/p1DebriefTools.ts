/**
 * The missed P1 debrief check over MCP (30 Dec 2026, Destiny; LRS9). ../p1Debrief.ts holds the rules.
 *   run_p1_debrief_check  write connection, no agent's scope: judge one UTC day now (dry_run by default).
 */
import * as debrief from '../p1Debrief';
import { ADMIN_IDS } from '../writeGuards';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const runP1DebriefCheck: ToolDefinition = {
  name: 'run_p1_debrief_check',
  description: `The missed P1 debrief check (SOP ${debrief.RULE.sop} sections 6-7) for one UTC day, default yesterday: which of the ${debrief.WATCHED.length} watched loops had an owner or date moved, which had a shared-channel debrief with all five fields that day, and which are missing one. dry_run (the default) lists and writes nothing, and may look at any day; dry_run false writes the misses on the loops, the same pass the timer runs after 00:${debrief.RULE.after_minutes} UTC, only for a finished day from ${debrief.RULE.since}. ok false with a reason means the day could not be checked, never that nothing is missing. Destiny or Jason, not on an agent token.`,
  inputSchema: { type: 'object', properties: { requester_user_id: { type: 'string' }, day: { type: 'string', description: 'YYYY-MM-DD, UTC. Default yesterday.' }, dry_run: { type: 'boolean' } }, required: ['requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Run the missed P1 debrief check' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    if (deps.agent) return { ok: false, reason: 'agent_not_permitted', message: 'An agent does not run this check; it runs once a day on its own.' };
    if (!ADMIN_IDS.includes(requester)) return { ok: false, reason: 'not_permitted', message: 'Destiny or Jason runs the check by hand.' };
    const dry = args.dry_run !== false;
    const day = typeof args.day === 'string' && args.day.trim() ? args.day.trim() : debrief.dayBefore(new Date());
    const audit = await auditOpen({ tool: 'run_p1_debrief_check', args, access: deps.access, kind: 'p1_debrief', requester, dry_run: dry });
    const r = await debrief.check(day, { dry_run: dry });
    await auditClose(audit, { outcome: !r.ok ? 'refused' : dry ? 'dry_run' : 'updated', detail: JSON.stringify({ day, moved: r.moved.map((m) => m.loop), missing: r.missing.map((m) => m.loop), written: r.written, reason: r.reason }).slice(0, 400), natural_id: day });
    return { ...r, audit_id: audit };
  },
};

export const P1_DEBRIEF_WRITE_TOOLS: ToolDefinition[] = [runP1DebriefCheck];
