/**
 * `check_befg_rows` (6 Dec 2026, Destiny; LOOP-1796491309878-70X6): the BEFG Honest Gate row guard over MCP.
 * Read only: the rules and the reads are ../befgRowGuard.ts; this tool only carries a call to it and logs the read.
 */
import * as guard from '../befgRowGuard';
import * as mirror from '../mirror';
import type { ToolDefinition } from './tools';

export const checkBefgRows: ToolDefinition = {
  name: 'check_befg_rows',
  description:
    "Read-only BEFG Honest Gate row guard (LOOP-1796491309878-70X6). Checks every real charge-gate row (CG-…, acceptance_pass and offer_approval) for what Jason's Honest Gate rulings ask of it: loop_id (IE1O), runtime_verification_status runtime_proof and contract_version on a green pass (IE1O, M6OF), and a BHARAG history id and Drive bundle link for every row (KJYC). Also says whether NNNO can pass: at least one logged production Stripe repeat answered 200 duplicate and one refused conflicting gate write (decision_conflict, the 409 case). Never writes, never changes CHARGE_GATE_OPEN or STAGE1_PASSED, and a column or table not there yet counts as missing. Returns {rows_checked, rows_carrying_all, rows_missing, all_rows_carry_fields, drills, answer}.",
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'BEFG Honest Gate row guard' },
  handler: async (_args, deps) => {
    const t0 = Date.now();
    const r = await guard.run();
    await mirror.logWrite({ endpoint: 'mcp:check_befg_rows', kind: 'charge_gate', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: `${r.rows_carrying_all}/${r.rows_checked} rows carry all; nnno ${r.drills.nnno_can_pass}`, ms: Date.now() - t0 });
    return { ok: true, ...r };
  },
};

export const BEFG_GUARD_READ_TOOLS: ToolDefinition[] = [checkBefgRows];
