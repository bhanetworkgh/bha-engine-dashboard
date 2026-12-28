/**
 * The loop marker that lets Genie write evidence entries (28 Dec 2026, Jason in C0ASMPYQLG3 1798467966.813809,
 * proposal RE-2 on LOOP-1798464092199-8CVV). Pure, so writeGuards can hold it without importing the write path.
 *
 * `Genie Role` (a new field name, on a loop) says Genie stewards or checks that loop. Only Destiny or Jason set or
 * remove it, and never through an agent token: an agent declares its own requester, so a marker an agent could write
 * would be Genie naming itself.
 */
export const ROLE_FIELD = 'Genie Role';
export const ROLES = ['steward', 'checker'] as const;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const roleOf = (fields: Record<string, unknown> | null | undefined): string | null => {
  const r = text(fields?.[ROLE_FIELD]).toLowerCase();
  return (ROLES as readonly string[]).includes(r) ? r : null;
};

/** Why a write may not change the marker, or null when it does not touch it or may. */
export function roleGap(fields: Record<string, unknown>, before: Record<string, unknown> | null, requester: string | null | undefined, agent: string | null | undefined, admins: string[]): string | null {
  if (!(ROLE_FIELD in fields)) return null;
  const next = fields[ROLE_FIELD];
  if (text(next) === text(before?.[ROLE_FIELD]) && next !== null) return null;
  if (agent) return `"${ROLE_FIELD}" says which loops Genie may write evidence on, so no agent can set or remove it. Destiny or Jason set it from the dashboard connector. Nothing was written.`;
  if (!admins.includes(text(requester))) return `Only Destiny or Jason may set or remove "${ROLE_FIELD}". Nothing was written.`;
  if (next !== null && !(ROLES as readonly string[]).includes(text(next))) return `"${ROLE_FIELD}" is "steward" or "checker", or null to remove it. Nothing was written.`;
  return null;
}
