/**
 * No P1 re-scope without a loop record and, where the claim moves, a successor loop (31 Dec 2026, Destiny; Jason in
 * C0B8JTE51PG 1797905032.141179: "a machine rule, not a habit"). Watch DW-1798577849589-FQ01, under LOOP-...-OH6X.
 *
 * A re-scope is a write that changes what an open P1 loop claims: its What, Done Definition, Closure Bar, Closure Bar
 * Change or scope, or takes its P1 mark off. It is refused unless the loop's decision_log, as it would be after the
 * write, holds a spec-change line by Jason or Destiny (or Genie writing for one of them) dated today or yesterday:
 *   `YYYY-MM-DD (Jason): SPEC CHANGE: <what changed and why> | claim unchanged`
 *   `YYYY-MM-DD (Jason): SPEC CHANGE: <what changed and why> | successor: LOOP-...`
 * The named successor must be a loop that is held, and not this one. Who wrote a line is what the line says.
 * Held in mirror.upsert and mirror.patchFields, so every door meets it, and asked in writeGuards.planUpdate so a dry
 * run sees it. Pure: no import of anything that reads or writes.
 */
export const CODE = 'p1_claim_change';
export const CLAIM_FIELDS = ['What', 'Done Definition', 'Closure Bar', 'Closure Bar Change', 'scope'] as const;

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const plain = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v)).replace(/\s+/g, ' ').trim();

const P1_WORDS = /(?:\bP1(?:\.0)?\b|\bPilot[ -]?1\b|\bVFARM_P1\b)/i;
/** Has somebody set this loop P1 (Priority or p1), whatever its words say? */
export function isMarkedP1(fields: Obj): boolean {
  if (fields.p1 === true || str(fields.p1).toLowerCase() === 'true') return true;
  return str(fields.Priority).toUpperCase() === 'P1';
}
export function isP1(fields: Obj): boolean {
  if (isMarkedP1(fields)) return true;
  return P1_WORDS.test(`${str(fields.What)} ${str(fields.lane_tag)}`);
}

const LINE = /^\s*(\d{4}-\d{2}-\d{2}|\d{1,2} [A-Za-z]{3,9} \d{4})\s*\(\s*(?:(?:Jason|Destiny)\b|Genie,? (?:per|for|from|on behalf of) (?:Jason|Destiny)\b)[^)]*\)\s*:?\s*(?:DECISION\s+)?SPEC CHANGE\s*:\s*([\s\S]+?)\|\s*(?:(claim unchanged)\b|successor\s*:\s*(LOOP-\d{10,}-[A-Z0-9]{4}))/i;

export interface SpecChange { why: string; successor: string | null }

/** The newest spec-change line dated within a day of `now`, or null. */
export function specChange(log: unknown, now: Date): SpecChange | null {
  let found: SpecChange | null = null;
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  for (const entry of Array.isArray(log) ? log.map(str) : [str(log)]) {
    const m = LINE.exec(entry);
    if (!m) continue;
    const day = Date.parse(/^\d{4}-/.test(m[1]) ? `${m[1]}T00:00:00Z` : `${m[1]} UTC`);
    if (!Number.isFinite(day) || Math.abs(today - day) > 86_400_000 || m[2].trim().length < 10) continue;
    found = { why: m[2].trim(), successor: m[4] ? m[4].toUpperCase() : null };
  }
  return found;
}

/** The claim fields this write changes on an open P1 loop. Empty when it is not a re-scope. */
export function rescoped(before: Obj, after: Obj): string[] {
  const closed = (f: Obj): boolean => str(f.Status).toLowerCase() === 'closed';
  if (!isP1(before) || (closed(before) && closed(after))) return [];
  const changed: string[] = CLAIM_FIELDS.filter((f) => plain(before[f]) !== plain(after[f]));
  if (!isP1(after)) changed.push('P1 mark');
  return changed;
}

/**
 * Why a loop write is refused, or null. `before` is the loop as held, `after` as it would be, `held` says whether a
 * loop id is on record.
 */
export async function refusal(loopId: string, before: Obj, after: Obj, held: (id: string) => Promise<boolean>, now: Date = new Date()): Promise<string | null> {
  const changed = rescoped(before, after);
  if (!changed.length) return null;
  const how =
    `Add to decision_log, in the same write or first: "${now.toISOString().slice(0, 10)} (Jason or Destiny): SPEC CHANGE: <what changed and why> | claim unchanged", ` +
    `or "| successor: LOOP-..." naming the loop the claim moves to. Nothing was written (${CODE}).`;
  const spec = specChange(after.decision_log, now);
  if (!spec) return `${loopId} is a P1 loop and this write changes its ${changed.join(', ')}. No P1 re-scope without a spec-change record on the loop. ${how}`;
  if (spec.successor && (spec.successor === loopId || !(await held(spec.successor)))) {
    return `${loopId}: the spec change names ${spec.successor} as successor, which is ${spec.successor === loopId ? 'this loop' : 'not a loop on record'}. ${how}`;
  }
  return null;
}
