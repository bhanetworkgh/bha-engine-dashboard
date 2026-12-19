/**
 * Build-done reminders, inference first (19 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797655846.921119, loop
 * LOOP-1797616981988-HRUS: "loop and thread as source of truth, Genie infers first, humans answer only when the data
 * can't"). Pure: no database, no Slack.
 *
 * Rules (rulings G1 to G7 on HRUS):
 *   - used_status is USED, NOT_USED or UNKNOWN; used_status_source is INFERRED_FROM_PR, INFERRED_FROM_CONFIG or
 *     LANE_LEAD_ASSERTION. Nothing is inferred without an approval thread AND a clear merged PR or config state.
 *   - A P1 build is never asked by DM. After RULE.p1_wait_hours from last_relevant_change_at (the later of the last
 *     closing or approval decision and the last merge to target code or config; else chosen_at) with no answer, one line
 *     goes on the loop naming the lane lead and the record to answer on. A non-P1 build still gets a DM, as a link only.
 */
export const RULE = { p1_wait_hours: 24, source_values: ['INFERRED_FROM_PR', 'INFERRED_FROM_CONFIG', 'LANE_LEAD_ASSERTION'] as const };

export type UsedStatus = 'USED' | 'NOT_USED' | 'UNKNOWN';
export type UsedSource = (typeof RULE.source_values)[number];
export type Action = 'skip_answered' | 'hold_wait' | 'dm_link' | 'ask_on_loop' | 'no_loop';

/** A Slack thread link or "<channel> <ts>" in the text: the approval thread. Null when there is none. */
export function approvalThread(text: string): string | null {
  const m = /https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[A-Z0-9]+\/p\d{10,}/i.exec(text ?? '');
  if (m) return m[0];
  const t = /\bin thread (\d{10}\.\d{6})\b/i.exec(text ?? '');
  return t ? `thread ${t[1]}` : null;
}

/** Is this gate a Pilot 1 build? From the scope reason, the text, or the loop's criticality. */
export function isP1Gate(g: { scope_why?: unknown; text?: unknown }, loop?: { criticality?: unknown } | null): boolean {
  if (String(loop?.criticality ?? '').toUpperCase() === 'P1') return true;
  return /\bP1(\.0)?\b|\bpilot 1\b/i.test(`${String(g.scope_why ?? '')} ${String(g.text ?? '')}`);
}

/** The first LOOP- id the gate names, or null. */
export function loopOf(g: { text?: unknown; build_ref?: unknown; proposal_ref?: unknown }): string | null {
  const m = /\bLOOP-\d{10,}-[A-Z0-9]{4}\b/.exec(`${String(g.proposal_ref ?? '')} ${String(g.build_ref ?? '')} ${String(g.text ?? '')}`);
  return m ? m[0] : null;
}

/** Later of the last decision and the last merge, else the choice time. */
export function lastRelevantChange(g: { chosen_at?: unknown }, loop?: { last_relevant_change_at?: unknown } | null): Date | null {
  const t = loop?.last_relevant_change_at ? new Date(String(loop.last_relevant_change_at)) : g.chosen_at ? new Date(String(g.chosen_at)) : null;
  return t && !Number.isNaN(t.getTime()) ? t : null;
}

/** Infer used / not used only from an approval thread plus a clear merged PR or config state. Never from self-reports. */
export function inferUsed(i: { approval_thread?: string | null; merged_pr?: string | null; config_ref?: string | null }): { used_status: UsedStatus; used_status_source: UsedSource | null; evidence: string[] } {
  if (!i.approval_thread || (!i.merged_pr && !i.config_ref)) return { used_status: 'UNKNOWN', used_status_source: null, evidence: [] };
  return {
    used_status: 'USED',
    used_status_source: i.merged_pr ? 'INFERRED_FROM_PR' : 'INFERRED_FROM_CONFIG',
    evidence: [i.approval_thread, i.merged_pr ?? i.config_ref ?? ''].filter(Boolean),
  };
}

/** What the reminder sweep does with one open gate. */
export function reminderAction(i: { gate: { scope_why?: unknown; text?: unknown; chosen_at?: unknown; outcome?: unknown; nudged_at?: unknown; build_ref?: unknown; proposal_ref?: unknown }; loop?: { criticality?: unknown; last_relevant_change_at?: unknown; used_status?: unknown } | null; now: Date }): Action {
  const { gate, loop, now } = i;
  if (gate.outcome || (loop?.used_status && loop.used_status !== 'UNKNOWN')) return 'skip_answered';
  const since = lastRelevantChange(gate, loop);
  if (!since || now.getTime() - since.getTime() < RULE.p1_wait_hours * 3600_000) return 'hold_wait';
  if (!isP1Gate(gate, loop)) return 'dm_link';
  return loopOf(gate) ? 'ask_on_loop' : 'no_loop';
}

/** The one line put on the loop. Names the lane lead and the record to answer on, never a one-word DM ask. */
export function loopLine(i: { date: string; gate_id: string; lead: string; link: string }): string {
  return `${i.date} (Genie, build-done check): ${i.gate_id} has no used / not used answer ${RULE.p1_wait_hours}h after its last approval or merge, and nothing on record shows it merged and approved. ${i.lead}, please answer here: set used_status and used_status_source with the PR or config link as evidence. Gate: ${i.link}`;
}

/** The first GitHub pull request link in the text, or null. */
export function prUrlOf(text: string): string | null {
  const m = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+/.exec(text ?? '');
  return m ? m[0] : null;
}

/** The fields the inference writes onto a loop and its Codex row. New field names only; nothing is renamed. */
export function usedFields(inf: { used_status: UsedStatus; used_status_source: UsedSource | null; evidence: string[] }, now: Date, gateId: string): Record<string, unknown> {
  return { used_status: inf.used_status, used_status_source: inf.used_status_source, used_evidence: inf.evidence, used_checked_at: now.toISOString(), used_gate_id: gateId };
}
