/**
 * The US mains label guard (30 Dec 2026; Jason in C0ASMPYQLG3 1798572429.282409, LOOP-1798572488291-7FN7): the US
 * mains gate (DGQ6) passes only with all five label photos on record and checked. usMainsGuard.ts holds who buys and
 * receives; this holds the labels.
 *
 * A write passes the gate when it closes DGQ6, sets `us_mains_gate` to PASSED, or adds Jason's or Destiny's
 * `DECISION US_MAINS_GATE: PASSED`. It is refused unless `us_mains_labels` (a new field name) holds, for each part:
 *   { part_id, evidence_id, volts, hz, mark }
 * where evidence_id is a photo in the evidence store, filed on DGQ6, not a test and not replaced, a different photo
 * per part, and the newest media check of that photo on DGQ6 passed statements naming the Hz and volts typed here
 * (and the light's mark). Volts must cover 120, Hz must include 60, and the light's mark must be ETL or UL.
 */
import { query } from './pg';
import { decisionsOf } from './decisionClose';
import { GATE_LOOP, PARTS } from './usMainsGuard';

export const FIELD = 'us_mains_labels';
export const PASS_FIELD = 'us_mains_gate';
export const PASS_DECISION = 'US_MAINS_GATE';
const CHECK_EVENT = 'document_claims_checked';
const US_VOLTS = 120;
const US_HZ = 60;
const LIGHT_MARK = /\b(ETL|UL)\b/i;

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/** What the database holds about one label photo. */
export interface Photo {
  evidence_id: string;
  loop_id: string | null;
  content_type: string;
  test: boolean;
  replaced: boolean;
  /** The statements the newest media check of this photo passed, or null when none has looked at it. */
  passed: string[] | null;
}

export type LabelVerdict = { ok: true; asked: boolean } | { ok: false; reason: string; message: string; problems: string[] };

function labelsOf(v: unknown): Obj[] {
  let j = v;
  if (typeof j === 'string') {
    try {
      j = JSON.parse(j);
    } catch {
      return [];
    }
  }
  return Array.isArray(j) ? j.filter((x): x is Obj => !!x && typeof x === 'object') : [];
}

const passLines = (f: Obj): string[] => decisionsOf(f).filter((d) => d.name.toUpperCase() === PASS_DECISION && /^PASSED\b/i.test(d.text)).map((d) => d.entry);
const says = (v: unknown) => str(v).toUpperCase() === 'PASSED';

/** Pure: does this write pass the gate? */
export function passing(loopId: string, before: Obj | null, change: Obj): boolean {
  if (loopId !== GATE_LOOP) return false;
  if (str(change.Status) === 'Closed' && str(before?.Status) !== 'Closed') return true;
  if (says(change[PASS_FIELD]) && !says(before?.[PASS_FIELD])) return true;
  if (!('decision_log' in change)) return false;
  const held = new Set(passLines(before ?? {}));
  return passLines(change).some((e) => !held.has(e));
}

/** Every number typed or printed, with ranges kept: "100-240" covers 120, "50/60" includes 60. */
function covers(value: string, want: number): boolean {
  for (const m of value.matchAll(/(\d+(?:\.\d+)?)(?:\s*(?:-|–|~|to)\s*(\d+(?:\.\d+)?))?/g)) {
    const low = Number(m[1]);
    const high = m[2] ? Number(m[2]) : low;
    if (want >= low && want <= high) return true;
  }
  return false;
}

const squash = (s: string) => s.toUpperCase().replace(/\s+/g, '').replace(/–/g, '-');
/** Whether a passed statement names this reading, as typed and as a whole number. */
function named(statements: string[], value: string): boolean {
  const v = squash(value).replace(/(HZ|VAC|V~|V)$/, '');
  const at = new RegExp(`(?<![\\d.])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\d.])`);
  return v.length > 0 && statements.some((s) => at.test(squash(s)));
}

