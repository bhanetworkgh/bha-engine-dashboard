/**
 * The nudge sweep (11 Dec 2026, Destiny; SOP 38e146fc, record LOOP-1796928392188-BD8Y).
 *
 * Sends the reminders and the escalation that nudges.cadenceStep says are due. It is a function and nothing else:
 * it can be run by the write tool run_nudge_sweep (a dry run unless told otherwise, Destiny or Jason only, refused on
 * any agent token), and since 12 Dec 2026 also by an hourly timer inside a safe envelope (AUTO below, started in
 * index.ts): off with NUDGE_SWEEP_AUTO=off, at most AUTO.max_sends_per_pass DMs a pass, guardrail people never sent.
 *
 * Rules held here (SOP 38e146fc section 6):
 *   - Never an automatic reminder or escalation DM for Jegan or Kavin, never one that names the Stage 1 gate loops
 *     H9KF and L4WA, never one escalated to them. Such a nudge is listed as held_by_guardrail and nothing is sent.
 *   - Never to a builder who has left BHA (cadenceStep gives them nothing; an escalation target who left is held).
 *   - The step is claimed on the row before the DM and given back if Slack refuses. One engine event per outcome.
 *   - Reminders 1 and 2 go to the recipient; the escalation goes to escalation_target.
 *   - Closed and snoozed nudges get nothing (cadenceStep).
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as slack from './slack';
import { isFormerBuilder } from './sources';
import { cadenceStep, RULE, type NudgeRow, type Step } from './nudges';

export const GUARDRAIL = {
  /** Jegan, Kavin. */
  people: ['U0AF011R821', 'U0BNQGG020Y'] as readonly string[],
  /** LOOP-1794856525804-H9KF and LOOP-1791587880697-L4WA, the Stage 1 gate loops. */
  loops: ['LOOP-1794856525804-H9KF', 'LOOP-1791587880697-L4WA'] as readonly string[],
} as const;

/** The envelope of the hourly timer (Jason, 11 Dec 2026: turn it on inside a safe envelope, log, watch, adjust). */
export const AUTO = { every_minutes: 60, max_sends_per_pass: 5 } as const;
export const autoEnabled = (env: Record<string, string | undefined> = process.env): boolean => String(env.NUDGE_SWEEP_AUTO || 'on').toLowerCase() !== 'off';

export type SweepRow = NudgeRow & { escalation_target: string; thread_link: string | null };

export type PlanItem = { nudge_id: string; step: Step; to: string; recipient: string; loop_ids: string[]; checklist: string };
export type HeldItem = { nudge_id: string; step: Step; recipient: string; reason: 'held_by_guardrail' | 'escalation_target_left_bha'; detail: string };

/** Why this nudge may not be sent automatically, or null. */
export function guardrailReason(n: Pick<SweepRow, 'recipient_slack_id' | 'escalation_target' | 'loop_ids'>): string | null {
  if (GUARDRAIL.people.includes(n.recipient_slack_id)) return `recipient ${n.recipient_slack_id} is on the Pilot 1 guardrail`;
  if (GUARDRAIL.people.includes(n.escalation_target)) return `escalation target ${n.escalation_target} is on the Pilot 1 guardrail`;
  const hit = n.loop_ids.filter((l) => GUARDRAIL.loops.includes(l));
  if (hit.length) return `names Stage 1 gate loop ${hit.join(', ')}`;
  return null;
}

/** Pure: what a pass would do for these rows at this time. */
export function plan(rows: SweepRow[], now: Date): { send: PlanItem[]; held: HeldItem[] } {
  const send: PlanItem[] = [];
  const held: HeldItem[] = [];
  for (const n of rows) {
    const step = cadenceStep(n, now);
    if (!step) continue;
    const g = guardrailReason(n);
    if (g) {
      held.push({ nudge_id: n.nudge_id, step, recipient: n.recipient_slack_id, reason: 'held_by_guardrail', detail: g });
      continue;
    }
    const to = step === 'escalate' ? n.escalation_target || RULE.escalation_target : n.recipient_slack_id;
    if (isFormerBuilder(to)) {
      held.push({ nudge_id: n.nudge_id, step, recipient: n.recipient_slack_id, reason: 'escalation_target_left_bha', detail: `${to} is no longer with BHA` });
      continue;
    }
    send.push({ nudge_id: n.nudge_id, step, to, recipient: n.recipient_slack_id, loop_ids: n.loop_ids, checklist: n.checklist });
  }
  return { send, held };
}

/** The DM text, in plain words. Never says anything is done. */
export function textFor(n: Pick<SweepRow, 'nudge_id' | 'recipient_slack_id' | 'loop_ids' | 'checklist' | 'due_date' | 'thread_link'>, step: Step): string {
  const loops = n.loop_ids.join(', ');
  const due = n.due_date ? new Date(n.due_date).toISOString().slice(0, 10) : 'no date set';
  const link = n.thread_link ? `\n\n${n.thread_link}` : '';
  if (step === 'escalate') {
    return `Nudge ${n.nudge_id} is still open a week after its due date. <@${n.recipient_slack_id}> was asked for "${n.checklist}" on ${loops} (due ${due}) and no proof has been recorded. It closes on a proof link, or when you or Destiny close it with a reason.${link}`;
  }
  const num = step === 'reminder_1' ? 'Reminder 1' : 'Reminder 2';
  return `${num}: "${n.checklist}" on ${loops} was due ${due} and is still open (${n.nudge_id}). It closes on a proof link posted under it; a reply here alone does not close it.${link}`;
}

