/**
 * Expenses owed back (29 Dec 2026, Destiny): money a builder paid for BHA out of their own pocket, shown on
 * Pay Tracker beside the pay they are owed and never added to it. Days of work stay counts; this is the one
 * place the page shows an amount, because it is what a receipt says and nothing is worked out from a rate.
 * A row needs a receipt reference, is claimed once per vendor and receipt, and stays listed once paid back.
 */
import { query } from './pg';
import * as events from './events';
import { DECIDERS } from './payNote';
import type { PayExpense } from '../../src/data/types';

export class PayExpenseError extends Error {
  constructor(public reason: string, message: string) {
    super(message);
  }
}

const COLUMNS = `id, paid_by_name AS paid_by, vendor, what, receipt_ref, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, amount_usd::float8 AS amount_usd,
  evidence_id, loop_id, to_char(reimbursed_on, 'YYYY-MM-DD') AS reimbursed_on, reimbursed_ref`;

export async function list(): Promise<PayExpense[]> {
  // What is still owed first, then newest.
  const r = await query<PayExpense>(`SELECT ${COLUMNS} FROM engine_pay_expenses ORDER BY (reimbursed_on IS NOT NULL), engine_pay_expenses.paid_on DESC, id DESC`);
  return r.rows;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function day(v: unknown, name: string): string {
  const s = text(v);
  if (!DAY.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) throw new PayExpenseError('bad_date', `${name} must be a date, YYYY-MM-DD.`);
  return s;
}

export async function add(input: Record<string, unknown>, opts: { dry_run?: boolean } = {}): Promise<{ written: boolean; message: string; expense: Partial<PayExpense> }> {
  const by = text(input.requester_user_id);
  if (!DECIDERS[by]) throw new PayExpenseError('not_permitted', 'Only Destiny or Jason records an expense.');
  const paidByName = text(input.paid_by_name) || DECIDERS[by];
  const vendor = text(input.vendor);
  const receipt = text(input.receipt_ref);
  const what = text(input.what);
  if (!vendor || !receipt || !what) throw new PayExpenseError('missing_fields', 'vendor, what and receipt_ref are all needed.');
  const amount = Number(input.amount_usd);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) throw new PayExpenseError('bad_amount', 'amount_usd must be above 0, in dollars and cents.');
  const paidOn = day(input.paid_on, 'paid_on');
  const row = { paid_by: paidByName, vendor, what, receipt_ref: receipt, paid_on: paidOn, amount_usd: amount, evidence_id: text(input.evidence_id) || null, loop_id: text(input.loop_id) || null };
  const held = await query<{ id: string }>(`SELECT id FROM engine_pay_expenses WHERE lower(vendor) = lower($1) AND lower(receipt_ref) = lower($2)`, [vendor, receipt]);
  if (held.rows[0]) throw new PayExpenseError('already_held', `${vendor} receipt ${receipt} is already held as ${held.rows[0].id}.`);
  if (opts.dry_run) return { written: false, message: `Would record ${vendor} $${amount.toFixed(2)} as owed to ${paidByName}.`, expense: row };
  const id = `EXP-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  await query(
    `INSERT INTO engine_pay_expenses (id, paid_by_name, vendor, what, receipt_ref, paid_on, amount_usd, evidence_id, loop_id, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, paidByName, vendor, what, receipt, paidOn, amount, row.evidence_id, row.loop_id, by],
  );
  events.changed('pay_sessions', null);
  return { written: true, message: `Recorded ${id}: ${vendor} $${amount.toFixed(2)} owed to ${paidByName}.`, expense: { id, ...row } };
}

/** Marks expenses paid back. All or none: an id not held, or already paid back, changes nothing. */
export async function reimbursed(input: Record<string, unknown>, opts: { dry_run?: boolean } = {}): Promise<{ written: boolean; message: string; ids: string[] }> {
  const by = text(input.requester_user_id);
  if (!DECIDERS[by]) throw new PayExpenseError('not_permitted', 'Only Destiny or Jason marks an expense paid back.');
  const ids = [...new Set((Array.isArray(input.ids) ? input.ids : []).map(text).filter(Boolean))];
  if (!ids.length) throw new PayExpenseError('missing_fields', 'ids is needed: the EXP- ids paid back.');
  const on = day(input.reimbursed_on, 'reimbursed_on');
  const ref = text(input.reimbursed_ref);
  if (ref.length < 8) throw new PayExpenseError('missing_fields', 'reimbursed_ref is needed: the message, transaction or note that shows it was paid.');
  const held = await query<{ id: string }>(`SELECT id FROM engine_pay_expenses WHERE id = ANY($1) AND reimbursed_on IS NULL`, [ids]);
  const open = new Set(held.rows.map((r) => r.id));
  const not = ids.filter((i) => !open.has(i));
  if (not.length) throw new PayExpenseError('not_open', `Not held, or already paid back: ${not.join(', ')}.`);
  if (opts.dry_run) return { written: false, message: `Would mark ${ids.length} expense(s) paid back on ${on}.`, ids };
  await query(`UPDATE engine_pay_expenses SET reimbursed_on = $2, reimbursed_ref = $3, reimbursed_recorded_by = $4 WHERE id = ANY($1) AND reimbursed_on IS NULL`, [ids, on, ref, by]);
  events.changed('pay_sessions', null);
  return { written: true, message: `Marked ${ids.length} expense(s) paid back on ${on}.`, ids };
}
