/**
 * A write's answer as the caller reads it (1 Jan 2027, C0ASMPYQLG3 1798839638.636659). An update of a loop with a long
 * log answered about 106,000 characters with `audit_id` last, so Genie's 40,000-character read lost it: Genie quoted
 * the intent check's dry run (26345) as the write (26346) and said the note lacked text it held. The audit id now
 * comes first, and on an agent's key a large answer shows only what changed. Pure.
 */
const LEAD = ['ok', 'saved', 'written', 'dry_run', 'changed', 'reason', 'message', 'audit_id', 'id', 'natural_id'];
export const AGENT_LIMIT = 30_000;
const LOG_TAIL = 3;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function writeAnswer(value: unknown, agent: string | null | undefined): unknown {
  if (!isObj(value) || !('audit_id' in value)) return value;
  let rest: Obj = value;
  if (agent && isObj(value.before) && isObj(value.row) && JSON.stringify(value).length > AGENT_LIMIT) {
    const before = value.before;
    const after = isObj(value.row.fields) ? value.row.fields : value.row;
    const changed: Obj = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
      const v = after[k] ?? null;
      changed[k] = Array.isArray(v) && v.length > LOG_TAIL ? [`[${v.length - LOG_TAIL} older entries left out]`, ...v.slice(-LOG_TAIL)] : v;
    }
    const { before: _b, row: _r, ...others } = value;
    void _b; void _r;
    rest = { ...others, changed_fields: changed, row_note: 'Only the fields this write changed are shown; read the record for the rest.' };
  }
  return Object.fromEntries([...LEAD.filter((k) => k in rest).map((k) => [k, rest[k]]), ...Object.entries(rest).filter(([k]) => !LEAD.includes(k))]);
}
