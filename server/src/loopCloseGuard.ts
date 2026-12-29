/**
 * OERU, the n8n door (12 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796991089.849039): a loop closed through
 * `POST` or `PATCH /api/engine/loops` carries its why, evidence and assumptions, like every other door.
 *
 * Jason had not yet chosen between refusing at once and logging for a week first, so the default is WARN: the write
 * lands, one `loop_close_without_rationale` event names the caller and what was missing, and the answer carries
 * `warning`. Setting `OERU_N8N_CLOSE_GUARD=refuse` on the service turns the same check into a 422 that writes
 * nothing. One rule, `writeGuards.closeRationaleCheck`; this file only decides what the engine door does with a gap.
 * The MCP door (`mcp:*`) is already strict in `planUpdate` and is never asked twice.
 */
import { closeRationaleCheck } from './writeGuards';
import { gap as safetyGap } from './safetyEvidence';
import { proofIdGap } from './proofRule';

export type GuardMode = 'warn' | 'refuse';

export function mode(env: NodeJS.ProcessEnv = process.env): GuardMode {
  return String(env.OERU_N8N_CLOSE_GUARD ?? '').trim().toLowerCase() === 'refuse' ? 'refuse' : 'warn';
}

/** True for the engine's own n8n-style doors: anything that is not an MCP tool. */
export function isEngineDoor(endpoint: string): boolean {
  return !String(endpoint).startsWith('mcp:');
}

/** What to do with a loop write that closes the loop: nothing, warn, or refuse. Pure. */
export function decide(
  endpoint: string,
  before: Record<string, unknown> | null,
  fields: Record<string, unknown>,
  m: GuardMode = mode(),
): { action: 'none' | 'warn' | 'refuse'; gap: string | null } {
  if (!isEngineDoor(endpoint)) return { action: 'none', gap: null };
  // A proof type with no proof_id is refused in either mode (Jason, 29 Dec 2026, PUD6).
  const idGap = proofIdGap(before ?? {}, fields);
  if (idGap) return { action: 'refuse', gap: idGap };
  const gap = closeRationaleCheck(before ?? {}, fields) ?? safetyGap(before ?? {}, fields, null);
  if (!gap) return { action: 'none', gap: null };
  return { action: m, gap };
}
