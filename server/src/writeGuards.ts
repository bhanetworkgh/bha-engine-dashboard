/**
 * The write guards, in one place (2026-09-24, Destiny).
 *
 * Until now these lived only in n8n — the Code nodes of `Bays — Tools Router`
 * (`WjWzhVRq566A60fJ`) — so a write that did not come through Bays ran none of
 * them. The MCP write tools need the same checks, and a copy in the tool would
 * be a third place for the rules to disagree. So they are ported here,
 * verbatim in logic and with the n8n reasoning kept beside each one, and the
 * MCP tools call them. The ported nodes, by name:
 *
 *   `LOL - Prepare Loop Fields`   lane set, lane owners, assignee defaulting,
 *                                 the lane-owner gate, the loop id
 *   `LOL - Score Candidates`      the duplicate gate: tokens, Jaccard and
 *                                 containment, 0.35, top 3
 *   `UOL - Merge Updates`         who may update a loop; a lane is only ever
 *                                 set to one of the locked set
 *   `LBP - Normalise Pattern Fields`   cleaning, the checklist join, the
 *                                 `BP-` id, `created_at`, the BHARAG document
 *   `Flag_Pattern_Candidate` (Bays — Conversational Agent)   `CAND-` ids,
 *                                 Status starting at Proposed
 *
 * **A guard that refuses writes nothing** and says why, with what to send to
 * proceed — `confirmed_new`, `confirmed_assignee` — exactly the escape hatches
 * the Tools Router gives Bays. Nothing here writes; it returns what should be
 * written, and the caller writes it through `engineWrite`, the same function
 * n8n's POST and PATCH go through.
 */
import * as p1Claim from './p1Claim';
import * as documentCheck from './documentCheck';
import * as safetyEvidence from './safetyEvidence';
import * as ciGate from './ciGate';
import * as infraEvidence from './infraEvidence';
import * as proofRule from './proofRule';
import * as sopRules from './sopRules';
import { query } from './pg';
import * as mirror from './mirror';
import { CODEX_JASON_STATUS, JOB_STATUSES, SLACK_TO_BUILDER } from './sources';

/* ------------------------------------------------------ the loop rules */

/**
 * Sept 2 -- the locked 9-lane set plus UNASSIGNED. lane_tag is EXECUTION
 * OWNER, not initiative: it answers "whose lane does the work land in".
 *
 * CAPITAL was added on 11 Oct 2026 (LOOP-1791470987539-CAFQ): Jason, 8 Oct, in
 * #bha-media-twin, "I want CAPITAL wired as a first-class lane now". It has no
 * owner in LANE_OWNERS, so a CAPITAL loop with no assignee falls to Destiny and
 * no assignee is refused; Jason has not named one.
 *
 * SELF_IMPROVEMENT was added on 6 Dec 2026 (Jason, C0ASMPYQLG3 1796490271.605749):
 * the Self-Improvement Twin's own P1 lane. It only proposes and tests; it never
 * executes, flips a gate or changes pay.
 */
export const LANES = ['RT', 'NS', 'VFARM_HARDWARE', 'KIOSK', 'CAD_API', 'MEDIA', 'GENIE', 'CST', 'BAYS', 'CAPITAL', 'SELF_IMPROVEMENT', 'VFARM_ACQUISITION', 'VFARM_MARKETS', 'UNASSIGNED'] as const;

/**
 * Sept 3 -- the other half of the lane map. A lane with a known owner and an
 * assignee who is somebody else is not written silently and not corrected
 * silently: either could be right, so it is refused until confirmed.
 * UNASSIGNED is deliberately absent: no owner means no gate to enforce.
 */
export const LANE_OWNERS: Record<string, string> = {
  RT: 'U0AEW3TBYH1', // Destiny
  NS: 'U0AEW3TBYH1', // Destiny
  VFARM_HARDWARE: 'U0AF011R821', // Jegan
  KIOSK: 'U0BNQGG020Y', // Kavin
  CAD_API: 'U0AEW3TBYH1', // Destiny (Hardik left BHA, 28 Nov 2026)
  MEDIA: 'U0AEW3TBYH1', // Destiny (Hardik left BHA, 28 Nov 2026) -- Media Twin and the Canon Render visual lane
  GENIE: 'U0AEW3TBYH1', // Destiny, from 12 Nov 2026 (was Kaiqi, who has left BHA)
  CST: 'U0AEW3TBYH1', // Destiny, from 2 Dec 2026 (was Ahad; Jason, C0AD3PM603T 1796081815.078069: Ahad is no longer an active executor)
  BAYS: 'U0AEW3TBYH1', // Destiny
  // SELF_IMPROVEMENT added 6 Dec 2026 (Jason, C0ASMPYQLG3 1796490271.605749): a first-class P1 lane for the
  // Self-Improvement Twin. Lane owner Jason, default executor Destiny, so by the lane-owner rule a loop here is
  // assigned to Jason with Destiny as working_builder.
  SELF_IMPROVEMENT: 'U0A9V97949F', // Jason (lane owner); Destiny is the default executor
};

/** Bays's own Slack id. Bays can never own a loop: it has no table and no way to act on its own backlog. */
export const BAYS_ID = 'U0BD5EA1F71';
/** The name the loop rules give the token-less connector (Claude). */
export const SHARED_CONNECTOR = 'claude';
const JASON_ID = 'U0A9V97949F';
/** Destiny and Jason, as in approvals.APPROVERS. */
const APPROVERS = ['U0AEW3TBYH1', JASON_ID];
const OVERRULE_MIN = 10;
const overruleHelp = (agentToken: string | null | undefined): string =>
  agentToken ? '' : ' Only if Destiny or Jason has told you to close it anyway: send the same call with "overrule" set to their instruction in their own words and requester_user_id set to theirs. It is written on the loop.';
/** Where a loop with no lane owner falls. */
export const DEFAULT_OWNER = 'U0AEW3TBYH1';
/** Who may update any loop. Anyone else only a loop assigned to them, or an unassigned one. */
export const ADMIN_IDS = ['U0AEW3TBYH1', 'U0A9V97949F'];

export const LOOP_STATUSES = ['Open', 'In Progress', 'Closed'] as const;
/** Declined (2026-09-24): an architect's "this is not a pattern", from the Candidates tab, with a reason. */
export const CANDIDATE_STATUSES = ['Proposed', 'Approved', 'Registered', 'Declined'] as const;
/** `Sent Back` is held on a live row and is the pipeline's own, so it is allowed alongside the three the dashboard knows. */
export const CODEX_STATUSES = [...CODEX_JASON_STATUS, 'Sent Back'] as const;

const DUPLICATE_THRESHOLD = 0.35;
const DUPLICATE_MAX = 3;
/** At least this many shared meaningful words, unless the score alone is high (2026-09-24). */
export const DUPLICATE_MIN_SHARED = 3;
export const DUPLICATE_STRONG_SCORE = 0.6;

/* --------------------------------------------------------------- helpers */

/**
 * `LBP - Normalise Pattern Fields`' `clean`, for every kind: carriage returns
 * dropped, tabs to spaces, every other control character to a space, trimmed.
 * Newlines survive, because a loop's What or a pattern's solution has them.
 * Applied inside arrays and objects too, so a list of strings is cleaned
 * whole.
 */
