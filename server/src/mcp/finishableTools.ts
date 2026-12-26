/** "What can I finish today" (26 Dec 2026, Destiny). Rules: server/src/finishable.ts. */
import * as finishable from '../finishable';
import type { ToolDefinition } from './tools';

export const readFinishableLoops: ToolDefinition = {
  name: 'read_finishable_loops',
  description:
    'What one person can do today: EVERY open loop of theirs, each in one bucket. Use it for "what should I do today", "which of my loops are not waiting on anyone", "what can I finish or close today" or before a work session; read_open_loops shows only 40 and says nothing about who a loop waits on. Buckets: ready_to_close, nothing_recorded_blocking, your_decision, likely_build_work, blocked, waiting_on_person (names who), waiting_until_date. Each bucket is P1 first, then most days late. Database only and read only: before calling a loop finished, run check_loop_closure on it; before promising a loop, read it with find_records.',
  inputSchema: { type: 'object', properties: { builder_id: { type: 'string', description: 'Slack id (U…) of the person whose loops these are; the asker for "my loops".' } }, required: ['builder_id'], additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'What can be finished today' },
  handler: async (args) => {
    const id = typeof args.builder_id === 'string' ? args.builder_id.trim().toUpperCase() : '';
    if (!/^[UW][A-Z0-9]{6,}$/.test(id)) return { ok: false, reason: 'bad_builder_id', message: 'builder_id is a Slack user id (U…).' };
    return finishable.read(id);
  },
};

export const FINISHABLE_TOOLS: ToolDefinition[] = [readFinishableLoops];
