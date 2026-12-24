/**
 * GENIE_BUILDER_V1 / NV64: the first compiled SOP rule (14 Dec 2026, Destiny; Jason in C0BN30RU3UK 1797216449.719669:
 * "start with a single SOP set end-to-end", linking each compiled rule back to its SOP id for audit).
 *
 * One rule is compiled so far, at the loop-mutation level, and it is the second item of the first SOP set:
 *
 *   SOP-8800e110.NO_LOOP_CHANGE_WITHOUT_DECISION
 *     source: SOP 8800e110-a541-41e8-ad3c-83bb071bf085 (Engine Doctrine), "no loop change beyond Jason's decision".
 *     An agent (Genie, Bays, a twin) may not change a loop's scope, owner, lane or date unless the same write names
 *     the decision it rests on: `decision_ref`, a Slack link to Jason's or Destiny's message, or a line that reads
 *     "DECISION ... (Jason)" / "(Destiny)". A person on the connector is not asked. A write that changes none of
 *     those fields is never asked.
 *
 * Two more compiled 16 Dec 2026 (NV64 items 2 and 3):
 *
 *   SOP-WFJO-PR68.SHORT_DIRECTIVE_RELAY_AS_WRITTEN
 *     source: dashboard PR 68 (68ffc4c), Jason's WFJO ruling. A short directive of Jason's is relayed as written and never
 *     expanded into work he did not ask for: an agent DM that says it relays a directive (`relay_of` on send_nudge) may
 *     not add a deadline, a reminder or a watch the directive lacks, may not be empty, and must keep every LOOP-, DW-,
 *     TASK-, EV- and INC- id the directive names. Opt-in by `relay_of`; the intent check still reads every other DM.
 *
 *   SOP-LK9C.BUILDER_ACCESS_ORG_ADDRESS_ONLY
 *     source: loop LOOP-1797030413501-LK9C (no SOP id). Builder access is granted to an organisation address, never a
 *     personal one, and every grant or refusal is a logged event. Enforced in grant_drive_access.
 *
 * Not compiled yet, and not claimed: the DM-intent and milestone/NS levels. They stay in the NV64 decision log.
 *
 * Pure: no database and no network. Every verdict names the rule and its SOP id, so an event can cite both.
 */

export const SOP_RULE_ID = 'SOP-8800e110.NO_LOOP_CHANGE_WITHOUT_DECISION';
export const SOP_IDS = ['8800e110-a541-41e8-ad3c-83bb071bf085'];

/** The fields whose change is a change to what a loop is, who has it, which lane it is in or when it is due. */
export const GOVERNED_FIELDS = ['What', 'Due Date', 'lane_tag', 'Assignee Slack User ID', 'working_builder', 'scope', 'Closure Bar'] as const;

const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

const SLACK_LINK = /https?:\/\/[a-z0-9-]+\.slack\.com\/archives\/[A-Z0-9]+\/p\d{10,}/i;
const DECISION_LINE = /\bDECISION\b[^()]*\((?:Jason|Destiny)\b|\((?:Jason|Destiny)[^)]*\)\s*:?\s*DECISION\b/i;

/** Does this text name a decision by Jason or Destiny? A Slack link, or a DECISION line signed by one of them. */
export function namesDecision(ref: unknown): boolean {
  const t = str(ref).trim();
  return t.length >= 12 && (SLACK_LINK.test(t) || DECISION_LINE.test(t));
}

/** What update_record and update_records say about the argument, worded once. */
export const DECISION_REF_HELP =
  'Loops: the decision this change rests on. An agent changing What, Due Date, lane_tag, the assignee, working_builder, scope or Closure Bar must send it: the Slack link to Jason\'s or Destiny\'s message, or a line like "DECISION <name>: <what> (Jason)". Beside "fields" or inside it, either is read.';

/**
 * The refusal asks for "decision_ref" on the write, and Genie sent it beside `fields`, where the rule never looked, so
 * a write naming a real decision was refused again and again (24 Dec 2026, ZKO4). Moves it to where the rule reads it.
 * One already inside `fields` stands.
 */
export function liftDecisionRef(args: Record<string, unknown>, fields: Record<string, unknown>): void {
  const ref = str(args.decision_ref).trim();
  if (ref && !str(fields.decision_ref).trim()) fields.decision_ref = ref;
}

export interface RuleVerdict {
  applies: boolean;
  allowed: boolean;
  rule: string;
  sop_ids: string[];
  changed: string[];
  decision_ref: string | null;
  message: string | null;
}

function differs(before: unknown, after: unknown): boolean {
  return str(before).trim() !== str(after).trim();
}

/**
 * The verdict on one loop write. `agent` is the token's agent name, null for a person. `before` is the loop as it is,
 * `fields` the keys the write changes (a key sent as null is a removal and counts as a change).
 */