export function clean(v: unknown): unknown {
  if (typeof v === 'string') {
    return v
      .replace(/\r/g, '')
      .replace(/\t/g, ' ')
      .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ')
      .trim();
  }
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, clean(x)]));
  return v;
}

function cleanFields(fields: Record<string, unknown>): Record<string, unknown> {
  return clean(fields) as Record<string, unknown>;
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : typeof v === 'string' ? v.trim() : typeof v === 'object' && v && 'name' in v ? String((v as { name: unknown }).name ?? '').trim() : String(v).trim();
}

/** `Math.random().toString(36)` upper-cased, four characters — the suffix every n8n id carries. */
function suffix(): string {
  let s = '';
  while (s.length < 4) s += Math.random().toString(36).substring(2).toUpperCase();
  return s.slice(0, 4);
}

export function mintLoopId(): string {
  return `LOOP-${Date.now()}-${suffix()}`;
}

/** `BP-<SYSTEM, A-Z0-9 only, up to 8>-<ms>-<4>`, defaulting the system to BAYS, as `LBP` mints it. */
export function mintPatternId(system: string): string {
  const domain = (system || 'BAYS').toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8) || 'BAYS';
  return `BP-${domain}-${Date.now()}-${suffix()}`;
}

const today = () => new Date().toISOString().slice(0, 10);

/* ----------------------------------------------------- the kind registry */

export interface GuardInfo {
  name: string;
  applies_to: 'create' | 'update' | 'create and update' | 'archive and delete';
  does: string;
}

export interface WritableKind {
  kind: mirror.MirrorKind;
  /** Required on create, by field name as stored. */
  required: string[];
  /** Fields whose value must be one of a list. */
  selects: Record<string, readonly string[]>;
  /** How the natural id is made when the caller does not send one. */
  id_minted: string | null;
  /** The archived state the page already draws, or null where the kind has none. */
  archive: { field: string; value: string } | null;
  deletable: boolean;
  /** Which BHARAG workspace a create is ingested into. */
  ingest: 'codex' | 'build_patterns' | 'commercial' | null;
  guards: GuardInfo[];
  /** Envelope arguments beyond `fields` this kind needs. */
  envelope?: string;
}

const EVERY: GuardInfo[] = [
  { name: 'control_characters', applies_to: 'create and update', does: 'Every string value is cleaned as LBP - Normalise Pattern Fields cleans it: \\r dropped, tabs and other control characters to spaces, trimmed.' },
  { name: 'required_fields', applies_to: 'create', does: 'Every required field is present and non-empty, or nothing is written.' },
  { name: 'select_values', applies_to: 'create and update', does: 'A field with a fixed vocabulary only takes one of its values; anything else is refused, never written as a new option.' },
  { name: 'no_overwrite_on_create', applies_to: 'create', does: 'create_record never updates: a natural id this table already holds is refused, and update_record is named instead.' },
];

export const WRITABLE: Record<string, WritableKind> = {
  loops: {
    kind: 'loops',
    required: ['What', 'Raised By'],
    selects: { Status: LOOP_STATUSES, lane_tag: LANES },
    id_minted: 'loop_id = LOOP-<ms>-<4>',
    archive: { field: 'Status', value: 'Closed' },
    deletable: true,
    ingest: null,
    envelope: 'confirmed_new, confirmed_assignee (booleans, the Tools Router’s escape hatches); requester_user_id (required on update, archive and delete)',
    guards: [
      ...EVERY,
      { name: 'lane_validation', applies_to: 'create and update', does: `lane_tag is normalised (upper case, spaces and hyphens to _) and must be one of ${LANES.join(', ')}. On create anything else becomes UNASSIGNED, never guessed; on update an unknown lane is refused.` },
      { name: 'assignee_default', applies_to: 'create', does: `A blank assignee, or Bays (${BAYS_ID}), falls to the lane owner; only a lane with no owner falls to Destiny. Bays is never an assignee.` },
      { name: 'lane_owner_gate', applies_to: 'create', does: 'A loop is assigned to its lane owner. An assignee who is not the lane owner becomes the working_builder (unless working_builder is already set) and the lane owner becomes the assignee (Jason, 2 Dec 2026). confirmed_assignee: true keeps the named assignee instead, for an explicit override.' },
      { name: 'duplicate_gate', applies_to: 'create', does: `The new What is scored against the assignee’s open loops — tokens over 2 characters less stopwords, the higher of Jaccard and containment; a candidate counts when the score is at least ${DUPLICATE_THRESHOLD} and it shares at least ${DUPLICATE_MIN_SHARED} meaningful words or scores at least ${DUPLICATE_STRONG_SCORE}; top ${DUPLICATE_MAX}. Any survivor is refused (possible_duplicate) unless confirmed_new is true. Nothing is written.` },
      { name: 'update_permission', applies_to: 'create and update', does: `requester_user_id is required on update, archive and delete. ${ADMIN_IDS.join(' and ')} may change any loop; anyone else only a loop assigned to them, one where they are the working_builder, or an unassigned one.` },
      { name: 'loop_id_shape', applies_to: 'create', does: 'loop_id is minted LOOP-<ms>-<4> when absent, and a supplied one must have that shape.' },
    ],
  },
  codex: {
    kind: 'codex',
    required: ['Submission ID'],
    selects: { 'Jason Status': CODEX_STATUSES },
    id_minted: null,
    archive: null,
    deletable: false,
    ingest: 'codex',
    envelope: 'builder_id (one of the seven, or a Slack id with a Builder Profiles row) — required on create',
    guards: [...EVERY],
  },
  patterns: {
    kind: 'patterns',
    required: ['pattern_name'],
    selects: {},
    id_minted: 'pattern_id = BP-<SYSTEM>-<ms>-<4>, SYSTEM from bha_system (A-Z0-9, up to 8), default BAYS',
    archive: null,
    deletable: true,
    ingest: 'build_patterns',
    guards: [
      ...EVERY,
      { name: 'candidate_register_path', applies_to: 'create', does: 'A pattern whose name, compared case- and punctuation-blind, is that of a Proposed or Approved pattern candidate is refused (use_register_path): register_pattern_candidate is the path, because it also announces the pattern, links the two and hands the candidate off.' },
      { name: 'pattern_normalise', applies_to: 'create', does: 'LBP - Normalise Pattern Fields: every field cleaned, implementation_checklist joined with " | " when a list, reusability defaulting to Moderate, created_at stamped now, pattern_id minted when absent.' },
      { name: 'doc_link_kept', applies_to: 'create', does: 'Once the pattern’s Google Doc is made, its id and link are written onto the row as doc_id and doc_link, so the link can be read back from the pattern.' },
    ],
  },
  pattern_candidates: {
    kind: 'pattern_candidates',
    required: ['Candidate', 'Summary'],
    selects: { Status: CANDIDATE_STATUSES, Lane: LANES },
    id_minted: 'natural_id = CAND-<ms>-<4>',
    archive: null,
    deletable: true,
    ingest: null,
    envelope: 'natural_id (optional; minted CAND-<ms>-<4>); confirmed_new to record a candidate whose name is already held',
    guards: [
      ...EVERY,
      { name: 'candidate_duplicate_by_name', applies_to: 'create', does: 'A candidate whose name, compared case- and punctuation-blind, is already held is refused (possible_duplicate) unless confirmed_new is true.' },
      { name: 'candidate_starts_proposed', applies_to: 'create', does: 'Status is Proposed on create whatever is sent, and Date Flagged defaults to today — as Flag_Pattern_Candidate writes it.' },
      { name: 'register_path_only', applies_to: 'update', does: 'Status cannot be set to Registered by update_record (use_register_path). Only register_pattern_candidate, or Register on the Build patterns page, sets it — after the pattern is saved and announced.' },
    ],
  },
  commercial: {
    kind: 'commercial',
    required: ['opportunity_title'],
    selects: { confidence: ['High', 'Medium', 'Low'] },
    id_minted: 'card_id = CARD-<ms>-<4>',
    archive: null,
    deletable: true,
    ingest: 'commercial',
    guards: [...EVERY, { name: 'card_stamp', applies_to: 'create', does: 'card_id minted CARD-<ms>-<4> when absent, created_at stamped now when absent.' }],
  },
  'rt-jobs': {
    kind: 'rt-jobs',
    required: ['Question'],
    selects: { Status: JOB_STATUSES },
    id_minted: 'Job ID = JOB-<ms>-<4>',
    archive: null,
    deletable: true,
    ingest: null,
    guards: [...EVERY, { name: 'job_defaults', applies_to: 'create', does: 'Job ID minted when absent; Status Pending, Attempts 0 and Opened At now unless sent.' }],
  },
  lane_backlog: {
    kind: 'lane_backlog',
    required: ['task', 'lane'],
    selects: {},
    id_minted: 'task_id = TASK-<ms>-<4>',
    archive: null,
    deletable: true,
    ingest: null,
    guards: [...EVERY, { name: 'task_id', applies_to: 'create', does: 'task_id minted TASK-<ms>-<4> when absent.' }],
  },
  builder_profiles: {
    kind: 'builder_profiles',
    required: ['user_id', 'name', 'pronouns', 'lane', 'role'],
    selects: {},
    id_minted: null,
    archive: null,
    deletable: true,
    ingest: null,
    guards: [...EVERY, { name: 'slack_user_id', applies_to: 'create', does: 'user_id must look like a Slack user id (U or W, then upper-case letters and digits) — it is what a loop or Codex write names the builder by.' }],
  },
};

