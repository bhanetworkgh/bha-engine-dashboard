/**
 * A loop closes itself once the decisions it waits on are on record (12 Dec 2026, Destiny — Jason in C0ASMPYQLG3
 * 1797035299.352429, on APA3: "I state my decisions once; Genie and infra write the close, flip it to Closed and report
 * back, so I do not own every mechanical close"). Jason decides; the system applies the closure.
 *
 *   `Decisions Needed`  a new field name on a loop: the decisions it waits on, by short name ("Fix 1", "Admin routes").
 *                       A list, or one string split on ";" or new lines.
 *   a decision          a `decision_log` entry by Jason or Destiny (the name in the entry's brackets, or "Genie, per
 *                       Jason") whose text starts `DECISION <name>:`, then the decision in their words. The newest entry
 *                       for a name is the one that stands.
 *
 * When every name is decided, the engine closes the loop in a write of its own: Status Closed, with Close Why (the
 * decisions), Close Evidence (the record ids and links the decisions name, else those on the loop's log) and Close
 * Assumptions, exactly what writeGuards.closeRationaleCheck asks of any close. A loop that records a Closure Bar also
 * needs `DECISION Closure Bar: met` (or the new bar), and a watched builder's loop the proof type
 * (proofRule.loopCloseGap): both are the same rules every close meets, not new ones. A loop with no Decisions Needed
 * is never touched, so nothing closes that nobody listed.
 */
import { closeRationaleCheck, closureBarCheck, CLOSE_EVIDENCE_REF } from './writeGuards';
import { loopCloseGap, proofIdGap } from './proofRule';

export const FIELD = 'Decisions Needed';
export const DECIDERS = ['Jason', 'Destiny'];

const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The decision names a loop waits on, each once, in order. Pure. */
export function neededOf(fields: Record<string, unknown>): string[] {
  const raw = fields[FIELD];
  const parts = Array.isArray(raw) ? raw.map(str) : str(raw).split(/[;\n]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const name = p.replace(/^\s*(?:\d+[.)]|[-•*])\s*/, '').trim();
    if (!name || seen.has(norm(name))) continue;
    seen.add(norm(name));
    out.push(name);
  }
  return out;
}

/** The entry's header: a date, then the bracketed author. */
const HEADER = /^\s*(\d{4}-\d{2}-\d{2}|\d{1,2} [A-Za-z]{3,9} \d{4})\s*\(([^)]*)\)\s*:?\s*/;
const BY_DECIDER = new RegExp(`^(?:(${DECIDERS.join('|')})\\b|Genie,? (?:per|for|from|on behalf of) (${DECIDERS.join('|')})\\b)`, 'i');
const DECISION = /^DECISION\s+([^:]{1,80}):\s*([\s\S]+)$/i;

/** Whether a log entry was written by Jason or Destiny, or by Genie for one of them. Pure. */
export function byDecider(entry: string): boolean {
  const h = HEADER.exec(entry);
  return !!h && BY_DECIDER.test(h[2].trim());
}

export interface Decision { name: string; text: string; by: string; date: string; entry: string }

/** Every decision on a loop's log, oldest first. Pure. */
export function decisionsOf(fields: Record<string, unknown>): Decision[] {
  const log = Array.isArray(fields.decision_log) ? fields.decision_log.map(str) : str(fields.decision_log) ? [str(fields.decision_log)] : [];
  const out: Decision[] = [];
  for (const entry of log) {
    const h = HEADER.exec(entry);
    if (!h) continue;
    const who = BY_DECIDER.exec(h[2].trim());
    if (!who) continue;
    const d = DECISION.exec(entry.slice(h[0].length).trim());
    if (!d) continue;
    const by = (who[1] || who[2]);
    out.push({ name: d[1].trim(), text: d[2].trim(), by: by[0].toUpperCase() + by.slice(1).toLowerCase(), date: h[1], entry });
  }
  return out;
}

/**
 * Whether a write can close a loop: it changes `Decisions Needed` or `Closure Bar`, or its newest decision_log entry is
 * a decision. A status change alone never does, so a loop someone reopens is not closed again by the next edit. Pure.
 */
export function triggers(fields: Record<string, unknown>): boolean {
  if (FIELD in fields || 'Closure Bar' in fields) return true;
  const log = fields.decision_log;
  const last = Array.isArray(log) ? log[log.length - 1] : log;
  return !!last && decisionsOf({ decision_log: [str(last)] }).length > 0;
}

