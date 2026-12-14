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
 * Not compiled yet, and not claimed: the WFJO short-directive relay rule and the Builder Access rule (LK9C), and the
 * DM-intent and milestone/NS levels. They stay in the NV64 decision log as the rest of the first set.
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
