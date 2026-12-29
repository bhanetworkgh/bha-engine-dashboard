import type { PayExpense } from '../../data';

/**
 * Expenses owed back (29 Dec 2026, Destiny): what a builder paid for BHA from their own pocket, beside the pay
 * owed and never added to it. Every amount is the receipt's own. Read only, and not cut to the month: money
 * owed is owed whatever month is showing.
 */
const usd = (n: number) => `$${n.toFixed(2)}`;
const total = (rows: PayExpense[]) => rows.reduce((cents, e) => cents + Math.round(e.amount_usd * 100), 0) / 100;

export default function Expenses({ expenses }: { expenses: PayExpense[] }) {
  if (!expenses.length) return null;
  const owed = expenses.filter((e) => !e.reimbursed_on);
  const people = [...new Set(owed.map((e) => e.paid_by))];
  return (
    <details className="card mx-6 mb-3 shrink-0 px-4 py-3 text-[12.5px] md:mx-8" open={owed.length > 0}>
      <summary className="cursor-pointer font-semibold">
        {owed.length
          ? `Expenses owed back: ${people.map((p) => `${p} ${usd(total(owed.filter((e) => e.paid_by === p)))}`).join(' · ')}`
          : 'Expenses: all paid back'}
      </summary>
      <ul className="mt-2 flex max-h-40 flex-col gap-1 overflow-auto">
        {expenses.map((e) => (
          <li key={e.id} className="flex flex-wrap items-baseline gap-x-3">
            <span className="tabular-nums font-medium">{usd(e.amount_usd)}</span>
            <span>{e.vendor}, {e.what}</span>
            <span className="text-dim">paid by {e.paid_by} on {e.paid_on} · receipt {e.receipt_ref}</span>
            {e.evidence_id && <a className="text-accent" href={`/evidence?doc=${e.evidence_id}`}>proof</a>}
            <span className="text-dim">{e.reimbursed_on ? `paid back ${e.reimbursed_on}` : 'not paid back yet'}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
