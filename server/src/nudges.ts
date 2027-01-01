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
 *     The same ask in other words within 30 minutes counts as the same checklist (`sameAsk`, 24 Dec 2026).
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
import { DUPLICATE_WINDOW_MIN, similarity } from './nudgeGuard';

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

export type TrackedInput = { loop_ids: string[]; checklist: string; due_date: string | null; owner: string | null; thread_link: string | null; escalation_target: string; escalation_after_hours: number; checklist_from_text?: boolean };

/**
 * A checklist name read from the nudge's own text, for a tracked nudge that named its loops and not its checklist
 * (12 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797035591.331469: a valid nudge sends without anyone hand-fixing a
 * checklist first). The first sentence, mentions taken out, cut at a word near 100 characters. Pure.
 */
export function checklistFromText(text: string, loops: string[] = []): string {
  const plain = String(text || '')
    .replace(/<@[UW][A-Z0-9]+(\|[^>]*)?>/g, '')
    .replace(/<(https?:[^|>]+)(\|[^>]*)?>/g, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:;.-]+/, '')
    .trim();
  const first = (plain.split(/(?<=[.!?])\s|\n/)[0] || '').trim().replace(/[.!?:;,]+$/, '');
  if (!first) return loops.length ? `Nudge on ${loops.join(', ')}` : 'Nudge';
  if (first.length <= 100) return first;
  const cut = first.slice(0, 100);
  const at = cut.lastIndexOf(' ');
  return (at > 40 ? cut.slice(0, at) : cut).trim();
}

/**
 * Reads the optional tracking arguments of send_nudge. A nudge is tracked when it names at least one loop: a
 * missing checklist is read from the text (checklist_from_text), and a checklist with no loops takes the LOOP- ids
 * the text names, or is sent untracked with a note saying so. Only a malformed loop id or due date is refused, and
 * the refusal says exactly which.
 */
export function trackedFrom(args: Record<string, unknown>): { tracked: TrackedInput | null; error: string | null; note?: string } {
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
  const given = typeof args.checklist === 'string' ? args.checklist.trim() : '';
  const text = typeof args.text === 'string' ? args.text : '';
  if (!loops.length && !given) return { tracked: null, error: null };
  if (!loops.length) {
    const named = [...new Set(text.match(/LOOP-\d+-[A-Z0-9]{4}/g) ?? [])];
    if (!named.length) return { tracked: null, error: null, note: `Sent untracked: the checklist "${given}" named no loop, and the text names no LOOP- id, so there is nothing to track it on.` };
    loops.push(...named);
  }
  const checklist = given || checklistFromText(text, loops);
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
      ...(given ? {} : { checklist_from_text: true }),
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

/** How much two checklists must share to be the same ask. Set by hand on 17 real pairs of 17 to 24 Dec, sent to one person on one loop within the hour (see nudge-repeat.test.cjs). */
export const SAME_ASK_SIMILARITY = 0.55;

/**
 * The same ask in other words (24 Dec 2026, Destiny; XE9Z, audits 20767 to 20785: one ask reworded three times was three
 * DMs each). Loop ids are left out, since every ask on a loop shares them. Where each side names a number the other
 * lacks (rack 1 and rack 2, PR 45 and PR 85) they are different asks. Pure.
 */
export function sameAsk(a: string, b: string): boolean {
  const x = a.replace(/LOOP-\d+-[A-Z0-9]{4}/gi, ' '), y = b.replace(/LOOP-\d+-[A-Z0-9]{4}/gi, ' ');
  if (similarity(x, y) < SAME_ASK_SIMILARITY) return false;
  const numbered = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => /\d/.test(w)));
  const m = numbered(x), n = numbered(y);
  return ![...m].some((w) => !n.has(w)) || ![...n].some((w) => !m.has(w));
}

export type OpenNudge = { nudge_id: string; status: string; loop_ids: string[]; reworded?: boolean; due_date?: string | Date | null };

/**
 * Open nudges that already cover this recipient for any of these loops: the same checklist at any age, or the same ask
 * reworded (`reworded: true`) when the open one was sent in the last 30 minutes.
 */
