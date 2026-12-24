/**
 * The records BHA sells on, which no agent changes by itself (30 Nov 2026, Destiny — Jason in the
 * self-improvement lane, C0CMPB01EQN 1795924129.604279: "No more direct edits from agents to these
 * surfaces"; the breach was Genie's two direct edits to KT61 on 28 Nov, audits 8666 and 8669).
 *
 * An agent's change to anything here is held: an Approve / Deny card shows the change field by field
 * (before and after), the record's owner and who asked, and approving needs a written why
 * (approvals.ts, requires_why). Only on Approve is the change made, through the same tool and the
 * same write path. A person on the connector or the page is not held: they are already a person
 * deciding.
 *
 * Already closed to every agent, so not listed here: the charge gate and acceptance records
 * (record_charge_gate, refused on any agent token), the pilot agreements and comp agreements (on the
 * lead row and behind the admin login, no agent write path), and the CST help pages (write_help_page
 * and set_help_page_stage, refused on any agent token).
 *
 * The list is small and explicit on purpose. A change to it is a new decision from Jason, then an
 * edit here, a BUILD_LOG line and the SOP.
 */

export interface Protection {
  /** Why this record is protected, in a few words, shown on the card. */
  why: string;
}

/** Loops, by loop_id. */
export const PROTECTED_LOOPS: Readonly<Record<string, Protection>> = {
  'LOOP-1791748310785-WFJO': { why: 'Pilot 1 cost and pricing surface (per-site)' },
  'LOOP-1790682740121-9YQU': { why: 'CST gate' },
  'LOOP-1791428275782-TU4O': { why: 'CST gate: customer-ready baseline' },
  'LOOP-1794513932124-1YA9': { why: 'CST gate: proof of the voice support path' },
  'LOOP-1792827895094-JD68': { why: 'Honest Gate: charge gate and Stage 5 wiring' },
  'LOOP-1794326998164-O7CU': { why: 'Honest Gate: the trusted acceptance writer' },
  // 6 Dec 2026, BZFQ (Jason, 1 Dec, C0AFPJ5S1C1 1796071520.847539; SOP 69519f83): the vFarm gate loops join the set.
  'LOOP-1792470655993-NJP4': { why: 'vFarm gate: Monitoring Twin doubts to Research Twin (tomato gate)' },
  'LOOP-1793892533234-6KQ1': { why: 'vFarm gate: the V0 dev rack gate' },
};

/** Commercial cards, by card_id. */
export const PROTECTED_CARDS: Readonly<Record<string, Protection>> = {
  'CARD-1791464134711-KT61': { why: "Shibu's Pilot 1 card" },
  // 30 Nov 2026, Jason in C0CMPB01EQN 1795924129.604279: these nine are Pilot offer or gate cards and join the
  // set by id (none carries the Pilot fields above). CARD-1789481608916-GNFA stays off: Pilot-adjacent only.
  'CARD-1794044103109-MMV1': { why: 'Pilot One deployment offer card' },
  'CARD-1794000741842-WGOU': { why: 'Pilot One early access offer card' },
  'CARD-1792683281971-KXFR': { why: 'Pilot onboarding rail: live telemetry and the Stripe deposit' },
  'CARD-1794943159067-INWC': { why: 'Entitlement-backed plan priced into the pilot deployment fee' },
  'CARD-1795202631466-5LIM': { why: 'Priced handover set on the Pilot One contract' },
  'CARD-1791577913121-1FRW': { why: 'Stage-gate engine for the five-rack pilot agreement' },
  'CARD-1794158303010-DCQT': { why: 'vFarm Assist front door and safety paging, priced as a support retainer' },
  'CARD-1795463745323-MZDR': { why: 'Pilot 1 owner app on the Stripe offer' },
  'CARD-1795459447611-O7C4': { why: 'Pilot One rack kit for the first paid buyer' },
};

/**
 * A commercial card that carries any of these fields is a Pilot offer card, and protected as KT61 is.
 * A write that adds one of them is held too, because it turns a card into a Pilot offer card.
 */
export const PILOT_CARD_FIELDS: ReadonlyArray<string> = ['Pilot Contract', 'Pilot Gates', 'Pilot Decision', 'Pilot Lead'];

/** A write that moves a card into or through a pilot is held whatever the card: it changes what we sell. */
export const PILOT_STATE_FIELDS: ReadonlyArray<string> = ['pilot_state', 'lane_state'];