export type SweepDeps = {
  load: () => Promise<SweepRow[]>;
  /** Claims the step on the row. True only if this call moved it. */
  claim: (n: SweepRow, step: Step) => Promise<boolean>;
  unclaim: (n: SweepRow, step: Step) => Promise<void>;
  send: (to: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  event: (type: string, subject: string, detail: Record<string, unknown>) => Promise<void>;
  now: () => Date;
};

const COLS = `nudge_id, recipient_slack_id, owner, loop_ids, checklist, due_date, status, reminders_sent, escalated_at, snoozed_until, escalation_after_hours, escalation_target, thread_link`;

export const defaultDeps: SweepDeps = {
  load: async () => (await query<SweepRow>(`SELECT ${COLS} FROM engine_nudges WHERE status IN ('pending','sent','acked') AND due_date IS NOT NULL ORDER BY due_date LIMIT 500`)).rows,
  claim: async (n, step) => {
    if (step === 'escalate') {
      const r = await query(`UPDATE engine_nudges SET escalated_at = now() WHERE nudge_id = $1 AND escalated_at IS NULL AND status <> 'closed'`, [n.nudge_id]);
      return !!r.rowCount;
    }
    const to = step === 'reminder_1' ? 1 : 2;
    const r = await query(`UPDATE engine_nudges SET reminders_sent = $3 WHERE nudge_id = $1 AND reminders_sent = $2 AND status <> 'closed'`, [n.nudge_id, n.reminders_sent, to]);
    return !!r.rowCount;
  },
  unclaim: async (n, step) => {
    if (step === 'escalate') await query(`UPDATE engine_nudges SET escalated_at = NULL WHERE nudge_id = $1`, [n.nudge_id]);
    else await query(`UPDATE engine_nudges SET reminders_sent = $2 WHERE nudge_id = $1 AND reminders_sent = $3`, [n.nudge_id, n.reminders_sent, step === 'reminder_1' ? 1 : 2]);
  },
  send: async (to, text) => {
    const r = await slack.botCall('chat.postMessage', { channel: to, text, unfurl_links: false });
    return r.ok ? { ok: true } : { ok: false, error: String(r.error || 'no confirmation from Slack') };
  },
  event: async (type, subject, detail) => {
    await engineEvents.record({ event_type: type, subject_id: subject, lane: 'GENIE', actor: 'nudge-sweep', detail }).catch(() => undefined);
  },
  now: () => new Date(),
};

export type SweepResult = {
  ok: true;
  dry_run: boolean;
  open_nudges: number;
  would_send: PlanItem[];
  held_by_guardrail: HeldItem[];
  sent: Array<PlanItem & { sent: true }>;
  failed: Array<PlanItem & { error: string }>;
  skipped_claimed: string[];
  /** Sends left for the next pass because the pass reached max_sends. */
  deferred_by_cap?: string[];
};

/** One pass. dry_run (the default) reads and plans and writes and sends nothing. */
export async function sweep(opts: { dry_run?: boolean; max_sends?: number }, deps: SweepDeps = defaultDeps): Promise<SweepResult> {
  const dry = opts.dry_run !== false;
  const rows = await deps.load();
  const byId = new Map(rows.map((r) => [r.nudge_id, r]));
  const p = plan(rows, deps.now());
  const out: SweepResult = { ok: true, dry_run: dry, open_nudges: rows.length, would_send: p.send, held_by_guardrail: p.held, sent: [], failed: [], skipped_claimed: [] };
  if (dry) return out;
  const cap = opts.max_sends && opts.max_sends > 0 ? opts.max_sends : Infinity;
  let attempted = 0;
  for (const it of p.send) {
    if (attempted >= cap) { (out.deferred_by_cap ||= []).push(it.nudge_id); continue; }
    attempted += 1;
    const n = byId.get(it.nudge_id) as SweepRow;
    // Claimed on the row before the DM, so two passes never send one step twice; given back if Slack refuses.
    if (!(await deps.claim(n, it.step))) {
      out.skipped_claimed.push(it.nudge_id);
      continue;
    }
    const res = await deps.send(it.to, textFor(n, it.step));
    if (!res.ok) {
      await deps.unclaim(n, it.step);
      out.failed.push({ ...it, error: res.error || 'not sent' });
      await deps.event('nudge_send_failed', it.nudge_id, { step: it.step, to: it.to, error: res.error });
      continue;
    }
    out.sent.push({ ...it, sent: true });
    await deps.event(it.step === 'escalate' ? 'nudge_escalated' : 'nudge_reminder_sent', it.nudge_id, { step: it.step, to: it.to, recipient: it.recipient, loop_ids: it.loop_ids });
  }
  return out;
}
