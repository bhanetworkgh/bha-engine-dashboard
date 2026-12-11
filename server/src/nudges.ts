/**
 * The Nudge store (11 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796914540.879029 and 1796930066.906559, SOP 38e146fc
 * "Nudge spec: default pattern", build gate BG-1796991194187-P1SP, record LOOP-1796928392188-BD8Y).
 *
 * Until now send_nudge sent a DM and wrote an audit line and nothing else, so a nudge could be repeated, never
 * escalated and never closed on proof. This is the record the spec describes:
 *
 *   - One row per nudge: recipient, owner, loop_ids, checklist, due_date, thread_link, sent_at, status
 *     (pending, sent, acked, closed), escalation_target, escalation_after_hours, dedupe_key.
 *   - One open nudge per recipient and checklist for any loop it names: a second send is skipped and names the open one.
 *   - A nudge counts as sent only when Slack confirmed the DM, so the row is written after the DM, never before.
 *   - The default cadence is a pure rule (`cadenceStep`): reminder 1 at 24 hours after due_date, reminder 2 at 72,
 *     escalation at 168, never to a builder who has left BHA or while snoozed, nothing once closed.
 *   - A nudge closes on proof: a link posted under it, or Destiny or Jason closing it. Slack alone is never proof.
 *
 * The sweep that sends reminders and escalations is in nudgeSweep.ts. It is NOT scheduled: it runs only through
 * run_nudge_sweep (dry run by default). The Pilot 1 guardrail (no automatic DMs to Jegan or Kavin on Stage 1 asks,
 * SOP 38e146fc section 6) is held there.
 */
import { query, type Queryable } from './pg';
import { isFormerBuilder } from './sources';

export const RULE = {
  reminder1_hours: 24,
  reminder2_hours: 72,
  escalation_hours: 168,
  escalation_target: 'U0A9V97949F',
  closers: ['U0AEW3TBYH1', 'U0A9V97949F'],
} as const;

export type NudgeStatus = 'pending' | 'sent' | 'acked' | 'closed';
export const OPEN_STATES: readonly NudgeStatus[] = ['pending', 'sent', 'acked'];

export type NudgeRow = {
  nudge_id: string;
  recipient_slack_id: string;
  owner: string | null;
  loop_ids: string[];
  checklist: string;
  due_date: string | Date | null;
  status: NudgeStatus;
  reminders_sent: number;
  escalated_at: string | Date | null;
  snoozed_until: string | Date | null;
  escalation_after_hours: number;
};

const LOOP_RE = /^LOOP-\d+-[A-Z0-9]{4}$/;

/** recipient:loop_id:checklist, with several loops joined by "+" in sorted order so the same set is the same key. */
export function dedupeKey(recipient: string, loopIds: string[], checklist: string): string {
  const loops = [...new Set(loopIds.map((l) => l.trim()).filter(Boolean))].sort().join('+');
  return `${recipient.trim()}:${loops}:${checklist.trim().toLowerCase().replace(/\s+/g, '-')}`;
}

export type TrackedInput = { loop_ids: string[]; checklist: string; due_date: string | null; owner: string | null; thread_link: string | null; escalation_target: string; escalation_after_hours: number };