const has = (o: Record<string, unknown> | null | undefined, k: string): boolean => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k) && o![k] !== null && o![k] !== undefined && o![k] !== '';

/**
 * Whether a change to this record must wait on a person, and why. `kind` is the writable kind
 * (loops, commercial, …); `id` the record's own id; `current` its fields now; `change` the fields
 * the write would set (null when only the target matters, e.g. an archive).
 */
export function protectedReason(kind: string, id: string | null | undefined, current: Record<string, unknown> | null | undefined, change?: Record<string, unknown> | null): string | null {
  const key = (id ?? '').trim();
  if (kind === 'loops') {
    const p = PROTECTED_LOOPS[key];
    return p ? `${key} is protected (${p.why})` : null;
  }
  if (kind === 'commercial') {
    const p = PROTECTED_CARDS[key];
    if (p) return `${key} is protected (${p.why})`;
    const pilotField = PILOT_CARD_FIELDS.find((f) => has(current, f));
    if (pilotField) return `${key} is a Pilot offer card (it carries "${pilotField}")`;
    const adding = PILOT_CARD_FIELDS.find((f) => has(change, f));
    if (adding) return `this change adds "${adding}", which makes ${key || 'the card'} a Pilot offer card`;
    const stateField = PILOT_STATE_FIELDS.find((f) => change && Object.prototype.hasOwnProperty.call(change, f) && String(change[f] ?? '') !== String(current?.[f] ?? ''));
    if (stateField) return `this change moves ${key || 'the card'}'s ${stateField} (${String(current?.[stateField] ?? 'not set')} to ${String(change?.[stateField] ?? 'removed')})`;
    return null;
  }
  return null;
}

/** One value, short enough for a card line. */
export function shortValue(v: unknown, max = 160): string {
  if (v === null || v === undefined || v === '') return 'empty';
  const t = typeof v === 'string' ? v : JSON.stringify(v);
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > max ? `"${one.slice(0, max)}…" (${one.length} characters)` : `"${one}"`;
}

/** One value whole, for the words an approver is approving (Jason, 24 Dec 2026: show the exact text). */
const wholeValue = (v: unknown): string => (v === null || v === undefined || v === '' ? 'empty' : `"${(typeof v === 'string' ? v : JSON.stringify(v)).trim()}"`);

/**
 * The change field by field: what it holds now and what it would hold. A long text that only grows
 * (an append) shows what is added, not the whole field twice.
 */
export function diffLines(current: Record<string, unknown> | null | undefined, change: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, after] of Object.entries(change)) {
    const before = current?.[k];
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
    if (after === null) {
      out.push(`${k}: ${shortValue(before)} → removed`);
      continue;
    }
    const b = typeof before === 'string' ? before : null;
    const a = typeof after === 'string' ? after : null;
    if (b && a && a.startsWith(b) && a.length > b.length) {
      out.push(`${k}: adds ${wholeValue(a.slice(b.length))}`);
      continue;
    }
    if (Array.isArray(before) && Array.isArray(after) && after.length > before.length && JSON.stringify(after.slice(0, before.length)) === JSON.stringify(before)) {
      out.push(`${k}: adds ${after.slice(before.length).map((x) => wholeValue(x)).join('; ')}`);
      continue;
    }
    out.push(`${k}: ${shortValue(before)} → ${wholeValue(after)}`);
  }
  return out;
}

/** The summary the card carries: what would change, on what, whose it is, and why it waits. */
export function heldSummary(input: { verb: string; kind: string; id: string; title?: string | null; owner?: string | null; reason: string; diff: string[]; askReason?: string | null }): string {
  const what = `${input.verb} ${input.kind === 'commercial' ? 'the commercial card' : input.kind === 'loops' ? 'the loop' : `the ${input.kind} record`} ${input.id}${input.title ? ` ("${shortValue(input.title, 80).replace(/^"|"$/g, '')}")` : ''}`;
  const lines = input.diff.length ? input.diff.map((l) => `• ${l}`).join('\n') : '• no field would change';
  const owner = input.owner ? `\nOwner: ${input.owner}.` : '';
  return `${what}. Held because ${input.reason}. The change:\n${lines}${owner}${input.askReason ? `\nReason given: ${input.askReason}` : ''}`;
}
