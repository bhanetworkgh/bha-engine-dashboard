/**
 * The start-a-build gate (2 Dec 2026, Destiny; Jason's Genie Builder Phase 1, #bha-coordination 1796140937.447999,
 * LOOP-1796149098891-M7V3; SOP 0e0128ce "Every serious build goes through Genie Builder" and SOP 0393fdbe
 * "Records, Gates and Trails Define Done").
 *
 * One canonical step every build starts with, whatever the surface (Genie in Slack, Genie's chat app, Claude Code on
 * the dashboard connector, a Codex log at submission). It lives on the dashboard so every surface passes the same check:
 *   1. start()   runs the sovereign reuse check FIRST (reuseCheck.check: ids named, then patterns, open candidates,
 *                open loops and the lane backlog, then approved Codex logs of the last 90 days), stores every match with
 *                its score, decides whether the build is in Jason's mandatory scope (inGenieBuilderScope), and returns a
 *                gate_id. Nothing is accepted yet: the gate waits on the builder's choice.
 *   2. choose()  logs the builder's choice before the work proceeds: new, extend <id>, fork <id> or use_existing <id>.
 *                On a match at or above 70% (RULE.strong), "new" is refused unless the build extends or forks a match
 *                with a reason, or Destiny or Jason record an exemption in writing (SOP 0e0128ce). Below 70%, new is
 *                allowed and a reason is recommended. A refused choice is kept on the gate (attempts) and accepts nothing.
 *   3. outcome() the builder's used / not used answer on the recommendation. For a build in scope it is required before
 *                the build can be marked done (or production in the Genie Builder record).
 * Three more parts (2 Dec 2026, Jason in #bha-coordination 1796175730.901369: twin counter-proposals, WHY-capture in
 * the tools, an exploration flag):
 *   - north_star: start() places the build on its lanes (the loops it names, else its words) and sets it against North
 *                 Star's weighted lane ranking (laneRanking.ts). A build serving a top-3 lane is aligned; any other is
 *                 given the counter-proposal (the top 3, with scores) and the WHY is asked for. It never blocks.
 *   - why:        Jason's template, three parts: the North Star dimension it serves, the problem, the alternative
 *                 considered and rejected (parseWhy, as fields or as labelled lines). Asked for when the build does not
 *                 follow the twin; required then on every surface that has a place to type it (choose_build_path and
 *                 Genie's Slack card); Genie's chat app has no box for it yet, so there it is recorded as missing.
 *   - exploration: a build marked as an experiment, judged on its upside. It needs the upside and the WHY, is not
 *                 refused over a strong match, casts no overridden vote on the match, and is counted on its own track
 *                 against Jason's 5 to 10%.
 *   - SOP 5e8ecd30 (Jason, 2 Dec 2026, C0ASMPYQLG3 1796175730.901369): a build that does not serve a top-3 lane (the
 *                 WHY is asked) or is an exploration build passes only when its WHY names a revenue path (early vFarm
 *                 signups, 971 calls or a named pilot; revenuePath) and it carries a reusable-asset plan: how many
 *                 pieces, for which lanes, where each is used (parseAssetPlan). commercial_impact is not read.
 * Trust (patternTrust.ts): every match the gate shows is a `shown` line, every extend, fork or use_existing is an up on
 * its target, "new" over a strong match is an overridden down on it, and every used / not used answer is an up or a
 * not_useful down on what was recommended. Nothing here changes pay.
 */
import { query, type Queryable } from './pg';
import * as p1Debrief from './debrief';
import * as sitGate from './sitGate';
import * as reuseCheck from './reuseCheck';
import * as trust from './patternTrust';
import * as engineEvents from './engineEvents';
import { ADMIN_IDS } from './writeGuards';
import * as laneRanking from './laneRanking';
import * as recordCheck from './recordCheck';
import * as used from './buildUsed';

type Row = Record<string, unknown>;

export const RULE = {
  /** Jason's threshold: a match at or above this is a strong match, and "new" is refused on it. */
  strong: 0.7, // reuseCheck.RULE.strong_score, held here as a number: the two modules import each other's neighbours, so reading it at load time is undefined
  /** A reason this short is no reason. */
  min_reason: 10,
  min_exemption: 10,
  /** From when an in-scope Genie build with no gate cannot be marked production. */
  effective: '2026-12-02T00:00:00.000Z',
  /** From when an in-scope gate needs its debrief route before its used / not used answer (item 7, 6 Dec 2026). */
  debrief_effective: '2026-12-06T16:00:00.000Z',
  /** North Star's top lanes a build has to serve to count as aligned with the twin. */
  ns_top: 3,
  /** Each part of the WHY is at least this long. */
  min_why_part: 5,
  /** SOP 5e8ecd30: an asset plan names where its pieces are used in at least this many characters. */
  min_asset_use: 10,
  /** Jason's exploration share, as a band. */
  exploration_target: [0.05, 0.1],
  /** One ask is one gate: a second start for the same ask (the same thread and words) inside this window shares the first. */
  share_window_min: 30,
  /** An in-scope gate chosen this long ago with no used / not used answer gets a nudge, and again after the same wait. */
  open_nudge_hours: 24,
} as const;

export const SURFACES = ['genie_slack', 'genie_chat', 'claude_code', 'codex', 'other'] as const;
export type Surface = (typeof SURFACES)[number];
export const CHOICES = ['new', 'extend', 'fork', 'use_existing'] as const;
export type Choice = (typeof CHOICES)[number];

export class GateError extends Error {
  constructor(public status: number, public reason: string, message: string) {
    super(message);
  }
}

const str = (v: unknown, n = 400) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/* ------------------------------------------------------------------ 1. scope */

/**
 * Jason's mandatory scope (1 Dec 2026): any P1 work; BHARAG, CST, Genie, dashboard and RAG production code; PCB and
 * hardware tied to the vFarm Twin; media patterns meant for reuse or automation. P1 is tagged by its loop: a build
 * that names a loop or watch on the Income Board is P1. Pure: the Income Board ids are passed in.
 */
/* ------------------------------------------------- SELF_IMPROVEMENT feedback (8 Dec 2026, v1 contract) */

/**
 * Jason's v1 SELF_IMPROVEMENT feedback contract (8 Dec 2026, C0CMPB01EQN 1796687221.467579): the gate that answers a
 * Twin proposal carries lane SELF_IMPROVEMENT and proposal_ref "SIT-SELF-00x:LOOP-...", and its outcome carries
 * outcome, outcome_reason, not_used_category, builder_decision, usefulness_rating, decided_by, decided_at and
 * interaction_id. read_genie_builder filters on lane and proposal_ref and shows the feedback before the next proposal.
 */