/** Reads the optional tracking arguments of send_nudge. A nudge is tracked only when it names its checklist and at least one loop. */
export function trackedFrom(args: Record<string, unknown>): { tracked: TrackedInput | null; error: string | null } {
  let rawLoops = args.loop_ids;
  // A client may send the list as a JSON-encoded string ('["LOOP-1-AAAA"]'); that is the same list.
  if (typeof rawLoops === 'string') {
    try {
      const p = JSON.parse(rawLoops);
      if (Array.isArray(p)) rawLoops = p;
    } catch {
      /* a plain string */
    }
  }
  const loops = (Array.isArray(rawLoops) ? rawLoops : typeof rawLoops === 'string' ? rawLoops.split(/[\s,;]+/) : []).map((x) => String(x).trim()).filter(Boolean);
  const checklist = typeof args.checklist === 'string' ? args.checklist.trim() : '';
  if (!loops.length && !checklist) return { tracked: null, error: null };
  if (!loops.length || !checklist) return { tracked: null, error: 'A tracked nudge names both its loop_ids and its checklist; one of them is missing, so nothing was sent.' };
  const bad = loops.filter((l) => !LOOP_RE.test(l));
  if (bad.length) return { tracked: null, error: `Not loop ids: ${bad.join(', ')}. A loop id looks like LOOP-1796928392188-BD8Y.` };
  let due: string | null = null;
  if (args.due_date !== undefined && args.due_date !== null && args.due_date !== '') {
    const t = Date.parse(String(args.due_date));
    if (Number.isNaN(t)) return { tracked: null, error: `due_date "${String(args.due_date)}" is not a date. Use YYYY-MM-DD or a full timestamp with its zone.` };
    due = new Date(t).toISOString();
  }
  const target = typeof args.escalation_target === 'string' && /\b([UW][A-Z0-9]{6,})\b/.test(args.escalation_target) ? (args.escalation_target.match(/\b([UW][A-Z0-9]{6,})\b/) as RegExpMatchArray)[1] : RULE.escalation_target;
  return {
    tracked: {
      loop_ids: [...new Set(loops)],
      checklist,
      due_date: due,
      owner: typeof args.owner === 'string' && args.owner.trim() ? args.owner.trim() : null,
      thread_link: typeof args.thread_link === 'string' && args.thread_link.trim() ? args.thread_link.trim() : null,
      escalation_target: target,
      escalation_after_hours: RULE.escalation_hours,
    },
    error: null,
  };
}

export type Step = 'reminder_1' | 'reminder_2' | 'escalate';

/**
 * The default cadence, pure. Hours are counted from due_date, never from sent_at. Closed, snoozed, a recipient who
 * has left BHA and a nudge with no due_date get nothing. The latest due step is returned alone: a nudge found 8 days
 * late is escalated, not sent two reminders and then the escalation.
 */
export function cadenceStep(n: NudgeRow, now: Date): Step | null {
  if (n.status === 'closed' || !n.due_date) return null;
  if (isFormerBuilder(n.recipient_slack_id)) return null;
  if (n.snoozed_until && new Date(n.snoozed_until).getTime() > now.getTime()) return null;
  const hours = (now.getTime() - new Date(n.due_date).getTime()) / 3_600_000;
  if (hours >= (n.escalation_after_hours || RULE.escalation_hours) && !n.escalated_at) return 'escalate';
  if (hours >= RULE.reminder2_hours && n.reminders_sent < 2) return 'reminder_2';
  if (hours >= RULE.reminder1_hours && n.reminders_sent < 1) return 'reminder_1';
  return null;
}

/** Open nudges that already cover this recipient and checklist for any of these loops. */
export async function openFor(recipients: string[], t: TrackedInput, db: Queryable | null = null): Promise<Map<string, { nudge_id: string; status: string; loop_ids: string[] }>> {
  const out = new Map<string, { nudge_id: string; status: string; loop_ids: string[] }>();
  if (!recipients.length) return out;
  const q = db ? db.query.bind(db) : query;
  const r = await q<{ nudge_id: string; recipient_slack_id: string; status: string; loop_ids: string[] }>(
    `SELECT nudge_id, recipient_slack_id, status, loop_ids FROM engine_nudges
      WHERE recipient_slack_id = ANY($1) AND lower(checklist) = lower($2) AND status = ANY($3) AND loop_ids && $4::text[]`,
    [recipients, t.checklist, OPEN_STATES, t.loop_ids],
  );
  for (const row of r.rows) if (!out.has(row.recipient_slack_id)) out.set(row.recipient_slack_id, { nudge_id: row.nudge_id, status: row.status, loop_ids: row.loop_ids });
  return out;
}

