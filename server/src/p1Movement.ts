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
} as const;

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
    out.push({ at: at.toISOString(), text });
  }
  return out;
}

export interface MovementEvent {
  loop_id: string;
  what: string;
  at: string;
  from: string;
  to: string;
  evidence: EvidenceItem[];
}

/**
 * One transition made into an event, or null when it has no linked evidence item (the state changed and nothing backs
 * it, which is not movement). `heldEv` is the set of EV ids that are held and not tests; `watchIds` the DW- ids tied
 * to this loop whose state changed that day. Pure.
 */
export function eventFrom(loop: { id: string; what: string }, t: Transition, heldEv: ReadonlySet<string>, watchIds: ReadonlySet<string>): MovementEvent | null {
  const r = evidenceRefs(t.text);
  const evidence: EvidenceItem[] = [
    ...r.prs.map((ref) => ({ kind: 'pr' as const, ref, pr_unverified: true as const })),
    ...r.deploys.map((ref) => ({ kind: 'deploy' as const, ref })),
    ...r.tests.map((ref) => ({ kind: 'test' as const, ref })),
    ...r.evs.filter((x) => heldEv.has(x)).map((ref) => ({ kind: 'ev' as const, ref })),
    // A watch counts only beside the loop's own state change, which is what a transition already is.
    ...r.dws.filter((x) => watchIds.has(x)).map((ref) => ({ kind: 'watch' as const, ref })),
  ];
  if (!evidence.length) return null;
  return { loop_id: loop.id, what: loop.what, at: t.at, from: MOVEMENT_RULE.from, to: MOVEMENT_RULE.to, evidence };
}

export interface MovementAssessment {
  /** The log names a P1/P2 infra loop of its own builder, so the rule reads it. */
  in_scope: boolean;
  day: string;
  events: MovementEvent[];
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
  const none = (checked: string[] = []): MovementAssessment => ({ in_scope: false, day, events: [], checked, applies: false, line: '' });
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
  for (const l of mine) {
    const h = await db.query<Hist>(
      `SELECT changed_at, changed_keys, before_fields, after_values FROM engine_record_history WHERE table_name = 'engine_loops' AND natural_id = $1 AND op = 'update' ORDER BY changed_at`,
      [l.natural_id],
    );
    for (const t of transitionsOn(day, l.fields, h.rows)) {
      const r = evidenceRefs(t.text);
      const held = new Set<string>();
      if (r.evs.length) {
        const e = await db.query<{ evidence_id: string }>(`SELECT evidence_id FROM engine_evidence WHERE evidence_id = ANY($1::text[]) AND test = false`, [r.evs]);
        for (const x of e.rows) held.add(String(x.evidence_id));
      }
      const wset = new Set<string>();
      if (r.dws.length) {
        // A watch state change tied to THIS loop, on that day: the watch is linked to the loop and was closed that day.
        const w = await db.query<{ watch_id: string }>(
          `SELECT watch_id FROM engine_decision_watches WHERE watch_id = ANY($1::text[]) AND record_kind = 'loops' AND record_id = $2 AND closed_at IS NOT NULL AND closed_at::date = $3::date`,
          [r.dws, l.natural_id, day],
        );
        for (const x of w.rows) wset.add(String(x.watch_id));
      }
      const ev = eventFrom({ id: l.natural_id, what: str(l.fields.What, 160) }, t, held, wset);
      if (ev) events.push(ev);
    }
  }
  const checked = mine.map((l) => l.natural_id);
  if (events.length) return { in_scope: true, day, events, checked, applies: false, line: `P1 movement on ${day} (UTC): ${events.map((e) => `${e.loop_id} ${e.from} to ${e.to} with ${e.evidence.map((x) => x.ref).join(', ')}`).join('; ')}.` };
  return {
    in_scope: true,
    day,
    events,
    checked,
    applies: true,
    line: `P1 movement (SOP ${MOVEMENT_RULE.sop}): no P1 loop of this builder moved from ${MOVEMENT_RULE.from} to ${MOVEMENT_RULE.to} with evidence on ${day} (UTC). 0% for this day by default; Jason decides on the card.`,
  };
}
