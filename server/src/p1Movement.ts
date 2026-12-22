/**
 * "Pay only for P1 movement" (20 Dec 2026, Destiny; SOP c704ed03 point 1, "P1/P2 Infra Pay Doctrine Through January:
 * 0% Without Early Escalation, Pay Only for P1 Movement"). Jason's definition, Slack thread 1794836096384769, 21:32 CET:
 *
 *   P1 movement for pay = a P1-flagged loop in a P1/P2 infra lane that moves from In Progress to its completion state
 *   with evidence: the loop's state actually changes (not just a comment), and there is at least one linked evidence
 *   item: a merged PR id that touches the files or modules named on the loop, or a visible, queryable engine change
 *   (a working test, a live deploy id, or a watch state change tied to that loop). A cleared P1 watch only counts if it
 *   points to that kind of loop movement and evidence. Watch text alone is not movement.
 *
 * CORRECTED 21 Dec 2026 (Destiny, Jason's own wording: a log pays if it moves P1 in reality or closes P1 gates; the first
 * version above demanded a close and so paid 0% for a whole day of real partial progress). Movement is now ANY ONE of:
 *   - closing: a P1/P2 infra loop of the builder goes In Progress to Closed that UTC day with an evidence item (as above);
 *   - progress: a P1/P2 infra loop the LOG NAMES shows proof on the record for that UTC day while In Progress: a PR id,
 *     deploy id or passing test line written onto the loop that day (Close Evidence, any evidence/proof field, a decision_log
 *     line added that day), a held non-test EV record tied to the loop and saved that day, or a Decision Watch tied to the
 *     loop whose state changed (closed) that day.
 * Still not movement: no P1/P2 loop named; no proof on the record that day; proof only in the log's own narration; a comment
 * or watch text with no proof; and a loop that went Open straight to Closed in one update (with no In Progress to Closed
 * that day). One function, `assess`, is called by the pay suggestion (paySuggest.annotate) and by the pre-check
 * (logPrecheck.pay), so there is one rule.
 *
 * IN PROGRESS ONLY (22 Dec 2026, Jason, C0AFEAEHWR2 1797972056.776929; SOP d5677f1b): "Only P1 loops in In Progress with a
 * real movement event and proof count as movement for pay. A loop that is still Open, even with proof attached, does not
 * count until the builder moves it to In Progress." The state read is the loop's own at the moment its proof landed, worked
 * out from its history (`statusAfter`), because he read the 21 Dec case that way ("Z4VC was still Open when proof landed").
 * So proof put on an Open loop does not count, even if the loop is moved later that day; proof added after the move does.
 * Such proof is named in `not_counted`, so the card says why. Every event carries the true state it came from. It applies
 * to log days from `in_progress_only_since`: an earlier day keeps the reading it was approved on (no back-edit).
 *
 * Two behaviours, both tested:
 *   - a log in scope on a day with NO qualifying P1 movement event is suggested at 0% (docked), tag P1_NO_MOVEMENT;
 *   - pay can be more than 0% only when at least one qualifying event exists that day; the normal suggestion is then
 *     kept exactly as it was and the events are named on the card.
 *
 * SCOPE: the same as the silent-miss rule beside it (p1p2Doctrine.assess): a log that names a P1/P2 infra loop of its
 * own builder (a loop tagged p1/p2, or one in a lane marked p1p2_infra whose What names P1, P2 or Pilot 1). A log that
 * names no such loop is never touched. The DAY is the UTC day of the log's Timestamp. The events counted are those of
 * ALL the builder's P1/P2 infra loops that day, not only the ones the log names.
 *
 * Jason decides on the approval card; this is a suggestion (the SOP's last line). Nothing here changes a pay note.
 *
 * NOT CHECKED, and said so on every event: that a PR id is merged, or touches the files the loop names. The dashboard
 * holds no GitHub credential, so a PR reference is read from the evidence text and the event carries
 * `pr_unverified: true`. A held EV record is checked (held and not a test), a deploy id and a test line are read from
 * the text, and a watch state change is looked up in engine_decision_watches.
 */
import { query, type Queryable } from './pg';
import * as p1p2 from './p1p2Doctrine';

type Obj = Record<string, unknown>;
const str = (v: unknown, max = 600): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : v == null ? '' : String(v).slice(0, max));

export const MOVEMENT_RULE = {
  /** The reason tag a no-movement 0% carries (migration 252). */
  tag: 'P1_NO_MOVEMENT',
  sop: 'c704ed03',
  since: '2026-12-20',
  /** The state a P1 loop must leave, and the one it must reach. */
  from: 'In Progress',
  to: 'Closed',
  /** The first log day (UTC) on which proof counts only while the loop is In Progress (Jason, 22 Dec 2026). */
  in_progress_only_since: '2026-12-22',
} as const;

