/**
 * No silent approval on a protected action (24 Dec 2026, LOOP-1797623981983-3H8B; Jason in C0C36GPEB3L
 * 1798074162.593269; spec BHARAG 8f363082). A pilot touch, a consent request, a buyer's stage move, a pricing surface or
 * a gate is approved only with a short written why. Once the action has run (or failed), the why is kept as doctrine:
 * a decision_log line on the loop it belongs to, saying what was allowed, why and under what constraints, and one
 * `approval_why_recorded` event with the same parts. The constraints are written here, from what the engine enforces,
 * never by the approver or a model. Filing never undoes the action; one that does not land is raised.
 */
import { createHash } from 'node:crypto';
import { query } from './pg';
import * as engineEvents from './engineEvents';
// The writers are loaded when a why is filed, not here: they import approvals.ts, which imports this file.

export const SPEC = '8f363082-0931-4c6b-87d6-45b0490b4b0e';
/** The approvals.ts tools that always need a why. Protected records need one too, from protectedRecords.ts. */
export const WHY_TOOLS: ReadonlyArray<string> = ['send_pilot_touch', 'move_buyer_to_form_2'];
/** The Pilot Resonance Stream's loop: every pilot touch is a run of it. */
export const PILOT_LOOP = 'LOOP-1797962790190-ZTDV';
const NAMES: Record<string, string> = { U0AEW3TBYH1: 'Destiny', U0A9V97949F: 'Jason' };
const LOOP_RE = /\bLOOP-\d{10,}-[A-Z0-9]{4}\b/g;

export interface Decision { approval_id: string; tool: string; target: string | null; args: Record<string, unknown>; why: string; by: string; ok: boolean; test?: boolean }

/** What the engine holds this approval to, in words. Pure. */
export function constraintsFor(d: Pick<Decision, 'tool' | 'args'>): string {
  if (d.tool === 'send_pilot_touch' && d.args.card_type === 'CONSENT_REQUEST') return 'one email, once for this buyer, in the exact words on the card; it only asks for their yes; no price or offer; updates start only if they press yes';
  if (d.tool === 'send_pilot_touch') return 'one update, in the exact words on the card; only while their yes stands; the claim check runs again as it leaves; no price, offer or date';
  if (d.tool === 'move_buyer_to_form_2') return 'this buyer only, Stage 1 to 2, with their Form 2 link; not a reservation, price or payment';
  if (d.tool === 'vfarm_gate') return 'this gate record only, as it stood when approved';
  return 'only the change shown on the card, once';
}

/** The loops an approval belongs to: a pilot touch's own, else the ones the approved call names, else the ones in its words. At most three. Pure. */
export function loopsFor(d: Pick<Decision, 'tool' | 'args' | 'target'>, words = ''): string[] {
  if (d.tool === 'send_pilot_touch') return [PILOT_LOOP];
  for (const src of [d.target ?? '', JSON.stringify(d.args ?? {}), words]) {
    const ids = [...new Set(src.match(LOOP_RE) ?? [])];
    if (ids.length) return ids.slice(0, 3);
  }
  return [];
}

/** Loops named the short way people write them ("PY34"), read only when no full id is there. Other records' ids are not loops. Pure. */
export function shortCodes(words: string): string[] {
  const rest = words.replace(/\b[A-Z][A-Z0-9]*-\d{6,}-[A-Z0-9]{4}\b/g, ' ');
  return [...new Set(rest.match(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{4}\b/g) ?? [])].slice(0, 20);
}

/** The loops those short codes name. A code two loops share names neither. */
async function loopsByShortCode(words: string): Promise<string[]> {
  const codes = shortCodes(words);
  if (!codes.length) return [];
  const r = await query<{ id: string }>(`SELECT min(natural_id) AS id FROM engine_loops WHERE natural_id LIKE 'LOOP-%' AND right(natural_id, 4) = ANY($1) GROUP BY right(natural_id, 4) HAVING count(DISTINCT natural_id) = 1`, [codes]);
  return r.rows.map((x) => x.id).slice(0, 3);
}

/** One line of the loop's log. Pure. */
export function lineFor(d: Decision, at: Date): string {
  const one = (s: string) => s.replace(/\s+/g, ' ').trim();
  return `${at.toISOString().slice(0, 10)} (${NAMES[d.by] ?? d.by}, on the approval card): ${d.test ? 'TEST. ' : ''}APPROVED ${d.tool}${d.target ? ` on ${d.target}` : ''} (${d.approval_id}). Why: ${one(d.why)} Constraints: ${constraintsFor(d)}.${d.ok ? '' : ' The action then failed.'}`;
}

/** Files the why. Returns where it went, or what went wrong, in words. Never throws. */
export async function file(d: Decision, words = ''): Promise<{ filed_on: string[]; problem: string | null }> {
  const filed: string[] = [];
  const problems: string[] = [];
  const line = lineFor(d, new Date());
  const [engineWrite, earlyAccess, { appendTo }] = await Promise.all([import('./engineWrite'), import('./earlyAccess'), import('./mcp/writeTools')]);
  let ids = loopsFor(d, words);
  if (!ids.length) {
    try {
      ids = await loopsByShortCode(words);
    } catch (e) {
      problems.push(`loop lookup: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const id of ids) {
    try {
      const row = (await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`, [id])).rows[0];
      if (!row) continue;
      const next = appendTo(row.fields.decision_log, [line]);
      if (!next.ok) throw new Error(next.message);
      await engineWrite.patchRecord('loops', row.id, { decision_log: next.value }, { endpoint: 'approval-why', method: 'PATCH', key_label: 'in-process', t0: Date.now() }, id);
      filed.push(id);
    } catch (e) {
      problems.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!filed.length && !problems.length && /update_environment_variables$/.test(d.tool)) problems.push('the ask names no loop, so the why is on the approval and its event only');
  if (d.tool === 'move_buyer_to_form_2' && d.target) {
    try {
      const lead = (await query<{ id: string }>(`SELECT id::text AS id FROM engine_vfarm_leads WHERE form_a->>'buyer_intake_id' = $1`, [d.target])).rows[0];
      if (lead) {
        await earlyAccess.addNote(lead.id, line, NAMES[d.by] ?? d.by);
        filed.push(d.target);
      }
    } catch (e) {
      problems.push(`${d.target}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  try {
    await engineEvents.record({ event_type: 'approval_why_recorded', subject_id: d.approval_id, lane: 'GENIE', actor: d.by, source_ref: d.target, detail: { tool: d.tool, target: d.target, why: d.why, constraints: constraintsFor(d), filed_on: filed, not_filed: problems, action_ok: d.ok, test: d.test === true, spec: SPEC }, dedupe_key: `approval_why:${d.approval_id}:${createHash('sha256').update(d.why).digest('hex').slice(0, 12)}` });
  } catch (e) {
    problems.push(`event: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (problems.length) console.error(`[approval-why] ${d.approval_id}: ${problems.join('; ')}`);
  return { filed_on: filed, problem: problems.length ? `The why for ${d.approval_id} was not filed everywhere (${problems.join('; ')}).` : null };
}