export const GATE_LANES = ['RT', 'NS', 'VFARM_HARDWARE', 'KIOSK', 'CAD_API', 'MEDIA', 'GENIE', 'CST', 'BAYS', 'CAPITAL', 'SELF_IMPROVEMENT', 'VFARM_ACQUISITION', 'VFARM_MARKETS', 'UNASSIGNED'] as const;
export const GATE_NOT_USED = ['missing_tool', 'trust', 'too_slow', 'ux', 'not_applicable', 'other'] as const;
export const GATE_DECISIONS = ['accepted', 'modified', 'rejected'] as const;
const PROPOSAL_RE = /^([A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-\d{3}):(LOOP-\d{13}-[A-Z0-9]{4})$/;

/** The lane and proposal_ref a gate may carry, checked. Pure. A SIT-SELF proposal is always lane SELF_IMPROVEMENT. */
export function proposalTags(laneIn: unknown, refIn: unknown): { ok: true; lane: string | null; proposal_ref: string | null; loop_id: string | null } | { ok: false; reason: string; message: string } {
  const lane = typeof laneIn === 'string' && laneIn.trim() ? laneIn.trim().toUpperCase().replace(/[\s-]+/g, '_') : null;
  const ref = typeof refIn === 'string' && refIn.trim() ? refIn.trim() : null;
  if (lane && !(GATE_LANES as readonly string[]).includes(lane)) return { ok: false, reason: 'bad_lane', message: `lane is one of ${GATE_LANES.join(', ')}.` };
  if (!ref) return { ok: true, lane, proposal_ref: null, loop_id: null };
  const m = PROPOSAL_RE.exec(ref);
  if (!m) return { ok: false, reason: 'bad_proposal_ref', message: 'proposal_ref is "<proposal id>:<loop id>", e.g. SIT-SELF-003:LOOP-1796547660588-094C.' };
  const sit = m[1].startsWith('SIT-SELF-');
  if (sit && lane && lane !== 'SELF_IMPROVEMENT') return { ok: false, reason: 'lane_mismatch', message: `${m[1]} is a Self-Improvement Twin proposal, so its lane is SELF_IMPROVEMENT, not ${lane}.` };
  return { ok: true, lane: lane ?? (sit ? 'SELF_IMPROVEMENT' : null), proposal_ref: ref, loop_id: m[2] };
}

/** The feedback over a set of answered and open gates, as the v1 contract asks it shown. Pure. */
export function feedbackSummary(rows: Row[]) {
  const count = (key: string) => {
    const out: Record<string, number> = {};
    for (const r of rows) {
      const v = r[key];
      if (v === null || v === undefined || v === '') continue;
      out[String(v)] = (out[String(v)] ?? 0) + 1;
    }
    return out;
  };
  const answered = rows.filter((r) => r.outcome);
  const ratings = rows.map((r) => (r.usefulness_rating === null || r.usefulness_rating === undefined ? null : Number(r.usefulness_rating))).filter((n): n is number => n !== null && Number.isFinite(n));
  return {
    gates: rows.length,
    answered: answered.length,
    awaiting_answer: rows.length - answered.length,
    used: rows.filter((r) => r.outcome === 'used').length,
    not_used: rows.filter((r) => r.outcome === 'not_used').length,
    not_used_category: count('not_used_category'),
    choice: count('choice'),
    builder_decision: count('builder_decision'),
    usefulness: { rated: ratings.length, average: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null, by_rating: count('usefulness_rating') },
    reasons: answered.filter((r) => r.outcome_reason).slice(0, 5).map((r) => ({ gate_id: r.gate_id, outcome: r.outcome, reason: String(r.outcome_reason).slice(0, 300) })),
    line: rows.length
      ? `SELF_IMPROVEMENT feedback rows: ${rows.length} (${rows.filter((r) => r.outcome === 'used').length} used, ${rows.filter((r) => r.outcome === 'not_used').length} not used, ${rows.length - answered.length} not answered yet).`
      : 'SELF_IMPROVEMENT feedback rows: 0 (no gate carries this lane or proposal_ref yet).',
  };
}

/** Gates by lane and/or proposal_ref (a prefix: "SIT-SELF-003" matches "SIT-SELF-003:LOOP-..."), paged, with the feedback over every match. */
export async function feedback(o: { lane?: string | null; proposal_ref?: string | null; offset?: number; limit?: number }, db: Queryable = { query } as Queryable): Promise<Row> {
  const where: string[] = [];
  const params: unknown[] = [];
  const lane = o.lane ? o.lane.trim().toUpperCase().replace(/[\s-]+/g, '_') : null;
  if (lane) { params.push(lane); where.push(`lane = $${params.length}`); }
  if (o.proposal_ref && o.proposal_ref.trim()) { params.push(o.proposal_ref.trim()); where.push(`strpos(coalesce(proposal_ref, ''), $${params.length}) = 1`); }
  const r = await db.query<Row>(
    `SELECT gate_id, surface, requester, lane, proposal_ref, build_ref, status, choice, choice_target, choice_reason, choice_by, chosen_at,
            outcome, outcome_reason, not_used_category, builder_decision, usefulness_rating, outcome_by AS decided_by, outcome_at AS decided_at,
            interaction_id, in_scope, top_score, created_at, left(text, 400) AS text
       FROM engine_build_gates${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`,
    params,
  );
  const { rows: gates, ...page } = pageList(r.rows, o.offset, o.limit, 20, 100);
  return { filter: { lane, proposal_ref: o.proposal_ref?.trim() || null }, feedback: feedbackSummary(r.rows), ...page, gates };
}

/** One page of a list, with the total and where the next page starts (null when this is the last). Pure. */
export function pageList<T>(rows: T[], offsetIn: unknown, limitIn: unknown, def: number, max: number): { total: number; offset: number; returned: number; next_offset: number | null; rows: T[] } {
  // A number may arrive as a string ("25") from a client reading an older tool schema.
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN);
  const o = num(offsetIn);
  const l = num(limitIn);
  const offset = o > 0 ? Math.floor(o) : 0;
  const limit = l > 0 ? Math.min(max, Math.floor(l)) : def;
  const slice = rows.slice(offset, offset + limit);
  const next = offset + slice.length < rows.length ? offset + slice.length : null;
  return { total: rows.length, offset, returned: slice.length, next_offset: next, rows: slice };
}

export function inGenieBuilderScope(b: { text?: string | null; build_ref?: string | null; income_board_ids?: Iterable<string> }): { in_scope: boolean; why: string[] } {
  const text = `${b.text ?? ''} ${b.build_ref ?? ''}`;
  const why: string[] = [];
  const board = new Set(b.income_board_ids ?? []);
  const named = (text.match(/\b(?:LOOP-\d{10,}-[A-Z0-9]{4}|DW-\d{10,}-[A-Z0-9]{4})\b/g) ?? []).filter((id) => board.has(id));
  if (named.length) why.push(`P1: names Income Board item ${[...new Set(named)].slice(0, 3).join(', ')}`);
  if (/\b(P1|Pilot[ -]?1|Stage[ -]?1)\b/i.test(text)) why.push('P1: names Pilot 1 or Stage 1 work');
  const systems: Array<[RegExp, string]> = [
    [/\bbharag\d?\b|\brag\.bhanetwork\.org\b/i, 'BHARAG'],
    [/\b(bha[_-]?cst|cst|vfarm assist|customer service twin)\b/i, 'CST'],
    [/\bgenie\b/i, 'Genie'],
    [/\b(bha-engine-dashboard|engine dashboard|dashboard\.bhanetwork\.org)\b/i, 'the dashboard'],
    [/\b(rag pipeline|retrieval|ingest(?:ion)?)\b/i, 'RAG'],
  ];
  for (const [re, name] of systems) if (re.test(text)) why.push(`${name} production code`);
  if (/\b(pcb|schematic|gerber|kicad|firmware|hardware|sensor board|rack board|cabinet|rover)\b/i.test(text) && /\b(vfarm|v-farm|rack|cabinet|twin|rover)\b/i.test(text)) why.push('PCB or hardware tied to the vFarm Twin');
  if (/\b(media twin|media pattern|reusable media|media post|\/vfarm)\b/i.test(text)) why.push('a media pattern meant for reuse or automation');
  return { in_scope: why.length > 0, why };
}

async function incomeBoardIds(db: Queryable): Promise<Set<string>> {
  const r = await db.query<{ record_id: string }>(`SELECT record_id FROM engine_income_board_items WHERE removed_at IS NULL`);
  return new Set(r.rows.map((x) => x.record_id));
}

/* ------------------------------------------------------------------ 2. the choice rule (pure) */

export interface GateState { strong: boolean; top_score: number; matches: Array<{ id: string; kind: string; score: number }> }

/**
 * Whether a choice is accepted on this gate. Pure, exported for the test.
 * Returns { ok, exempt } or { ok: false, reason, message }.
 */
export function judgeChoice(g: GateState, c: { choice: string; target?: string | null; reason?: string | null; by?: string | null; why?: Why | null; why_required?: boolean; exploration?: boolean; upside?: string | null; asset_plan?: AssetPlan | null }): { ok: true; exempt: boolean; warning?: string } | { ok: false; reason: string; message: string } {
  const choice = str(c.choice, 20);
  const reason = str(c.reason, 2000);
  const by = str(c.by, 40);
  if (!(CHOICES as readonly string[]).includes(choice)) return { ok: false, reason: 'bad_choice', message: `choice is one of ${CHOICES.join(', ')}.` };
  if (c.exploration) {
    if (str(c.upside, 1000).length < RULE.min_reason) return { ok: false, reason: 'upside_required', message: `An exploration build names its upside (${RULE.min_reason} characters or more): what it could unlock if it works.` };
    if (!c.why) return { ok: false, reason: 'why_required', message: `An exploration build logs the WHY, in three parts:\n${WHY_TEMPLATE}` };
  } else if (c.why_required && !c.why) {
    return { ok: false, reason: 'why_required', message: `This build does not serve one of North Star's top ${RULE.ns_top} lanes, so it logs the WHY before it goes ahead, in three parts:\n${WHY_TEMPLATE}` };
  }
  // SOP 5e8ecd30: off the top lanes, or an experiment, the WHY names the revenue path and the build plans its reusable pieces.
  if ((c.exploration || c.why_required) && c.why) {
    if (!revenuePath(whyText(c.why))) return { ok: false, reason: 'revenue_path_required', message: `Off North Star's top ${RULE.ns_top} lanes a build passes only when its WHY names the revenue path it speeds up: early vFarm signups, 971 calls, or a named pilot (SOP 5e8ecd30).` };
    if (!c.asset_plan) return { ok: false, reason: 'asset_plan_required', message: `Off North Star's top ${RULE.ns_top} lanes a build passes only with a reusable-asset plan (SOP 5e8ecd30):\n${ASSET_TEMPLATE}` };
  }
  if (choice === 'new' && c.exploration) return { ok: true, exempt: false, ...(g.strong ? { warning: 'Exploration: a strong match exists and this goes ahead as an experiment, on its own track.' } : {}) };
  if (choice === 'new') {
    if (!g.strong) return { ok: true, exempt: false, ...(reason.length < RULE.min_reason ? { warning: 'No match reached 70%, so a new build is allowed; a reason is recommended.' } : {}) };
    if ((ADMIN_IDS as readonly string[]).includes(by) && reason.length >= RULE.min_exemption) return { ok: true, exempt: true };
    const top = g.matches.filter((m) => m.score >= RULE.strong).slice(0, 3).map((m) => `${m.id} (${Math.round(m.score * 100)}%)`).join(', ');
    return {
      ok: false,
      reason: 'strong_match',
      message: `Refused: this work matches ${top} at 70% or more, so it cannot start as brand new. Choose extend or fork from that record with a reason, or use_existing; only Destiny or Jason can record an exemption (a written reason of ${RULE.min_exemption} characters or more).`,
    };
  }
  const target = str(c.target, 80);
  if (!target) return { ok: false, reason: 'target_required', message: `${choice} needs the id of the record it builds on.` };
  if (!g.matches.some((m) => m.id === target)) return { ok: false, reason: 'target_not_matched', message: `${target} is not one of the matches this gate found (${g.matches.map((m) => m.id).join(', ') || 'none'}). Extend, fork or reuse one of them, or start a new gate.` };
  if ((choice === 'extend' || choice === 'fork') && reason.length < RULE.min_reason) return { ok: false, reason: 'reason_required', message: `${choice} needs a short justification (${RULE.min_reason} characters or more).` };
  return { ok: true, exempt: false };
}

/* ------------------------------------------------------------------ 2b. the North Star counter-proposal (pure) */