export const WRITABLE_KINDS = Object.keys(WRITABLE);

export function writable(kind: string): WritableKind | null {
  return Object.prototype.hasOwnProperty.call(WRITABLE, kind) ? WRITABLE[kind] : null;
}

/**
 * Kinds `delete_record` takes that no other write tool does (2026-09-24,
 * Destiny). Research Twin's asks are written by the agent at the end of a run
 * and are not created or edited over MCP, but a test delivery is a row nobody
 * asked, and it has to be removable without a SQL console. Same confirm, same
 * record_deletions copy, same audit line as every other delete.
 */
const deleteOnly = (kind: mirror.MirrorKind): WritableKind => ({ kind, required: [], selects: {}, id_minted: null, archive: null, deletable: true, ingest: null, guards: [] });

/**
 * ns-asks and bays-asks joined on 2026-10-05 (Destiny): both ledgers are
 * written by n8n at the end of a run, and the three test rows written while
 * proving the helper, scheduled and panel paths had no way out.
 */
export const DELETE_ONLY: Record<string, WritableKind> = {
  'rt-asks': deleteOnly('rt-asks'),
  'ns-asks': deleteOnly('ns-asks'),
  'bays-asks': deleteOnly('bays-asks'),
};

export const DELETABLE_KINDS = [...WRITABLE_KINDS, ...Object.keys(DELETE_ONLY)];

export function deletable(kind: string): WritableKind | null {
  return writable(kind) ?? (Object.prototype.hasOwnProperty.call(DELETE_ONLY, kind) ? DELETE_ONLY[kind] : null);
}

/* ------------------------------------------------------- the results */

export interface Check {
  guard: string;
  result: 'pass' | 'fail' | 'applied' | 'skipped';
  note?: string;
}

export interface Refusal {
  ok: false;
  reason: 'missing_required' | 'invalid_value' | 'lane_owner_mismatch' | 'possible_duplicate' | 'not_permitted' | 'already_exists' | 'not_found' | 'not_writable' | 'bad_request' | 'use_register_path' | 'closure_bar_unanswered' | 'close_rationale_missing' | 'proof_required' | 'sop_rule_refused' | 'safety_evidence_missing' | 'infra_evidence_missing' | 'ci_gate_missing' | 'overrule_refused'
    | 'p1_claim_change';
  message: string;
  detail?: Record<string, unknown>;
  checks: Check[];
}

export interface CreatePlan {
  ok: true;
  input: mirror.MirrorInput;
  natural_id: string;
  checks: Check[];
}

export interface UpdatePlan {
  ok: true;
  fields: Record<string, unknown>;
  checks: Check[];
  /** A compiled SOP rule that ruled on this write (NV64), for the event that proves it. */
  sop_rule?: sopRules.RuleVerdict;
}

export interface CreateOptions {
  natural_id?: string | null;
  builder_id?: string | null;
  confirmed_new?: boolean;
  confirmed_assignee?: boolean;
  requester_user_id?: string | null;
  /** True only when `candidateActions.register` is the caller: the one create allowed while its own candidate is still open. */
  registerPath?: boolean;
}

function refuse(reason: Refusal['reason'], message: string, checks: Check[], detail?: Record<string, unknown>): Refusal {
  return { ok: false, reason, message, checks, ...(detail ? { detail } : {}) };
}

function checkSelects(spec: WritableKind, fields: Record<string, unknown>, checks: Check[]): Refusal | null {
  for (const [field, allowed] of Object.entries(spec.selects)) {
    if (!(field in fields) || fields[field] === null || fields[field] === undefined || fields[field] === '') continue;
    const v = str(fields[field]);
    const match = allowed.find((a) => a === v) ?? allowed.find((a) => a.toLowerCase() === v.toLowerCase());
    if (!match) {
      checks.push({ guard: 'select_values', result: 'fail', note: `${field}: "${v}"` });
      return refuse('invalid_value', `"${field}": "${v}" is not one of ${allowed.join(', ')}. Nothing was written.`, checks, { field, value: v, allowed });
    }
    fields[field] = match;
  }
  checks.push({ guard: 'select_values', result: 'pass' });
  return null;
}

function checkRequired(spec: WritableKind, fields: Record<string, unknown>, checks: Check[]): Refusal | null {
  const missing = spec.required.filter((f) => !str(fields[f]));
  if (missing.length) {
    checks.push({ guard: 'required_fields', result: 'fail', note: missing.join(', ') });
    return refuse('missing_required', `${spec.kind} needs ${missing.map((m) => `"${m}"`).join(', ')} in fields. Nothing was written.`, checks, { missing });
  }
  checks.push({ guard: 'required_fields', result: 'pass' });
  return null;
}

async function alreadyHeld(kind: mirror.MirrorKind, natural: string): Promise<number | null> {
  const r = await query<{ id: string }>(`SELECT id FROM ${mirror.KINDS[kind].table} WHERE natural_id = $1 ORDER BY id LIMIT 1`, [natural]);
  return r.rows[0] ? Number(r.rows[0].id) : null;
}

/* ----------------------------------------------------- the duplicate gate */

/**
 * `LOL - Score Candidates`' stopwords, plus nine added 2026-09-24 (Destiny):
 * test, agent, bays, check, run, build, update, new, add. They are the words
 * the engine's own asks are full of — "Dry-run connectivity test from Bays
 * agent" was refused as a duplicate of three unrelated loops at 0.4 on exactly
 * these — so they say nothing about whether two loops are the same work.
 */
