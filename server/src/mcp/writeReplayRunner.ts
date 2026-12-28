/** Runs a held write again: the intent check first, then the tool's own handler, as the agent that asked (SH-1). */
import * as intentCheck from '../intentCheck';
import * as changeContext from '../changeContext';
import type * as writeReplay from '../writeReplay';
import { toolByName } from './tools';

export function realReplayer(): writeReplay.Replayer {
  return {
    gate: (agent, tool, args) => intentCheck.gate(agent, tool, args, { replay: true }),
    settle: (checkId, answer) => intentCheck.settle(checkId, answer),
    run: async (agent, tool, args) => {
      const t = toolByName(tool, 'write');
      if (!t) return { ok: false, reason: 'no_such_tool', message: `${tool} is not registered on the write connection.` };
      const requester = typeof args.requester_user_id === 'string' && args.requester_user_id.trim() ? args.requester_user_id.trim() : null;
      return (await changeContext.run(
        { actor: requester ?? agent, run_id: changeContext.newRunId('mcp'), via: `replay:${tool}`, handler: agent },
        () => t.handler(args, { access: 'write', startedAt: new Date().toISOString(), dispatch: async () => ({ status: 404, body: null }), agent }),
      )) as Record<string, unknown>;
    },
  };
}