/** The one-line reading of a 0% day, shared by the pay suggestion and the pre-check so they cannot word it differently. */
export const zeroLine = (day: string): string => `0% of a day (${MOVEMENT_RULE.tag}): no P1 loop of this builder closed with evidence, and none the log names gained proof while In Progress, on ${day} (UTC).`;

export type EvidenceKind = 'pr' | 'deploy' | 'test' | 'ev' | 'watch';
export interface EvidenceItem {
  kind: EvidenceKind;
  ref: string;
  /** A merged PR is not checked against GitHub from here. */
  pr_unverified?: true;
}

/** The UTC day (YYYY-MM-DD) a log belongs to; `now` when its Timestamp cannot be read. Pure. */
export function dayOf(ts: unknown, now: Date): string {
  const d = new Date(str(ts, 60) || now);
  return (Number.isNaN(d.getTime()) ? now : d).toISOString().slice(0, 10);
}

const PR_URL = /github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/gi;
const PR_REF = /\bPR\s*#?\s*(\d{1,6})\b/gi;
const DEPLOY = /\bdep-[a-z0-9]{8,}\b/gi;
const EV = /\bEV-\d{10,}-[A-Z0-9]{4}\b/g;
const DW = /\bDW-\d{10,}-[A-Z0-9]{4}\b/g;
const TEST_LINE = /\bnpm run (test:[\w:.-]+)[^\n]{0,120}?\bpass(?:ed|es)?\b|\b(\d+) (?:of \d+ )?checks? passed\b/gi;

/**
 * The evidence references a piece of text carries, before anything is looked up. Pure. A held-EV and a watch reference
 * are only candidates here: `movementOf` resolves them against the database.
 */
export function evidenceRefs(text: string): { prs: string[]; deploys: string[]; tests: string[]; evs: string[]; dws: string[] } {
  const t = String(text ?? '');
  const all = (re: RegExp, pick: (m: RegExpMatchArray) => string): string[] => [...new Set([...t.matchAll(re)].map(pick))];
  const prs = [...new Set([...all(PR_URL, (m) => `PR ${m[1]}`), ...all(PR_REF, (m) => `PR ${m[1]}`)])];
  return {
    prs,
    deploys: all(DEPLOY, (m) => m[0].toLowerCase()),
    tests: all(TEST_LINE, (m) => (m[1] ? `npm run ${m[1]}` : `${m[2]} checks passed`)),
    evs: all(EV, (m) => m[0]),
    dws: all(DW, (m) => m[0]),
  };
}

export interface Hist {
  changed_at: Date | string;
  changed_keys: string[] | null;
  before_fields: Obj | null;
  after_values: Obj | null;
}

export interface Transition {
  at: string;
  /** The loop's Close Evidence and decision_log entries added in the same update, and its current Close Evidence. */
  text: string;
  /** The loop's true state before and after this update, read from its history. */
  from?: string;
  to?: string;
}

/**
 * The loop's status right after history row `i` (rows oldest first; -1 is before the first): what the next status change
 * says it was, else what it is now. Pure.
 */
export function statusAfter(i: number, history: Hist[], currentStatus: string): string {
  for (const h of history.slice(i + 1)) if ((h.changed_keys ?? []).includes('Status')) return str((h.before_fields ?? {})['Status'], 40);
  return currentStatus;
}

/** The loop's status at a moment. Pure. */
export function statusAt(at: Date, history: Hist[], currentStatus: string): string {
  let i = -1;
  history.forEach((h, n) => { if (new Date(h.changed_at).getTime() <= at.getTime()) i = n; });
  return statusAfter(i, history, currentStatus);
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => str(x, 600)) : typeof v === 'string' && v ? [str(v, 2000)] : []);

/**
 * The status changes of one loop, from In Progress to Closed, whose UTC day is `day`. The state must actually change
 * (a history row whose Status key changed from `from` to `to`); a comment or a field edit is never a transition.
 * The evidence text is what the same update wrote (Close Evidence, decision_log lines it added) plus the loop's own
 * Close Evidence now, because a close and its evidence are often written one after the other. Pure.
 */
