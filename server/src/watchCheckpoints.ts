/**
 * Date-aligned checkpoints on a Decision Watch (31 Dec 2026, Destiny — LOOP-1798572193294-BKZY closure bar (a) to (f);
 * Jason, C0ASMPYQLG3 1798494549.265149).
 *
 * A watch may carry dated checkpoints. Such a watch gets no wait-based reminders and no escalation: each checkpoint
 * posts at most one reminder before its due time and, if its check is not met at the due time, one typed miss after
 * it. Nothing is posted twice and no reminder goes after a due time. Pure except `loopFields`.
 */
import { query } from './pg';
import * as decisionClose from './decisionClose';
import { PASS_DECISION, PASS_FIELD, FIELD as LABELS_FIELD } from './usMainsLabels';

export const CHECKS = ['order_ids', 'label_photos', 'mains_gate', 'manual'] as const;
export type Check = (typeof CHECKS)[number];

export interface Checkpoint {
  key: string;
  label: string;
  due_at: string;
  check: Check;
  /** The code a miss is recorded under. Each checkpoint keeps its own. */
  miss_code: string;
  remind_before_h?: number | null;
  /** A record the posts name, e.g. LOOP-…-LM7W. */
  names?: string | null;
  reminded_at?: string | null;
  judged_at?: string | null;
  outcome?: 'met' | 'missed' | null;
  /** What shows it: a proof link for a met one, or where a miss was already surfaced by hand. */
  note?: string | null;
  /** Set by order-to-watch (1 Jan 2027): the checkpoint is added to the wait-based reminders, not in place of them. */
  keeps_reminders?: boolean;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const PARTS: [string, RegExp][] = [
  ['pump', /pump|aapw/i],
  ['light', /light|sunco/i],
  ['12 V supply', /12\s?v|waveshare|psu/i],
  ['Pi supply', /\bpi\b|raspberry/i],
  ['fan', /\bfan\b|hurricane/i],
];
const LABEL_PARTS = ['pump', 'light', 'psu_12v', 'pi_supply', 'fan'];

/** Parse what a caller sent. State (reminded, judged) is carried over only for the same key at the same due time. */
export function parse(input: unknown, held: Checkpoint[] | null): { ok: true; checkpoints: Checkpoint[] } | { ok: false; message: string } {
  if (!Array.isArray(input) || input.length > 10) return { ok: false, message: 'checkpoints is a list of at most 10.' };
  const out: Checkpoint[] = [];
  for (const raw of input) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const key = str(c.key);
    const label = str(c.label);
    const check = str(c.check) as Check;
    const miss = str(c.miss_code);
    const due = str(c.due_at);
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(key) || out.some((x) => x.key === key)) return { ok: false, message: 'Each checkpoint needs its own short key.' };
    if (label.length < 8 || label.length > 300) return { ok: false, message: `${key}: say what is due, in 8 to 300 characters.` };
    if (!CHECKS.includes(check)) return { ok: false, message: `${key}: check is one of ${CHECKS.join(', ')}.` };
    if (!/^[a-z0-9_]{3,60}$/.test(miss)) return { ok: false, message: `${key}: miss_code is lower case words joined by underscores.` };
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(due) || Number.isNaN(Date.parse(due))) return { ok: false, message: `${key}: due_at is a date and time with its zone, e.g. 2027-01-05T23:59:00Z.` };
    const before = c.remind_before_h === undefined || c.remind_before_h === null ? null : Number(c.remind_before_h);
    if (before !== null && !(before >= 1 && before <= 72)) return { ok: false, message: `${key}: remind_before_h is 1 to 72 hours.` };
    const dueAt = new Date(due).toISOString();
    const old = held?.find((h) => h.key === key && h.due_at === dueAt);
    const already = str(c.already_surfaced);
    out.push({
      key,
      label,
      due_at: dueAt,
      check,
      miss_code: miss,
      remind_before_h: before,
      names: str(c.names) || null,
      reminded_at: old?.reminded_at ?? null,
      judged_at: old?.judged_at ?? (already ? new Date().toISOString() : null),
      outcome: old?.outcome ?? (already ? 'missed' : null),
      note: old?.note ?? (already || null),
      ...(c.keeps_reminders === true ? { keeps_reminders: true } : {}),
    });
  }
  return { ok: true, checkpoints: out.sort((a, b) => a.due_at.localeCompare(b.due_at)) };
}

/** Whether these checkpoints stand in for the wait-based reminders. */
export const replacesReminders = (cps: Checkpoint[] | null | undefined): boolean => Boolean(cps?.some((c) => !c.keeps_reminders));

