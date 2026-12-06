/**
 * Billing rails for the infra accounts (6 Dec 2026, Destiny; LOOP-1796468670117-GG96, Jason 3 Dec).
 *
 * **Why this exists.** On 3 Dec the vFarm / bharag2 AWS account was days from suspension and was paid
 * on Jegan's personal Visa (thread C0ASMPYQLG3 1796313536.539699). Nothing in the engine said which
 * card each core vendor bills, whether that card is a BHA rail, or what to do before a renewal or a
 * low balance turned into an outage.
 *
 * **What it does.** One read, as data, of every active service in the System Registry joined with the
 * two live balances (OpenRouter, Twilio). For each service it names the rail (bha_card, personal,
 * moving, unknown), judges it against SOP "Core Infra Billing Rails" (core infra on BHA cards,
 * personal cards emergency-only with same-day logging and reimbursement), and proposes one action.
 * It also gives the monthly run rate, per currency, with what is left out of it said in words.
 *
 * **What it never does.** It proposes; a person approves. It never tops up, moves a card or pays.
 * A balance that could not be read is said as such, never guessed.
 *
 * Billing exports (an AWS cost export, a Twilio usage export) are read here once they land in the
 * registry or a balance read; the AWS export itself needs a read-only billing access on the AWS
 * account, which is Jegan's.
 */
import * as registry from './registry';
import * as balances from './serviceBalances';

export type Rail = 'bha_card' | 'personal' | 'moving' | 'unknown';

/** Core infra: what the engine, the agents or a customer line stop without. */
export const CORE_IDS = new Set(['aws', 'render', 'n8n-cloud', 'openrouter', 'anthropic-api', 'twilio', 'elevenlabs', 'github', 'new-relic', 'claude-team']);
const CORE_CATEGORIES = new Set(['hosting', 'ai', 'automation']);

/** Last four of the BHA Mercury card, per the Render row ("Mercury card ending 6670"). */
export const BHA_CARD_LAST4 = ['6670'];

export interface RailRow {
  id: string;
  name: string;
  core: boolean;
  status: string | null;
  paid_with: string | null;
  rail: Rail;
  compliant: boolean;
  monthly_cost: string | null;
  renewal_date: string | null;
  days_to_renewal: number | null;
  balance?: { status: balances.BalanceStatus; remaining_usd: number | null; floor_usd: number };
  proposal: string | null;
  urgency: 'now' | 'before_renewal' | 'tidy' | null;
}

export interface Rails {
  ok: boolean;
  checked_at: string;
  rows: RailRow[];
  proposals: Array<{ id: string; urgency: string; action: string }>;
  run_rate: Array<{ currency: string; monthly: number; services: number }>;
  run_rate_gaps: string;
  balances_summary: string;
  summary: string;
  rule: string;
}

export const RULE = 'SOP Core Infra Billing Rails: core infra bills on a BHA card (the Mercury card). A personal card is emergency-only, logged the same day and reimbursed. These are proposals; a person approves each one.';

