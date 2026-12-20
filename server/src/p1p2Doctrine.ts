/**
 * P1/P2 infra pay doctrine, through January 2027 (20 Dec 2026, Destiny; Jason's instruction in the Slack thread
 * 1794836096384769 / SOP c704ed03 "P1/P2 Infra Pay Doctrine Through January: 0% Without Early Escalation, Pay Only
 * for P1 Movement"; it extends SOP 3eeb5c2c). Two rules are coded here, exactly as the SOP's "Wiring (to build)" says:
 *
 *   1. A log whose P1/P2 loop passed its due date with no prior escalation is suggested at 0% (docked). `assess`.
 *   2. A P1/P2 Decision Watch that reaches 3/3 reminders with no real answer takes 0% of that day, replacing the
 *      10/25/50 steps for those watches only. That half lives in watchPenalty.ts and reads `watchIsP1P2` below.
 *
 * Jason decides on the approval card; the suggestion is a recommendation (SOP, last line). Nothing here changes a pay
 * note: payNote.set only records, on its event, whether the decision went against the doctrine.
 *
 * PRIOR ESCALATION: how the engine knows an owner surfaced a slip in advance. It reads the loop's own history
 * (engine_record_history, written by a database trigger, so its times are the server's and cannot be backdated).
 * A due date is "escalated in advance" when, before that date's end of day (UTC), either
 *   (a) the owner moved the Due Date (that is resetting the plan; the old date was not missed, the new date is a new
 *       commitment judged on its own), or
 *   (b) a decision_log entry starting "ESCALATION" was added to the loop (update_record append), e.g.
 *       "2026-12-22 (Destiny): ESCALATION: relay board slips to the 29th, waiting on Jegan".
 * For a date that is itself the result of a move, only an (b) entry written AFTER that move counts: the move
 * escalated the previous date, not this one. A date moved only AFTER it passed is a silent miss, found late.
 * Not read: a clean reply in a Decision Watch thread (Slack). A watch is judged by watchPenalty.silence; a builder who
 * answered there and also wants the loop's date protected writes the ESCALATION line on the loop.
 * A loop closed before its date ended is not a miss. Where a close time cannot be read the doubt goes to the builder.
 */
import { query, type Queryable } from './pg';

type Obj = Record<string, unknown>;
const str = (v: unknown, max = 600): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : v == null ? '' : String(v).slice(0, max));

export const RULE = {
  /** The reason tag a doctrine 0% carries (migration 248). */
  tag: 'P1P2_SILENT_MISS',
  /** What a 3/3 P1/P2 watch takes: the whole of that day's pay (watchPenalty uses it as the share). */
  watch_share: 1,
  /** The SOP and the date it was given. */
  sop: 'c704ed03',
  since: '2026-12-20',
} as const;

/** P1, P2, P1.0 or Pilot 1 named in text. The same reading buildRecordGates uses for P1, widened to P2. Pure. */
export const isP1P2Text = (t: string): boolean => /\bP[12](?:\.0)?\b|\bpilot 1\b/i.test(String(t ?? ''));

/**
 * Lane scope (20 Dec 2026, Jason in the Slack thread 1794836096384769, 20:02 and 20:06 CET): the 0% doctrine applies to
 * lanes explicitly marked P1/P2 infra in their metadata, never to a lane because of how its watch or loop is worded.
 * The marker is `engine_lane_profiles.p1p2_infra` (migration 250), set with `set_lane_profile`; VFARM_HARDWARE is the
 * one lane marked at the start. CST, KIOSK, CAPITAL and GENIE are in scope only where a loop or watch is itself tagged
 * (a loop with p1/p2 true), or the lane is marked.
 */
export async function markedLanes(db: Queryable = { query } as Queryable): Promise<Set<string>> {
  const r = await db.query<{ lane_id: string }>(`SELECT lane_id FROM engine_lane_profiles WHERE p1p2_infra = true AND kind = 'work'`);
  return new Set(r.rows.map((x) => String(x.lane_id).toUpperCase()));
}

/** A loop carries its own P1/P2 tag: p1 or p2 set true on it. Pure. */
export const loopTaggedP1P2 = (fields: Obj): boolean => fields.p1 === true || fields.p2 === true || fields.p1 === 'true' || fields.p2 === 'true';

/**
 * A loop is P1/P2 infra when it is tagged p1/p2 itself, or sits in a lane marked P1/P2 infra and its What names P1, P2
 * or Pilot 1. Text alone, in a lane nobody marked, never counts. `marked` is the set of marked lane ids. Pure.
 */
