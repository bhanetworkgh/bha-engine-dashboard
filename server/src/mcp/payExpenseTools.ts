/**
 * Expenses owed back, over MCP (29 Dec 2026, Destiny). The rules and the store are ../payExpenses.ts.
 *
 *   `write_pay_expense` — write connection, refused on any agent token. Destiny or Jason records an expense a
 *                         builder paid for BHA, or marks expenses paid back. Audited kind pay_expenses.
 */
import * as payExpenses from '../payExpenses';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const writePayExpense: ToolDefinition = {
  name: 'write_pay_expense',
  description:
    'Expenses owed back on Pay Tracker (money a builder paid for BHA from their own pocket; shown beside owed pay, never added to it). action "add" needs vendor, what, receipt_ref, paid_on (YYYY-MM-DD) and amount_usd, takes paid_by_name (default the requester), evidence_id and loop_id, and refuses a vendor receipt already held. action "reimbursed" needs ids (EXP-), reimbursed_on and reimbursed_ref (what shows it was paid). Destiny or Jason; refused on any agent token. dry_run writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'reimbursed'] },
      vendor: { type: 'string' },
      what: { type: 'string' },
      receipt_ref: { type: 'string' },
      paid_on: { type: 'string' },
      amount_usd: { type: 'number' },
      paid_by_name: { type: 'string' },
      evidence_id: { type: 'string' },
      loop_id: { type: 'string' },
      ids: { type: 'array', items: { type: 'string' } },
      reimbursed_on: { type: 'string' },
      reimbursed_ref: { type: 'string' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['action', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Record an expense owed back' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'write_pay_expense', args, access: deps.access, kind: 'pay_expenses', requester: typeof args.requester_user_id === 'string' ? args.requester_user_id : null, dry_run: dry });
    if (deps.agent) {
      const message = `An agent (${deps.agent}) may not change pay: Destiny or Jason does.`;
      await auditClose(audit, { outcome: 'refused', detail: `agent_not_permitted: ${message}`, guard_result: { reason: 'agent_not_permitted' } });
      return { ok: false, written: false, reason: 'agent_not_permitted', message: `${message} Nothing was changed.`, audit_id: audit };
    }
    try {
      if (args.action !== 'add' && args.action !== 'reimbursed') throw new payExpenses.PayExpenseError('bad_action', 'action must be add or reimbursed.');
      const r = args.action === 'add' ? await payExpenses.add(args, { dry_run: dry }) : await payExpenses.reimbursed(args, { dry_run: dry });
      await auditClose(audit, { outcome: dry ? 'dry_run' : 'updated', detail: r.message.slice(0, 500), after: r });
      return { ok: true, ...r, audit_id: audit };
    } catch (e) {
      const refused = e instanceof payExpenses.PayExpenseError;
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: refused ? 'refused' : 'failed', detail: message, guard_result: refused ? { reason: (e as payExpenses.PayExpenseError).reason } : undefined });
      return { ok: false, written: false, reason: refused ? (e as payExpenses.PayExpenseError).reason : 'error', message: `${message} Nothing was changed.`, raise: !refused, audit_id: audit };
    }
  },
};

export const PAY_EXPENSE_WRITE_TOOLS: ToolDefinition[] = [writePayExpense];
