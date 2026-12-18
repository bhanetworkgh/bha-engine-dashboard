/**
 * Writes `Missing At Approval` when a Codex log is approved (18 Dec 2026, Destiny).
 *
 * The approved-gaps sweep (approvedGaps.ts) asks a builder for the parts an approved log is still missing, and it reads
 * only `Missing At Approval`. Nothing wrote that field, so an approved log whose completeness check listed gaps
 * (`Layer0 Missing`, e.g. proof type and relog) was never chased. This fills the field from `Layer0 Missing` at the
 * moment a row is approved, so the sweep sees it. Pure: no database, no network. Wired into mirror.upsert and
 * mirror.patchFields for kind `codex`, so every door (the engine, the dashboard's Approve, resync) takes the same path.
 *
 * It fills only when the row is approved (`Approved` or `Input Added`), `Missing At Approval` is empty, and
 * `Layer0 Missing` lists something. It never overwrites a value already there.
 */

type Obj = Record<string, unknown>;

const APPROVED = new Set(['approved', 'input added']);

/** A list from a JSON array string, a real array, or a comma-separated string. Pure. */
export function listOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  const s = String(v ?? '').trim();
  if (!s) return [];
  try {
    const a = JSON.parse(s);
    if (Array.isArray(a)) return a.map((x) => String(x).trim()).filter(Boolean);
  } catch { /* not JSON: fall through */ }
  return s.replace(/^\[|\]$/g, '').split(',').map((x) => x.replace(/["']/g, '').trim()).filter(Boolean);
}

/** Returns the row's fields with `Missing At Approval` filled when it should be. Pure: never mutates its input. */
export function fill(fields: Obj): Obj {
  if (!APPROVED.has(String(fields['Jason Status'] ?? '').trim().toLowerCase())) return fields;
  if (listOf(fields['Missing At Approval']).length) return fields;
  const missing = listOf(fields['Layer0 Missing']);
  if (!missing.length) return fields;
  return { ...fields, 'Missing At Approval': JSON.stringify(missing) };
}
