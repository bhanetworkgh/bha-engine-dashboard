/**
 * Safety evidence on loops (SOP 4925cbc3, gate BG-1797340054088-HEPT; Jason in C0BN30RU3UK 1796930429.232239).
 * A safety loop carries six structured fields in its `fields` JSON (new field names, nothing renamed):
 *   evidence_ids, primary_evidence_id, supporting_evidence_ids, sop_ids, pr_ids, ci_run_ids.
 * It may close only when: sop_ids and primary_evidence_id are set (the primary is one of evidence_ids and not also
 * a supporting one), the primary EV was named by Jason or the loop's close rule (`primary_evidence_named_by`, so a
 * borrowed EV is refused), sign-off is recorded (`signoff_by` Jason or Destiny with `signoff_ref`), and the builder
 * closes it (the requester is the assignee or working builder; Jason and Destiny may close any loop).
 * Loops that carry none of the fields and are not marked safety are never touched; earlier proof is never rewritten.
 * Pure. One rule, called from `writeGuards.planUpdate` (MCP) and `loopCloseGuard.decide` (the engine door).
 */
export const SAFETY_FIELDS = ['evidence_ids', 'primary_evidence_id', 'supporting_evidence_ids', 'sop_ids', 'pr_ids', 'ci_run_ids'] as const;
const ADMINS = new Set(['U0AEW3TBYH1', 'U0A9V97949F', 'destiny', 'jason']);
const EV = /^EV-\d{6,}(?:-[A-Z0-9]+)?$/i;

const str = (v: unknown): string => (v == null ? '' : String(v).trim());
export function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(str).filter(Boolean);
  return str(v).split(/[\s,;]+/).filter(Boolean);
}

export function isSafetyLoop(row: Record<string, unknown>): boolean {
  if (row.safety_loop === true || str(row.safety_loop).toLowerCase() === 'true') return true;
  if (/\bsafety\b/i.test(str(row.lane_tag)) || /\bsafety\b/i.test(str(row.Tags))) return true;
  return SAFETY_FIELDS.some((k) => list(row[k]).length > 0);
}

export interface SafetyResult { applies: boolean; eligible: boolean; missing: string[] }

/** `before` is the stored row, `fields` the change; the loop as it will be after the write is judged. */
export function check(before: Record<string, unknown>, fields: Record<string, unknown>, requester?: string | null): SafetyResult {
  const closing = 'Status' in fields && str(fields.Status).toLowerCase() === 'closed' && str(before.Status).toLowerCase() !== 'closed';
  const after: Record<string, unknown> = { ...before, ...fields };
  if (!closing || !isSafetyLoop(after)) return { applies: false, eligible: true, missing: [] };
  const missing: string[] = [];
  const primary = str(after.primary_evidence_id);
  if (!list(after.sop_ids).length) missing.push('"sop_ids" (the SOP the loop closes against)');
  if (!primary) missing.push('"primary_evidence_id" (the check EV)');
  else {
    if (!EV.test(primary)) missing.push('"primary_evidence_id" must be an EV- id');
    if (!list(after.evidence_ids).map((x) => x.toUpperCase()).includes(primary.toUpperCase())) missing.push('"primary_evidence_id" must also be listed in "evidence_ids"');
    if (list(after.supporting_evidence_ids).map((x) => x.toUpperCase()).includes(primary.toUpperCase())) missing.push('the primary EV cannot also be a supporting EV');
    const by = str(after.primary_evidence_named_by).toLowerCase();
    if (!/^(jason|close_rule|u0a9v97949f)/.test(by)) missing.push('"primary_evidence_named_by" ("Jason" or "close_rule"): a borrowed EV is refused unless Jason names it in the thread');
  }
  const signer = str(after.signoff_by).toLowerCase();
  if (!(ADMINS.has(signer) || ADMINS.has(str(after.signoff_by))) || !str(after.signoff_ref)) missing.push('sign-off ("signoff_by" Jason or Destiny and "signoff_ref", a link to their message)');
  const who = str(requester);
  const builders = [after['Assignee Slack User ID'], after.assignee, after.working_builder].map(str).filter(Boolean);
  if (who && !ADMINS.has(who) && !ADMINS.has(who.toLowerCase()) && !builders.includes(who)) missing.push('the builder closes it (the requester is not the assignee or working builder)');
  return { applies: true, eligible: missing.length === 0, missing };
}

export function gap(before: Record<string, unknown>, fields: Record<string, unknown>, requester?: string | null): string | null {
  const r = check(before, fields, requester);
  if (r.eligible) return null;
  return `A safety loop closes only with its evidence on the record (SOP 4925cbc3). Missing: ${r.missing.join('; ')}. Nothing was written.`;
}