export function checkLoopMutation(agent: string | null | undefined, before: Record<string, unknown>, fields: Record<string, unknown>): RuleVerdict {
  const base = { rule: SOP_RULE_ID, sop_ids: SOP_IDS };
  const changed = GOVERNED_FIELDS.filter((f) => f in fields && differs(before[f], fields[f]));
  const ref = str(fields.decision_ref).trim() || null;
  if (!agent) return { ...base, applies: false, allowed: true, changed, decision_ref: ref, message: null };
  if (!changed.length) return { ...base, applies: false, allowed: true, changed, decision_ref: ref, message: null };
  if (namesDecision(ref)) return { ...base, applies: true, allowed: true, changed, decision_ref: ref, message: null };
  const message =
    `Rule ${SOP_RULE_ID} (SOP 8800e110, Engine Doctrine: no loop change beyond Jason's decision). This write changes ${changed.join(', ')} on the loop, ` +
    `and an agent may only do that on a decision Jason or Destiny made. Add "decision_ref" to the write: the Slack link to their message ` +
    `(https://bayshorizonnetwork.slack.com/archives/<channel>/p<ts>) or a line like "DECISION <name>: <what> (Jason)". Nothing was written.`;
  return { ...base, applies: true, allowed: false, changed, decision_ref: ref, message };
}

// ---------------------------------------------------------------------------------------------------------------
// WFJO: a short directive is relayed as written.
// ---------------------------------------------------------------------------------------------------------------

export const WFJO_RULE_ID = 'SOP-WFJO-PR68.SHORT_DIRECTIVE_RELAY_AS_WRITTEN';
export const WFJO_SOURCE = ['dashboard PR 68 (commit 68ffc4c)', 'loop LOOP-1796999749131-WFJO'];

export interface RelayVerdict {
  applies: boolean;
  allowed: boolean;
  rule: string;
  sources: string[];
  added: string[];
  dropped_ids: string[];
  message: string | null;
}

const ID_RE = /\b(?:LOOP-\d{10,}-[A-Z0-9]{4}|DW-\d{10,}-[A-Z0-9]{4}|TASK-[A-Za-z0-9-]+|EV-\d{10,}-[A-Z0-9]{4}|INC-[A-Z]+\.[A-Z]+-\d+-[A-Z0-9]{4}|INC-[A-Z]+\.[A-Z]+-\d+)\b/g;
const ADDED_TERMS: Array<[string, RegExp]> = [
  ['a deadline', /\b(?:deadline|due (?:by|on|date)|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|eod|end of (?:day|week)|\d{1,2}(?:st|nd|rd|th)?\b|\d{4}-\d{2}-\d{2}))/i],
  ['a reminder', /\bremind(?:er|s|ing)?\b/i],
  ['a watch or follow-up', /\b(?:i(?:'|’)ll watch|i will watch|decision watch|follow(?:ing)? up|keep (?:an eye|watching)|check back)\b/i],
];

const ids = (t: string): string[] => [...new Set((t.match(ID_RE) || []).map((x) => x.toUpperCase()))];

/**
 * The verdict on one relay of a directive. `agent` is the token's agent (null for a person, who is never asked);
 * `source` is the directive as written; `relay` is the text the agent is about to send.
 */
export function checkDirectiveRelay(agent: string | null | undefined, source: unknown, relay: unknown): RelayVerdict {
  const base = { rule: WFJO_RULE_ID, sources: WFJO_SOURCE };
  const src = str(source).trim();
  const out = str(relay).trim();
  if (!agent || !src) return { ...base, applies: false, allowed: true, added: [], dropped_ids: [], message: null };
  const added = ADDED_TERMS.filter(([, re]) => re.test(out) && !re.test(src)).map(([n]) => n);
  const dropped = ids(src).filter((i) => !ids(out).includes(i));
  const empty = !out;
  if (!empty && !added.length && !dropped.length) return { ...base, applies: true, allowed: true, added, dropped_ids: dropped, message: null };
  const why = [
    empty ? 'the relay is empty' : '',
    added.length ? `it adds ${added.join(' and ')} the directive does not carry` : '',
    dropped.length ? `it drops ${dropped.join(', ')} that the directive names` : '',
  ].filter(Boolean).join('; ');
  return {
    ...base,
    applies: true,
    allowed: false,
    added,
    dropped_ids: dropped,
    message: `Rule ${WFJO_RULE_ID} (dashboard PR 68): a short directive is relayed as written and never expanded into new work. Refused because ${why}. Send the directive as Jason wrote it, with its ids, or drop relay_of. Nothing was sent.`,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// LK9C: builder access goes to an organisation address.
// ---------------------------------------------------------------------------------------------------------------

export const LK9C_RULE_ID = 'SOP-LK9C.BUILDER_ACCESS_ORG_ADDRESS_ONLY';
export const LK9C_SOURCE = ['loop LOOP-1797030413501-LK9C'];

export interface AccessVerdict {
  applies: true;
  allowed: boolean;
  rule: string;
  sources: string[];
  email: string;
  message: string | null;
}

/** Access is for an address at exactly `domain`: no personal Gmail, no look-alike, no sub-domain. */
export function checkBuilderAccess(email: unknown, domain: string): AccessVerdict {
  const e = str(email).trim().toLowerCase();
  const m = /^[^@\s]+@([^@\s]+)$/.exec(e);
  const ok = !!m && m[1] === domain.toLowerCase();
  return {
    applies: true,
    allowed: ok,
    rule: LK9C_RULE_ID,
    sources: LK9C_SOURCE,
    email: e,
    message: ok ? null : `Rule ${LK9C_RULE_ID}: builder access goes to an @${domain} address, never a personal one, and an allow-list change is a logged admin action. Nothing was shared.`,
  };
}