export function transitionsOn(day: string, current: Obj, history: Hist[]): Transition[] {
  const out: Transition[] = [];
  for (const h of history) {
    const keys = h.changed_keys ?? [];
    if (!keys.includes('Status')) continue;
    const at = new Date(h.changed_at);
    if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) continue;
    const before = str((h.before_fields ?? {})['Status'], 40);
    const after = str((h.after_values ?? {})['Status'], 40);
    if (before !== MOVEMENT_RULE.from || after !== MOVEMENT_RULE.to) continue;
    const was = new Set(asList((h.before_fields ?? {})['decision_log']));
    const added = asList((h.after_values ?? {})['decision_log']).filter((e) => !was.has(e));
    const text = [str((h.after_values ?? {})['Close Evidence'], 4000), str(current['Close Evidence'], 4000), ...added].filter(Boolean).join('\n');
    out.push({ at: at.toISOString(), text, from: before, to: after });
  }
  return out;
}

/**
 * The proof text a named loop's record gained on `day` while it was NOT jumped Open to Closed: for each history row of that
 * UTC day, the value of the Close Evidence and any evidence/proof field it changed, and the decision_log lines it added.
 * Empty when the day holds an Open to Closed update and no In Progress to Closed one (a close in one jump is not movement).
 * A comment with no proof yields text with no reference in it, which `eventFrom` turns into no event. Each piece carries the
 * loop's state before and after that update; `assess` decides which states count. Pure.
 */
export function progressOn(day: string, history: Hist[], currentStatus = ''): Transition[] {
  const rows = history.filter((h) => { const at = new Date(h.changed_at); return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day; });
  const jump = rows.some((h) => (h.changed_keys ?? []).includes('Status') && str((h.before_fields ?? {})['Status'], 40) === 'Open' && str((h.after_values ?? {})['Status'], 40) === MOVEMENT_RULE.to);
  const closedProperly = rows.some((h) => (h.changed_keys ?? []).includes('Status') && str((h.before_fields ?? {})['Status'], 40) === MOVEMENT_RULE.from && str((h.after_values ?? {})['Status'], 40) === MOVEMENT_RULE.to);
  if (jump && !closedProperly) return [];
  const out: Transition[] = [];
  for (const h of rows) {
    const keys = (h.changed_keys ?? []).filter((k) => /evidence|proof/i.test(k));
    const was = new Set(asList((h.before_fields ?? {})['decision_log']));
    const added = (h.changed_keys ?? []).includes('decision_log') ? asList((h.after_values ?? {})['decision_log']).filter((e) => !was.has(e)) : [];
    const text = [...keys.map((k) => asList((h.after_values ?? {})[k]).join('\n')), ...added].filter(Boolean).join('\n');
    if (!text) continue;
    const to = statusAfter(history.indexOf(h), history, currentStatus);
    const from = (h.changed_keys ?? []).includes('Status') ? str((h.before_fields ?? {})['Status'], 40) : to;
    out.push({ at: new Date(h.changed_at).toISOString(), text, from, to });
  }
  return out;
}

export interface MovementEvent {
  /** `closed`: In Progress to Closed with evidence. `progress`: a named loop that gained proof that day while In Progress. */
  kind?: 'closed' | 'progress';
  loop_id: string;
  what: string;
  at: string;
  /** The loop's true state before and after the update that carried the proof, never a constant. */
  from: string;
  to: string;
  evidence: EvidenceItem[];
}

/**
 * One transition made into an event, or null when it has no linked evidence item (the state changed and nothing backs
 * it, which is not movement). `heldEv` is the set of EV ids that are held and not tests; `watchIds` the DW- ids tied
 * to this loop whose state changed that day. Pure.
 */
export function eventFrom(loop: { id: string; what: string }, t: Transition, heldEv: ReadonlySet<string>, watchIds: ReadonlySet<string>, kind: 'closed' | 'progress' = 'closed', to: string = MOVEMENT_RULE.to, extra: EvidenceItem[] = []): MovementEvent | null {
  const r = evidenceRefs(t.text);
  const evidence: EvidenceItem[] = [
    ...r.prs.map((ref) => ({ kind: 'pr' as const, ref, pr_unverified: true as const })),
    ...r.deploys.map((ref) => ({ kind: 'deploy' as const, ref })),
    ...r.tests.map((ref) => ({ kind: 'test' as const, ref })),
    ...r.evs.filter((x) => heldEv.has(x)).map((ref) => ({ kind: 'ev' as const, ref })),
    // A watch counts only beside the loop's own state change, which is what a transition already is.
    ...r.dws.filter((x) => watchIds.has(x)).map((ref) => ({ kind: 'watch' as const, ref })),
  ];
  for (const x of extra) if (!evidence.some((e) => e.kind === x.kind && e.ref === x.ref)) evidence.push(x);
  if (!evidence.length) return null;
  return { kind, loop_id: loop.id, what: loop.what, at: t.at, from: t.from ?? MOVEMENT_RULE.from, to: t.to ?? to, evidence };
}