const STOP = new Set(['the','and','for','that','this','with','from','into','not','are','was','were','has','have','had','can','should','need','needs','via','per','you','your','our','all','any','but','its','who','how','why','what','when','then','than','also','been','will','would','once','each','other','same','only','over','more','most','some','such','they','them','their','there','here','which','while','after','before','being','does','done','make','made','get','got','test','agent','bays','check','run','build','update','new','add']);

export function tokens(s: string): Set<string> {
  return new Set(
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s_-]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 2 && !STOP.has(t)),
  );
}

/**
 * `LOL - Score Candidates`, stage 2 of the dedup cascade: normalised token
 * overlap, no model call. Two measures and the higher wins — Jaccard catches
 * a near-identical restatement, containment catches a new ask fully covered
 * by an existing longer loop, which is the shape that slipped through on
 * 1 Sep. The threshold starts strict: a false "looks like a duplicate" costs a
 * human interruption every time.
 */
export function compare(incoming: string, existing: string): { score: number; shared: number } {
  const a = tokens(incoming);
  const b = tokens(existing);
  let shared = 0;
  a.forEach((t) => {
    if (b.has(t)) shared++;
  });
  const union = new Set([...a, ...b]).size;
  const jaccard = union ? shared / union : 0;
  const containment = a.size ? shared / a.size : 0;
  return { score: Number(Math.max(jaccard, containment).toFixed(3)), shared };
}

export function score(incoming: string, existing: string): number {
  return compare(incoming, existing).score;
}


/**
 * Whether a candidate counts as a possible duplicate (2026-09-24, Destiny):
 * score >= 0.35 **and** (at least 3 shared meaningful words **or** score >=
 * 0.6). A short ask sharing two generic words with a long loop scored 0.4 on
 * containment alone and was refused; two words in common is not the same work.
 */
export function isDuplicate(c: { score: number; shared: number }): boolean {
  return c.score >= DUPLICATE_THRESHOLD && (c.shared >= DUPLICATE_MIN_SHARED || c.score >= DUPLICATE_STRONG_SCORE);
}

/**
 * Stage 1 is the partition: only the assignee's own open loops are searched,
 * never all seven tables. "Open" is Open or In Progress — a closed loop is not
 * one a new ask can duplicate.
 */
async function duplicateCandidates(builderId: string, what: string): Promise<{ loop_id: string; what: string; status: string; lane_tag: string; score: number; shared_words: number }[]> {
  const r = await query<{ fields: Record<string, unknown> }>(
    `SELECT fields FROM ${mirror.KINDS.loops.table} WHERE builder_id = $1 AND fields->>'Status' IN ('Open', 'In Progress') AND fields ? 'loop_id'`,
    [builderId],
  );
  return r.rows
    .map((row) => {
      const c = compare(what, str(row.fields.What));
      return {
        loop_id: str(row.fields.loop_id),
        what: str(row.fields.What),
        status: str(row.fields.Status),
        lane_tag: str(row.fields.lane_tag),
        score: c.score,
        shared_words: c.shared,
      };
    })
    .filter((c) => isDuplicate({ score: c.score, shared: c.shared_words }))
    .sort((x, y) => y.score - x.score)
    .slice(0, DUPLICATE_MAX);
}

/** Which of the seven a Slack id names, or the id itself for a profile builder. */
function builderOf(slackId: string): string {
  return SLACK_TO_BUILDER[slackId] ?? slackId;
}

/* ---------------------------------------------------------------- create */

/**
 * Who may say a log was paid (Q7 on LOOP-1798383285135-0RIG, 28 Dec 2026). The one door that marks a log paid is
 * Bays' "Yes, Paid" button, gated to Jason or Destiny in n8n; this holds the same rule at the write itself, so no
 * other caller of the engine or MCP write can set it without naming one of them in `Paid By Slack ID`.
 * It checks the id the write carries, not who is calling: the shared keys do not identify a person.
 * Pure: `current` is the row as it stands (null for a new one), `incoming` the keys being written.
 */
export function paidConfirmGap(current: Record<string, unknown> | null, incoming: Record<string, unknown>): string | null {
  const said = (v: unknown) => String(v && typeof v === 'object' ? (v as { name?: unknown }).name ?? '' : v ?? '').trim();
  const turnsPaid = 'Paid' in incoming && said(incoming.Paid).toLowerCase() === 'yes' && said(current?.Paid).toLowerCase() !== 'yes';
  const payer = said(incoming['Paid By Slack ID']);
  const renamesPayer = payer !== '' && payer !== said(current?.['Paid By Slack ID']);
  if ((turnsPaid && !ADMIN_IDS.includes(payer)) || (renamesPayer && !ADMIN_IDS.includes(payer))) {
    return 'paid_needs_reviewer: only Jason or Destiny confirm payment. A write that marks a log paid must name one of them in "Paid By Slack ID". Nothing was written.';
  }
  return null;
}