export function isP1P2Loop(fields: Obj, marked: ReadonlySet<string>): boolean {
  if (loopTaggedP1P2(fields)) return true;
  return marked.has(str(fields.lane_tag, 80).toUpperCase()) && isP1P2Text(str(fields.What, 2000));
}

/**
 * A Decision Watch is P1/P2-critical when its linked loop is tagged p1/p2, or its lane (its own, else its loop's) is
 * marked P1/P2 infra and the decision, next step or loop names P1/P2. `lane` is the lane the watch is judged under. Pure.
 */
export function watchIsP1P2(w: { decision?: string | null; next_step?: string | null }, loopFields: Obj | null, lane: string | null, marked: ReadonlySet<string>): boolean {
  if (loopFields && loopTaggedP1P2(loopFields)) return true;
  if (!lane || !marked.has(lane.toUpperCase())) return false;
  return isP1P2Text(`${w.decision ?? ''} ${w.next_step ?? ''}`) || (!!loopFields && isP1P2Text(str(loopFields.What, 2000)));
}

/** The end of the day a Due Date names: a date-only value ends at 23:59:59.999 UTC. null when it cannot be read. Pure. */
export function dueEnd(v: unknown): Date | null {
  const t = str(v, 60);
  if (!t) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(`${t}T23:59:59.999Z`) : new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}

const ESCALATION = /^\s*(?:\d{4}-\d{2}-\d{2}\s*(?:\([^)]*\))?\s*:\s*)?ESCALAT(?:ION|ED|E)\b/i;
/** A decision_log entry that is an escalation. Pure. */
export const isEscalationEntry = (e: unknown): boolean => ESCALATION.test(str(e, 400));

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => str(x, 400)) : typeof v === 'string' && v ? v.split(/\n|;\s*(?=\d{4}-\d{2}-\d{2})/).map((x) => str(x, 400)) : []);

export interface Hist {
  changed_at: Date | string;
  changed_keys: string[] | null;
  before_fields: Obj | null;
  after_values: Obj | null;
}

export interface Miss {
  due: string;
  due_end: string;
  /** When the date stopped being the one in force: the move that replaced it, or the close. null: still in force. */
  ended_at: string | null;
  ended_by: 'moved_late' | 'closed_late' | null;
}

/**
 * The due dates of one loop that passed with no escalation before them, oldest first. Pure.
 * `history` is engine_record_history for the loop, any order. `now` is the reading time.
 */