export interface MovementAssessment {
  /** The log names a P1/P2 infra loop of its own builder, so the rule reads it. */
  in_scope: boolean;
  day: string;
  events: MovementEvent[];
  /** Proof that landed on a named loop while it was not In Progress: not movement, and said so on the card. */
  not_counted: MovementEvent[];
  /** The builder's P1/P2 infra loops that were looked at, so a "none" can be read as a "none". */
  checked: string[];
  /** In scope and no qualifying event: the suggestion is 0%. */
  applies: boolean;
  line: string;
}

const LOOP_RE = /LOOP-\d{10,}-[A-Z0-9]{4}/g;

/**
 * The movement rule's reading of one Codex log. null when the log names no loop (as the silent-miss rule). A read that
 * fails throws, and the caller says so on the card; it never reads as "no movement".
 */
export async function assess(fields: Obj, db: Queryable = { query } as Queryable, now = new Date()): Promise<MovementAssessment | null> {
  const builder = str(fields['Builder User ID'], 40);
  const name = str(fields['Builder Name'], 120).toLowerCase();
  const text = `${typeof fields.Transcript === 'string' ? fields.Transcript.slice(0, 400_000) : ''} ${typeof fields.Summary === 'string' ? fields.Summary.slice(0, 40_000) : ''}`;
  const named = [...new Set((text.match(LOOP_RE) ?? []).map((x) => x.toUpperCase()))].slice(0, 40);
  if (!builder || !named.length) return null;
  const day = dayOf(fields.Timestamp, now);
  const none = (checked: string[] = []): MovementAssessment => ({ in_scope: false, day, events: [], not_counted: [], checked, applies: false, line: '' });
  if (day < MOVEMENT_RULE.since) return none();

  const marked = await p1p2.markedLanes(db);
  const owns = (f: Obj): boolean => [f['Assignee Slack User ID'], f.working_builder, f['Assignee']].map((x) => str(x, 120).toLowerCase()).some((o) => !!o && (o === builder.toLowerCase() || (!!name && o === name)));
  // Scope: a P1/P2 infra loop of this builder that the log names.
  const namedRows = await db.query<{ natural_id: string; fields: Obj }>(
    `SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id = ANY($1::text[]) ORDER BY natural_id, updated_at DESC, id DESC`,
    [named],
  );
  if (!namedRows.rows.some((l) => p1p2.isP1P2Loop(l.fields, marked) && owns(l.fields))) return none();

  // Events: every P1/P2 infra loop the builder holds, whether or not the log names it.
  const ownRows = await db.query<{ natural_id: string; fields: Obj }>(
    `SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops
      WHERE fields->>'Assignee Slack User ID' = $1 OR fields->>'working_builder' = $1 OR lower(fields->>'Assignee') = $2 OR lower(fields->>'working_builder') = $2
      ORDER BY natural_id, updated_at DESC, id DESC`,
    [builder, name || builder.toLowerCase()],
  );
  const mine = ownRows.rows.filter((l) => p1p2.isP1P2Loop(l.fields, marked) && owns(l.fields));
  const events: MovementEvent[] = [];
  const notCounted: MovementEvent[] = [];
  const namedSet = new Set(named);
  for (const l of mine) {
    const h = await db.query<Hist>(
      `SELECT changed_at, changed_keys, before_fields, after_values FROM engine_record_history WHERE table_name = 'engine_loops' AND natural_id = $1 AND op = 'update' ORDER BY changed_at, id`,
      [l.natural_id],
    );
    const closing = transitionsOn(day, l.fields, h.rows);
    // Progress counts only for a loop the log names; a close counts for any P1/P2 infra loop of the builder.
    const status = str(l.fields.Status, 40);
    const progress = namedSet.has(l.natural_id) && !closing.length ? progressOn(day, h.rows, status) : [];
    const named_ = namedSet.has(l.natural_id);
    if (!closing.length && !named_) continue;
    // Proof tied to the loop itself on that UTC day: a held non-test EV saved that day, a watch on the loop closed that day.
    const loopEv = new Map<string, unknown>();
    const loopWatch = new Map<string, unknown>();
    {
      const e = await db.query<{ evidence_id: string; saved_at: unknown }>(`SELECT evidence_id, saved_at FROM engine_evidence WHERE loop_id = $1 AND test = false AND (saved_at at time zone 'UTC')::date = $2::date`, [l.natural_id, day]);
      for (const x of e.rows) loopEv.set(String(x.evidence_id), x.saved_at);
      const w = await db.query<{ watch_id: string; closed_at: unknown }>(
        `SELECT watch_id, closed_at FROM engine_decision_watches WHERE record_kind = 'loops' AND record_id = $1 AND closed_at IS NOT NULL AND (closed_at at time zone 'UTC')::date = $2::date`,
        [l.natural_id, day],
      );
      for (const x of w.rows) loopWatch.set(String(x.watch_id), x.closed_at);
    }
    const extra: EvidenceItem[] = [...[...loopEv.keys()].map((ref) => ({ kind: 'ev' as const, ref })), ...[...loopWatch.keys()].map((ref) => ({ kind: 'watch' as const, ref }))];
    const heldOf = async (text: string): Promise<Set<string>> => {
      const r = evidenceRefs(text);
      const held = new Set<string>();
      if (r.evs.length) {
        const e = await db.query<{ evidence_id: string }>(`SELECT evidence_id FROM engine_evidence WHERE evidence_id = ANY($1::text[]) AND test = false`, [r.evs]);
        for (const x of e.rows) held.add(String(x.evidence_id));
      }
      return held;
    };
    const watchIds = new Set(loopWatch.keys());
    const what = { id: l.natural_id, what: str(l.fields.What, 160) };
    for (const t of closing) {
      const ev = eventFrom(what, t, await heldOf(t.text), watchIds, 'closed', MOVEMENT_RULE.to, extra);
      if (ev) events.push(ev);
    }
    if (named_ && !closing.length) {
      // Each piece of proof is read with the loop's own state when it landed; only In Progress counts.
      const pieces: Array<Transition & { extra: EvidenceItem[] }> = progress.map((t) => ({ ...t, extra: [] }));
      for (const x of extra) {
        const when = new Date(((x.kind === 'ev' ? loopEv : loopWatch).get(x.ref) ?? '') as string | Date);
        const st = Number.isNaN(when.getTime()) ? status : statusAt(when, h.rows, status);
        pieces.push({ at: Number.isNaN(when.getTime()) ? `${day}T00:00:00.000Z` : when.toISOString(), text: '', from: st, to: st, extra: [x] });
      }
      pieces.sort((x, y) => x.at.localeCompare(y.at));
      const counts = (t: Transition): boolean => day < MOVEMENT_RULE.in_progress_only_since || t.to === MOVEMENT_RULE.from;
      const read = async (set: typeof pieces): Promise<MovementEvent | null> => {
        // Only pieces that carry real evidence may date and label the event; a comment after the proof does not.
        const real: typeof pieces = [];
        for (const p of set) if (eventFrom(what, p, await heldOf(p.text), watchIds, 'progress', p.to, p.extra)) real.push(p);
        if (!real.length) return null;
        const last = real[real.length - 1];
        const text = real.map((p) => p.text).filter(Boolean).join('\n');
        return eventFrom(what, { at: last.at, text, from: last.from || 'not recorded', to: last.to || 'not recorded' }, await heldOf(text), watchIds, 'progress', last.to, real.flatMap((p) => p.extra));
      };
      const ev = await read(pieces.filter(counts));
      if (ev) events.push(ev);
      else {
        const off = await read(pieces.filter((p) => !counts(p)));
        if (off) notCounted.push(off);
      }
    }
  }
  const checked = mine.map((l) => l.natural_id);
  if (events.length) return { in_scope: true, day, events, not_counted: notCounted, checked, applies: false, line: `P1 movement on ${day} (UTC): ${events.map((e) => `${e.loop_id} ${e.kind === 'progress' ? (e.from === e.to ? `progressed while ${e.to}` : `progressed (${e.from} to ${e.to})`) : `${e.from} to ${e.to}`} with ${e.evidence.map((x) => x.ref).join(', ')}`).join('; ')}.` };
  return {
    in_scope: true,
    day,
    events,
    not_counted: notCounted,
    checked,
    applies: true,
    line: `P1 movement (SOP ${MOVEMENT_RULE.sop}): no P1 loop of this builder closed with evidence, and no P1 loop the log names gained proof (a PR, deploy id, test line, held EV or watch) while In Progress, on ${day} (UTC).${notCounted.map((e) => ` ${e.loop_id} had ${e.evidence.map((x) => x.ref).join(', ')}, but was ${e.to} when it landed, so it does not count.`).join('')} 0% for this day by default; Jason decides on the card.`,
  };
}