export async function openFor(recipients: string[], t: TrackedInput, db: Queryable | null = null): Promise<Map<string, OpenNudge>> {
  const out = new Map<string, OpenNudge>();
  if (!recipients.length) return out;
  const q = db ? db.query.bind(db) : query;
  const r = await q<{ nudge_id: string; recipient_slack_id: string; status: string; loop_ids: string[]; checklist: string; due_date: string | Date | null; same: boolean }>(
    `SELECT nudge_id, recipient_slack_id, status, loop_ids, checklist, due_date, lower(checklist) = lower($2) AS same FROM engine_nudges
      WHERE recipient_slack_id = ANY($1) AND status = ANY($3) AND loop_ids && $4::text[]
        AND (lower(checklist) = lower($2) OR sent_at > now() - ($5 || ' minutes')::interval)
      ORDER BY same DESC, sent_at DESC`,
    [recipients, t.checklist, OPEN_STATES, t.loop_ids, String(DUPLICATE_WINDOW_MIN)],
  );
  for (const row of r.rows) {
    if (out.has(row.recipient_slack_id) || !(row.same || sameAsk(row.checklist, t.checklist))) continue;
    out.set(row.recipient_slack_id, { nudge_id: row.nudge_id, status: row.status, loop_ids: row.loop_ids, ...(row.same ? {} : { reworded: true, due_date: row.due_date }) });
  }
  return out;
}

/** Whether a reworded ask names a need-by the open nudge does not have. A bare date on the same day is not a move. Pure. */
export function needByMoved(given: unknown, open: string | Date | null | undefined): boolean {
  const raw = String(given ?? '').trim();
  const t = Date.parse(raw);
  if (!raw || Number.isNaN(t)) return false;
  if (!open) return true;
  const was = new Date(open);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return was.toISOString().slice(0, 10) !== raw;
  return was.getTime() !== t;
}

/**
 * Puts a moved need-by on the open nudge once its DM is confirmed, so one ask stays one record. sent_at stays the first
 * send, so an answer given since then still counts. False when the nudge was closed meanwhile.
 */
export async function moveNeedBy(open: OpenNudge, args: { recipient: string; t: TrackedInput; slackTs: string; channel: string }): Promise<boolean> {
  const loops = [...new Set([...open.loop_ids, ...args.t.loop_ids])];
  const r = await query(
    `UPDATE engine_nudges SET due_date = $2, checklist = $3, dedupe_key = $4, slack_ts = $5, slack_channel = $6, loop_ids = $7 WHERE nudge_id = $1 AND status <> 'closed'`,
    [open.nudge_id, args.t.due_date, args.t.checklist, dedupeKey(args.recipient, loops, args.t.checklist), args.slackTs || null, args.channel || null, loops],
  );
  return !!r.rowCount;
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

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Whether a record's own words name this calendar day: "2027-01-04", "4 Jan 2027" or "4 January". Pure. */
export function namesDay(text: string, ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number);
  if (text.includes(ymd)) return true;
  return new RegExp(`\\b0?${d}\\s+${MONTHS[m! - 1]}[a-z]*\\.?(?!\\s+(?!${y})\\d{4})`, 'i').test(text);
}

/**
 * Moves an open nudge's need-by to the date its own loop or watch holds (1 Jan 2027, Jason in C0BN30RU3UK
 * 1798824853.334029: Q0TZ still stored 1 Jan after the date moved). The source is a loop the nudge is about, or a watch
 * on one of them, and it must name the day, so a nudge never carries a date no record holds. Nothing is sent. A later
 * date restarts the reminders and drops a huddle offer made for the old one.
 */