export function silentMisses(current: { due: unknown; status: unknown }, history: Hist[], now: Date): Miss[] {
  const rows = history
    .map((h) => ({ at: new Date(h.changed_at), keys: h.changed_keys ?? [], before: h.before_fields ?? {}, after: h.after_values ?? {} }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const moves = rows.filter((r) => r.keys.includes('Due Date')).map((r) => ({ at: r.at, from: r.before['Due Date'], to: 'Due Date' in r.after ? r.after['Due Date'] : null }));
  const escalations = rows
    .filter((r) => r.keys.includes('decision_log'))
    .filter((r) => {
      const was = new Set(asList(r.before['decision_log']));
      return asList(r.after['decision_log']).some((e) => !was.has(e) && isEscalationEntry(e));
    })
    .map((r) => r.at);
  const closing = str(current.status, 40) === 'Closed' ? rows.filter((r) => r.keys.includes('Status') && str(r.after['Status'], 40) === 'Closed').pop() : null;
  // A loop closed with no readable close time: the doubt goes to the builder.
  if (str(current.status, 40) === 'Closed' && !closing) return [];
  const epochs: { date: unknown; set_at: Date | null; end_at: Date | null }[] = moves.length
    ? [
        { date: moves[0].from, set_at: null, end_at: moves[0].at },
        ...moves.map((m, i) => ({ date: m.to, set_at: m.at, end_at: moves[i + 1]?.at ?? null })),
      ]
    : [{ date: current.due, set_at: null, end_at: null }];
  const out: Miss[] = [];
  for (const e of epochs) {
    const end = dueEnd(e.date);
    if (!end) continue;
    // The date stopped being in force at the earlier of its replacement and the close.
    const stops = [e.end_at, closing && (!e.end_at || closing.at < e.end_at) ? closing.at : null].filter((x): x is Date => !!x);
    const stopped = stops.length ? new Date(Math.min(...stops.map((x) => x.getTime()))) : null;
    if (end >= (stopped ?? now)) continue; // not passed while it was in force: reset or closed in time, or not due yet
    const lo = e.set_at?.getTime() ?? -Infinity;
    if (escalations.some((a) => a.getTime() >= lo && a < end)) continue;
    out.push({
      due: str(e.date, 40),
      due_end: end.toISOString(),
      ended_at: stopped ? stopped.toISOString() : null,
      ended_by: stopped ? (closing && stopped.getTime() === closing.at.getTime() ? 'closed_late' : 'moved_late') : null,
    });
  }
  return out;
}

/**
 * Whether a log falls on a silent miss: after the date passed, and no later than the UTC day the date stopped being in
 * force (a log written the day it was closed or moved late is still that miss's day). Pure.
 */
export function logOnMiss(m: Miss, logAt: Date): boolean {
  if (logAt <= new Date(m.due_end)) return false;
  if (!m.ended_at) return true;
  const e = new Date(m.ended_at);
  const nextDay = Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate() + 1);
  return logAt.getTime() < nextDay;
}

export interface LoopFinding {
  loop_id: string;
  what: string;
  misses: Miss[];
}
export interface Assessment {
  applies: boolean;
  /** One line for the card and the pay note, with the SOP named. */
  line: string;
  loops: LoopFinding[];
  /** What was looked at, so a "no" can be read as a "no": the P1/P2 loops of the builder the log names. */
  checked: string[];
  unread?: string;
}

const LOOP_RE = /LOOP-\d{10,}-[A-Z0-9]{4}/g;

/**
 * The doctrine's reading of one Codex log: does it touch a P1/P2 loop of its builder whose due date passed silently?
 * Reads the loops the log names (Transcript and Summary), their history and nothing else. A read that fails says so
 * (`unread`) and never reads as "no miss".
 */
export async function assess(fields: Obj, db: Queryable = { query } as Queryable, now = new Date()): Promise<Assessment | null> {
  const builder = str(fields['Builder User ID'], 40);
  const name = str(fields['Builder Name'], 120).toLowerCase();
  const text = `${typeof fields.Transcript === 'string' ? fields.Transcript.slice(0, 400_000) : ''} ${typeof fields.Summary === 'string' ? fields.Summary.slice(0, 40_000) : ''}`;
  const ids = [...new Set((text.match(LOOP_RE) ?? []).map((x) => x.toUpperCase()))].slice(0, 40);
  if (!builder || !ids.length) return null;
  const at = new Date(str(fields.Timestamp, 60) || now);
  const logAt = Number.isNaN(at.getTime()) ? now : at;
  const marked = await markedLanes(db);
  const loops = await db.query<{ natural_id: string; fields: Obj }>(
    `SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id = ANY($1::text[]) ORDER BY natural_id, updated_at DESC, id DESC`,
    [ids],
  );
  const mine = loops.rows.filter((l) => {
    const owners = [l.fields['Assignee Slack User ID'], l.fields.working_builder, l.fields['Assignee']].map((x) => str(x, 120).toLowerCase());
    return isP1P2Loop(l.fields, marked) && owners.some((o) => o && (o === builder.toLowerCase() || (name && o === name)));
  });
  if (!mine.length) return { applies: false, line: '', loops: [], checked: [] };
  const found: LoopFinding[] = [];
  for (const l of mine) {
    const h = await db.query<Hist>(
      `SELECT changed_at, changed_keys, before_fields, after_values FROM engine_record_history WHERE table_name = 'engine_loops' AND natural_id = $1 AND op = 'update' ORDER BY changed_at`,
      [l.natural_id],
    );
    const misses = silentMisses({ due: l.fields['Due Date'], status: l.fields.Status }, h.rows, now).filter((m) => logOnMiss(m, logAt));
    if (misses.length) found.push({ loop_id: l.natural_id, what: str(l.fields.What, 160), misses });
  }
  const checked = mine.map((l) => l.natural_id);
  if (!found.length) return { applies: false, line: '', loops: [], checked };
  const line = `P1/P2 doctrine (SOP ${RULE.sop}): ${found.map((f) => `${f.loop_id} passed its due date ${f.misses[0].due} with no escalation before it`).join('; ')}. 0% for this work and day by default; Jason decides on the card (an appeal needs a concrete external reason with proof).`;
  return { applies: true, line, loops: found, checked };
}
