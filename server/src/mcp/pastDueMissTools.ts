/**
 * The past-due miss path over MCP (31 Dec 2026). ../pastDueMiss.ts holds the rules.
 *   read_past_due_misses   read, both connections, Bays' and so Genie's scope: the misses and their steward cards.
 *   log_past_due_miss      write, no agent's scope: one failed reminder from before the sweep, by its audit id.
 *   decide_past_due_miss   write, no agent's scope: Destiny's or Jason's decision, with the why.
 */
import * as pdm from '../pastDueMiss';
import * as mirror from '../mirror';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export const readPastDueMisses: ToolDefinition = {
  name: 'read_past_due_misses',
  description: 'Past-due misses: reminders that failed to go out, each with its loop, watch, need-by, owner, status (open, resolved, snoozed) and its steward card (classification, recommended action, the decision, who decided, why, proof link, what happened to the watch). Filter by status, loop_id or miss_id. An open miss has not been decided: never call it settled. path_faults is the path checking itself (unlogged failure, card not posted, loop not identified, misdated ask, undecided over 24 hours, repeat on one loop): say each one and propose the fix. learning says how often the recommendation was followed and any proposed new default: propose it, never apply it. Read only.',
  inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'resolved', 'snoozed'] }, loop_id: { type: 'string' }, miss_id: { type: 'string' }, limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read past-due misses' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const r = await pdm.read({ status: str(args.status) || null, loop_id: str(args.loop_id) || null, miss_id: str(args.miss_id) || null, limit: Number(args.limit) || 30 });
    await mirror.logWrite({ endpoint: 'mcp:read_past_due_misses', kind: 'past_due_miss', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: str(args.status) || 'all', ms: Date.now() - t0 }).catch(() => undefined);
    return r;
  },
};

export const logPastDueMiss: ToolDefinition = {
  name: 'log_past_due_miss',
  description: 'Log one failed schedule_reminder call as a past-due miss, by its engine_mcp_writes id, and post its steward card. New failures are logged by themselves; this is for one from before 31 Dec 2026 or one the card did not reach. Repeating it adds nothing. Destiny or Jason, not on an agent token.',
  inputSchema: { type: 'object', properties: { write_id: { type: 'number' }, requester_user_id: { type: 'string' } }, required: ['write_id', 'requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Log a past-due miss' },
  handler: async (args, deps) => {
    const requester = str(args.requester_user_id);
    if (deps.agent || !pdm.DECIDERS.includes(requester)) return { ok: false, reason: 'not_permitted', message: 'Destiny or Jason logs one by hand, not an agent.' };
    const audit = await auditOpen({ tool: 'log_past_due_miss', args, access: deps.access, kind: 'past_due_miss', requester, dry_run: false });
    const r = await pdm.fromWrite(Number(args.write_id));
    await auditClose(audit, { outcome: r.ok ? (r.created ? 'created' : 'unchanged') : 'refused', detail: r.ok ? `card_posted ${r.card_posted}${r.card_error ? ` (${r.card_error})` : ''}` : r.reason, natural_id: r.ok ? r.miss_id : null });
    return { ...r, audit_id: audit };
  },
};

export const decidePastDueMiss: ToolDefinition = {
  name: 'decide_past_due_miss',
  description: 'Record Destiny\'s or Jason\'s decision on a past-due miss: close_satisfied_late (needs a proof link), re_date (needs new_need_by) or escalate, each with a why of 10 characters or more. The same function as the buttons on the steward card. The linked watch is closed only on satisfied-late and only when the proof link is on the loop. Refused on an agent token. dry_run checks and writes nothing.',
  inputSchema: { type: 'object', properties: { miss_id: { type: 'string' }, decision: { type: 'string', enum: [...pdm.DECISIONS] }, why: { type: 'string' }, requester_user_id: { type: 'string' }, proof: { type: 'string' }, new_need_by: { type: 'string' }, new_owner: { type: 'string' }, dry_run: { type: 'boolean' } }, required: ['miss_id', 'decision', 'why', 'requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Decide a past-due miss' },
  handler: async (args, deps) => {
    const requester = str(args.requester_user_id);
    if (deps.agent) return { ok: false, reason: 'agent_not_permitted', message: 'An agent does not decide a miss; Destiny or Jason do.' };
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'decide_past_due_miss', args, access: deps.access, kind: 'past_due_miss', requester, dry_run: dry });
    const r = await pdm.decide({ id: str(args.miss_id), decision: str(args.decision), why: str(args.why), user_id: requester, proof: str(args.proof) || null, new_need_by: str(args.new_need_by) || null, new_owner: str(args.new_owner) || null, dry_run: dry });
    await auditClose(audit, { outcome: dry ? 'dry_run' : r.ok ? 'updated' : 'refused', detail: r.ok ? `${r.decision} ${r.watch_result ?? ''}`.slice(0, 300) : r.reason, natural_id: str(args.miss_id) });
    return { ...r, audit_id: audit };
  },
};

export const PAST_DUE_READ_TOOLS: ToolDefinition[] = [readPastDueMisses];
export const PAST_DUE_WRITE_TOOLS: ToolDefinition[] = [logPastDueMiss, decidePastDueMiss];