export interface State {
  needed: string[];
  decided: Decision[];
  missing: string[];
  ready: boolean;
  /** Why a loop whose decisions are all in still cannot close, or null. */
  blocked: string | null;
  close: Record<string, unknown> | null;
}

/** Whole references, ids with their suffix, so a close names what someone can open. Each must also pass CLOSE_EVIDENCE_REF. */
const REFS = /\b(?:EV|INC|LOOP|DW|CODEX|TASK|REP|CAND|BP|NUD|IC|MW)-[A-Za-z0-9.-]*[A-Za-z0-9]|https?:\/\/[^\s)>,]+|\b(?:audit|execution|exec|run)\s*#?\d+|\bPR\s*#?\d+|#\d{2,}|\b[0-9a-f]{7,40}\b/gi;
const refsIn = (text: string): string[] => {
  const re = new RegExp(REFS.source, 'gi');
  const found = new Set<string>();
  for (const m of text.matchAll(re)) {
    const ref = m[0].replace(/[).,;]+$/, '');
    if (CLOSE_EVIDENCE_REF.test(ref)) found.add(ref);
  }
  return [...found];
};

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Where a loop stands against its decisions, and the close to write when it is ready. `today` is the date the
 * close entry carries. Pure.
 */
export function stateOf(fields: Record<string, unknown>, today: string): State {
  const needed = neededOf(fields);
  const all = decisionsOf(fields);
  const latest = new Map<string, Decision>();
  for (const d of all) latest.set(norm(d.name), d);
  const bar = str(fields['Closure Bar']).trim();
  const want = bar && !needed.some((n) => norm(n) === 'closure bar') ? [...needed, 'Closure Bar'] : needed;
  const decided = want.map((n) => latest.get(norm(n))).filter((d): d is Decision => !!d);
  const missing = want.filter((n) => !latest.has(norm(n)));
  const base = { needed: want, decided, missing };
  if (!needed.length || str(fields.Status).toLowerCase() === 'closed') return { ...base, ready: false, blocked: null, close: null };
  if (missing.length) return { ...base, ready: false, blocked: null, close: null };

  const decisionsText = decided.map((d) => `${d.name}: ${d.text}`).join(' ');
  const logText = (Array.isArray(fields.decision_log) ? fields.decision_log.map(str) : [str(fields.decision_log)]).join(' ');
  let refs = refsIn(decisionsText);
  const refsFrom = refs.length ? 'the decisions' : 'the loop\'s decision log';
  if (!refs.length) refs = refsIn(logText).filter((r) => r !== str(fields.loop_id));
  const close: Record<string, unknown> = {
    Status: 'Closed',
    'Close Why': clip(`Closed on the recorded decisions, ${decided.filter((d) => norm(d.name) !== 'closure bar').map((d) => `${d.name} (${d.by}, ${d.date}): ${clip(d.text, 400)}`).join('; ')}`, 3000),
    'Close Evidence': refs.slice(0, 20).join(', '),
    'Close Assumptions': `Closed by the engine because every decision in "${FIELD}" is on this loop by ${DECIDERS.join(' or ')}. The evidence is what ${refsFrom} name; it was not re-read for this close.`,
  };
  const barDecision = decided.find((d) => norm(d.name) === 'closure bar');
  if (bar && barDecision) {
    if (/^met\b/i.test(barDecision.text)) close['Closure Bar Outcome'] = 'met';
    else Object.assign(close, { 'Closure Bar Outcome': 'changed', 'Closure Bar Change': barDecision.text });
  }
  const gap = closeRationaleCheck(fields, close) ?? closureBarCheck(fields, close) ?? loopCloseGap(fields, close, `${decisionsText} ${logText}`) ?? proofIdGap(fields, close);
  if (gap) return { ...base, ready: false, blocked: gap, close: null };
  close.decision_log = [
    ...(Array.isArray(fields.decision_log) ? fields.decision_log : str(fields.decision_log) ? [fields.decision_log] : []),
    `${today} (engine, closed on decisions): every decision in "${FIELD}" is on record (${decided.map((d) => `${d.name} by ${d.by} ${d.date}`).join('; ')}), so this loop is Closed. Evidence: ${close['Close Evidence']}.`,
  ];
  return { ...base, ready: true, blocked: null, close };
}

/** A plain answer for a write's caller about where a loop stands. Pure. */
export function summary(s: State): { needed: string[]; decided: string[]; missing: string[]; closed: boolean; blocked?: string } {
  return { needed: s.needed, decided: s.decided.map((d) => `${d.name} (${d.by}, ${d.date})`), missing: s.missing, closed: s.ready, ...(s.blocked ? { blocked: s.blocked } : {}) };
}
