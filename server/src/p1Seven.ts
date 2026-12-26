/**
 * The P1 governance read (26 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798160434.086219, SOP "P1 Governance Read
 * Contract"). The seven records that hold Pilot 1, each with its id, owner, target date and every condition still
 * missing, whole. GB-4 is graded on this and on nothing else: one blocker without an owner, a date or a condition is a
 * FAIL, never a partial pass, and a text that was cut is a FAIL too. Pure; incomeBoard.ts reads the records.
 */
export const P1_SEVEN = [
  'STAGE1_PASSED',
  'CHARGE_GATE_OPEN',
  'LOOP-1791587880697-L4WA',
  'LOOP-1791428275782-TU4O',
  'LOOP-1794168643405-SK22',
  'LOOP-1793031575930-X4EI',
  'LOOP-1795457002058-DGQ6',
] as const;

export const SEVEN_RULE = {
  /** A name alone ("Jegan") says who, not what: it is not a condition. */
  min_condition: 15,
  carrier: 'gb4',
} as const;

/** A "Blocked By" as its conditions: split on ";" outside brackets, names on their own left out. Pure. */
export function conditionsOf(blockedBy: string | null | undefined): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of String(blockedBy ?? '')) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ';' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => x.length >= SEVEN_RULE.min_condition);
}

export interface SevenInput { id: string; open: boolean; status: string; owner: string | null; target_date: string | null; date_state: string; days_slipped: number | null; missing?: string[]; link: string | null; title: string; unread?: boolean }
export interface SevenRow { id: string; title: string; status: string; open: boolean; owner: string | null; target_date: string | null; overdue_days: number | null; missing_conditions: string[]; from: string; link: string | null; faults: string[] }
export interface Seven { result: 'PASS' | 'FAIL'; why: string; rows: SevenRow[]; also_blocking: string[] }

/** The seven, graded. `cut` is what a shortened text ends with. Pure. */
export function gradeSeven(found: SevenInput[]): Seven {
  const by = new Map(found.map((x) => [x.id, x]));
  const rows = P1_SEVEN.map((id): SevenRow => {
    const x = by.get(id);
    const from = id.startsWith('LOOP-') ? "the loop's own Blocked By" : "the gate's own records";
    if (!x) return { id, title: '', status: 'not on the board', open: true, owner: null, target_date: null, overdue_days: null, missing_conditions: [], from, link: null, faults: ['not on the Income Board'] };
    const missing = x.open ? x.missing ?? [] : [];
    const faults: string[] = [];
    if (x.open) {
      if (x.unread) faults.push('its record could not be read');
      if (!x.owner) faults.push('no owner');
      if (!x.target_date) faults.push('no target date');
      if (!missing.length) faults.push('no missing conditions listed');
      if (missing.some((m) => /(…|\.\.\.)$/.test(m))) faults.push('a condition is cut short');
    }
    return { id, title: x.title, status: x.status, open: x.open, owner: x.owner, target_date: x.target_date, overdue_days: x.open ? x.days_slipped : null, missing_conditions: missing, from, link: x.link, faults };
  });
  const bad = rows.filter((r) => r.faults.length);
  return {
    result: bad.length ? 'FAIL' : 'PASS',
    why: bad.length ? bad.map((r) => `${r.id}: ${r.faults.join(', ')}`).join('; ') : 'All seven came back with an owner, a target date and their missing conditions, uncut.',
    rows,
    also_blocking: found.filter((x) => x.open && !(P1_SEVEN as readonly string[]).includes(x.id)).map((x) => x.id),
  };
}