/** Writes the record for a DM Slack confirmed. Never called for a send that failed. */
export async function record(args: { recipient: string; t: TrackedInput; slackTs: string; channel: string; auditId: number | null; sentBy: string }): Promise<string> {
  const id = `NUD-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  await query(
    `INSERT INTO engine_nudges
       (nudge_id, recipient_slack_id, owner, loop_ids, checklist, due_date, thread_link, sent_at, status,
        escalation_target, escalation_after_hours, dedupe_key, slack_ts, slack_channel, audit_id, sent_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,now(),'sent',$8,$9,$10,$11,$12,$13,$14)`,
    [id, args.recipient, args.t.owner, args.t.loop_ids, args.t.checklist, args.t.due_date, args.t.thread_link, args.t.escalation_target, args.t.escalation_after_hours, dedupeKey(args.recipient, args.t.loop_ids, args.t.checklist), args.slackTs || null, args.channel || null, args.auditId, args.sentBy],
  );
  return id;
}

/** Close on proof (a link) or by Destiny or Jason. Slack alone is never proof. */
export function closeCheck(by: string, proof: string | null | undefined, reason: string | null | undefined): { ok: true } | { ok: false; reason: string } {
  const hasLink = !!proof && /^https?:\/\/\S+$/.test(proof.trim());
  const isCloser = (RULE.closers as readonly string[]).includes(by);
  if (hasLink) return { ok: true };
  if (isCloser && reason && reason.trim().length >= 8) return { ok: true };
  return { ok: false, reason: isCloser ? 'A close without a proof link needs a reason of 8 characters or more.' : 'Only a proof link, or Destiny or Jason with a reason, closes a nudge. A Slack reply alone is not proof.' };
}

const SNOOZE_MAX_DAYS = 30;

type DbLike = { query: Queryable['query'] };

/** Closes one open nudge. Destiny or Jason are the callers of the tool; closeCheck still decides what counts as proof. */
export async function closeNudge(
  a: { nudge_id: string; by: string; proof?: string | null; reason?: string | null },
  db: DbLike | null = null,
): Promise<{ ok: true; nudge_id: string; status: 'closed' } | { ok: false; reason: string; message: string }> {
  const q = db ? db.query.bind(db) : query;
  const id = a.nudge_id.trim();
  const cur = await q<{ status: string }>(`SELECT status FROM engine_nudges WHERE nudge_id = $1`, [id]);
  if (!cur.rows[0]) return { ok: false, reason: 'not_found', message: `No nudge ${id}.` };
  if (cur.rows[0].status === 'closed') return { ok: false, reason: 'already_closed', message: `${id} is already closed.` };
  const chk = closeCheck(a.by, a.proof, a.reason);
  if (!chk.ok) return { ok: false, reason: 'proof_required', message: chk.reason };
  const proof = (a.proof && a.proof.trim()) || null;
  const why = (a.reason && a.reason.trim()) || null;
  const r = await q(
    `UPDATE engine_nudges SET status = 'closed', closed_at = now(), closed_by = $2, close_proof = $3 WHERE nudge_id = $1 AND status <> 'closed'`,
    [id, a.by, [proof, why].filter(Boolean).join(' | ')],
  );
  if (!r.rowCount) return { ok: false, reason: 'already_closed', message: `${id} was closed by someone else a moment ago.` };
  return { ok: true, nudge_id: id, status: 'closed' };
}

/** Pauses the cadence until a date (at most 30 days ahead), or ends the pause. */
export async function snoozeNudge(
  a: { nudge_id: string; until?: string | null; clear?: boolean },
  now: Date = new Date(),
  db: DbLike | null = null,
): Promise<{ ok: true; nudge_id: string; snoozed_until: string | null } | { ok: false; reason: string; message: string }> {
  const q = db ? db.query.bind(db) : query;
  const id = a.nudge_id.trim();
  let until: string | null = null;
  if (!a.clear) {
    const t = Date.parse(String(a.until ?? ''));
    if (Number.isNaN(t)) return { ok: false, reason: 'bad_date', message: 'until must be a date (YYYY-MM-DD or a timestamp with its zone), or pass clear: true.' };
    if (t <= now.getTime()) return { ok: false, reason: 'date_in_past', message: 'until must be in the future.' };
    if (t - now.getTime() > SNOOZE_MAX_DAYS * 86_400_000) return { ok: false, reason: 'too_far', message: `A snooze is at most ${SNOOZE_MAX_DAYS} days.` };
    until = new Date(t).toISOString();
  }
  const r = await q(`UPDATE engine_nudges SET snoozed_until = $2 WHERE nudge_id = $1 AND status <> 'closed'`, [id, until]);
  if (!r.rowCount) return { ok: false, reason: 'not_open', message: `${id} is not an open nudge.` };
  return { ok: true, nudge_id: id, snoozed_until: until };
}
