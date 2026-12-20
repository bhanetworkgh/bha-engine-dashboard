/**
 * P1/P2 infra pay doctrine (20 Dec 2026, Destiny — Jason in DM D0AF0DG8ZPY 1797787903.018839 and the
 * #workflow-logs-jegan thread 1794836096.384769 reply 1797787698.410959; SOP 3eeb5c2c, "P1/P2 infra doctrine").
 *
 * Through January 2027, for P1/P2 infra work:
 *   - a loop that passes its Due Date with no escalation before that date, or
 *   - a P1/P2 Decision Watch that escalates (three reminders, no clean answer),
 * pays 0% for that work or day. There is no partial day. Appeals are Jason's, with a written reason and proof the
 * slip was outside the builder's control (the existing override and pay-note paths).
 *
 * This replaces softer treatment for current P1/P2 work only; the existing tags and the 10/25/50 ladder stay for
 * everything else. Two doors, both ported from the rule as written:
 *   1. `zeroFor` (paySuggest.annotate): a log that names a missed P1/P2 loop gets a 0% suggestion tagged P1_SILENT_MISS.
 *      A builder's other logs only carry a flag naming the miss, so Jason sees it and decides.
 *   2. `watchIsP1Critical` (watchPenalty.judge): a P1/P2 watch is in scope whatever its lane, and its penalty is the
 *      whole day (share 1) instead of the ladder.
 * Pure rules first, then the two database reads. No new dependency.
 */
import { query, type Queryable } from './pg';
import { isP1 } from './buildRecordGates';

type Obj = Record<string, unknown>;

export const RULE = {
  /** Effective immediately (Jason, 20 Dec 2026) and through January. */
  since: '2026-12-20',
  until: '2027-01-31',
  /** The whole day comes off. */
  share: 1,
  sop: '3eeb5c2c',
  tag: 'P1_SILENT_MISS',
} as const;

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const day = (v: unknown) => (/^\d{4}-\d\d-\d\d/.test(s(v)) ? s(v).slice(0, 10) : null);

/** The rule is live on a UTC date (YYYY-MM-DD or a Date). Pure. */
export function inWindow(at: Date | string): boolean {
  const d = typeof at === 'string' ? at.slice(0, 10) : at.toISOString().slice(0, 10);
  return d >= RULE.since && d <= RULE.until;
}

/** Is this loop P1 or P2? A criticality of P1 or P2, or the P1 words the build gates already read, or P2 in its What. Pure. */
export function isP1P2(f: Obj): boolean {
  const c = s(f.criticality ?? f.Criticality ?? f.priority).toUpperCase().trim();
  if (c === 'P1' || c === 'P2') return true;
  if (f.p2 === true || s(f.p2).toLowerCase() === 'true') return true;
  return isP1(f) || /\bP2\b/i.test(s(f.What));
}

const ESCALATION = /\b(escalat\w*|slip(?:s|ping|ped)?|new (?:date|due)|re-?plan\w*|reset (?:the )?(?:date|plan)|hand(?:ed|ing)? off|renegotiat\w*)\b/i;

/** Dated lines of a loop's decision_log: `YYYY-MM-DD (Name): text`. Pure. */
function logLines(v: unknown): { date: string; text: string }[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(/\n+/) : [];
  const out: { date: string; text: string }[] = [];
  for (const e of raw) {
    const t = s(e);
    const m = t.match(/^\s*(\d{4}-\d\d-\d\d)\b/);
    if (m) out.push({ date: m[1], text: t });
  }
  return out;
}

export interface LoopMiss { loop_id: string; due: string; reason: string }

/**
 * Whether a loop missed its date without early word. Pure.
 * Missed: P1/P2, due inside the rule window, due date passed (end of that UTC day), and the loop still open (or
 * closed after the date). Escalated early: `Escalated At` on or before the due date, or a decision_log line dated on
 * or before it that reads as an escalation or a reset date. A loop with no Due Date is never judged.
 */