/** Words that place a build on a work lane, when it names no loop. The lane ids are laneRanking's work lanes. */
const LANE_WORDS: Array<[RegExp, string]> = [
  [/\b(monitoring twin|stress test|un9d)\b/i, 'MONITORING_TWIN'],
  [/\b(bha[_-]?cst|cst|vfarm assist|customer service twin)\b/i, 'CST'],
  [/\b(pcb|schematic|gerber|kicad|firmware|rack|cabinet|sensor|rover|hardware)\b/i, 'VFARM_HARDWARE'],
  [/\b(kiosk|vfarm app|mobile app)\b/i, 'KIOSK'],
  [/\bgenie\b/i, 'GENIE'],
  [/\b(media twin|media post|instagram|linkedin|tiktok)\b/i, 'MEDIA'],
  [/\bnorth star\b/i, 'NS'],
  [/\bresearch twin\b/i, 'RT'],
  [/\b(cad|onshape|canon lock)\b/i, 'CAD_API'],
  [/\b(capital|stripe|charge gate|pricing)\b/i, 'CAPITAL'],
  [/\b(bays|dashboard|n8n|bharag|engine)\b/i, 'BAYS'],
];

/** The lanes a build serves: the lanes of the loops it names first, then its words. Pure. */
export function lanesFor(text: string, namedLoopLanes: string[]): string[] {
  const out: string[] = [];
  for (const l of namedLoopLanes) if (l && l !== 'UNASSIGNED' && !out.includes(l)) out.push(l);
  if (out.length) return out;
  for (const [re, lane] of LANE_WORDS) if (re.test(text) && !out.includes(lane)) out.push(lane);
  return out;
}

export interface NorthStar {
  ran: boolean;
  reason?: string;
  top: Array<{ lane: string; rank: number; score: number }>;
  build_lanes: Array<{ lane: string; rank: number | null; score: number | null }>;
  aligned: boolean | null;
  why_asked: boolean;
  proposal: string;
}

/** The twin's counter-proposal for a build, from North Star's ranking. Pure. */
export function counterProposal(ranked: Array<{ lane_id: string; rank: number; score: number }>, buildLanes: string[]): NorthStar {
  const top = ranked.slice(0, RULE.ns_top).map((l) => ({ lane: l.lane_id, rank: l.rank, score: l.score }));
  const at = new Map(ranked.map((l) => [l.lane_id, l]));
  const build_lanes = buildLanes.map((lane) => ({ lane, rank: at.get(lane)?.rank ?? null, score: at.get(lane)?.score ?? null }));
  const topLine = top.map((t) => `${t.lane} (${t.score})`).join(', ');
  if (!top.length) return { ran: false, reason: 'North Star returned no ranking', top, build_lanes, aligned: null, why_asked: false, proposal: 'North Star returned no ranking, so nothing is proposed.' };
  if (!build_lanes.length) {
    return { ran: true, top, build_lanes, aligned: null, why_asked: true, proposal: `North Star could not place this build on a lane. It ranks ${topLine} first. Name the loop it serves, or log the WHY.` };
  }
  const best = build_lanes.filter((b) => b.rank !== null).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))[0];
  if (best && (best.rank ?? 99) <= RULE.ns_top) {
    return { ran: true, top, build_lanes, aligned: true, why_asked: false, proposal: `Aligned: this build serves ${best.lane}, North Star's number ${best.rank} (score ${best.score}). No counter-proposal.` };
  }
  const serves = build_lanes.map((b) => `${b.lane}${b.rank ? ` (rank ${b.rank}, score ${b.score})` : ' (not ranked)'}`).join(', ');
  return {
    ran: true, top, build_lanes, aligned: false, why_asked: true,
    proposal: `Counter-proposal: North Star ranks ${topLine} first. This build serves ${serves}. If it goes ahead, log the WHY: the North Star dimension it serves, the problem, and the alternative rejected.`,
  };
}

/* ------------------------------------------------------------------ 2c. the WHY (pure) */

export interface Why { north_star: string; problem: string; alternative_rejected: string; ref?: string | null }
export const WHY_TEMPLATE = 'North Star: <the dimension it serves>\nProblem: <the problem>\nAlternative rejected: <the alternative considered and why not>\nFull why: <optional: the LOOP-, CODEX-, EV- or DW- id holding the full reasoning>';
/**
 * How long each part may be (9 Dec 2026, Destiny — Jason in C0AFPJ5S1C1 1794334139.739009: the 300-character
 * boxes refused a serious WHY). Slack's own ceiling for one box; a part is never cut shorter than the box allowed.
 */
export const WHY_PART_MAX = 3000;
/** Option B (same day): the full reasoning lives on a record and the WHY names it; ids of these kinds are accepted. */
export const WHY_REF_RE = /^(LOOP-\d{10,}-[A-Z0-9]{4}|DW-\d{10,}-[A-Z0-9]{4}|EV-\d{10,}-[A-Z0-9]{4}|CODEX-\d{8}-[a-z0-9][a-z0-9-]*)$/;

const OTHER_LABEL = /^\s*(pieces|lanes|used[ -]in|upside|revenue path|exploration)\s*[:\-]/i;
const LABELS: Array<[keyof Why, RegExp]> = [
  ['north_star', /^\s*north[ -]?star(?:\s+dimension)?\s*[:\-]\s*/i],
  ['problem', /^\s*problem\s*[:\-]\s*/i],
  ['alternative_rejected', /^\s*alternative(?:\s+(?:considered|rejected|considered and rejected))?\s*[:\-]\s*/i],
  ['ref', /^\s*full why\s*[:\-]\s*/i],
];

/**
 * Jason's three-part WHY, from fields or from labelled lines, and the record holding the full reasoning when one
 * is named. A part runs from its label to the next label, so a part written over several lines is kept whole.
 * Pure.
 */
export function parseWhy(v: unknown): { why: Why | null; missing: Array<keyof Why>; bad_ref?: string } {
  let o: Partial<Record<keyof Why, string>> = {};
  if (v && typeof v === 'object') {
    const r = v as Record<string, unknown>;
    o = { north_star: str(r.north_star ?? r.north_star_dimension, WHY_PART_MAX), problem: str(r.problem, WHY_PART_MAX), alternative_rejected: str(r.alternative_rejected ?? r.alternative, WHY_PART_MAX), ref: str(r.ref ?? r.why_ref, 120) };
  } else if (typeof v === 'string') {
    const parts: Partial<Record<keyof Why, string[]>> = {};
    let at: keyof Why | null = null;
    for (const line of v.split(/\r?\n/)) {
      const hit = LABELS.find(([, re]) => re.test(line));
      if (hit && !parts[hit[0]]) { at = hit[0]; parts[at] = [line.replace(hit[1], '')]; continue; }
      // Another labelled line the same text carries (the asset plan, the upside) ends the part.
      if (OTHER_LABEL.test(line)) { at = null; continue; }
      if (at) parts[at]!.push(line);
    }
    for (const [k] of LABELS) o[k] = str((parts[k] ?? []).join('\n'), k === 'ref' ? 120 : WHY_PART_MAX);
  }
  const ref = (o.ref ?? '').trim();
  const missing = (['north_star', 'problem', 'alternative_rejected'] as const).filter((k) => (o[k] ?? '').length < RULE.min_why_part);
  const why: Why = { north_star: o.north_star ?? '', problem: o.problem ?? '', alternative_rejected: o.alternative_rejected ?? '', ...(ref && WHY_REF_RE.test(ref) ? { ref } : {}) };
  return { why: missing.length ? null : why, missing: [...missing], ...(ref && !WHY_REF_RE.test(ref) ? { bad_ref: ref } : {}) };
}

export const whyText = (w: Why) => `North Star: ${w.north_star}\nProblem: ${w.problem}\nAlternative rejected: ${w.alternative_rejected}${w.ref ? `\nFull why: ${w.ref}` : ''}`;

/* ------------------------------------------------------------------ 2d. SOP 5e8ecd30 (pure) */

export type RevenuePath = 'early_vfarm_signups' | '971_calls' | 'named_pilot';
/** The revenue path a WHY names, or null. Jason's three: early vFarm signups, 971 calls, a named pilot. Pure. */
export function revenuePath(text: string): RevenuePath | null {
  const t = String(text ?? '');
  if (/\b(?:early[ -]access|v ?farm[^.\n]{0,30}sign[ -]?ups?|sign[ -]?ups?[^.\n]{0,30}v ?farm|early v ?farm)\b/i.test(t)) return 'early_vfarm_signups';
  if (/\b971\b/.test(t)) return '971_calls';
  if (/\b(?:pilot\s*\d+|p1(?:\.\d)?|stage\s*1|pilot\s+(?:with|for|at)\s+[A-Za-z]\w+)\b/i.test(t)) return 'named_pilot';
  return null;
}

export interface AssetPlan { pieces: number; lanes: string[]; used_in: string }
export const ASSET_TEMPLATE = 'Pieces: <how many reusable pieces>\nLanes: <the lanes they serve, comma separated>\nUsed in: <where each piece will be used>';

/** The reusable-asset plan, from fields or labelled lines: piece count, target lanes, where each is used. Pure. */
export function parseAssetPlan(v: unknown): { plan: AssetPlan | null; missing: Array<keyof AssetPlan> } {
  let pieces = NaN;
  let lanesRaw: unknown = '';
  let used = '';
  if (v && typeof v === 'object') {
    const r = v as Record<string, unknown>;
    pieces = Number(r.pieces ?? r.piece_count);
    lanesRaw = r.lanes ?? r.target_lanes;
    used = str(r.used_in ?? r.where ?? r.uses, 1000);
  } else if (typeof v === 'string') {
    const grab = (re: RegExp) => str((v.match(re) ?? [])[1], 1000);
    pieces = Number(grab(/pieces?(?:\s+count)?\s*[:\-]\s*(\d+)/i));
    lanesRaw = grab(/(?:target\s+)?lanes?\s*[:\-]\s*([^\n]+)/i);
    used = grab(/(?:used\s+in|where(?:\s+used)?|uses?)\s*[:\-]\s*([^\n]+)/i);
  }
  const lanes = (Array.isArray(lanesRaw) ? lanesRaw.map(String) : String(lanesRaw ?? '').split(/[,;/]|\band\b/)).map((x) => str(x, 40)).filter((x) => x.length >= 2);
  const missing: Array<keyof AssetPlan> = [];
  if (!Number.isInteger(pieces) || pieces < 1) missing.push('pieces');
  if (!lanes.length) missing.push('lanes');
  if (used.length < RULE.min_asset_use) missing.push('used_in');
  return { plan: missing.length ? null : { pieces, lanes: [...new Set(lanes)], used_in: used }, missing };
}