/** Whether the check is met on the linked loop's fields, and if not, what is missing. */
export function judge(check: Check, fields: Record<string, unknown> | null): { met: boolean; missing: string } {
  if (check === 'manual') return { met: false, missing: 'no qualifying answer is logged on the watch' };
  if (!fields) return { met: false, missing: 'no linked loop could be read' };
  if (check === 'order_ids') {
    const v = str(fields['US order ids']);
    if (!v || /^to be filled/i.test(v)) return { met: false, missing: '"US order ids" is empty' };
    const gone = PARTS.filter(([, re]) => !re.test(v)).map(([n]) => n);
    return gone.length ? { met: false, missing: `"US order ids" names no order for: ${gone.join(', ')}` } : { met: true, missing: '' };
  }
  if (check === 'label_photos') {
    const list = Array.isArray(fields[LABELS_FIELD]) ? (fields[LABELS_FIELD] as Record<string, unknown>[]) : [];
    const gone = LABEL_PARTS.filter((p) => !list.some((l) => str(l?.part_id) === p && str(l?.evidence_id)));
    return gone.length ? { met: false, missing: `no label photo listed for: ${gone.join(', ')}` } : { met: true, missing: '' };
  }
  const decided = str(fields.Status) === 'Closed' || /^(passed|failed)$/i.test(str(fields[PASS_FIELD])) || decisionClose.decisionsOf(fields).some((d) => d.name.toUpperCase() === PASS_DECISION);
  return decided ? { met: true, missing: '' } : { met: false, missing: 'no mains gate decision is recorded' };
}

/** What the next pass would do, and when. null when nothing more will ever be posted. */
export function nextStep(cps: Checkpoint[]): { at: Date; kind: 'remind' | 'judge'; checkpoint: Checkpoint } | null {
  const steps = cps
    .filter((c) => !c.judged_at)
    .map((c) => {
      const due = Date.parse(c.due_at);
      return c.remind_before_h && !c.reminded_at
        ? { at: new Date(due - c.remind_before_h * 3_600_000), kind: 'remind' as const, checkpoint: c }
        : { at: new Date(due), kind: 'judge' as const, checkpoint: c };
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  return steps[0] ?? null;
}

/** Every step owed now, oldest due first. A reminder whose due time has passed is never sent. */
export function owed(cps: Checkpoint[], now: Date): Array<{ kind: 'remind' | 'judge'; checkpoint: Checkpoint }> {
  return cps.flatMap((c): Array<{ kind: 'remind' | 'judge'; checkpoint: Checkpoint }> => {
    if (c.judged_at) return [];
    const due = Date.parse(c.due_at);
    if (due <= now.getTime()) return [{ kind: 'judge', checkpoint: c }];
    return c.remind_before_h && !c.reminded_at && due - c.remind_before_h * 3_600_000 <= now.getTime() ? [{ kind: 'remind', checkpoint: c }] : [];
  });
}

const when = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

export function reminderText(watchId: string, owner: string, c: Checkpoint, missing: string): string {
  return `:hourglass_flowing_sand: <@${owner}> *Decision Watch \`${watchId}\`, checkpoint ${c.key}* is due ${when(c.due_at)}: ${c.label}\nNow: ${missing}.${c.names ? ` It concerns ${c.names}.` : ''} Missing that time is recorded as \`${c.miss_code}\`.`;
}

export function missText(watchId: string, owner: string, c: Checkpoint, missing: string, loggedOn: string | null): string {
  return `:red_circle: <@${owner}> *Missed checkpoint ${c.key}* on \`${watchId}\`: \`${c.miss_code}\`\n${c.label} It was due ${when(c.due_at)} and ${missing}.${c.names ? ` It concerns ${c.names}.` : ''}${loggedOn ? ` Recorded on ${loggedOn}.` : ''} The watch stays open.`;
}

export function missLine(day: string, watchId: string, c: Checkpoint, missing: string): string {
  return `${day} (engine): GOVERNANCE MISS ${c.miss_code} [${watchId} ${c.key}]. ${c.label} Due ${when(c.due_at)}; ${missing}.`;
}

/** The sentence `how_it_moves` adds for a watch with checkpoints. */
export function words(cps: Checkpoint[]): string {
  if (!replacesReminders(cps)) return `It also carries the dated order: ${cps.map((x) => `${when(x.due_at)}${x.judged_at ? ` (${x.outcome})` : ''}`).join('; ')}. The normal reminders still run, and a missed order is posted once, after its time.`;
  const state = (c: Checkpoint) => (c.judged_at ? `${c.outcome}` : c.remind_before_h ? `reminder ${c.remind_before_h} h before` : 'no reminder before');
  return `It runs on dated checkpoints, not on the wait: ${cps.map((c) => `${c.key} ${when(c.due_at)} (${state(c)})`).join('; ')}. A reply does not move a checkpoint, no other reminder or escalation is sent, and a missed one is posted once, after its time, as its own failure code.`;
}

export async function loopFields(loopId: string): Promise<{ id: string; fields: Record<string, unknown> } | null> {
  const r = await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [loopId]);
  return r.rows[0] ?? null;
}
