/**
 * run_hardware_pay_sop (7 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796660616.077389, gate BG-1796661501917-FLIO).
 * Read, both connections, Genie's scope. ../hardwarePaySop.ts holds the checks.
 */
import * as sop from '../hardwarePaySop';
import type { ToolDefinition } from './tools';

export const runHardwarePaySop: ToolDefinition = {
  name: 'run_hardware_pay_sop',
  description: `Run Destiny's hardware-pay SOP on one loop: "run Destiny hardware-pay SOP on loop X". Only for a loop in ${sop.SCOPE_TAGS.join(' or ')}; any other loop is refused as out_of_scope with no check run. Four checks: scope; lane (the lane owner must be the loop's assignee, and a mismatch fails naming both); evidence (EV records on the loop, the loop's own file records that count as proof (attach_loop_proof puts them there), and Slack files or a text line naming the loop posted by its executor or owner in the loop's Source Link thread, its Proof Thread, the threads its file records came from and any threads you pass; Drive links are counted and never accepted); done (each item in the loop's Done Definition, else read from its What, plus a one-line text summary, with each missing item named). Returns pass or fail, the held pay found on record for the loop, and a suggested decision note: HOLD, PARTIAL RELEASE (a share of a day, in proportion to the items met) or FULL RELEASE (all checks pass and the owner is settled). Quote the note as a suggestion for Destiny to approve: this tool changes no pay and no loop, and Treasury acts only on the note Destiny writes. Every run is logged as one hardware_pay_sop_run event.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'LOOP-...' },
      threads: { type: 'array', items: { type: 'string' }, description: 'Slack thread links where the proof was posted, beside the loop\'s own.' },
      requester_user_id: { type: 'string', description: 'Slack id of who asked, for the run log.' },
    },
    required: ['loop_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: "Run Destiny's hardware-pay SOP on a loop" },
  handler: async (args) => sop.run({ loop_id: String(args.loop_id ?? ''), threads: Array.isArray(args.threads) ? args.threads.map(String) : [], actor: typeof args.requester_user_id === 'string' ? args.requester_user_id : (null as any) }),
};

export const HARDWARE_PAY_READ_TOOLS: ToolDefinition[] = [runHardwarePaySop];
