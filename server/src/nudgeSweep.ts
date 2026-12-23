/**
 * The nudge sweep (11 Dec 2026, Destiny; SOP 38e146fc, record LOOP-1796928392188-BD8Y).
 *
 * Sends the reminders and the escalation that nudges.cadenceStep says are due. `sweep` is a function. It runs two ways:
 *   - run_nudge_sweep, the write tool: a dry run unless told otherwise, Destiny or Jason only, refused on any agent token.
 *   - `scheduledPass`, from the hourly timer in index.ts (12 Dec 2026, Destiny; Jason, C0ASMPYQLG3 1797023319.782829:
 *     the nudge lane is Destiny's to switch on inside a safe envelope). The envelope is SCHEDULE below: a send window,
 *     a cap per pass, a kill switch and a dry-run switch, all read from the environment so no deploy is needed to stop it.
 *
 * Rules held here (SOP 38e146fc section 6):
 *   - Never an automatic reminder or escalation DM for Jegan or Kavin, never one that names the Stage 1 gate loops
 *     H9KF and L4WA, never one escalated to them. Such a nudge is listed as held_by_guardrail and nothing is sent.
 *   - Never to a builder who has left BHA (cadenceStep gives them nothing; an escalation target who left is held).
 *   - The step is claimed on the row before the DM and given back if Slack refuses. One engine event per outcome.
 *   - Reminders 1 and 2 go to the recipient; the escalation goes to escalation_target.
 *   - Closed and snoozed nudges get nothing (cadenceStep).
 *   - A P1 or waterfall nudge is not here: p1NudgeFlow.ts runs it (23 Dec 2026, SOP e8688a56) and marks it `flow`.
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

/** The safe envelope of the hourly pass. The guardrail below (Jegan, Kavin, H9KF, L4WA) applies to it unchanged. */
export const SCHEDULE = {
  every_minutes: 60,
  /** Sends only between these UTC hours (inclusive start, exclusive end): daytime for the builders, not 03:00. */
  window_utc: [6, 17] as readonly [number, number],
  /** At most this many DMs in one pass; the rest wait for the next hour. */
  max_per_pass: 5,
} as const;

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
  load: async () => (await query<SweepRow>(`SELECT ${COLS} FROM engine_nudges WHERE status IN ('pending','sent','acked') AND due_date IS NOT NULL AND flow IS DISTINCT FROM 'p1_waterfall' ORDER BY due_date LIMIT 500`)).rows,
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
};

/** One pass. dry_run (the default) reads and plans and writes and sends nothing. */
export async function sweep(opts: { dry_run?: boolean; max?: number }, deps: SweepDeps = defaultDeps): Promise<SweepResult> {
  const dry = opts.dry_run !== false;
  const rows = await deps.load();
  const byId = new Map(rows.map((r) => [r.nudge_id, r]));
  const p = plan(rows, deps.now());
  const out: SweepResult = { ok: true, dry_run: dry, open_nudges: rows.length, would_send: p.send, held_by_guardrail: p.held, sent: [], failed: [], skipped_claimed: [] };
  if (dry) return out;
  const cap = typeof opts.max === 'number' && opts.max > 0 ? Math.trunc(opts.max) : Infinity;
  for (const it of p.send.slice(0, cap)) {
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

/**
 * The nudge_sweep_pass event is a CONTRACT (13 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796909394.829049). This is the one
 * place it is defined; SOP f3b947b3 item 8 lists the same fields. A pass whose payload drops or nulls any of them throws
 * (a loud failure, never a quietly thinner event), and test:nudge-sweep fails if this list and the payload ever disagree.
 * A change to the lane (new window, guardrail, escalation) updates the SOP and this contract and the test first, then code.
 */
export const PASS_EVENT_FIELDS = ['window_utc', 'hour_utc', 'kill_switch', 'scope', 'cap', 'sent', 'failed', 'held', 'open_nudges', 'sent_count', 'failed_count', 'held_count'] as const;

/** Who and what the lane may reach (SOP f3b947b3 item 7). */
export const PASS_SCOPE = { dms: 'internal_only', external_clients: false, guardrail_people: GUARDRAIL.people, guardrail_loops: GUARDRAIL.loops } as const;

export function passEventDetail(result: SweepResult, hour: number, mode: string): Record<string, unknown> {
  const detail = { sent: result.sent.map((x) => `${x.nudge_id}:${x.step}`), failed: result.failed.map((x) => `${x.nudge_id}:${x.step}:${x.error}`), held: result.held_by_guardrail.map((x) => x.nudge_id), open_nudges: result.open_nudges, cap: SCHEDULE.max_per_pass, window_utc: `${SCHEDULE.window_utc[0]}:00-${SCHEDULE.window_utc[1]}:00`, hour_utc: hour, kill_switch: { env: 'NUDGE_SWEEP', state: mode }, scope: PASS_SCOPE, sent_count: result.sent.length, failed_count: result.failed.length, held_count: result.held_by_guardrail.length };
  assertPassEvent(detail);
  return detail;
}

/** Throws, naming every field that is missing or null. */
export function assertPassEvent(detail: Record<string, unknown>): void {
  const bad = PASS_EVENT_FIELDS.filter((f) => detail[f] === undefined || detail[f] === null);
  if (bad.length) throw new Error(`nudge_sweep_pass contract broken: missing or null ${bad.join(', ')}`);
}

export type ScheduledOutcome =
  | { ran: false; why: 'switched_off' | 'outside_window'; detail: string }
  | { ran: true; dry_run: boolean; result: SweepResult };

/**
 * One timer tick (12 Dec 2026). NUDGE_SWEEP=off is the kill switch, NUDGE_SWEEP=dry plans and records nothing, and a
 * pass outside the send window does nothing. A pass that sends, fails or holds something leaves one engine event, so
 * the first runs can be read back as proof; an empty pass leaves none.
 */
export async function scheduledPass(env: Record<string, string | undefined> = process.env, deps: SweepDeps = defaultDeps): Promise<ScheduledOutcome> {
  const mode = String(env.NUDGE_SWEEP || 'on').trim().toLowerCase();
  if (mode === 'off') return { ran: false, why: 'switched_off', detail: 'NUDGE_SWEEP=off' };
  const hour = deps.now().getUTCHours();
  if (hour < SCHEDULE.window_utc[0] || hour >= SCHEDULE.window_utc[1]) return { ran: false, why: 'outside_window', detail: `${hour}:00 UTC is outside ${SCHEDULE.window_utc[0]}:00 to ${SCHEDULE.window_utc[1]}:00 UTC` };
  const dry = mode === 'dry';
  const result = await sweep({ dry_run: dry, max: SCHEDULE.max_per_pass }, deps);
  if (!dry && (result.sent.length || result.failed.length || result.held_by_guardrail.length)) {
    await deps.event('nudge_sweep_pass', 'nudge-sweep', passEventDetail(result, hour, mode));
  }
  return { ran: true, dry_run: dry, result };
}