/** Pure: which rail a "paid_with" text names. */
export function railOf(paidWith: string | null | undefined): Rail {
  const t = (paidWith ?? '').trim();
  if (!t) return 'unknown';
  if (/moving to|temporary|until/i.test(t)) return 'moving';
  if (/mercury|company card/i.test(t)) return 'bha_card';
  const last4 = t.match(/(\d{4})(?!\d)/)?.[1];
  if (last4 && BHA_CARD_LAST4.includes(last4)) return 'bha_card';
  return 'personal';
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Pure: the rail rows and proposals from registry rows, balances and today's date. */
export function judge(services: registry.RegistryRow[], bal: balances.Balances | null, today: string): Omit<Rails, 'ok' | 'checked_at' | 'balances_summary'> {
  const active = services.filter((s) => !s.deleted_at && s.status !== 'retired');
  const rows: RailRow[] = [];
  for (const s of active) {
    const id = String(s.id);
    const core = CORE_IDS.has(id) || CORE_CATEGORIES.has(String(s.category ?? ''));
    const paid = typeof s.paid_with === 'string' ? s.paid_with : null;
    const rail = railOf(paid);
    const amount = typeof s.cost_amount === 'number' ? s.cost_amount : s.cost_amount == null ? null : Number(s.cost_amount);
    const cycle = typeof s.billing_cycle === 'string' ? s.billing_cycle : null;
    const monthly_cost = amount !== null && Number.isFinite(amount) ? `${amount} ${s.cost_currency ?? ''}`.trim() + (cycle ? ` ${cycle}` : '') : null;
    const renewal = typeof s.renewal_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.renewal_date) ? s.renewal_date : null;
    const days = renewal ? daysBetween(today, renewal) : null;
    const row: RailRow = {
      id, name: String(s.name ?? id), core, status: (s.status as string) ?? null, paid_with: paid, rail,
      compliant: !core || rail === 'bha_card', monthly_cost, renewal_date: renewal, days_to_renewal: days,
      proposal: null, urgency: null,
    };
    const b = bal && (id === 'openrouter' ? bal.openrouter : id === 'twilio' ? bal.twilio : null);
    if (b) row.balance = { status: b.status, remaining_usd: b.remaining_usd, floor_usd: b.floor_usd };

    if (b && b.status === 'low') {
      row.proposal = `Top up ${row.name} on the Mercury card: $${b.remaining_usd} is under the $${b.floor_usd} floor.`;
      row.urgency = 'now';
    } else if (b && b.status === 'unreadable') {
      row.proposal = `${row.name}'s balance could not be read; check it by hand before relying on it.`;
      row.urgency = 'now';
    } else if (core && (rail === 'personal' || rail === 'moving')) {
      const soon = days !== null && days <= 7;
      row.proposal = `Move ${row.name} from "${paid}" to the Mercury card${renewal ? ` before it renews on ${renewal}` : ''}. Until then any charge on it is logged the same day and reimbursed.`;
      row.urgency = soon ? 'now' : 'before_renewal';
    } else if (core && rail === 'unknown') {
      row.proposal = `Record which card pays ${row.name} on its registry row (paid_with).`;
      row.urgency = 'tidy';
    } else if (core && rail === 'bha_card' && amount === null) {
      row.proposal = `Add ${row.name}'s cost and billing cycle to its registry row so the run rate counts it.`;
      row.urgency = 'tidy';
    }
    rows.push(row);
  }
  const order = { now: 0, before_renewal: 1, tidy: 2 } as const;
  const proposals = rows
    .filter((r) => r.proposal)
    .sort((a, b) => order[a.urgency!] - order[b.urgency!] || (a.days_to_renewal ?? 9999) - (b.days_to_renewal ?? 9999))
    .map((r) => ({ id: r.id, urgency: r.urgency!, action: r.proposal! }));
  const spend = registry.spendOf(services);
  const unpricedCore = rows.filter((r) => r.core && r.monthly_cost === null).map((r) => r.name);
  const run_rate_gaps = `${spend.unpriced} of ${spend.active} active services carry no cost${unpricedCore.length ? `, core among them: ${unpricedCore.join(', ')}` : ''}${spend.not_monthly ? `; ${spend.not_monthly} priced with no monthly cycle` : ''}. The run rate covers only the priced, cycled rows.`;
  const nonCompliant = rows.filter((r) => !r.compliant);
  const summary = `${rows.filter((r) => r.core).length} core services: ${rows.filter((r) => r.core && r.rail === 'bha_card').length} on a BHA card, ${nonCompliant.length} not (${nonCompliant.map((r) => `${r.name}: ${r.rail}`).join(', ') || 'none'}). ${proposals.filter((p) => p.urgency === 'now').length} proposal(s) for now.`;
  return { rows, proposals, run_rate: spend.totals, run_rate_gaps, summary, rule: RULE };
}

export async function read(): Promise<Rails> {
  const services = await registry.list('services');
  let bal: balances.Balances | null = null;
  try {
    bal = await balances.check();
  } catch {
    bal = null;
  }
  const today = new Date().toISOString().slice(0, 10);
  const j = judge(services, bal, today);
  return {
    ok: true,
    checked_at: new Date().toISOString(),
    ...j,
    balances_summary: bal ? bal.summary : 'The OpenRouter and Twilio balances could not be read just now.',
  };
}
