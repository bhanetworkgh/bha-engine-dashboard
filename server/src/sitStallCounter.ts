/**
 * SIT-SELF-004 (9 Dec 2026, Destiny; LOOP-1796547670000-SG2N, contract SOP cfa87020): the uncut P1 stall counter.
 * A read-only count of the named P1 loops with no dated update in 7 days, taken from a full, uncut read.
 * `countStalled` is pure: it never reads, writes, edits or closes a loop. A cut read is refused, never counted.
 * Test: npm run test:sit-self-004 (static fixtures in server/test/fixtures/sit-self-004.json).
 */
export const P1_STALL_IDS = [
  'LOOP-1796486673079-OVYI',
  'LOOP-1796484586788-ZDF5',
  'LOOP-1796491309878-70X6',
  'LOOP-1791748310785-WFJO',
  'LOOP-1793031575930-X4EI',
];
export const STALL_DAYS = 7;

export interface LoopRead {
  loop_id: string;
  Status?: string;
  updated_at?: string;
  decision_log?: string[] | string;
}
export interface FullRead {
  loops: LoopRead[];
  /** true when the read was cut (a page, a character cap, a limit): such a read is never counted. */
  truncated: boolean;
}
export interface StallCount {
  ok: boolean;
  /** why the count was refused, when ok is false. */
  refused?: 'read_truncated' | 'loop_not_in_read';
  detail?: string;
  count: number;
  stalled: Array<{ loop_id: string; last_dated_update: string | null; days_quiet: number | null }>;
  checked: number;
  truncated: boolean;
}

const DAY_MS = 86_400_000;

/** The newest date on the row: its updated_at, or a dated "YYYY-MM-DD" decision_log entry, whichever is later. */
export function lastDatedUpdate(l: LoopRead): string | null {
  const dates: string[] = [];
  if (l.updated_at && !Number.isNaN(Date.parse(l.updated_at))) dates.push(l.updated_at);
  const log = Array.isArray(l.decision_log) ? l.decision_log : l.decision_log ? [l.decision_log] : [];
  for (const entry of log) {
    const m = /^\s*(\d{4}-\d{2}-\d{2})\b/.exec(String(entry));
    if (m) dates.push(`${m[1]}T00:00:00.000Z`);
  }
  if (!dates.length) return null;
  return dates.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

/** Count the named loops with no dated update in STALL_DAYS days. A Closed loop is never stalled. */
export function countStalled(read: FullRead, now: Date, ids: string[] = P1_STALL_IDS): StallCount {
  const empty = { count: 0, stalled: [], checked: 0, truncated: read.truncated };
  if (read.truncated) {
    return { ...empty, ok: false, refused: 'read_truncated', detail: 'the read was cut, so the count would be a guess; read it whole' };
  }
  const byId = new Map(read.loops.map((l) => [l.loop_id, l]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) {
    return { ...empty, ok: false, refused: 'loop_not_in_read', detail: `not in the read: ${missing.join(', ')}` };
  }
  const stalled: StallCount['stalled'] = [];
  for (const id of ids) {
    const l = byId.get(id)!;
    if (l.Status === 'Closed') continue;
    const last = lastDatedUpdate(l);
    const days = last ? Math.floor((now.getTime() - Date.parse(last)) / DAY_MS) : null;
    if (days === null || days >= STALL_DAYS) stalled.push({ loop_id: id, last_dated_update: last, days_quiet: days });
  }
  return { ok: true, count: stalled.length, stalled, checked: ids.length, truncated: false };
}
