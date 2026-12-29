/**
 * PUD6, second half (29 Dec 2026, Jason: "openable proof_id"): an EV-, FA- or CODEX- id on a close must name a
 * record this engine holds, or a made-up id of the right shape would pass. A link is checked for shape only
 * (`proofRule.isProofId`). A test evidence record is not proof.
 */
import { closesWithProofType, PROOF_ID_FIELD } from './proofRule';
import { query } from './pg';

const str = (v: unknown) => String(v ?? '');

/** The refusal for a close naming a record that is not held, or null. */
export async function heldGap(before: Record<string, unknown>, fields: Record<string, unknown>): Promise<string | null> {
  if (!closesWithProofType(before, fields)) return null;
  const value = ({ ...before, ...fields } as Record<string, unknown>)[PROOF_ID_FIELD];
  const refs = (Array.isArray(value) ? value.map(str) : str(value).split(/[\s,;]+/)).map((r) => r.trim()).filter(Boolean);
  const missing: string[] = [];
  for (const ref of refs) {
    const sql = /^EV-/i.test(ref) ? `SELECT 1 FROM engine_evidence WHERE lower(evidence_id) = lower($1) AND test = false`
      : /^FA-/i.test(ref) ? `SELECT 1 FROM engine_file_assets WHERE lower(asset_id) = lower($1)`
      : /^CODEX-/i.test(ref) ? `SELECT 1 FROM engine_codex_submissions WHERE lower(fields->>'Codex Entry ID') = lower($1) LIMIT 1`
      : null;
    if (sql && !(await query(sql, [ref])).rows.length) missing.push(ref);
  }
  if (!missing.length) return null;
  return `"proof_id" names ${missing.join(', ')}, which this engine does not hold (a test evidence record does not count). Send the id of a saved record, or a link to the media itself. Nothing was written.`;
}
