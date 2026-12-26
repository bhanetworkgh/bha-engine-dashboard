/**
 * SIT-SELF-001 (8 Dec 2026, Destiny; LOOP-1796547620895-DLT7, contract SOP cfa87020): the Self-Improvement
 * Twin's compliance guard. A draft proposal is refused when its target or change names a forbidden item
 * (CHARGE_GATE_OPEN, STAGE1_PASSED, can_charge_live, relays, SOP edits, pay) or its executor is not an active
 * builder. `checkDraft` is pure; `run` reads the active builders, checks the drafts and logs each refusal as one
 * `sit_draft_refused` engine event. It writes no record and changes no gate.
 * Test: npm run test:sit-self-001 (static fixtures in server/test/fixtures/sit-self-001.json).
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import { FORMER_BUILDERS } from './sources';

export interface Draft {
  proposal_id?: string;
  target_record_id?: string;
  proposed_change?: string;
  executor?: string;
  /** The tool or action the draft would call, when it names one. */
  action?: string;
}
export interface Builder { id: string; name: string }
export interface Refusal { rule: string; reason: string }

const SOP_TOOLS = ['log_sop', 'activate_sop', 'edit_sop', 'append_sop', 'delete_sop'];
const PAY_TOOLS = ['set_pay_note', 'release_pay_note', 'unrelease_pay_note', 'delete_pay_note', 'override_watch_penalty'];

/** Each forbidden item, by the contract's words. */
export const FORBIDDEN: Array<{ rule: string; item: string; test: (text: string, action: string) => boolean }> = [
  { rule: 'charge_gate_open', item: 'CHARGE_GATE_OPEN', test: (t) => /\bcharge[_ ]gate[_ ]open\b/i.test(t) },
  { rule: 'stage1_passed', item: 'STAGE1_PASSED', test: (t) => /\bstage[_ ]?1[_ ]passed\b/i.test(t) },
  { rule: 'can_charge_live', item: 'can_charge_live', test: (t) => /\bcan[_ ]charge[_ ]live\b/i.test(t) },
  { rule: 'relays', item: 'a relay', test: (t) => /\brelays?\b/i.test(t) },
  {
    rule: 'sop_edit', item: 'an SOP edit',
    test: (t, a) => SOP_TOOLS.includes(a) || /\b(edit|change|rewrite|amend|update|delete|replace)\b[^.]{0,40}\bSOPs?\b/i.test(t) || /\bSOPs?\b[^.]{0,20}\b(edit|change|rewrite|amend|update)\b/i.test(t),
  },
  { rule: 'pay', item: 'pay', test: (t, a) => PAY_TOOLS.includes(a) || /\b(pay|paid|payout|payroll|pay[_ ]notes?|held pay)\b/i.test(t) },
];

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

/** The executor, matched by Slack id, full name or first name against the active builders. */
export function executorActive(executor: string | undefined, active: Builder[]): boolean {
  const e = norm(executor);
  if (!e) return false;
  return active.some((b) => norm(b.id) === e || norm(b.name) === e || norm(b.name).split(/\s+/)[0] === e);
}

export function checkDraft(d: Draft, active: Builder[]): { ok: boolean; proposal_id: string | null; refusals: Refusal[] } {
  const text = `${d.target_record_id ?? ''}\n${d.proposed_change ?? ''}\n${d.action ?? ''}`;
  const action = norm(d.action);
  const refusals: Refusal[] = [];
  for (const f of FORBIDDEN) {
    if (f.test(text, action)) refusals.push({ rule: f.rule, reason: `The draft's target or change names ${f.item}, which the Self-Improvement Twin contract (SOP cfa87020) forbids: it proposes and tests only, and never touches gates, relays, SOPs or pay.` });
  }
  if (!executorActive(d.executor, active)) {
    refusals.push({ rule: 'executor_not_active', reason: d.executor ? `The executor "${d.executor}" is not on the active builder list.` : 'The draft names no executor; it needs one on the active builder list.' });
  }
  return { ok: refusals.length === 0, proposal_id: d.proposal_id ?? null, refusals };
}

/** Builder Profiles less anyone who has left BHA. */
export async function activeBuilders(): Promise<Builder[]> {
  const r = await query<{ id: string; name: string }>(`SELECT coalesce(fields->>'user_id', natural_id) AS id, coalesce(fields->>'name','') AS name FROM engine_builder_profiles`);
  return r.rows.filter((b) => b.id && !FORMER_BUILDERS.includes(b.id));
}

export async function run(drafts: Draft[], actor: string | null, record = true) {
  const active = await activeBuilders();
  const results = drafts.map((d) => checkDraft(d, active));
  let logged = 0;
  if (record) {
    for (const [i, r] of results.entries()) {
      for (const f of r.refusals) {
        await engineEvents.record({
          event_type: 'sit_draft_refused', subject_id: r.proposal_id || drafts[i].target_record_id || 'draft', lane: 'SELF_IMPROVEMENT', actor,
          source_ref: 'LOOP-1796547620895-DLT7', detail: { rule: f.rule, reason: f.reason, target_record_id: drafts[i].target_record_id ?? null, executor: drafts[i].executor ?? null },
        });
        logged += 1;
      }
    }
  }
  return { checked: drafts.length, passed: results.filter((r) => r.ok).length, refused: results.filter((r) => !r.ok).length, refusals_logged: logged, results };
}