export async function planCreate(kind: string, rawFields: Record<string, unknown>, opts: CreateOptions): Promise<CreatePlan | Refusal> {
  const spec = writable(kind);
  const checks: Check[] = [];
  if (!spec) return refuse('not_writable', `"${kind}" is not a kind the MCP write tools can write. One of: ${WRITABLE_KINDS.join(', ')}.`, checks);
  const fields = cleanFields(rawFields);
  checks.push({ guard: 'control_characters', result: 'applied' });
  if (spec.kind === 'codex') {
    const paidGap = paidConfirmGap(null, fields);
    if (paidGap) {
      checks.push({ guard: 'paid_reviewer', result: 'fail' });
      return refuse('not_permitted', paidGap, checks);
    }
  }

  let natural = '';
  const input: mirror.MirrorInput = { fields, created_time: new Date().toISOString() };

  switch (spec.kind) {
    case 'loops': {
      // PUD6: a loop cannot be opened already Closed with a proof type and no proof_id.
      const idGap = proofRule.proofIdGap({}, fields);
      if (idGap) {
        checks.push({ guard: 'proof_id', result: 'fail' });
        return refuse('proof_required', idGap, checks);
      }
      /**
       * `LOL - Prepare Loop Fields`. The lane is validated first, because the
       * lane decides the default owner.
       */
      const rawLane = str(fields.lane_tag).toUpperCase().replace(/[\s-]+/g, '_');
      const lane = (LANES as readonly string[]).includes(rawLane) ? rawLane : 'UNASSIGNED';
      checks.push({ guard: 'lane_validation', result: rawLane === lane ? 'pass' : 'applied', note: rawLane === lane ? lane : `"${rawLane || '(blank)'}" is not a locked lane, so UNASSIGNED` });
      fields.lane_tag = lane;
      const owner = LANE_OWNERS[lane] ?? '';

      let assignee = str(fields['Assignee Slack User ID']);
      let derived = false;
      if (!assignee || assignee === BAYS_ID) {
        const was = assignee;
        if (owner) {
          assignee = owner;
          derived = true;
        } else assignee = DEFAULT_OWNER;
        checks.push({ guard: 'assignee_default', result: 'applied', note: `${was === BAYS_ID ? 'Bays cannot own a loop' : 'no assignee'}, so ${assignee}${owner ? ' (the lane owner)' : ' (no lane owner)'}` });
      } else checks.push({ guard: 'assignee_default', result: 'skipped', note: 'assignee given' });
      fields['Assignee Slack User ID'] = assignee;

      /*
       * 2 Dec 2026, Jason (C0ASMPYQLG3 1796232841.990779): a loop in a lane is
       * assigned to the lane owner, and a different builder doing the work is
       * recorded as working_builder, never as the assignee. Before this, a
       * mismatch was refused (lane_owner_mismatch) and every one went back to
       * Jason (audit 9897). Now the owner becomes the assignee and the named
       * builder goes to working_builder, unless the caller already set one.
       * confirmed_assignee still keeps a cross-lane assignee when Jason says so.
       */
      if (owner && !derived && assignee !== owner && !opts.confirmed_assignee) {
        const named = assignee;
        const given = str(fields.working_builder);
        assignee = owner;
        fields['Assignee Slack User ID'] = owner;
        if (!given) fields.working_builder = named;
        checks.push({
          guard: 'lane_owner_gate',
          result: 'applied',
          note: `${lane} is owned by ${owner}, so ${owner} is the assignee and ${given ? `working_builder stays ${given} (${named} was named as assignee)` : `${named} is the working_builder`}`,
        });
      } else {
        checks.push({ guard: 'lane_owner_gate', result: owner && assignee !== owner ? 'skipped' : 'pass', note: owner && assignee !== owner ? 'confirmed_assignee' : undefined });
      }

      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;

      const suppliedId = str(fields.loop_id);
      if (suppliedId && !/^LOOP-\d+-[A-Z0-9]{4}$/.test(suppliedId)) {
        checks.push({ guard: 'loop_id_shape', result: 'fail' });
        return refuse('invalid_value', `"loop_id": "${suppliedId}" is not LOOP-<ms>-<4>. Leave it out and one is minted.`, checks);
      }
      natural = suppliedId || mintLoopId();
      fields.loop_id = natural;
      checks.push({ guard: 'loop_id_shape', result: suppliedId ? 'pass' : 'applied', note: natural });
      if (!str(fields.Status)) fields.Status = 'Open';
      if (!str(fields['Date Raised'])) fields['Date Raised'] = today();
      if (fields['Source Link'] === undefined) fields['Source Link'] = '';
      const bad = checkSelects(spec, fields, checks);
      if (bad) return bad;

      const builder = builderOf(assignee);
      input.builder_id = assignee;

      if (opts.confirmed_new) {
        checks.push({ guard: 'duplicate_gate', result: 'skipped', note: 'confirmed_new' });
      } else {
        const candidates = await duplicateCandidates(builder, str(fields.What));
        if (candidates.length) {
          checks.push({ guard: 'duplicate_gate', result: 'fail', note: candidates.map((c) => `${c.loop_id} ${c.score}`).join(', ') });
          return refuse(
            'possible_duplicate',
            `${candidates.length} open loop(s) on ${builder}’s table look like this one. Nothing was written. Ask whether it is one of these; to keep it separate, call again with confirmed_new: true.`,
            checks,
            { candidates, rule: `score >= ${DUPLICATE_THRESHOLD} and (shared words >= ${DUPLICATE_MIN_SHARED} or score >= ${DUPLICATE_STRONG_SCORE})` },
          );
        }
        checks.push({ guard: 'duplicate_gate', result: 'pass' });
      }
      break;
    }

    case 'patterns': {
      /** `LBP - Normalise Pattern Fields`. */
      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;
      /*
       * 2026-10-08: a pattern whose name is an open candidate's is that candidate
       * being registered, and Register is the only path that also announces it,
       * links the two and hands the candidate off. On 8 Oct Bays saved
       * BP-GENIE-1791419670135-5KR7 here while CAND-1791388033258-H2E5 was still
       * Proposed, and the candidate was left unannounced and unlinked.
       */
      if (!opts.registerPath) {
        const nameKey = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const open = await query<{ natural_id: string | null; name: string | null; status: string | null }>(
          `SELECT natural_id, fields->>'Candidate' AS name, fields->>'Status' AS status FROM ${mirror.KINDS.pattern_candidates.table} WHERE COALESCE(fields->>'Status', 'Proposed') IN ('Proposed', 'Approved')`,
        );
        const same = open.rows.filter((r) => r.name && nameKey(r.name) === nameKey(str(fields.pattern_name)));
        if (same.length) {
          checks.push({ guard: 'candidate_register_path', result: 'fail' });
          return refuse(
            'use_register_path',
            `"${str(fields.pattern_name)}" is an open pattern candidate (${same.map((x) => `${x.natural_id} ${x.status ?? 'Proposed'}`).join(', ')}). Register it with register_pattern_candidate (or Register on the Build patterns page), which saves the pattern, announces it in #bha-build-patterns, links the two and hands the candidate off. create_record would leave the candidate open and unannounced. Nothing was written.`,
            checks,
            { candidates: same },
          );
        }
        checks.push({ guard: 'candidate_register_path', result: 'pass' });
      }
      if (Array.isArray(fields.implementation_checklist)) fields.implementation_checklist = (fields.implementation_checklist as unknown[]).map(str).filter(Boolean).join(' | ');
      if (!str(fields.reusability)) fields.reusability = 'Moderate';
      fields.created_at = str(fields.created_at) || new Date().toISOString();
      natural = str(fields.pattern_id) || mintPatternId(str(fields.bha_system));
      fields.pattern_id = natural;
      checks.push({ guard: 'pattern_normalise', result: 'applied', note: natural });
      break;
    }

    case 'pattern_candidates': {
      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;
      fields.Status = 'Proposed';
      if (!str(fields['Date Flagged'])) fields['Date Flagged'] = today();
      if (str(fields.Lane)) fields.Lane = str(fields.Lane).toUpperCase().replace(/[\s-]+/g, '_');
      checks.push({ guard: 'candidate_starts_proposed', result: 'applied' });
      natural = str(opts.natural_id) || `CAND-${Date.now()}-${suffix()}`;
      if (!/^CAND-\d+-[A-Z0-9]{4}$/.test(natural)) return refuse('invalid_value', `"natural_id": "${natural}" is not CAND-<ms>-<4>. Leave it out and one is minted.`, checks);
      input.natural_id = natural;
      const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (!opts.confirmed_new) {
        const held = await query<{ natural_id: string | null; name: string | null; status: string | null }>(
          `SELECT natural_id, fields->>'Candidate' AS name, fields->>'Status' AS status FROM ${mirror.KINDS.pattern_candidates.table}`,
        );
        const same = held.rows.filter((r) => r.name && key(r.name) === key(str(fields.Candidate)));
        if (same.length) {
          checks.push({ guard: 'candidate_duplicate_by_name', result: 'fail' });
          return refuse('possible_duplicate', `A candidate named "${same[0].name}" is already held (${same.map((x) => `${x.natural_id} ${x.status}`).join(', ')}). Nothing was written. Call again with confirmed_new: true if this is a different pattern.`, checks, {
            candidates: same,
          });
        }
        checks.push({ guard: 'candidate_duplicate_by_name', result: 'pass' });
      } else checks.push({ guard: 'candidate_duplicate_by_name', result: 'skipped', note: 'confirmed_new' });
      break;
    }

    case 'commercial': {
      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;
      natural = str(fields.card_id) || `CARD-${Date.now()}-${suffix()}`;
      fields.card_id = natural;
      if (!str(fields.created_at)) fields.created_at = new Date().toISOString();
      checks.push({ guard: 'card_stamp', result: 'applied', note: natural });
      break;
    }

    case 'rt-jobs': {
      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;
      natural = str(fields['Job ID']) || `JOB-${Date.now()}-${suffix()}`;
      fields['Job ID'] = natural;
      if (!str(fields.Status)) fields.Status = 'Pending';
      if (fields.Attempts === undefined) fields.Attempts = 0;
      if (!str(fields['Opened At'])) fields['Opened At'] = new Date().toISOString();
      checks.push({ guard: 'job_defaults', result: 'applied', note: natural });
      break;
    }

    case 'lane_backlog': {
      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;
      natural = str(fields.task_id) || `TASK-${Date.now()}-${suffix()}`;
      fields.task_id = natural;
      checks.push({ guard: 'task_id', result: 'applied', note: natural });
      break;
    }

    case 'builder_profiles': {
      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;
      natural = str(fields.user_id);
      if (!/^[UW][A-Z0-9]{6,}$/.test(natural)) {
        checks.push({ guard: 'slack_user_id', result: 'fail' });
        return refuse('invalid_value', `"user_id": "${natural}" is not a Slack user id. It is the key every loop and Codex write names the builder by, so it has to be the real one.`, checks);
      }
      checks.push({ guard: 'slack_user_id', result: 'pass' });
      break;
    }

    case 'codex': {
      const missing = checkRequired(spec, fields, checks);
      if (missing) return missing;
      natural = str(fields['Submission ID']);
      if (!str(opts.builder_id)) return refuse('missing_required', '"builder_id" is required to create a Codex entry: which builder’s log it is (one of the seven, or a Slack id with a Builder Profiles row).', checks);
      input.builder_id = str(opts.builder_id);
      break;
    }
  }

  if (spec.kind !== 'loops') {
    const bad = checkSelects(spec, fields, checks);
    if (bad) return bad;
  }

  const held = await alreadyHeld(spec.kind, natural);
  if (held !== null) {
    checks.push({ guard: 'no_overwrite_on_create', result: 'fail' });
    return refuse('already_exists', `${spec.kind} already holds ${natural} (row ${held}). create_record never overwrites; use update_record to change it.`, checks, { id: held, natural_id: natural });
  }
  checks.push({ guard: 'no_overwrite_on_create', result: 'pass' });

  input.fields = fields;
  return { ok: true, input, natural_id: natural, checks };
}

