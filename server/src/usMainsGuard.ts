/**
 * The US mains guard (29 Dec 2026; Jason in C0ASMPYQLG3 1798567319.505449, on the 80B4 thread 1796657547.133819):
 * a US farm's mains-connected parts are bought and received in the US.
 *
 * A loop carries its parts in `us_mains_parts` (a new field name), one entry per part:
 *   { part_id, purchaser_country, receiver_country, mains_connected, farm_country }
 * part_id is one of PARTS; countries are ISO alpha-2. When farm_country is US and the part is mains-connected, both
 * purchaser_country and receiver_country must be US. Anything else is refused unless the US mains gate (DGQ6) already
 * carries `DECISION US_MAINS_SPEC_CHANGE: <successor plan>` from Jason and from Destiny, each their own line.
 *
 * On the gate itself every part is a US mains part, and it cannot be Closed until all five are listed and pass.
 * The rule changes only by that decision or an edit here. Pure; the callers read the database.
 */
import { decisionsOf, type Decision } from './decisionClose';

export const FIELD = 'us_mains_parts';
export const GATE_LOOP = 'LOOP-1795457002058-DGQ6';
export const PARTS = ['pump', 'light', 'psu_12v', 'pi_supply', 'fan'] as const;
export const SPEC_CHANGE = 'US_MAINS_SPEC_CHANGE';
const PLAN_MIN = 20;

export type Verdict = { ok: true; asked: boolean; note?: string } | { ok: false; reason: string; message: string; problems: string[] };

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const COUNTRY = /^[A-Z]{2}$/;

/** Pure: have Jason and Destiny each logged the spec change, with a successor plan, on the gate? */
export function specChanged(gate: Obj | null): boolean {
  const lines = decisionsOf(gate ?? {}).filter((d: Decision) => d.name.toUpperCase() === SPEC_CHANGE && d.text.length >= PLAN_MIN);
  return ['Jason', 'Destiny'].every((who) => lines.some((d) => d.by === who));
}

function listOf(v: unknown): unknown[] | null {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string') return null;
  try {
    const j: unknown = JSON.parse(v);
    return Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
}

function refuse(reason: string, what: string, problems: string[]): Verdict {
  return { ok: false, reason, problems, message: `US mains guard (${GATE_LOOP}): ${what}: ${problems.join('; ')}. Nothing was written.` };
}

/**
 * Pure. `before` is the loop as held (null on a create), `change` the fields being written, `gate` the US mains gate
 * loop as held, which is where a spec change must already be on record (a line sent in this same write does not count).
 */
export function judge(loopId: string, before: Obj | null, change: Obj, gate: Obj | null): Verdict {
  const onGate = loopId === GATE_LOOP;
  const closing = onGate && str(change.Status) === 'Closed' && str(before?.Status) !== 'Closed';
  const sent = FIELD in change && change[FIELD] != null && JSON.stringify(change[FIELD]) !== JSON.stringify(before?.[FIELD]);
  if (!sent && !closing) return { ok: true, asked: false };

  const raw = FIELD in change ? change[FIELD] : before?.[FIELD];
  const list = listOf(raw);
  if (!list) {
    return closing
      ? refuse('us_mains_parts_missing', 'the gate cannot close without its five parts', [`${FIELD} must list ${PARTS.join(', ')}`])
      : refuse('us_mains_parts_invalid', `${FIELD} is not a list of parts`, ['send a list of { part_id, purchaser_country, receiver_country, mains_connected, farm_country }']);
  }

  const bad: string[] = [];
  const abroad: string[] = [];
  const seen = new Set<string>();
  list.forEach((entry, i) => {
    const p = (entry && typeof entry === 'object' ? entry : {}) as Obj;
    const id = str(p.part_id);
    const name = id || `entry ${i + 1}`;
    if (!(PARTS as readonly string[]).includes(id)) bad.push(`${name}: part_id must be one of ${PARTS.join(', ')}`);
    else if (seen.has(id)) bad.push(`${id} is listed twice`);
    seen.add(id);
    for (const k of ['purchaser_country', 'receiver_country', 'farm_country']) {
      if (!COUNTRY.test(str(p[k]))) bad.push(`${name}: ${k} must be a two-letter country code in capitals`);
    }
    if (typeof p.mains_connected !== 'boolean') bad.push(`${name}: mains_connected must be true or false`);
    if (onGate && (str(p.farm_country) !== 'US' || p.mains_connected !== true)) bad.push(`${name}: every part on the US gate is a mains part for a US farm (farm_country US, mains_connected true)`);
    if (str(p.farm_country) === 'US' && p.mains_connected === true) {
      for (const k of ['purchaser_country', 'receiver_country']) {
        if (str(p[k]) !== 'US') abroad.push(`${name}: ${k} is ${str(p[k]) || 'not set'}, not US`);
      }
    }
  });
  if (closing) for (const id of PARTS) if (!seen.has(id)) bad.push(`${id} is not listed`);

  const changed = specChanged(gate);
  if (changed && closing) return { ok: true, asked: true, note: `${SPEC_CHANGE} is on record from Jason and Destiny` };
  if (bad.length) return refuse(closing ? 'us_mains_parts_missing' : 'us_mains_parts_invalid', closing ? 'the gate cannot close' : 'the parts list is not complete or not readable', bad);
  if (abroad.length && !changed) {
    return refuse('us_mains_non_us', `a US farm's mains parts are bought and received in the US, unless ${GATE_LOOP} already carries "DECISION ${SPEC_CHANGE}: <successor plan>" from both Jason and Destiny`, abroad);
  }
  return { ok: true, asked: true, note: abroad.length ? `${SPEC_CHANGE} is on record from Jason and Destiny` : `${list.length} part(s), all pass` };
}