export function loopMiss(loopId: string, f: Obj, now: Date): LoopMiss | null {
  if (!isP1P2(f)) return null;
  const due = day(f['Due Date']);
  if (!due || due < RULE.since || due > RULE.until) return null;
  if (now.toISOString().slice(0, 10) <= due) return null; // the date has not passed yet
  const status = s(f.Status);
  const closedAt = day(f['Closed At'] ?? f['Date Closed'] ?? f['Close Date']);
  if (status === 'Closed' && (!closedAt || closedAt <= due)) return null; // closed on time, or no sign it was late
  const esc = day(f['Escalated At']);
  if (esc && esc <= due) return null;
  if (logLines(f.decision_log).some((l) => l.date <= due && ESCALATION.test(l.text))) return null;
  return { loop_id: loopId, due, reason: `${loopId} was due ${due} and was not escalated or re-planned on or before that date` };
}

/** Whether a log's text names a given id. Pure. */
export function logNames(fields: Obj, id: string): boolean {
  const hay = [fields.Transcript, fields.Summary, fields['Work Parts'], fields['Layer 2 Review'], fields['Orchestrator Layer2 Review']].map((x) => (typeof x === 'string' ? x : x == null ? '' : JSON.stringify(x))).join('\n');
  return hay.includes(id);
}

export interface P1Verdict {
  zero: boolean;
  /** Missed loops the log itself names: these make it 0%. */
  named: LoopMiss[];
  /** Other missed loops the builder owns: a flag only. */
  others: LoopMiss[];
  line: string;
}

/** The verdict for one log against the builder's missed loops. Pure. */
export function verdict(logFields: Obj, misses: LoopMiss[], at: Date): P1Verdict {
  if (!inWindow(at)) return { zero: false, named: [], others: [], line: '' };
  const named = misses.filter((m) => logNames(logFields, m.loop_id));
  const others = misses.filter((m) => !named.includes(m));
  const ids = (a: LoopMiss[]) => a.map((m) => `${m.loop_id} (due ${m.due})`).join(', ');
  const line = named.length
    ? `P1/P2 doctrine (SOP ${RULE.sop}): this log is on ${ids(named)}, which passed its date with no escalation before it. 0% for that work, no partial day. Appeals go to Jason with a written reason and proof the slip was outside your control.`
    : others.length
      ? `P1/P2 doctrine (SOP ${RULE.sop}): this builder has ${ids(others)} past its date with no early escalation. This log does not name it, so pay is not changed here; Jason decides if the day was that work.`
      : '';
  return { zero: named.length > 0, named, others, line };
}

/** The P1/P2 loops a builder owns (assignee or working builder) that missed their date. Never throws: unread is empty. */
export async function missedLoops(builderUserId: string, now: Date, db: Queryable = { query } as Queryable): Promise<LoopMiss[]> {
  if (!builderUserId) return [];
  const r = await db.query<{ natural_id: string; fields: Obj }>(
    `SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops
      WHERE (fields->>'Assignee Slack User ID' = $1 OR fields->>'working_builder' = $1)
        AND fields->>'Due Date' >= $2 AND fields->>'Due Date' <= $3
      ORDER BY natural_id, updated_at DESC`,
    [builderUserId, RULE.since, `${RULE.until}T23:59:59Z`],
  );
  return r.rows.flatMap((row) => { const m = loopMiss(row.natural_id, row.fields, now); return m ? [m] : []; });
}

/** The verdict for a Codex log being annotated. A read that fails answers no verdict, never a guess. */
export async function forLog(fields: Obj, db: Queryable = { query } as Queryable): Promise<P1Verdict | null> {
  try {
    const at = fields.Timestamp ? new Date(String(fields.Timestamp)) : new Date();
    if (Number.isNaN(at.getTime()) || !inWindow(at)) return null;
    const misses = await missedLoops(s(fields['Builder User ID']), new Date(), db);
    if (!misses.length) return null;
    return verdict(fields, misses, at);
  } catch {
    return null;
  }
}

/** Is a watch P1/P2-critical: it has a linked loop that is P1/P2, or says so itself. */
export async function watchIsP1Critical(w: { record_kind: string | null; record_id: string | null; decision?: string | null }, db: Queryable = { query } as Queryable): Promise<boolean> {
  if (w.record_kind === 'loops' && w.record_id) {
    const r = await db.query<{ fields: Obj }>(`SELECT fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [w.record_id]);
    if (r.rows[0] && isP1P2(r.rows[0].fields)) return true;
  }
  return /\bP[12]\b|Pilot[ -]?1/i.test(s(w.decision));
}