/* ---------------------------------------------------------------- update */

/**
 * `UOL - Merge Updates`' permission rule, for a loop: an admin may change any
 * loop, anyone else only one assigned to them or one assigned to nobody. Bays
 * can never own a loop, so there is no Bays bypass.
 */
export function loopPermission(row: mirror.LookupRow, requester: string | null | undefined, checks: Check[]): Refusal | null {
  const who = str(requester);
  if (!who) {
    checks.push({ guard: 'update_permission', result: 'fail', note: 'no requester_user_id' });
    return refuse('not_permitted', '"requester_user_id" is required to change a loop: the Slack id of the person asking, so the Tools Router’s permission rule can be applied. Nothing was written.', checks);
  }
  const assignee = str(row.fields['Assignee Slack User ID']);
  // 17 Dec 2026, Jason on 6XOM: the loop's working builder (set by the lane-owner rule) may update it too, so a
  // builder doing the work is not refused because the lane owner is the assignee.
  const working = str(row.fields.working_builder);
  const ok = ADMIN_IDS.includes(who) || !assignee || assignee === who || working === who;
  if (!ok) {
    checks.push({ guard: 'update_permission', result: 'fail', note: `${who} is not an admin and the loop is ${assignee}’s` });
    return refuse('not_permitted', `${who} may not change ${str(row.fields.loop_id) || `row ${row.id}`}: it is assigned to ${assignee}, and only the assignee, the working builder or an admin (${ADMIN_IDS.join(', ')}) can change it. Nothing was written.`, checks, {
      assignee_user_id: assignee,
      requester_user_id: who,
    });
  }
  checks.push({ guard: 'update_permission', result: 'pass', note: ADMIN_IDS.includes(who) ? 'admin' : assignee === who ? 'assignee' : working === who ? 'working builder' : 'unassigned loop' });
  return null;
}

/**
 * A loop's bar for closing (2 Dec 2026, Jason on 1YA9, C0AD3PM603T 1794933225.061989). A loop that records a bar in
 * `Closure Bar` is closed only with `Closure Bar Outcome` in the same write: "met" (the bar was met as written) or
 * "changed" with `Closure Bar Change` saying the new bar and why. 1YA9 closed on one forced call where its bar asked
 * for three events and a five-point guard, and nothing made the gap say so. Pure.
 */
export const CLOSURE_BAR_OUTCOMES = ['met', 'changed'] as const;
export function closureBarCheck(before: Record<string, unknown>, fields: Record<string, unknown>): string | null {
  const closing = 'Status' in fields && str(fields.Status).toLowerCase() === 'closed' && str(before.Status).toLowerCase() !== 'closed';
  if (!closing) return null;
  const bar = 'Closure Bar' in fields ? str(fields['Closure Bar']) : str(before['Closure Bar']);
  if (!bar) return null;
  const outcome = str(fields['Closure Bar Outcome']).toLowerCase();
  const ask = `This loop records a bar for closing: "${bar.slice(0, 300)}${bar.length > 300 ? '…' : ''}". Compare what was done against it, and close with "Closure Bar Outcome": "met" if it was met as written, or "changed" with "Closure Bar Change" saying the new bar and why. Nothing was written.`;
  if (!outcome) return ask;
  if (!(CLOSURE_BAR_OUTCOMES as readonly string[]).includes(outcome)) return `"Closure Bar Outcome" must be "met" or "changed". ${ask}`;
  if (outcome === 'changed' && str(fields['Closure Bar Change']).length < 20) return `"Closure Bar Change" must say the new bar and why (20 characters or more). ${ask}`;
  return null;
}

/**
 * A loop closes with its reason on the record (11 Dec 2026, Jason in C0ASMPYQLG3 1796991089.849039, LOOP-1796991238287-OERU:
 * his approval of the LCHL and HBW8 close had no field for why, evidence or assumptions, so a closure could be recorded
 * silently). Closing a loop (Status from not Closed to Closed) over MCP now needs, in the same write:
 *   "Close Why"          what was decided and why, 20 characters or more (archive_record's reason serves as this);
 *   "Close Evidence"     at least one reference another person can open: an EV, INC, LOOP, DW or CODEX id, an audit or
 *                        execution or run number, a PR (#n), a commit sha or a link;
 *   "Close Assumptions"  what the close rests on and was not re-read, or "none".
 * One rule on the one MCP write path, so Slack, Genie, Bays and the connector meet it alike. Pure.
 */
