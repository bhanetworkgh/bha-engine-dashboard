/**
 * P1_FAILURE over MCP (8 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796585151.549819). ../p1Failure.ts holds the rules.
 *   read_p1_failures   read, both connections: what is wrong on the Pilot 1 gates now, who has been told, the gates
 *                      watched, the tiers and the window.
 *   ack_p1_failure     write connection, Bays' and so Genie's scope: the person a failure reached says what they are
 *                      doing; it is written on the gate's loop and the escalation stops.
 *   run_p1_failure_sweep  write connection, no agent's scope: one pass now (dry_run by default).
 */
import * as p1 from '../p1Failure';
import * as mirror from '../mirror';
import { ADMIN_IDS } from '../writeGuards';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const keyLabel = (access: string) => (access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET');

export const readP1Failures: ToolDefinition = {
  name: 'read_p1_failures',
  description: `P1_FAILURE: what is wrong now on a Pilot 1 gate (Form 2 sends, payment, the gate loops and watches U902/2JA5, DGQ6/X4UM, V9JB, and real-farm alerts nobody was told about), each with its tier (1 Destiny, 2 Jason after ${p1.RULE.window_min} min, 3 Jegan after another ${p1.RULE.window_min}), who acknowledged and what they are doing. Quote a failure by its P1F- id. Under SOP ${p1.SOP_DELIVERY}, a Pilot 1 buyer is never told anything is sent or done unless a record shows it. status filters (open, acknowledged, resolved). Read only.`,
  inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'acknowledged', 'resolved'] }, limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read Pilot 1 failures' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const r = await p1.list({ status: (args.status as string) || null, limit: Number(args.limit) || 20 });
    await mirror.logWrite({ endpoint: 'mcp:read_p1_failures', kind: 'p1_failure', method: 'MCP', key_label: keyLabel(deps.access), outcome: 'read', detail: String(args.status ?? 'all'), ms: Date.now() - t0 }).catch(() => undefined);
    return r;
  },
};

export const ackP1Failure: ToolDefinition = {
  name: 'ack_p1_failure',
  description: 'Acknowledge one P1_FAILURE (P1F-...) for the person it reached (Destiny at Tier 1; Jason once it reached Tier 2; Jegan at Tier 3), with the action they are taking, 10 characters or more, in their words. The action is written on the gate\'s loop as a dated decision_log line and the escalation stops. Use it when that person tells you "ack P1F-...: <what I am doing>". Refused for anyone the failure has not reached. dry_run checks and writes nothing.',
  inputSchema: { type: 'object', properties: { failure_id: { type: 'string' }, action: { type: 'string' }, requester_user_id: { type: 'string', description: 'Slack id of the person acknowledging.' }, dry_run: { type: 'boolean' } }, required: ['failure_id', 'action', 'requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Acknowledge a Pilot 1 failure' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'ack_p1_failure', args, access: deps.access, kind: 'p1_failure', requester, dry_run: dry });
    const r = await p1.ack({ failure_id: String(args.failure_id ?? '').trim(), by: requester, action: String(args.action ?? ''), dry_run: dry });
    await auditClose(audit, { outcome: dry ? 'dry_run' : r.ok ? 'updated' : 'refused', detail: String(r.message ?? r.reason ?? '').slice(0, 300), natural_id: String(args.failure_id ?? ''), guard_result: r.ok ? null : { reason: r.reason } });
    return { ...r, audit_id: audit };
  },
};

export const runP1FailureSweep: ToolDefinition = {
  name: 'run_p1_failure_sweep',
  description: 'Run the P1_FAILURE sweep now. dry_run (the default) lists what it detects, what it would open, resolve and DM, and writes nothing; dry_run false runs the real pass the timer runs every five minutes. Destiny or Jason, not on an agent token.',
  inputSchema: { type: 'object', properties: { requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' } }, required: ['requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Run the Pilot 1 failure sweep' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    if (deps.agent) return { ok: false, reason: 'agent_not_permitted', message: 'An agent does not run the sweep; it runs every five minutes on its own.' };
    if (!ADMIN_IDS.includes(requester)) return { ok: false, reason: 'not_permitted', message: 'Destiny or Jason runs the sweep by hand.' };
    const dry = args.dry_run !== false;
    const audit = await auditOpen({ tool: 'run_p1_failure_sweep', args, access: deps.access, kind: 'p1_failure', requester, dry_run: dry });
    const r = await p1.sweep({ dry_run: dry });
    await auditClose(audit, { outcome: dry ? 'dry_run' : 'updated', detail: JSON.stringify({ opened: r.opened, resolved: r.resolved, dms: r.dms }).slice(0, 400) });
    return { ...r, audit_id: audit };
  },
};

export const P1_FAILURE_READ_TOOLS: ToolDefinition[] = [readP1Failures];
export const P1_FAILURE_WRITE_TOOLS: ToolDefinition[] = [ackP1Failure, runP1FailureSweep];
