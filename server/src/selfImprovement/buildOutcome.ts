/**
 * Self-Improvement Twin v1 write-back (20 Dec 2026, Destiny; LOOP-1797795131792-7YOS). Every accept, reject or modify is
 * also an answer on the proposal's build gate: record_build_outcome's used / not used, builder_decision and reason.
 * `outcomeFor` is the pure mapping (T5 pins it); `writeBack` calls the gate's own `outcome` and stores its id on the
 * si_decisions row. A write-back that fails never loses the decision: the row is already held, and the failure is returned
 * to the caller in `write_back` rather than swallowed.
 */
import * as buildGate from '../buildGate';
import type { Queryable } from '../pg';
import { query } from '../pg';
import * as store from './decisionStore';

export interface OutcomeArgs {
  used: boolean;
  builder_decision: 'accepted' | 'modified' | 'rejected';
  reason: string | null;
  not_used_category: string | null;
}

/** Pure. accept = used / accepted; modify = used / modified (the change is the why); reject = not used / rejected. */
export function outcomeFor(d: { action: store.SiAction; why: string | null }, category?: string | null): OutcomeArgs {
  if (d.action === 'accept') return { used: true, builder_decision: 'accepted', reason: d.why, not_used_category: null };
  if (d.action === 'modify') return { used: true, builder_decision: 'modified', reason: d.why, not_used_category: null };
  return { used: false, builder_decision: 'rejected', reason: d.why, not_used_category: category && (buildGate.GATE_NOT_USED as readonly string[]).includes(category) ? category : 'other' };
}

export type WriteBack = { ok: true; gate_id: string; outcome: string; outcome_id: string } | { ok: false; reason: string; message: string };

export type OutcomeFn = (b: Parameters<typeof buildGate.outcome>[0], db: Queryable) => Promise<Record<string, unknown>>;

/** `outcomeFn` is the gate's own `outcome` in production; a test passes a stand-in so no database or trust vote is touched. */
export async function writeBack(row: store.DecisionRow, gate_id: string | null, opts: { category?: string | null; usefulness_rating?: number | null } = {}, db: Queryable = { query } as Queryable, outcomeFn: OutcomeFn = buildGate.outcome as OutcomeFn): Promise<WriteBack> {
  if (!gate_id) return { ok: false, reason: 'no_gate', message: 'No build gate was named, so nothing was written to record_build_outcome. The decision itself is recorded.' };
  if (row.record_build_outcome_id) return { ok: true, gate_id, outcome: row.action === 'reject' ? 'not_used' : 'used', outcome_id: row.record_build_outcome_id };
  const o = outcomeFor(row, opts.category);
  try {
    const r = await outcomeFn({ gate_id, used: o.used, reason: o.reason, not_used_category: o.not_used_category, builder_decision: o.builder_decision, usefulness_rating: opts.usefulness_rating ?? null, by: row.asker_slack_id, interaction_id: `si:${row.proposal_id}` }, db);
    await store.setOutcomeId(row.decision_id, gate_id, db);
    return { ok: true, gate_id, outcome: String(r.outcome), outcome_id: gate_id };
  } catch (e) {
    const err = e as { reason?: string; code?: string; message?: string };
    return { ok: false, reason: err.reason ?? err.code ?? 'write_back_failed', message: err.message ?? String(e) };
  }
}