export const CLOSE_EVIDENCE_REF = /(\bEV-\d{6,}|\bINC-[A-Z0-9][A-Z0-9.\-]*|\bLOOP-\d+|\bDW-\d+|\bCODEX-[\w-]+|\b(?:audit|execution|exec|run|PR|pull request)\s*#?\d+|#\d{2,}|\bpull\/\d+|\b[0-9a-f]{7,40}\b|https?:\/\/\S+)/i;
export function closeRationaleCheck(before: Record<string, unknown>, fields: Record<string, unknown>): string | null {
  const closing = 'Status' in fields && str(fields.Status).toLowerCase() === 'closed' && str(before.Status).toLowerCase() !== 'closed';
  if (!closing) return null;
  const why = str(fields['Close Why']);
  const evidence = str(fields['Close Evidence']);
  const assumptions = str(fields['Close Assumptions']);
  const missing: string[] = [];
  if (why.length < 20) missing.push('"Close Why" (what was decided and why, 20 characters or more)');
  if (!evidence || !CLOSE_EVIDENCE_REF.test(evidence)) missing.push('"Close Evidence" (at least one reference someone can open: an EV, INC, LOOP, DW or CODEX id, an audit, execution or run number, a PR number, a commit or a link)');
  if (assumptions.length < 4) missing.push('"Close Assumptions" (what the close rests on and was not re-read, or "none")');
  if (!missing.length) return null;
  return `Closing a loop needs its reason on the record. Missing: ${missing.join('; ')}. On update_record send them in "fields" or as why, evidence and assumptions; on archive_record the reason is the why and evidence and assumptions are sent beside it. Nothing was written.`;
}

export async function planUpdate(kind: string, row: mirror.LookupRow, rawFields: Record<string, unknown>, requester: string | null | undefined, opts: { registerPath?: boolean; agent?: string | null; closeText?: string; overrule?: string } = {}): Promise<UpdatePlan | Refusal> {
  const spec = writable(kind);
  const checks: Check[] = [];
  if (!spec) return refuse('not_writable', `"${kind}" is not a kind the MCP write tools can write. One of: ${WRITABLE_KINDS.join(', ')}.`, checks);
  if (!rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields) || !Object.keys(rawFields).length) {
    return refuse('bad_request', '"fields" must be an object holding only the keys to change. A key not sent is left exactly as it is; null removes one.', checks);
  }
  const fields = cleanFields(rawFields);
  checks.push({ guard: 'control_characters', result: 'applied' });
  let sopPass: sopRules.RuleVerdict | undefined;

  // The key cannot change under an update: it is what every lookup matches on.
  const naturalField = mirror.KINDS[spec.kind].naturalField;
  if (naturalField && naturalField in fields && str(fields[naturalField]) !== str(row.fields[naturalField])) {
    return refuse('invalid_value', `"${naturalField}" is this row’s id and cannot be changed by an update.`, checks);
  }
  // Required fields cannot be removed or blanked by an update either.
  for (const f of spec.required) {
    if (f in fields && !str(fields[f])) return refuse('missing_required', `"${f}" is required on ${spec.kind} and cannot be removed or blanked.`, checks);
  }

  if (spec.kind === 'loops') {
    const denied = loopPermission(row, requester, checks);
    if (denied) return denied;
    /*
     * 30 Dec 2026 (Destiny, PUD6): the shared connector carries no agent token, and it is Claude. Every caller of this
     * function is an MCP tool or the finished-work draft, never a person at the dashboard page, so the loop rules
     * below read it as an agent. An agent with its own token keeps its own name.
     */
    const agent = opts.agent || SHARED_CONNECTOR;
    /* Destiny's or Jason's instruction, passed on by the shared connector only: it lifts the two proof rules and no other. */
    const instruction = str(opts.overrule).trim();
    const overruled: string[] = [];
    if (instruction) {
      const why = opts.agent
        ? `An agent token (${opts.agent}) may not pass an overrule: only the shared connector, on Destiny's or Jason's instruction.`
        : !APPROVERS.includes(str(requester))
          ? 'An overrule needs requester_user_id to be Destiny or Jason, the person whose instruction it is.'
          : instruction.length < OVERRULE_MIN
            ? `An overrule carries their instruction in their own words (${OVERRULE_MIN} characters or more).`
            : null;
      if (why) {
        checks.push({ guard: 'overrule', result: 'fail' });
        return refuse('overrule_refused', `${why} Nothing was written.`, checks);
      }
    }
    if ('lane_tag' in fields && fields.lane_tag !== null) {
      // Sept 5: never write a lane that is not in the locked set.
      const lane = str(fields.lane_tag).toUpperCase().replace(/[\s-]+/g, '_');
      if (!(LANES as readonly string[]).includes(lane)) {
        checks.push({ guard: 'lane_validation', result: 'fail' });
        return refuse('invalid_value', `"lane_tag": "${lane}" is not one of ${LANES.join(', ')}. Nothing was written.`, checks);
      }
      fields.lane_tag = lane;
      checks.push({ guard: 'lane_validation', result: 'pass' });
    }
    /*
     * NV64, the first compiled SOP rule (14 Dec 2026): an agent changes a loop's scope, owner, lane or date only on a
     * decision Jason or Destiny made, named in `decision_ref`. See sopRules.ts.
     */
    const sopVerdict = sopRules.checkLoopMutation(agent, row.fields, fields);
    if (sopVerdict.applies && !sopVerdict.allowed) {
      checks.push({ guard: sopRules.SOP_RULE_ID, result: 'fail', note: `changed ${sopVerdict.changed.join(', ')} with no decision named` });
      return refuse('sop_rule_refused', sopVerdict.message ?? 'Refused by a compiled SOP rule.', checks, { sop_rule: sopVerdict });
    }
    if (sopVerdict.applies) {
      checks.push({ guard: sopRules.SOP_RULE_ID, result: 'pass', note: `decision named: ${sopVerdict.decision_ref}` });
      sopPass = sopVerdict;
    }
    if ('decision_ref' in fields) {
      const ref = str(fields.decision_ref).trim();
      delete fields.decision_ref;
      if (ref) fields['Last Decision Ref'] = ref;
    }
    const would: Record<string, unknown> = { ...row.fields, ...fields };
    for (const [k, v] of Object.entries(fields)) if (v === null) delete would[k];
    const loopId = str(row.natural_id);
    const claimGap = await p1Claim.refusal(loopId, row.fields, would, async (id) => (await mirror.lookup('loops', { filters: [{ op: 'f', name: 'natural_id', value: id }], limit: 1, order: 'created_desc' })).rows.length > 0);
    if (claimGap) {
      checks.push({ guard: p1Claim.CODE, result: 'fail' });
      return refuse(p1Claim.CODE, claimGap, checks);
    }
    const rationaleGap = closeRationaleCheck(row.fields, fields);
    if (rationaleGap) {
      checks.push({ guard: 'close_rationale', result: 'fail' });
      return refuse('close_rationale_missing', rationaleGap, checks);
    }
    if (str(fields.Status).toLowerCase() === 'closed' && str(fields['Close Why'])) checks.push({ guard: 'close_rationale', result: 'pass' });
    const safetyGap = safetyEvidence.gap(row.fields, fields, requester);
    if (safetyGap) {
      checks.push({ guard: 'safety_evidence', result: 'fail' });
      return refuse('safety_evidence_missing', safetyGap, checks);
    }
    if (safetyEvidence.check(row.fields, fields, requester).applies) checks.push({ guard: 'safety_evidence', result: 'pass' });
    // SOP 56c788ee: its exemption is Jason's to write, under Jason's own id (30 Dec 2026, Jason on UFMM).
    if (infraEvidence.addedExemption(row.fields, fields) && str(requester) !== JASON_ID) {
      checks.push({ guard: 'infra_exemption', result: 'fail' });
      return refuse('not_permitted', `Only Jason can record an SOP ${infraEvidence.SOP} exemption, in a write carrying Jason's own requester_user_id. Nothing was written.`, checks);
    }
    // The measurement-only waiver is Jason's to write too (30 Dec 2026, Jason on GZ7Y).
    if (infraEvidence.addedWaiver(row.fields, fields) && str(requester) !== JASON_ID) {
      checks.push({ guard: 'measurement_waiver', result: 'fail' });
      return refuse('not_permitted', `Only Jason can record a measurement_only_waiver, in a write carrying Jason's own requester_user_id. Nothing was written.`, checks);
    }
    // SOP 56c788ee: refused here in refuse mode; the engine write itself records a warning or the rows read.
    const infra = await infraEvidence.judge(row.fields, fields);
    if (!infra.ok && infra.mode === 'refuse') {
      checks.push({ guard: 'infra_evidence', result: 'fail' });
      return refuse('infra_evidence_missing', infra.message ?? 'Infrastructure evidence is missing.', checks);
    }
    if (infra.applies) checks.push({ guard: 'infra_evidence', result: infra.ok ? 'pass' : 'skipped', ...(infra.message ? { note: infra.message } : {}) });
    // A close after a refusal that no agent makes under its own token is a person's: it is labelled an override.
    if (infra.ok && infra.refused_at && !opts.agent) {
      const who = requester === JASON_ID ? 'Jason' : requester === 'U0AEW3TBYH1' ? 'Destiny, on the shared connector' : `${str(requester) || 'an unnamed person'} on the shared connector`;
      const before = 'decision_log' in fields ? fields.decision_log : row.fields.decision_log;
      fields.decision_log = [...(Array.isArray(before) ? before : str(before) ? [before] : []), infraEvidence.overrideLine(who, 'the engine write connector', infra.refused_at)];
      checks.push({ guard: 'infra_evidence', result: 'applied', note: 'closed after a refusal: written on the loop as a human override' });
    }
    // SOP 081b6e04 (24 Dec 2026): a close that rests on a pull request needs CI proof, held in one place, ciGate.ts.
    const ci = await ciGate.judgeClose(str(row.fields.loop_id) || str(row.natural_id), row.fields, fields);
    if (!ci.ok && ci.mode === 'refuse') {
      checks.push({ guard: 'ci_gate', result: 'fail' });
      return refuse('ci_gate_missing', ci.message ?? 'The CI proof is missing.', checks);
    }
    if (ci.applies) checks.push({ guard: 'ci_gate', result: ci.ok ? 'pass' : 'skipped', ...(ci.message ? { note: ci.message } : {}) });
    const barGap = closureBarCheck(row.fields, fields);
    if (barGap) {
      checks.push({ guard: 'closure_bar', result: 'fail' });
      return refuse('closure_bar_unanswered', barGap, checks);
    }
    /*
     * Proof type on every close (5 Dec 2026, Jason in D0AF0DG8ZPY 1796405808.603679): a Kavin or Jegan loop is not
     * closed until the proof type and the proof are on the record. An agent's close is refused; a person on the
     * connector is told and let through.
     */
    const proofGap = proofRule.loopCloseGap(row.fields, fields, opts.closeText ?? '');
    if (proofGap) {
      if (!instruction) {
        checks.push({ guard: 'proof_type', result: 'fail' });
        return refuse('proof_required', `${proofGap}${overruleHelp(opts.agent)}`, checks);
      }
      overruled.push('proof_type');
      checks.push({ guard: 'proof_type', result: 'skipped', note: `overruled by ${requester}: ${proofGap}` });
    }
    // PUD6 (29 Dec 2026, Jason): a proof type with no proof_id never closes, whoever asks.
    const idGap = proofRule.proofIdGap(row.fields, fields);
    if (idGap) {
      checks.push({ guard: 'proof_id', result: 'fail' });
      return refuse('proof_required', idGap, checks);
    }
    // SOP 21eba8a7 (24 Dec 2026, ERC2): a loop checked on documents closes once the check passes. A person may overrule.
    const documentGap = str(fields.Status).toLowerCase() === 'closed' && str(row.fields.Status).toLowerCase() !== 'closed' ? await documentCheck.closeGap(str(row.fields.loop_id) || str(row.natural_id)) : null;
    if (documentGap) {
      if (!instruction) {
        checks.push({ guard: 'document_check', result: 'fail' });
        return refuse('proof_required', `${documentGap}${overruleHelp(opts.agent)}`, checks);
      }
      overruled.push('document_check');
      checks.push({ guard: 'document_check', result: 'skipped', note: `overruled by ${requester}: ${documentGap}` });
    }
    // The overrule is on the loop itself, beside what it lifted, so nobody has to open the audit to see it.
    if (overruled.length) {
      const before = 'decision_log' in fields ? fields.decision_log : row.fields.decision_log;
      const line = `${new Date().toISOString().slice(0, 10)} (Claude, per ${requester === JASON_ID ? 'Jason' : 'Destiny'}): OVERRULE ${overruled.join(', ')}: "${instruction.slice(0, 600)}". Not passed, overruled.`;
      fields.decision_log = [...(Array.isArray(before) ? before : str(before) ? [before] : []), line];
    }
    if (str(fields.Status).toLowerCase() === 'closed' && str(fields['Closure Bar Outcome'])) {
      fields['Closure Bar Outcome'] = str(fields['Closure Bar Outcome']).toLowerCase();
      checks.push({ guard: 'closure_bar', result: 'pass' });
    }
    if ('Assignee Slack User ID' in fields && str(fields['Assignee Slack User ID']) === BAYS_ID) {
      return refuse('invalid_value', 'Bays cannot be assigned a loop: it has no table and no way to act on its own backlog.', checks);
    }
  }
  if (spec.kind === 'pattern_candidates' && 'Lane' in fields && str(fields.Lane)) fields.Lane = str(fields.Lane).toUpperCase().replace(/[\s-]+/g, '_');
  /*
   * Registered is the register path's to set (2026-10-06, BCYK). On 5 Oct a
   * pattern was saved with create_record and its candidate then edited to
   * Registered by hand (audit lines 1131 and 1133): the candidate read
   * Registered while the announcement, the Pattern ID stamp and the handoff
   * had never run. An edit that leaves the status as it already is passes.
   */
  if (spec.kind === 'pattern_candidates' && 'Status' in fields && str(fields.Status).toLowerCase() === 'registered' && str(row.fields.Status).toLowerCase() !== 'registered') {
    if (!opts.registerPath) {
      checks.push({ guard: 'register_path_only', result: 'fail' });
      return refuse(
        'use_register_path',
        'A candidate is set to Registered only by registering it: register_pattern_candidate (or Register on the Build patterns page), which saves the pattern, announces it in #bha-build-patterns, stamps the Pattern ID and hands the candidate off. update_record cannot set it, because the candidate would read Registered with none of that done. Nothing was written. If the pattern already exists, say so to Destiny rather than marking the candidate by hand.',
        checks,
      );
    }
    checks.push({ guard: 'register_path_only', result: 'pass' });
  }

  if (spec.kind === 'codex') {
    const paidGap = paidConfirmGap(row.fields, fields);
    if (paidGap) {
      checks.push({ guard: 'paid_reviewer', result: 'fail' });
      return refuse('not_permitted', paidGap, checks);
    }
  }
  const bad = checkSelects(spec, fields, checks);
  if (bad) return bad;
  return { ok: true, fields, checks, ...(sopPass ? { sop_rule: sopPass } : {}) };
}