export async function setNudgeDue(
  a: { nudge_id: string; due_date: string; source_id: string; dry_run?: boolean },
  db: DbLike | null = null,
): Promise<{ ok: true; nudge_id: string; before: string | null; after: string; source_id: string; status_at_change: string; dry_run?: boolean } | { ok: false; reason: string; message: string }> {
  const q = db ? db.query.bind(db) : query;
  const no = (reason: string, message: string) => ({ ok: false as const, reason, message });
  const id = a.nudge_id.trim().toUpperCase();
  const src = a.source_id.trim().toUpperCase();
  const raw = a.due_date.trim();
  const t = Date.parse(raw);
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/i.test(raw) || Number.isNaN(t)) return no('bad_date', 'due_date is a full timestamp with its zone, e.g. 2027-01-04T12:00:00+05:30.');
  const cur = (await q<{ status: string; due_date: string | Date | null; loop_ids: string[] }>(`SELECT status, due_date, loop_ids FROM engine_nudges WHERE upper(nudge_id) = $1`, [id])).rows[0];
  if (!cur) return no('not_found', `No nudge ${id}.`);
  if (cur.status === 'closed') return no('already_closed', `${id} is closed; a closed nudge is not re-dated.`);
  let text = '';
  if (LOOP_ID.test(src)) {
    if (!cur.loop_ids.includes(src)) return no('source_not_linked', `${id} is not about ${src}.`);
    const l = (await q<{ d: string | null }>(`SELECT concat_ws(' ', fields->>'Due Date', fields->>'Next Action Date') AS d FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [src])).rows[0];
    text = l?.d ?? '';
  } else {
    const w = (await q<{ record_id: string | null; d: string }>(`SELECT record_id, concat_ws(' ', decision, next_step) AS d FROM engine_decision_watches WHERE watch_id = $1`, [src])).rows[0];
    if (!w) return no('source_not_found', 'source_id is a LOOP- the nudge is about, or a DW- watch on one of them.');
    if (!w.record_id || !cur.loop_ids.includes(w.record_id)) return no('source_not_linked', `${src} does not watch a loop ${id} is about.`);
    text = w.d;
  }
  if (!namesDay(text, raw.slice(0, 10))) return no('source_does_not_name_it', `${src} does not name ${raw.slice(0, 10)}. Move the date on the record first.`);
  const before = cur.due_date ? new Date(cur.due_date).toISOString() : null;
  const after = new Date(t).toISOString();
  if (a.dry_run) return { ok: true, nudge_id: id, before, after, source_id: src, status_at_change: cur.status, dry_run: true };
  const later = !before || t > Date.parse(before);
  const r = await q(
    `UPDATE engine_nudges SET due_date = $2${later ? ', reminders_sent = 0, huddle_at = NULL, huddle_channel = NULL, huddle_root = NULL, huddle_link = NULL, escalated_at = NULL' : ''}
      WHERE upper(nudge_id) = $1 AND status <> 'closed'`,
    [id, after],
  );
  if (!r.rowCount) return no('already_closed', `${id} was closed a moment ago.`);
  return { ok: true, nudge_id: id, before, after, source_id: src, status_at_change: cur.status };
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


// ---------------------------------------------------------------------------------------------------------------------
// Used / not used, and why (11 Dec 2026, Destiny; Jason: "records whether they used it, and if not, why", so Genie
// Builder v1 can be refined from what builders actually do). One outcome per nudge:
//   acted      the person did what the nudge asked. Needs a debrief (what was done, the proof, what happens next, open
//              concerns), because a nudge answered with "done" and nothing to open is the failure this record ends.
//   not_acted  the person did not, and says why, with one category so the reasons can be counted.
// It is the person's own statement: written by them, or by Genie from their message, which it must link (source_link).
// Never inferred from silence: a nudge nobody answered has no outcome and is counted as such.
// ---------------------------------------------------------------------------------------------------------------------

export const NOT_ACTED_CATEGORIES = ['no_time', 'unclear_ask', 'blocked_by_other', 'disagree', 'already_done', 'wrong_person', 'other'] as const;
export type NotActedCategory = (typeof NOT_ACTED_CATEGORIES)[number];
export const OUTCOME_RULE = { why_min: 15, done_min: 10, next_min: 4, concerns_min: 4, max: 1_000 } as const;

const PROOF_REF = /^(https?:\/\/\S+|(?:EV|INC|LOOP|DW|CODEX|TASK|APR|REP)-[A-Za-z0-9._-]+|PR #\d+|#\d+|[0-9a-f]{7,40})$/;
const SLACK_LINK = /^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[A-Z0-9]+\/p\d{10,}/;

export type OutcomeInput = {
  outcome: unknown;
  category?: unknown;
  why?: unknown;
  proof?: unknown;
  debrief?: unknown;
  source_link?: unknown;
};

export type Outcome =
  | { ok: true; outcome: 'acted'; why: string; proof: string; debrief: { done: string; next: string; open_concerns: string } ; source_link: string }
  | { ok: true; outcome: 'not_acted'; why: string; category: NotActedCategory; source_link: string }
  | { ok: false; reason: string; message: string };

const s = (v: unknown, n: number = OUTCOME_RULE.max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** Checks what a person (or Genie, from their message) says happened to a nudge. Pure. */
export function checkOutcome(a: OutcomeInput): Outcome {
  const outcome = s(a.outcome, 20);
  const source = s(a.source_link, 300);
  if (!SLACK_LINK.test(source)) return { ok: false, reason: 'source_link_required', message: "source_link is the Slack link to the person's own message saying this. An outcome is their statement, never inferred from silence." };
  if (outcome === 'acted') {
    const d = (a.debrief && typeof a.debrief === 'object' ? a.debrief : {}) as Record<string, unknown>;
    const done = s(d.done);
    const next = s(d.next);
    const concerns = s(d.open_concerns);
    const proof = s(a.proof, 300);
    if (done.length < OUTCOME_RULE.done_min) return { ok: false, reason: 'debrief_incomplete', message: `debrief.done: what was done, ${OUTCOME_RULE.done_min} characters or more.` };
    if (!PROOF_REF.test(proof)) return { ok: false, reason: 'proof_required', message: 'proof: a link to where it is shown, or an id (EV-, INC-, LOOP-, DW-, CODEX-, a PR number or a commit). Slack words alone are not proof.' };
    if (next.length < OUTCOME_RULE.next_min) return { ok: false, reason: 'debrief_incomplete', message: 'debrief.next: what happens next and who owns it, with a LOOP-, PR or DW id, or "nothing".' };
    if (concerns.length < OUTCOME_RULE.concerns_min) return { ok: false, reason: 'debrief_incomplete', message: 'debrief.open_concerns: what is still worrying, or "none".' };
    return { ok: true, outcome: 'acted', why: done, proof, debrief: { done, next, open_concerns: concerns }, source_link: source };
  }
  if (outcome === 'not_acted') {
    const why = s(a.why);
    const category = s(a.category, 40) as NotActedCategory;
    if (why.length < OUTCOME_RULE.why_min) return { ok: false, reason: 'why_required', message: `why: the reason it was not done, in the person's words, ${OUTCOME_RULE.why_min} characters or more.` };
    if (!(NOT_ACTED_CATEGORIES as readonly string[]).includes(category)) return { ok: false, reason: 'category_required', message: `category is one of ${NOT_ACTED_CATEGORIES.join(', ')}.` };
    return { ok: true, outcome: 'not_acted', why, category, source_link: source };
  }
  return { ok: false, reason: 'bad_outcome', message: 'outcome is acted or not_acted.' };
}

/** Who may state an outcome: the person the nudge reached, Destiny or Jason. Pure. */
export function mayState(by: string, recipient: string): boolean {
  return by === recipient || (RULE.closers as readonly string[]).includes(by);
}

/** Records one outcome on an open or acked nudge. An acted outcome moves it to acked; closing stays on proof (closeNudge). */
export async function recordOutcome(
  a: { nudge_id: string; by: string; checked: Extract<Outcome, { ok: true }> },
  db: DbLike | null = null,
): Promise<{ ok: true; nudge_id: string; outcome: string; status: string } | { ok: false; reason: string; message: string }> {
  const q = db ? db.query.bind(db) : query;
  const id = a.nudge_id.trim();
  const cur = await q<{ status: string; recipient_slack_id: string; outcome: string | null }>(`SELECT status, recipient_slack_id, outcome FROM engine_nudges WHERE nudge_id = $1`, [id]);
  const row = cur.rows[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No nudge ${id}.` };
  if (row.status === 'closed') return { ok: false, reason: 'already_closed', message: `${id} is closed.` };
  if (!mayState(a.by, row.recipient_slack_id)) return { ok: false, reason: 'not_permitted', message: 'Only the person the nudge reached, Destiny or Jason states what happened to it.' };
  const c = a.checked;
  const status = c.outcome === 'acted' ? 'acked' : row.status;
  const r = await q(
    `UPDATE engine_nudges SET outcome = $2, outcome_category = $3, outcome_why = $4, outcome_by = $5, outcome_at = now(), outcome_source = $6, debrief = $7::jsonb, status = $8,
            close_proof = COALESCE(close_proof, $9)
      WHERE nudge_id = $1 AND status <> 'closed'`,
    [id, c.outcome, c.outcome === 'not_acted' ? c.category : null, c.why, a.by, c.source_link, c.outcome === 'acted' ? JSON.stringify(c.debrief) : null, status, c.outcome === 'acted' ? c.proof : null],
  );
  if (!r.rowCount) return { ok: false, reason: 'already_closed', message: `${id} was closed a moment ago.` };
  return { ok: true, nudge_id: id, outcome: c.outcome, status };
}

/** Counts for refining the nudge pattern: used, not used by category, and nothing said yet. Reads only. */
export async function outcomeSummary(o: { days?: number; limit?: number } = {}, db: DbLike | null = null): Promise<Record<string, unknown>> {
  const q = db ? db.query.bind(db) : query;
  const days = Math.max(1, Math.min(365, Math.trunc(o.days ?? 30)));
  const counts = await q<{ outcome: string | null; category: string | null; n: string }>(
    `SELECT outcome, outcome_category AS category, count(*) AS n FROM engine_nudges WHERE sent_at > now() - ($1 || ' days')::interval GROUP BY 1, 2 ORDER BY 3 DESC`,
    [String(days)],
  );
  const recent = await q<Record<string, unknown>>(
    `SELECT nudge_id, recipient_slack_id, outcome, outcome_category, left(outcome_why, 300) AS why, outcome_at, outcome_source
       FROM engine_nudges WHERE outcome IS NOT NULL AND outcome_at > now() - ($1 || ' days')::interval ORDER BY outcome_at DESC LIMIT $2`,
    [String(days), Math.max(1, Math.min(50, Math.trunc(o.limit ?? 15)))],
  );
  let acted = 0, notActed = 0, silent = 0;
  const byCategory: Record<string, number> = {};
  for (const r of counts.rows) {
    const n = Number(r.n);
    if (r.outcome === 'acted') acted += n;
    else if (r.outcome === 'not_acted') { notActed += n; byCategory[r.category ?? 'other'] = (byCategory[r.category ?? 'other'] ?? 0) + n; }
    else silent += n;
  }
  const total = acted + notActed + silent;
  return {
    ok: true,
    window_days: days,
    nudges: total,
    acted,
    not_acted: notActed,
    no_answer_yet: silent,
    not_acted_by_category: byCategory,
    recent: recent.rows,
    note: 'no_answer_yet is nudges nobody has stated an outcome for. It is not counted as acted or as not acted.',
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading the rows (1 Jan 2027, Destiny; PKU3, C0BN30RU3UK 1798801277.670049): Genie was asked to read a nudge back,
// had no tool that returned one, and answered "unverified" about a nudge already closed.
// ---------------------------------------------------------------------------------------------------------------------

const NUDGE_ID = /NUD-\d+-[A-Z0-9]+/gi;
const LOOP_ID = /^LOOP-\d+-[A-Z0-9]{4}$/;

/** Nudge rows by id or by loop, newest first. A loop read is what is still open unless include_closed. */
export async function readNudges(
  a: { nudge_ids?: unknown; loop_id?: unknown; include_closed?: unknown; limit?: unknown },
  db: DbLike | null = null,
): Promise<Record<string, unknown>> {
  const q = db ? db.query.bind(db) : query;
  const ids = [...new Set((String(a.nudge_ids ?? '').match(NUDGE_ID) ?? []).map((x) => x.toUpperCase()))].slice(0, 50);
  const loop = String(a.loop_id ?? '').trim().toUpperCase();
  const hasLoop = LOOP_ID.test(loop);
  if (!ids.length && !hasLoop) return { ok: false, reason: 'bad_ask', message: 'Name nudge_ids (NUD-...) or a whole loop_id (LOOP-<digits>-<4>).' };
  const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 100);
  const where: string[] = [];
  const vals: unknown[] = [];
  if (ids.length) { vals.push(ids); where.push(`upper(nudge_id) = ANY($${vals.length})`); }
  if (hasLoop) {
    vals.push(loop);
    where.push(a.include_closed === true ? `$${vals.length} = ANY(loop_ids)` : `($${vals.length} = ANY(loop_ids) AND status <> 'closed')`);
  }
  vals.push(limit);
  const r = await q(
    `SELECT nudge_id, status, recipient_slack_id, owner, loop_ids, checklist, due_date, sent_at, sent_by, thread_link,
            closed_at, closed_by, close_proof, snoozed_until, reminders_sent, outcome, count(*) OVER () AS matched
       FROM engine_nudges WHERE ${where.join(' OR ')} ORDER BY sent_at DESC LIMIT $${vals.length}`,
    vals,
  );
  const rows = r.rows as Record<string, unknown>[];
  const found = new Set(rows.map((x) => String(x.nudge_id).toUpperCase()));
  const matched = Number(rows[0]?.matched ?? 0);
  // Who moved a need-by, from what to what (2 Jan 2027, Jason on the stale-nudge gate): the audit lines, so a
  // reader can check a change without the audit table.
  const moves = rows.length
    ? (await q(
        `SELECT id AS audit_id, at, natural_id, requester_user_id, detail, before, after FROM engine_mcp_writes
          WHERE tool = 'set_nudge_due' AND outcome = 'updated' AND upper(natural_id) = ANY($1) ORDER BY id`,
        [[...found]],
      )).rows as Record<string, unknown>[]
    : [];
  return {
    ok: true,
    matched,
    nudges: rows.map((x) => { const row: Record<string, unknown> = { ...x, due_changes: moves.filter((m) => String(m.natural_id).toUpperCase() === String(x.nudge_id).toUpperCase()).map((m) => { const c = { ...m }; delete c.natural_id; return c; }) }; delete row.matched; return row; }),
    not_found: ids.filter((i) => !found.has(i)),
    note: matched > rows.length ? `${rows.length} of ${matched} shown, newest first; name ids or raise limit.` : null,
  };
}
