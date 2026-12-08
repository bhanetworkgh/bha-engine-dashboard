/**
 * Run state over MCP (8 Dec 2026, Destiny; Jason's v1 refinement plan, C0CMPB01EQN 1796687221.467579). ../runState.ts
 * holds the rules. save_run_state is on the write connection (Bays' and so Genie's scope): an agent's own notes on a
 * long read-only run, so a second pass continues it. read_run_state is on both connections. Neither touches a loop,
 * gate, card or pay row.
 */
import * as rs from '../runState';
import * as mirror from '../mirror';
import type { ToolDefinition } from './tools';

const keyLabel = (access: string) => (access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET');

export const saveRunState: ToolDefinition = {
  name: 'save_run_state',
  description:
    'Write down where a long run stands, so a second pass picks up where this one stopped instead of starting again. Use it whenever a planning or gap-report run will not finish in one pass: before you stop, save the ids or steps done, the ones left and the exact next call (e.g. read_income_board {"part":"blocked_loops","offset":25}). No run_id opens a run (topic required: what it answers); with run_id it adds to that run: done is added to, left replaces what was left, next_call replaces the last one. status finished closes it. Then say in your answer: "Continuation: run RUN-..., N done, M left, next call: ...". On the next pass read_run_state first. Your own notes only: it changes no record, loop, gate or pay. dry_run checks and saves nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      run_id: { type: 'string', description: 'RUN-... to continue; leave out to open a run.' },
      topic: { type: 'string', description: 'New runs: what the run is answering, in a line.' },
      lane: { type: 'string', description: 'e.g. SELF_IMPROVEMENT.' },
      done: { type: 'array', items: { type: 'string' }, description: 'Ids or steps finished in this pass (added to the run).' },
      left: { type: 'array', items: { type: 'string' }, description: 'Ids or steps still to do (replaces what was left).' },
      next_call: { type: 'string', description: 'The exact next tool call, with its arguments and cursor.' },
      note: { type: 'string' },
      status: { type: 'string', enum: ['open', 'finished', 'abandoned'] },
      agent: { type: 'string', description: 'Only on the shared connector: whose run it is. An agent token is its own agent.' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Save where a long run stands' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const agent = deps.agent ?? (typeof args.agent === 'string' && args.agent.trim() ? args.agent.trim() : 'connector');
    try {
      const r = await rs.save({ run_id: args.run_id as string, agent, lane: args.lane as string, topic: args.topic as string, done: args.done, left: args.left, next_call: args.next_call as string, note: args.note as string, status: args.status as string, by: (args.requester_user_id as string) ?? null, dry_run: args.dry_run === true });
      await mirror.logWrite({ endpoint: 'mcp:save_run_state', kind: 'run_state', method: 'MCP', key_label: keyLabel(deps.access), outcome: args.dry_run === true ? 'read' : r.created ? 'inserted' : 'updated', detail: `${args.dry_run === true ? 'dry run ' : ''}${String(r.run_id ?? r.would_be)} ${String(r.status)}`, ms: Date.now() - t0 }).catch(() => undefined);
      return r;
    } catch (e) {
      const status = e instanceof rs.RunStateError ? e.status : 500;
      const reason = e instanceof rs.RunStateError ? e.reason : 'error';
      return { ok: false, reason, message: `${e instanceof Error ? e.message : String(e)} Nothing was saved.`, ...(status >= 500 ? { raise: true } : {}) };
    }
  },
};

export const readRunState: ToolDefinition = {
  name: 'read_run_state',
  description:
    'Read a saved run (run_id, whole with its history) or your runs, open ones first: topic, done and left counts, what is left, the next call. Read it at the start of a pass that continues an earlier one, and carry on from next_call. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      run_id: { type: 'string' },
      agent: { type: 'string', description: 'Whose runs; an agent token reads its own by default.' },
      lane: { type: 'string' },
      open_only: { type: 'boolean' },
      limit: { type: 'number', description: 'Default 10, at most 50.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read a saved run' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const agent = typeof args.agent === 'string' && args.agent.trim() ? args.agent.trim() : deps.agent ?? null;
    const r = await rs.read({ run_id: (args.run_id as string) || null, agent, lane: (args.lane as string) || null, open_only: args.open_only === true, limit: args.limit as number });
    await mirror.logWrite({ endpoint: 'mcp:read_run_state', kind: 'run_state', method: 'MCP', key_label: keyLabel(deps.access), outcome: 'read', detail: String(args.run_id ?? agent ?? 'all'), ms: Date.now() - t0 }).catch(() => undefined);
    return r;
  },
};

export const RUN_STATE_READ_TOOLS: ToolDefinition[] = [readRunState];
export const RUN_STATE_WRITE_TOOLS: ToolDefinition[] = [saveRunState];