/** Pure. `photos` is what the database holds for the evidence ids the labels name. */
export function judge(labels: unknown, photos: Photo[]): LabelVerdict {
  const list = labelsOf(labels);
  const bad: string[] = [];
  const used = new Set<string>();
  for (const part of PARTS) {
    const l = list.filter((x) => str(x.part_id) === part);
    if (!l.length) {
      bad.push(`${part}: no label photo listed`);
      continue;
    }
    if (l.length > 1) bad.push(`${part} is listed twice`);
    const id = str(l[0].evidence_id);
    const photo = photos.find((p) => p.evidence_id === id);
    const volts = str(l[0].volts);
    const hz = str(l[0].hz);
    const mark = str(l[0].mark);
    if (!covers(volts, US_VOLTS)) bad.push(`${part}: volts "${volts || 'not set'}" does not cover ${US_VOLTS}`);
    if (!covers(hz, US_HZ)) bad.push(`${part}: hz "${hz || 'not set'}" does not include ${US_HZ}`);
    if (part === 'light' && !LIGHT_MARK.test(mark)) bad.push(`${part}: mark must be ETL or UL, got "${mark || 'not set'}"`);
    if (!photo) {
      bad.push(`${part}: ${id || 'no evidence_id'} is not in the evidence store`);
      continue;
    }
    if (used.has(id)) bad.push(`${part}: ${id} is already used for another part, each label needs its own photo`);
    used.add(id);
    if (!photo.content_type.startsWith('image/')) bad.push(`${part}: ${id} is not a photo`);
    if (photo.loop_id !== GATE_LOOP) bad.push(`${part}: ${id} is not filed on ${GATE_LOOP}`);
    if (photo.test) bad.push(`${part}: ${id} is a test record`);
    if (photo.replaced) bad.push(`${part}: ${id} has been replaced by a newer version`);
    if (!photo.passed) bad.push(`${part}: ${id} has not been checked (run check_media_evidence on ${GATE_LOOP})`);
    else {
      for (const [what, value] of [['volts', volts], ['hz', hz], ...(part === 'light' ? [['mark', mark]] : [])]) {
        if (value && !named(photo.passed, value)) bad.push(`${part}: the check of ${id} did not pass a statement naming the ${what} "${value}"`);
      }
    }
  }
  if (!bad.length) return { ok: true, asked: true };
  return {
    ok: false,
    reason: 'us_mains_labels_missing',
    problems: bad,
    message: `US mains label guard (${GATE_LOOP}): the mains gate cannot pass without all five label photos, checked: ${bad.join('; ')}. ${FIELD} lists { part_id, evidence_id, volts, hz, mark }. Nothing was written.`,
  };
}

interface CheckDetail {
  kind?: string;
  statements?: { file?: string; says?: string; outcome?: string }[];
}

/** The photos the labels name, each with what its newest media check on the gate passed. */
export async function photosFor(labels: unknown): Promise<Photo[]> {
  const ids = labelsOf(labels).map((l) => str(l.evidence_id)).filter(Boolean);
  if (!ids.length) return [];
  const held = await query<{ evidence_id: string; loop_id: string | null; content_type: string; test: boolean; replaced: boolean }>(
    `SELECT e.evidence_id, e.loop_id, e.content_type, coalesce(e.test, false) AS test,
            EXISTS (SELECT 1 FROM engine_evidence n WHERE n.supersedes = e.evidence_id AND NOT coalesce(n.test, false)) AS replaced
       FROM engine_evidence e WHERE e.evidence_id = ANY($1)`,
    [ids],
  );
  const checks = await query<{ detail: CheckDetail }>(`SELECT detail FROM engine_events WHERE event_type = $1 AND subject_id = $2 ORDER BY id DESC`, [CHECK_EVENT, GATE_LOOP]);
  return held.rows.map((p) => {
    const newest = checks.rows.find((c) => c.detail.kind === 'media' && c.detail.statements?.some((s) => s.file === p.evidence_id));
    const passed = newest ? (newest.detail.statements ?? []).filter((s) => s.file === p.evidence_id && s.outcome === 'pass').map((s) => str(s.says)) : null;
    return { ...p, passed };
  });
}

/** The guard for one write. Reads the database only when the write passes the gate. */
export async function check(loopId: string, before: Obj | null, change: Obj): Promise<LabelVerdict> {
  if (!passing(loopId, before, change)) return { ok: true, asked: false };
  const labels = FIELD in change ? change[FIELD] : before?.[FIELD];
  return judge(labels, await photosFor(labels));
}