/** Why an in-scope gate is not done yet; empty when it is (or when it is out of scope). Pure. */
export function doneBlockers(g: { in_scope: boolean; status: string; outcome: string | null } | null): string[] {
  if (!g) return [];
  const out: string[] = [];
  if (g.status === 'awaiting_choice') out.push('the builder has not recorded a choice on the start-a-build gate (new, extend, fork or use_existing)');
  if (g.in_scope && !g.outcome) out.push('the used / not used answer on the recommendation is missing (required for a build in Jason\'s mandatory scope)');
  if (g.in_scope && !g.outcome) out.push(...debriefBlockers(g as unknown as Row));
  return out;
}

/* ------------------------------------------------------------------ the gate */

function newId(): string {
  return `BG-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'X')}`;
}

async function event(type: string, gate: string, actor: string, detail: Row): Promise<void> {
  try {
    await engineEvents.record({ event_type: type, subject_id: gate, lane: 'GENIE', actor: actor || 'engine', source_ref: gate, detail });
  } catch (e) {
    console.error(`[build-gate] ${gate}: event ${type} not recorded: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface StartInput { lane?: string | null; proposal_ref?: string | null; surface?: string; requester?: string; text?: string; build_ref?: string | null; source_ref?: string | null; thread?: string | null; exclude_submission_id?: string | null; ask_key?: string | null; route?: string | null; outside_sources?: unknown; proposal?: sitGate.Proposal | null; dry_run?: boolean }

/**
 * The debrief (Genie Builder Phase 1 item 7, 6 Dec 2026; Jason 1 Dec: "here is the pattern I recommend and why, which
 * existing pattern I matched, the n8n / tool route I'm suggesting", and what data was used, sovereign and public).
 * Sovereign: the recommendation and the matches, from the gate itself. Public: the outside sources read for the build,
 * as the builder or Genie names them; an empty list given on purpose means none was read. Route: the n8n workflow,
 * tool or code path proposed. Pure.
 */
export interface Debrief {
  recommended: { id: string; kind: string; score: number } | null;
  matched: Array<{ id: string; kind: string; score: number }>;
  outside_sources: string[] | null;
  route: string | null;
  updated_at: string;
  /** The P1 debrief and its evidence id (25 Dec 2026, debrief.ts). Kept whole through every rewrite of this object. */
  structured?: unknown;
}
export function outsideSourcesOf(v: unknown): string[] | null {
  if (v === undefined || v === null) return null;
  // A client that sends the list as JSON text ("[]", "[\"a\"]") means the list, never a source named "[]".
  if (typeof v === 'string' && /^\s*\[[\s\S]*\]\s*$/.test(v)) {
    try {
      const parsed: unknown = JSON.parse(v);
      if (Array.isArray(parsed)) v = parsed;
    } catch {
      /* not JSON: read as text below */
    }
  }
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n|;/) : [];
  return [...new Set(list.map((x) => str(x, 300)).filter(Boolean))].slice(0, 20);
}
export function composeDebrief(prev: Partial<Debrief> | null | undefined, matches: Array<{ id: string; kind: string; score: number }>, add: { target?: string | null; route?: string | null; outside_sources?: unknown }): Debrief {
  const sorted = [...matches].sort((a, b) => Number(b.score) - Number(a.score));
  const target = str(add.target, 80);
  const chosen = target ? sorted.find((m) => m.id === target) : null;
  const top = chosen ?? sorted[0] ?? null;
  const given = outsideSourcesOf(add.outside_sources);
  return {
    recommended: top ? { id: top.id, kind: top.kind, score: Number(top.score) } : prev?.recommended ?? null,
    matched: sorted.slice(0, 5).map((m) => ({ id: m.id, kind: m.kind, score: Number(m.score) })),
    outside_sources: given ?? prev?.outside_sources ?? null,
    route: str(add.route, 600) || prev?.route || null,
    updated_at: new Date().toISOString(),
    ...(prev?.structured ? { structured: prev.structured } : {}),
  };
}
/** What the debrief still lacks before an in-scope gate made after item 7 can be answered. Pure. */
export function debriefBlockers(g: { in_scope?: unknown; created_at?: unknown; debrief?: unknown; [k: string]: unknown }): string[] {
  if (g.in_scope !== true) return [];
  const made = g.created_at instanceof Date ? g.created_at.toISOString() : str(g.created_at, 40);
  if (!made || made < RULE.debrief_effective) return [];
  const d = (g.debrief ?? null) as Partial<Debrief> | null;
  const out: string[] = [];
  if (!d?.route) out.push('the debrief has no route: name the n8n workflow, tool or code path the build uses (route)');
  if (!d || !Array.isArray(d.outside_sources)) out.push('the debrief does not say which outside sources were read (outside_sources: a list, or [] when none was read)');
  out.push(...p1Debrief.blockers(g));
  return out;
}

/**
 * The score a gate is judged on. A Codex log names the loops it worked on, so a loop matched by its id in a log is the
 * log's own reference, never a sign the work is a rebuild (3 Dec 2026: Destiny's 2 Dec log matched LOOP-…-5VCM at 100%
 * only because that log opened it). Everywhere else a named record counts: it is what the build extends. Pure.
 */
export function judgedTop(surface: string, matches: Array<{ score: number; how?: string | null }>): number {
  return matches.filter((m) => !(surface === 'codex' && m.how === 'id')).reduce((a, m) => Math.max(a, m.score), 0);
}

/** Exploration on the gate: flagged by the builder, or a build that went against North Star with the WHY (Jason, 2 Dec:
 * "any deviation requires the three-part WHY and goes onto an exploration track"). Pure. */
export function explorationOf(flagged: boolean, aligned: boolean | null | undefined, why: Why | null): { exploration: boolean; kind: 'flagged' | 'deviation' | null } {
  if (flagged) return { exploration: true, kind: 'flagged' };
  if (aligned === false && why) return { exploration: true, kind: 'deviation' };
  return { exploration: false, kind: null };
}

export async function start(b: StartInput, db: Queryable = { query } as Queryable): Promise<Row> {
  const surface = (SURFACES as readonly string[]).includes(str(b.surface, 20)) ? (str(b.surface, 20) as Surface) : null;
  if (!surface) throw new GateError(422, 'bad_surface', `surface is one of ${SURFACES.join(', ')}.`);
  const requester = str(b.requester, 40);
  if (!requester) throw new GateError(422, 'requester_required', 'requester is required: the Slack id of the person starting the build.');
  const text = str(b.text, 6000);
  if (!text) throw new GateError(422, 'text_required', 'text is required: what the build is (goal and change).');
  const build_ref = str(b.build_ref, 200) || null;
  const tags = proposalTags(b.lane, b.proposal_ref);
  if (!tags.ok) throw new GateError(422, tags.reason, tags.message);
  if (tags.loop_id) {
    const held = await db.query(`SELECT 1 FROM engine_loops WHERE natural_id = $1 LIMIT 1`, [tags.loop_id]);
    if (!held.rows.length) throw new GateError(404, 'loop_not_found', `${tags.loop_id} (in proposal_ref) is not a loop the dashboard holds.`);
  }
  // SIT-SELF-003 (LOOP-1796547660588-094C): a Self-Improvement proposal is checked before any gate exists.
  if (tags.proposal_ref?.startsWith('SIT-SELF-') && tags.loop_id) {
    const failures = await sitGate.check(b.proposal, tags.loop_id, async (ids) => new Set((await recordCheck.check(ids)).records.filter((r) => r.on_record === true).map((r) => r.id)));
    if (failures.length) {
      if (!b.dry_run) await event('sit_gate_refused', tags.proposal_ref, requester, { failures });
      throw new GateError(422, 'sit_proposal_not_ready', sitGate.message(failures));
    }
  }
  // One ask is one gate (3 Dec 2026): Genie raises a card per tool call, so one ask of Jason's made three gates in 40
  // seconds (RW7E, OJ01, 06QV). A start for the same ask inside the window answers with the gate already open.
  const ask_key = str(b.ask_key, 200) || null;
  if (ask_key && !b.dry_run) {
    const held = await db.query<Row>(
      `SELECT * FROM engine_build_gates WHERE ask_key = $1 AND requester = $2 AND created_at > now() - make_interval(mins => $3) ORDER BY created_at ASC LIMIT 1`,
      [ask_key, requester, RULE.share_window_min],
    );
    const first = held.rows[0];
    if (first) {
      await event('build_gate_shared', String(first.gate_id), requester, { surface, source_ref: str(b.source_ref, 120) || null, ask_key });
      return { ok: true, ...first, shared_gate: true, next: `This ask already has gate ${String(first.gate_id)}; this step is part of the same build and is recorded there.` };
    }
  }
  const gate_id = newId();
  // Sovereign first: the reuse check runs before anything else is decided or stored.
  const check = await reuseCheck.check({ text: `${text}\n${build_ref ?? ''}`, source_ref: gate_id, thread: str(b.thread, 80) || null, exclude_submission_id: str(b.exclude_submission_id, 80) });
  const matches = check.matches.map((m) => ({ kind: m.kind, id: m.id, title: m.title, score: Math.round(m.score * 1000) / 1000, how: m.how, status: m.status ?? null, trust: m.trust ?? null }));
  const top = judgedTop(surface, matches);
  const strong = top >= RULE.strong;
  const scope = inGenieBuilderScope({ text, build_ref, income_board_ids: await incomeBoardIds(db) });
  const status = surface === 'codex' ? 'logged' : 'awaiting_choice';
  const north_star = await northStarFor(`${text}\n${build_ref ?? ''}`, db);
  if (!('ran' in north_star)) throw new GateError(500, 'north_star_empty', 'The North Star read came back empty; a gate is never saved without it.');
  const debrief = composeDebrief(null, matches, { route: b.route, outside_sources: b.outside_sources });
  const gate = {
    gate_id, surface, requester, build_ref, lane: tags.lane, proposal_ref: tags.proposal_ref, source_ref: str(b.source_ref, 120) || null, in_scope: scope.in_scope, scope_why: scope.why,
    reuse: { ran: check.ran, reason: check.reason ?? null, summary: check.summary, steps: check.steps }, matches, top_score: top, strong, status, north_star, debrief,
  };
  if (b.dry_run) return { ok: true, dry_run: true, ...gate, gate_id: null, would_be: gate_id };
  await db.query(
    `INSERT INTO engine_build_gates (gate_id, surface, requester, text, build_ref, source_ref, in_scope, scope_why, reuse, matches, top_score, strong, status, north_star, ask_key, debrief, lane, proposal_ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13,$14::jsonb,$15,$16::jsonb,$17,$18)`,
    [gate_id, surface, requester, text, build_ref, gate.source_ref, scope.in_scope, JSON.stringify(scope.why), JSON.stringify(gate.reuse), JSON.stringify(matches), top, strong, status, JSON.stringify(north_star), ask_key, JSON.stringify(debrief), tags.lane, tags.proposal_ref],
  );
  // Every match shown is a trust line, whatever its kind (a loop or a Codex log as much as a build pattern).
  await trust.recordShown(matches.filter((m) => m.kind !== 'pattern').map((m) => m.id), gate_id, str(b.thread, 80) || null);
  await event('build_gate_started', gate_id, requester, { surface, lane: tags.lane, proposal_ref: tags.proposal_ref, in_scope: scope.in_scope, top_score: top, strong, matches: matches.map((m) => m.id), north_star: { aligned: north_star.aligned, why_asked: north_star.why_asked, top: north_star.top.map((t) => t.lane), build_lanes: north_star.build_lanes.map((l) => l.lane) } });
  return {
    ok: true,
    ...gate,
    next: status === 'logged'
      ? 'Logged: a Codex log is checked, not chosen on.'
      : strong
        ? `A match is at ${Math.round(top * 100)}%: choose extend or fork (with a reason) or use_existing on one of the matches. New is refused unless Destiny or Jason record an exemption.`
        : 'No match reached 70%: choose new (a reason is recommended), or extend, fork or use_existing on a match.',
    ...(status === 'logged' ? {} : { north_star_note: north_star.why_asked ? `${north_star.proposal} Pass why on choose_build_path.` : north_star.proposal }),
  };
}

/** The twin's counter-proposal for one build: its lanes (named loops first) against North Star's ranking. Never throws. */
async function northStarFor(text: string, db: Queryable): Promise<NorthStar> {
  try {
    const ids = [...new Set(text.match(/\bLOOP-\d{10,}-[A-Z0-9]{4}\b/g) ?? [])];
    let named: string[] = [];
    if (ids.length) {
      const r = await db.query<{ lane: string | null }>(`SELECT coalesce(fields->>'lane_tag', fields->>'Lane') AS lane FROM engine_loops WHERE natural_id = ANY($1::text[])`, [ids]);
      named = r.rows.map((x) => str(x.lane, 40)).filter(Boolean);
    }
    const ranked = (await laneRanking.ranking('work')).lanes;
    return counterProposal(ranked, lanesFor(text, named));
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error(`[build-gate] North Star counter-proposal not made: ${reason}`);
    return { ran: false, reason, top: [], build_lanes: [], aligned: null, why_asked: false, proposal: `North Star could not be read (${reason.slice(0, 160)}), so nothing is proposed.` };
  }
}

export async function get(gate_id: string, db: Queryable = { query } as Queryable): Promise<Row | null> {
  const r = await db.query<Row>(`SELECT * FROM engine_build_gates WHERE gate_id = $1`, [gate_id]);
  return r.rows[0] ?? null;
}

const scoreOf = (v: unknown) => Number(v ?? 0);
const matchesOf = (row: Row) => (Array.isArray(row.matches) ? (row.matches as Array<{ id: string; kind: string; score: number }>) : []);

export async function choose(b: { gate_id?: string; choice?: string; target?: string | null; reason?: string | null; why?: unknown; exploration?: boolean; upside?: string | null; asset_plan?: unknown; route?: string | null; outside_sources?: unknown; by?: string; interaction_id?: string | null; dry_run?: boolean }, db: Queryable = { query } as Queryable): Promise<Row> {
  const gate_id = str(b.gate_id, 40);
  const row = await get(gate_id, db);
  if (!row) throw new GateError(404, 'not_found', `No gate ${gate_id}.`);
  if (row.status === 'logged') throw new GateError(422, 'logged_only', `${gate_id} is a Codex log check; there is no choice to make on it.`);
  if (row.status !== 'awaiting_choice') throw new GateError(409, 'already_chosen', `${gate_id} already carries a choice (${String(row.choice)}).`);
  const by = str(b.by, 40);
  if (!by) throw new GateError(422, 'by_required', 'by is required: the Slack id of who chose.');
  const g: GateState = { strong: row.strong === true, top_score: scoreOf(row.top_score), matches: matchesOf(row) };
  const ns = (row.north_star ?? {}) as Partial<NorthStar>;
  const parsed = parseWhy(b.why ?? b.reason);
  // Asked for when the build does not follow the twin; Genie's chat app has no box for it yet, so there it is recorded as missing.
  const whyAsked = ns.why_asked === true;
  const whyRequired = whyAsked && row.surface !== 'genie_chat';
  const exploration = b.exploration === true;
  const upside = str(b.upside, WHY_PART_MAX) || null;
  const assets = parseAssetPlan(b.asset_plan ?? b.reason);
  // Option B (9 Dec 2026): a named record must be one this dashboard holds, or the WHY points at nothing.
  if (parsed.bad_ref || parsed.why?.ref) {
    const refused = parsed.bad_ref
      ? { reason: 'why_ref_bad', message: `"${parsed.bad_ref}" is not a LOOP-, CODEX-, EV- or DW- id, so the full WHY cannot be found from it. Name the record that holds it, or leave Full why out.` }
      : (await recordCheck.check([parsed.why!.ref])).records[0]?.on_record === true
        ? null
        : { reason: 'why_ref_not_found', message: `${parsed.why!.ref} is not on record, so the full WHY cannot be read from it. Put the reasoning on the record first, or leave Full why out.` };
    if (refused) return { ok: false, gate_id, accepted: false, ...refused, ...(b.dry_run ? { dry_run: true } : {}) };
  }
  const v = judgeChoice(g, { choice: str(b.choice, 20), target: b.target, reason: b.reason, by, why: parsed.why, why_required: whyRequired, exploration, upside, asset_plan: assets.plan });
  if (!v.ok) {
    if (!b.dry_run) {
      await db.query(`UPDATE engine_build_gates SET attempts = attempts || $2::jsonb, updated_at = now() WHERE gate_id = $1`, [gate_id, JSON.stringify([{ at: new Date().toISOString(), by, choice: str(b.choice, 20), target: str(b.target, 80) || null, refused: v.reason }])]);
      await event('build_gate_refused', gate_id, by, { choice: str(b.choice, 20), reason: v.reason });
    }
    return { ok: false, gate_id, accepted: false, reason: v.reason, message: v.message, ...(v.reason === 'why_required' ? { why_template: WHY_TEMPLATE, why_missing_parts: parsed.missing, north_star: ns.proposal ?? null } : {}), ...(v.reason === 'asset_plan_required' ? { asset_template: ASSET_TEMPLATE, asset_missing_parts: assets.missing } : {}), ...(v.reason === 'revenue_path_required' ? { north_star: ns.proposal ?? null } : {}), ...(b.dry_run ? { dry_run: true } : {}) };
  }
  const sopRequired = whyRequired || exploration;
  const revenue = sopRequired && parsed.why ? revenuePath(whyText(parsed.why)) : null;
  const assetPlan = sopRequired ? assets.plan : null;
  const choice = str(b.choice, 20) as Choice;
  const target = choice === 'new' ? null : str(b.target, 80);
  const status = choice === 'use_existing' ? 'reused' : 'accepted';
  const whyMissing = whyAsked && !parsed.why;
  const track = explorationOf(exploration, ns.aligned, parsed.why);
  const reasonText = str(b.reason, 4 * WHY_PART_MAX) || (parsed.why ? whyText(parsed.why) : '') || null;
  const debrief = composeDebrief(row.debrief as Partial<Debrief> | null, matchesOf(row), { target, route: b.route, outside_sources: b.outside_sources });
  if (b.dry_run) return { ok: true, dry_run: true, gate_id, would: { choice, target, status, exempt: v.exempt, why: parsed.why, why_missing: whyMissing, exploration: track.exploration, exploration_kind: track.kind, revenue_path: revenue, asset_plan: assetPlan, debrief }, ...(v.warning ? { warning: v.warning } : {}) };
  const done = await db.query<Row>(
    `UPDATE engine_build_gates SET choice = $2, choice_target = $3, choice_reason = $4, choice_by = $5, exempt = $6, status = $7, chosen_at = now(),
            interaction_id = coalesce($8, interaction_id), why = $9::jsonb, why_missing = $10, exploration = $11, upside = $12, exploration_kind = $13,
            revenue_path = $14, asset_plan = $15::jsonb, debrief = $16::jsonb, updated_at = now()
      WHERE gate_id = $1 AND status = 'awaiting_choice' RETURNING *`,
    [gate_id, choice, target, reasonText, by, v.exempt, status, str(b.interaction_id, 80) || null, parsed.why ? JSON.stringify(parsed.why) : null, whyMissing, track.exploration, exploration ? upside : null, track.kind, revenue, assetPlan ? JSON.stringify(assetPlan) : null, JSON.stringify(debrief)],
  );
  if (!done.rows[0]) throw new GateError(409, 'already_chosen', `${gate_id} was chosen on a moment ago.`);
  const thread = null;
  if (target) await trust.vote({ pattern_id: target, kind: 'up', reason: choice, voter: by, thread, source_ref: `${gate_id}:choice` });
  // An exploration build is a different track: going ahead over a match is not a vote against it.
  if (choice === 'new' && !exploration) for (const m of g.matches.filter((x) => x.score >= RULE.strong)) await trust.vote({ pattern_id: m.id, kind: 'down', reason: 'overridden', voter: by, thread, source_ref: `${gate_id}:choice` });
  await event('build_gate_chosen', gate_id, by, { choice, target, exempt: v.exempt, in_scope: row.in_scope, aligned: ns.aligned ?? null, why: parsed.why, why_missing: whyMissing, exploration: track.exploration, exploration_kind: track.kind, upside: exploration ? upside : null, revenue_path: revenue, asset_plan: assetPlan });
  const notes = [v.warning, whyMissing ? 'The WHY was asked for and not given (Genie\'s chat app has no box for it yet): recorded as missing.' : null].filter(Boolean).join(' ');
  const owed = debriefBlockers({ ...row, debrief });
  return { ok: true, gate_id, accepted: true, choice, target, exempt: v.exempt, status, why: parsed.why, why_missing: whyMissing, exploration: track.exploration, exploration_kind: track.kind, revenue_path: revenue, asset_plan: assetPlan, debrief, ...(notes ? { warning: notes } : {}), next: row.in_scope ? `In scope: this build is not done until the requester says used or not used (record_build_outcome, in their words, after they have seen it; never answer for them).${owed.length ? ` The debrief still needs: ${owed.join('; ')}. The P1 debrief goes in with write_build_debrief; route and outside_sources can go on record_build_outcome.` : ''}` : 'The requester says used or not used when the build is finished; never answer for them.' };
}

/** The three feedback fields an answer may carry, checked. Pure. */
export function outcomeFields(b: { used?: unknown; not_used_category?: unknown; builder_decision?: unknown; usefulness_rating?: unknown }): { ok: true; not_used_category: string | null; builder_decision: string | null; usefulness_rating: number | null } | { ok: false; reason: string; message: string } {
  const cat = typeof b.not_used_category === 'string' && b.not_used_category.trim() ? b.not_used_category.trim() : null;
  if (cat && !(GATE_NOT_USED as readonly string[]).includes(cat)) return { ok: false, reason: 'bad_not_used_category', message: `not_used_category is one of ${GATE_NOT_USED.join(', ')}.` };
  if (cat && b.used === true) return { ok: false, reason: 'category_on_used', message: 'not_used_category goes only with used false.' };
  const dec = typeof b.builder_decision === 'string' && b.builder_decision.trim() ? b.builder_decision.trim() : null;
  if (dec && !(GATE_DECISIONS as readonly string[]).includes(dec)) return { ok: false, reason: 'bad_builder_decision', message: `builder_decision is one of ${GATE_DECISIONS.join(', ')}.` };
  const raw = b.usefulness_rating;
  const rating = raw === undefined || raw === null || raw === '' ? null : Number(raw);
  if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) return { ok: false, reason: 'bad_usefulness_rating', message: 'usefulness_rating is a whole number from 1 to 5.' };
  return { ok: true, not_used_category: cat, builder_decision: dec, usefulness_rating: rating };
}

export async function outcome(b: { gate_id?: string; used?: unknown; reason?: string | null; not_used_category?: unknown; builder_decision?: unknown; usefulness_rating?: unknown; route?: string | null; outside_sources?: unknown; by?: string; interaction_id?: string | null; dry_run?: boolean }, db: Queryable = { query } as Queryable): Promise<Row> {
  const gate_id = str(b.gate_id, 40);
  const row = await get(gate_id, db);
  if (!row) throw new GateError(404, 'not_found', `No gate ${gate_id}.`);
  if (row.status === 'awaiting_choice') throw new GateError(422, 'choose_first', `${gate_id} has no choice yet: the choice is logged before the work, the outcome after it.`);
  if (row.outcome) throw new GateError(409, 'already_answered', `${gate_id} already carries its answer (${String(row.outcome)}).`);
  if (typeof b.used !== 'boolean') throw new GateError(422, 'used_required', 'used is true (I used this recommendation) or false (I did not use it, because ...).');
  const reason = str(b.reason, 2000);
  if (b.used === false && reason.length < RULE.min_reason) throw new GateError(422, 'reason_required', `Not used needs its reason (${RULE.min_reason} characters or more): "I did not use it, because ...".`);
  const by = str(b.by, 40);
  if (!by) throw new GateError(422, 'by_required', 'by is required: the Slack id of who answers.');
  const out = b.used ? 'used' : 'not_used';
  const fb = outcomeFields(b);
  if (!fb.ok) throw new GateError(422, fb.reason, fb.message);
  const debrief = composeDebrief(row.debrief as Partial<Debrief> | null, matchesOf(row), { target: str(row.choice_target, 80) || null, route: b.route, outside_sources: b.outside_sources });
  const owed = debriefBlockers({ ...row, debrief });
  if (owed.length) throw new GateError(422, 'debrief_required', `${gate_id} is in Jason's mandatory scope, so its debrief comes before the answer: ${owed.join('; ')}.`);
  // The builder's own answer on a stored debrief: adopted, why, and a rating (Jason, 25 Dec 2026).
  const p1 = p1Debrief.structuredOf(row);
  const adoption = p1 ? p1Debrief.adoptionOf({ used: b.used, reason, rating: fb.usefulness_rating, by }) : null;
  if (typeof adoption === 'string') throw new GateError(422, 'adoption_required', `${gate_id} holds a P1 debrief, so the builder's answer needs ${adoption}.`);
  if (b.dry_run) return { ok: true, dry_run: true, gate_id, would: { outcome: out, reason: reason || null, not_used_category: fb.not_used_category, builder_decision: fb.builder_decision, usefulness_rating: fb.usefulness_rating, debrief } };
  const answered = adoption ? await p1Debrief.recordAdoption(row, adoption, db) : null;
  if (answered) debrief.structured = answered;
  await db.query(
    `UPDATE engine_build_gates SET outcome = $2, outcome_reason = $3, outcome_by = $4, outcome_at = now(), status = 'done',
            interaction_id = coalesce($5, interaction_id), debrief = $6::jsonb, not_used_category = $7, builder_decision = $8, usefulness_rating = $9,
            updated_at = now() WHERE gate_id = $1 AND outcome IS NULL`,
    [gate_id, out, reason || null, by, str(b.interaction_id, 80) || null, JSON.stringify(debrief), b.used ? null : fb.not_used_category, fb.builder_decision, fb.usefulness_rating],
  );
  // What was recommended: the record the build chose to build on, else the strongest match shown.
  const recommended = str(row.choice_target, 80) || matchesOf(row).sort((a, c) => c.score - a.score)[0]?.id || null;
  if (recommended) await trust.vote({ pattern_id: recommended, kind: b.used ? 'up' : 'down', reason: b.used ? 'used' : 'not_useful', voter: by, thread: null, source_ref: `${gate_id}:outcome` });
  await event('build_gate_outcome', gate_id, by, { outcome: out, reason: reason || null, recommended, lane: row.lane ?? null, proposal_ref: row.proposal_ref ?? null, not_used_category: b.used ? null : fb.not_used_category, builder_decision: fb.builder_decision, usefulness_rating: fb.usefulness_rating });
  return { ok: true, gate_id, outcome: out, status: 'done', lane: row.lane ?? null, proposal_ref: row.proposal_ref ?? null, not_used_category: b.used ? null : fb.not_used_category, builder_decision: fb.builder_decision, usefulness_rating: fb.usefulness_rating, trust_vote_on: recommended, debrief };
}

/** The gate for a Genie Builder interaction, by its interaction_id or a gate id named as its build_ref. */
export async function forInteraction(interaction_id: string | null, build_ref: string | null, db: Queryable = { query } as Queryable): Promise<Row | null> {
  const r = await db.query<Row>(
    `SELECT * FROM engine_build_gates WHERE ($1::text IS NOT NULL AND interaction_id = $1) OR ($2::text IS NOT NULL AND gate_id = $2) ORDER BY created_at DESC LIMIT 1`,
    [interaction_id, build_ref && /^BG-/.test(build_ref) ? build_ref : null],
  );
  return r.rows[0] ?? null;
}

/**
 * The gate's blockers for marking a Genie Builder interaction production (rule 4). A build queued from RULE.effective
 * that is in scope and has no gate is blocked too: the gate is the canonical start.
 */
export async function productionBlockers(h: { interaction_id?: string | null; build_ref?: string | null; plan_summary?: string | null; queued_at?: string | null; received_at?: string | null }, db: Queryable = { query } as Queryable): Promise<string[]> {
  const g = await forInteraction(h.interaction_id ?? null, h.build_ref ?? null, db);
  if (g) return doneBlockers({ in_scope: g.in_scope === true, status: String(g.status), outcome: (g.outcome as string | null) ?? null, created_at: g.created_at, debrief: g.debrief, surface: g.surface, source_ref: g.source_ref, text: g.text, scope_why: g.scope_why, build_ref: g.build_ref } as { in_scope: boolean; status: string; outcome: string | null });
  const at = Date.parse(String(h.queued_at ?? h.received_at ?? ''));
  if (Number.isNaN(at) || at < Date.parse(RULE.effective)) return [];
  const scope = inGenieBuilderScope({ text: h.plan_summary, build_ref: h.build_ref, income_board_ids: await incomeBoardIds(db) });
  return scope.in_scope ? [`it is in Jason's mandatory scope (${scope.why.join('; ')}) and did not start through the start-a-build gate (start_build)`] : [];
}

/**
 * CST call-flow evidence (2 Dec 2026, Jason on 1YA9, C0AD3PM603T 1794933225.061989; SOP cf2845c5): a build on the CST
 * lane (vFarm Assist, the 971 line, pilots, jobs) is not production-ready without an evidence record at trace level,
 * the way EV-1796225079935-2E7Q carries the 1YA9 call. Its lanes are the gate's, else the build's own words.
 * Pure: the lanes and the evidence id in, the blocker (or null) out; the caller looks the record up.
 */
export function cstEvidenceBlocker(lanes: string[], evidenceId: string | null, held: { test: boolean } | null): string | null {
  if (!lanes.includes('CST')) return null;
  const why = 'a CST build needs an evidence record at trace level before it is called production-ready (SOP cf2845c5: cite EV-1796225079935-2E7Q or an equivalent EV for this flow); send evidence_id';
  if (!evidenceId) return why;
  if (!/^EV-[0-9]{10,}-[A-Z0-9]{4}$/.test(evidenceId)) return `evidence_id "${evidenceId}" is not an EV- id; ${why}`;
  if (!held) return `${evidenceId} is not in the evidence store; save it with save_evidence first`;
  if (held.test) return `${evidenceId} is a test record and never counts; ${why}`;
  return null;
}

/** The lanes a build serves, for the CST evidence rule: the gate's build lanes, else its own words. */
export async function buildLanes(h: { interaction_id?: string | null; build_ref?: string | null; plan_summary?: string | null }, db: Queryable = { query } as Queryable): Promise<string[]> {
  const g = await forInteraction(h.interaction_id ?? null, h.build_ref ?? null, db);
  const ns = g?.north_star as { build_lanes?: Array<{ lane: string }> } | null | undefined;
  const fromGate = (ns?.build_lanes ?? []).map((l) => l.lane).filter(Boolean);
  if (fromGate.length) return fromGate;
  return lanesFor(`${h.plan_summary ?? ''} ${(g?.text as string | undefined) ?? ''}`, []);
}

/** The gates, for read_genie_builder: counts, choices, score bands, outcomes and refusals, and the newest gates. */
export async function record(limit = 20, db: Queryable = { query } as Queryable): Promise<Row> {
  const s = await db.query<Row>(
    `SELECT count(*)::int AS gates,
            count(*) FILTER (WHERE in_scope)::int AS in_scope,
            count(*) FILTER (WHERE strong)::int AS strong,
            count(*) FILTER (WHERE status = 'awaiting_choice')::int AS awaiting_choice,
            count(*) FILTER (WHERE status = 'accepted')::int AS accepted,
            count(*) FILTER (WHERE status = 'reused')::int AS reused,
            count(*) FILTER (WHERE status = 'done')::int AS done,
            count(*) FILTER (WHERE status = 'logged')::int AS codex_logged,
            count(*) FILTER (WHERE jsonb_array_length(attempts) > 0)::int AS with_refusals,
            coalesce(sum(jsonb_array_length(attempts)), 0)::int AS refusals,
            count(*) FILTER (WHERE exempt)::int AS exempt,
            count(*) FILTER (WHERE outcome = 'used')::int AS used,
            count(*) FILTER (WHERE outcome = 'not_used')::int AS not_used,
            count(*) FILTER (WHERE in_scope AND status IN ('accepted','reused') AND outcome IS NULL)::int AS in_scope_awaiting_outcome,
            count(*) FILTER (WHERE top_score >= 0.9)::int AS band_90_plus,
            count(*) FILTER (WHERE top_score >= 0.8 AND top_score < 0.9)::int AS band_80_89,
            count(*) FILTER (WHERE top_score >= 0.7 AND top_score < 0.8)::int AS band_70_79,
            count(*) FILTER (WHERE top_score > 0 AND top_score < 0.7)::int AS band_below_70,
            count(*) FILTER (WHERE top_score = 0)::int AS no_match,
            count(*) FILTER (WHERE north_star->>'aligned' = 'true')::int AS ns_aligned,
            count(*) FILTER (WHERE north_star->>'aligned' = 'false')::int AS ns_counter_proposed,
            count(*) FILTER (WHERE north_star->>'aligned' = 'false' AND choice IS NOT NULL)::int AS ns_overridden,
            count(*) FILTER (WHERE why IS NOT NULL)::int AS why_logged,
            count(*) FILTER (WHERE why_missing)::int AS why_missing,
            count(*) FILTER (WHERE exploration)::int AS exploration,
            count(*) FILTER (WHERE exploration AND exploration_kind = 'flagged')::int AS exploration_flagged,
            count(*) FILTER (WHERE exploration AND exploration_kind = 'deviation')::int AS exploration_deviation,
            count(*) FILTER (WHERE north_star ? 'backfilled_at')::int AS ns_backfilled,
            count(*) FILTER (WHERE in_scope AND status IN ('accepted','reused') AND outcome IS NULL AND nudged_at IS NOT NULL)::int AS open_nudged,
            count(*) FILTER (WHERE choice IS NOT NULL AND status <> 'logged')::int AS chosen
       FROM engine_build_gates`,
  );
  const choices = await db.query<{ choice: string; n: number }>(`SELECT choice, count(*)::int AS n FROM engine_build_gates WHERE choice IS NOT NULL GROUP BY 1`);
  const surfaces = await db.query<{ surface: string; n: number }>(`SELECT surface, count(*)::int AS n FROM engine_build_gates GROUP BY 1`);
  const rows = await db.query<Row>(
    `SELECT gate_id, surface, requester, build_ref, lane, proposal_ref, in_scope, scope_why, top_score, strong, status, choice, choice_target, choice_reason, choice_by, exempt,
            attempts, outcome, outcome_reason, interaction_id, matches, north_star, why, why_missing, exploration, exploration_kind, upside, revenue_path, asset_plan, nudged_at, nudges, ask_key, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM engine_build_gates ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  const sum = (s.rows[0] ?? {}) as Record<string, number>;
  const share = sum.chosen ? Math.round((sum.exploration / sum.chosen) * 1000) / 10 : null;
  return {
    exploration_track: { builds: sum.exploration ?? 0, flagged: sum.exploration_flagged ?? 0, deviation: sum.exploration_deviation ?? 0, rule: 'A build is on the track when its builder flags it as an experiment, or when it went against North Star\'s counter-proposal with the three-part WHY (Jason, 2 Dec 2026).', of_chosen: sum.chosen ?? 0, share_pct: share, target_pct: RULE.exploration_target.map((x) => x * 100), note: share === null ? 'No build has a choice yet.' : share < RULE.exploration_target[0] * 100 ? 'Under Jason\'s 5 to 10%.' : share > RULE.exploration_target[1] * 100 ? 'Over Jason\'s 5 to 10%.' : 'Inside Jason\'s 5 to 10%.' },
    what: 'The start-a-build gate (2 Dec 2026): every build starts here. The reuse check runs first and every match is stored with its score; the builder\'s choice (new, extend, fork, use_existing) is logged before the work; at 70% or more "new" is refused unless it extends or forks with a reason or Destiny or Jason exempt it; a build in Jason\'s mandatory scope needs its used / not used answer before it is done. Each gate also carries North Star\'s counter-proposal (aligned with a top-3 lane, or not), the WHY in three parts where the build did not follow it, and the exploration flag.',
    threshold: RULE.strong,
    summary: { ...(s.rows[0] ?? {}), by_choice: Object.fromEntries(choices.rows.map((x) => [x.choice, x.n])), by_surface: Object.fromEntries(surfaces.rows.map((x) => [x.surface, x.n])) },
    gates: rows.rows,
  };
}

/* ------------------------------------------------------------------ upkeep (3 Dec 2026) */

/**
 * North Star on a gate made before the counter-proposal existed (BX1I, ZKT5: their north_star is {}). It is worked out
 * now from today's ranking and stamped as added after the build, so nobody reads it as having been shown at the time;
 * the WHY was not asked then and is not asked now. Idempotent: only an empty north_star is filled.
 */
export async function backfillNorthStar(db: Queryable = { query } as Queryable): Promise<{ filled: Array<{ gate_id: string; aligned: boolean | null }> }> {
  const r = await db.query<{ gate_id: string; text: string; build_ref: string | null; created_at: string }>(
    `SELECT gate_id, text, build_ref, created_at FROM engine_build_gates WHERE north_star = '{}'::jsonb ORDER BY created_at`,
  );
  const filled: Array<{ gate_id: string; aligned: boolean | null }> = [];
  for (const g of r.rows) {
    const ns = await northStarFor(`${g.text}\n${g.build_ref ?? ''}`, db);
    const stamped = { ...ns, why_asked: false, backfilled_at: new Date().toISOString(), backfill_note: 'Added after the build (3 Dec 2026): this gate was made before the North Star counter-proposal existed, so it is set against the ranking as it stands now, and the WHY was not asked at the time.' };
    const u = await db.query(`UPDATE engine_build_gates SET north_star = $2::jsonb, updated_at = now() WHERE gate_id = $1 AND north_star = '{}'::jsonb`, [g.gate_id, JSON.stringify(stamped)]);
    if ((u as { rowCount?: number }).rowCount !== 0) {
      filled.push({ gate_id: g.gate_id, aligned: ns.aligned });
      await event('build_gate_north_star_backfilled', g.gate_id, 'engine', { aligned: ns.aligned, top: ns.top.map((t) => t.lane), build_lanes: ns.build_lanes.map((l) => l.lane) });
    }
  }
  return { filled };
}

/** Who a gate's nudge goes to: the builder who asked, unless that is Genie or someone who has left; then who chose. Pure. */
export function nudgeTo(g: { requester?: unknown; choice_by?: unknown }, former: readonly string[]): string | null {
  const ok = (v: unknown) => { const id = str(v, 40); return /^U[A-Z0-9]{6,}$/.test(id) && !former.includes(id) ? id : null; };
  return ok(g.requester) ?? ok(g.choice_by);
}

/** Jason asks and does not build: with no owned loop, a gate he asked for is the engine steward's (Destiny). */
const ASKER_NOT_BUILDER = 'U0A9V97949F';
const STEWARD = 'U0AEW3TBYH1';

/**
 * A gate's current owner (1 Jan 2027, Jason in C0ASMPYQLG3 1798835444.798259: every open BG gate has a named active
 * owner, and no nudge goes out under "Bays"): the assignee of the loop it names; a gate Jason asked for with no such
 * assignee is the steward's; otherwise nudgeTo. Pure.
 */
export function gateOwner(g: { requester?: unknown; choice_by?: unknown }, former: readonly string[], loopAssignee?: unknown): string | null {
  const id = str(loopAssignee, 40);
  if (/^U[A-Z0-9]{6,}$/.test(id) && !former.includes(id)) return id;
  if (str(g.requester, 40) === ASKER_NOT_BUILDER) return STEWARD;
  return nudgeTo(g, former);
}

export type UsedDeps = {
  /** True when the pull request is merged. Never throws for "not merged". */
  prMerged: (url: string) => Promise<boolean>;
  readLoop: (loopId: string) => Promise<{ row_id: string; fields: Record<string, unknown> } | null>;
  patchLoop: (rowId: string, loopId: string, fields: Record<string, unknown>) => Promise<void>;
  /** The builder's Codex row that names the pull request, the gate or the loop; null when none. */
  findCodex: (g: { requester: string | null; pr: string; loopId: string; gateId: string }) => Promise<{ row_id: string; natural_id: string } | null>;
  patchCodex: (rowId: string, naturalId: string, fields: Record<string, unknown>) => Promise<void>;
};

/**
 * HRUS condition 3 (19 Dec 2026): the code that writes used_status and used_status_source. For each open in-scope gate
 * that names a loop, an approval thread and a pull request, and whose pull request is merged, infer USED
 * (INFERRED_FROM_PR) and write it onto the loop and the Codex row; one build_gate_used_inferred event. A loop that
 * already holds an answer, a gate with no thread or no PR, or a PR not merged is left alone (UNKNOWN is never written).
 */
export async function recordUsedInferences(deps: UsedDeps, db: Queryable = { query } as Queryable, now: Date = new Date()): Promise<{ checked: number; written: Array<{ gate_id: string; loop_id: string; codex: string | null }> }> {
  const r = await db.query<Row>(
    `SELECT gate_id, requester, text, scope_why, build_ref, proposal_ref FROM engine_build_gates WHERE in_scope AND status IN ('accepted','reused') AND outcome IS NULL`,
  );
  const written: Array<{ gate_id: string; loop_id: string; codex: string | null }> = [];
  for (const g of r.rows) {
    const gate_id = String(g.gate_id);
    const loopId = used.loopOf(g);
    const body = `${String(g.text ?? '')} ${String(g.build_ref ?? '')} ${JSON.stringify(g.scope_why ?? '')}`;
    const thread = used.approvalThread(body);
    const pr = used.prUrlOf(body);
    if (!loopId || !thread || !pr) continue;
    const loop = await deps.readLoop(loopId);
    if (!loop) continue;
    const have = String(loop.fields.used_status ?? '');
    if (have && have !== 'UNKNOWN') continue;
    if (!(await deps.prMerged(pr).catch(() => false))) continue;
    const inf = used.inferUsed({ approval_thread: thread, merged_pr: pr });
    if (inf.used_status === 'UNKNOWN') continue;
    const fields = used.usedFields(inf, now, gate_id);
    await deps.patchLoop(loop.row_id, loopId, fields);
    const cx = await deps.findCodex({ requester: g.requester ? String(g.requester) : null, pr, loopId, gateId: gate_id }).catch(() => null);
    if (cx) await deps.patchCodex(cx.row_id, cx.natural_id, fields);
    written.push({ gate_id, loop_id: loopId, codex: cx?.natural_id ?? null });
    await event('build_gate_used_inferred', gate_id, 'engine', { loop_id: loopId, used_status: inf.used_status, used_status_source: inf.used_status_source, evidence: inf.evidence, codex: cx?.natural_id ?? null });
  }
  return { checked: r.rows.length, written };
}

/**
 * An in-scope gate chosen RULE.open_nudge_hours ago with no used / not used answer is not done, and nothing said so
 * (IECX, 2 Dec). Each one is claimed on its row before the DM, so two instances never send it twice, and is nudged
 * again after the same wait while it stays open. A DM Slack refuses gives the claim back.
 */
export async function nudgeOpenGates(send: (user: string, text: string, blocks: unknown[]) => Promise<{ ok: boolean; detail: string }>, former: readonly string[], db: Queryable = { query } as Queryable, askOnLoop?: (loopId: string, gateId: string, to: string | null) => Promise<boolean>, answered?: (loopId: string) => Promise<boolean>, assigneeOf?: (loopId: string) => Promise<string | null>): Promise<{ open: number; sent: string[]; failed: Array<{ gate_id: string; detail: string }>; asked_on_loop?: string[] }> {
  const asked: string[] = [];
  const r = await db.query<Row>(
    `SELECT gate_id, requester, choice_by, text, scope_why, build_ref, proposal_ref, chosen_at, nudged_at FROM engine_build_gates
      WHERE in_scope AND status IN ('accepted','reused') AND outcome IS NULL
        AND chosen_at < now() - make_interval(hours => $1)
        AND (nudged_at IS NULL OR nudged_at < now() - make_interval(hours => $1))
      ORDER BY chosen_at`,
    [RULE.open_nudge_hours],
  );
  const sent: string[] = [];
  const failed: Array<{ gate_id: string; detail: string }> = [];
  for (const g of r.rows) {
    const gate_id = String(g.gate_id);
    const ownerLoop = used.loopOf(g);
    const to = gateOwner(g, former, ownerLoop && assigneeOf ? await assigneeOf(ownerLoop).catch(() => null) : null);
    if (!to) { failed.push({ gate_id, detail: 'nobody to ask: the requester and the chooser are Genie or have left' }); continue; }
    if (answered && used.isP1Gate(g)) { const lid = used.loopOf(g); if (lid && (await answered(lid).catch(() => false))) continue; }
    const claim = await db.query<Row>(
      `UPDATE engine_build_gates SET nudged_at = now(), nudges = nudges + 1 WHERE gate_id = $1 AND outcome IS NULL AND (nudged_at IS NULL OR nudged_at < now() - make_interval(hours => $2)) RETURNING nudged_at`,
      [gate_id, RULE.open_nudge_hours],
    );
    if (!claim.rows[0]) continue;
    // HRUS (19 Dec 2026): a P1 build is never asked by DM. The ask goes on its loop, once, after the wait.
    if (used.isP1Gate(g)) {
      const loopId = used.loopOf(g);
      const ok = loopId && askOnLoop ? await askOnLoop(loopId, gate_id, to).catch(() => false) : false;
      if (ok) { asked.push(gate_id); await event('build_gate_asked_on_loop', gate_id, 'engine', { loop_id: loopId, to }); }
      else {
        await db.query(`UPDATE engine_build_gates SET nudged_at = $2, nudges = greatest(nudges - 1, 0) WHERE gate_id = $1`, [gate_id, g.nudged_at ?? null]);
        failed.push({ gate_id, detail: loopId ? 'P1 gate: the loop line was not written' : 'P1 gate names no loop to ask on; not sent by DM' });
      }
      continue;
    }
    const what = str(g.text, 160);
    const chosen = new Date(String(g.chosen_at)).toISOString().slice(0, 16).replace('T', ' ');
    const link = `https://dashboard.bhanetwork.org/genie?tab=builder&gate=${gate_id}`;
    const text = `Build ${gate_id} still needs its used / not used answer: ${link}`;
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text: `*Build \`${gate_id}\` needs an answer*\n${what}\nIt went through the gate on ${chosen} UTC. Answer on its record: ${link}` } },
    ];
    const d = await send(to, text, blocks);
    if (d.ok) {
      sent.push(gate_id);
      await event('build_gate_nudged', gate_id, 'engine', { to, nudged_at: claim.rows[0].nudged_at });
    } else {
      await db.query(`UPDATE engine_build_gates SET nudged_at = $2, nudges = greatest(nudges - 1, 0) WHERE gate_id = $1`, [gate_id, g.nudged_at ?? null]);
      failed.push({ gate_id, detail: d.detail });
      console.error(`[build-gate] ${gate_id}: nudge to ${to} not sent: ${d.detail}`);
    }
  }
  return { open: r.rows.length, sent, failed, asked_on_loop: asked };
}
