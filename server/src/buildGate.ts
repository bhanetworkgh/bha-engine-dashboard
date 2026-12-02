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
 * Trust (patternTrust.ts): every match the gate shows is a `shown` line, every extend, fork or use_existing is an up on
 * its target, "new" over a strong match is an overridden down on it, and every used / not used answer is an up or a
 * not_useful down on what was recommended. Nothing here changes pay.
 */
import { query, type Queryable } from './pg';
import * as reuseCheck from './reuseCheck';
import * as trust from './patternTrust';
import * as engineEvents from './engineEvents';
import { ADMIN_IDS } from './writeGuards';
import * as laneRanking from './laneRanking';

type Row = Record<string, unknown>;

export const RULE = {
  /** Jason's threshold: a match at or above this is a strong match, and "new" is refused on it. */
  strong: 0.7, // reuseCheck.RULE.strong_score, held here as a number: the two modules import each other's neighbours, so reading it at load time is undefined
  /** A reason this short is no reason. */
  min_reason: 10,
  min_exemption: 10,
  /** From when an in-scope Genie build with no gate cannot be marked production. */
  effective: '2026-12-02T00:00:00.000Z',
  /** North Star's top lanes a build has to serve to count as aligned with the twin. */
  ns_top: 3,
  /** Each part of the WHY is at least this long. */
  min_why_part: 5,
  /** Jason's exploration share, as a band. */
  exploration_target: [0.05, 0.1],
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
export function judgeChoice(g: GateState, c: { choice: string; target?: string | null; reason?: string | null; by?: string | null; why?: Why | null; why_required?: boolean; exploration?: boolean; upside?: string | null }): { ok: true; exempt: boolean; warning?: string } | { ok: false; reason: string; message: string } {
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

export interface Why { north_star: string; problem: string; alternative_rejected: string }
export const WHY_TEMPLATE = 'North Star: <the dimension it serves>\nProblem: <the problem>\nAlternative rejected: <the alternative considered and why not>';

/** Jason's three-part WHY, from fields or from labelled lines. Pure. */
export function parseWhy(v: unknown): { why: Why | null; missing: Array<keyof Why> } {
  let o: Partial<Record<keyof Why, string>> = {};
  if (v && typeof v === 'object') {
    const r = v as Record<string, unknown>;
    o = { north_star: str(r.north_star ?? r.north_star_dimension, 600), problem: str(r.problem, 600), alternative_rejected: str(r.alternative_rejected ?? r.alternative, 600) };
  } else if (typeof v === 'string') {
    const t = v;
    const grab = (re: RegExp) => str((t.match(re) ?? [])[1], 600);
    o = {
      north_star: grab(/north[ -]?star(?:\s+dimension)?\s*[:\-]\s*([^\n]+)/i),
      problem: grab(/problem\s*[:\-]\s*([^\n]+)/i),
      alternative_rejected: grab(/alternative(?:\s+(?:considered|rejected|considered and rejected))?\s*[:\-]\s*([^\n]+)/i),
    };
  }
  const missing = (['north_star', 'problem', 'alternative_rejected'] as const).filter((k) => (o[k] ?? '').length < RULE.min_why_part);
  return { why: missing.length ? null : (o as Why), missing: [...missing] };
}

export const whyText = (w: Why) => `North Star: ${w.north_star}\nProblem: ${w.problem}\nAlternative rejected: ${w.alternative_rejected}`;

/** Why an in-scope gate is not done yet; empty when it is (or when it is out of scope). Pure. */
export function doneBlockers(g: { in_scope: boolean; status: string; outcome: string | null } | null): string[] {
  if (!g) return [];
  const out: string[] = [];
  if (g.status === 'awaiting_choice') out.push('the builder has not recorded a choice on the start-a-build gate (new, extend, fork or use_existing)');
  if (g.in_scope && !g.outcome) out.push('the used / not used answer on the recommendation is missing (required for a build in Jason\'s mandatory scope)');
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

export interface StartInput { surface?: string; requester?: string; text?: string; build_ref?: string | null; source_ref?: string | null; thread?: string | null; exclude_submission_id?: string | null; dry_run?: boolean }

export async function start(b: StartInput, db: Queryable = { query } as Queryable): Promise<Row> {
  const surface = (SURFACES as readonly string[]).includes(str(b.surface, 20)) ? (str(b.surface, 20) as Surface) : null;
  if (!surface) throw new GateError(422, 'bad_surface', `surface is one of ${SURFACES.join(', ')}.`);
  const requester = str(b.requester, 40);
  if (!requester) throw new GateError(422, 'requester_required', 'requester is required: the Slack id of the person starting the build.');
  const text = str(b.text, 6000);
  if (!text) throw new GateError(422, 'text_required', 'text is required: what the build is (goal and change).');
  const build_ref = str(b.build_ref, 200) || null;
  const gate_id = newId();
  // Sovereign first: the reuse check runs before anything else is decided or stored.
  const check = await reuseCheck.check({ text: `${text}\n${build_ref ?? ''}`, source_ref: gate_id, thread: str(b.thread, 80) || null, exclude_submission_id: str(b.exclude_submission_id, 80) });
  const matches = check.matches.map((m) => ({ kind: m.kind, id: m.id, title: m.title, score: Math.round(m.score * 1000) / 1000, how: m.how, status: m.status ?? null, trust: m.trust ?? null }));
  const top = matches.reduce((a, m) => Math.max(a, m.score), 0);
  const strong = top >= RULE.strong;
  const scope = inGenieBuilderScope({ text, build_ref, income_board_ids: await incomeBoardIds(db) });
  const status = surface === 'codex' ? 'logged' : 'awaiting_choice';
  const north_star = await northStarFor(`${text}\n${build_ref ?? ''}`, db);
  const gate = {
    gate_id, surface, requester, build_ref, source_ref: str(b.source_ref, 120) || null, in_scope: scope.in_scope, scope_why: scope.why,
    reuse: { ran: check.ran, reason: check.reason ?? null, summary: check.summary, steps: check.steps }, matches, top_score: top, strong, status, north_star,
  };
  if (b.dry_run) return { ok: true, dry_run: true, ...gate, gate_id: null, would_be: gate_id };
  await db.query(
    `INSERT INTO engine_build_gates (gate_id, surface, requester, text, build_ref, source_ref, in_scope, scope_why, reuse, matches, top_score, strong, status, north_star)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13,$14::jsonb)`,
    [gate_id, surface, requester, text, build_ref, gate.source_ref, scope.in_scope, JSON.stringify(scope.why), JSON.stringify(gate.reuse), JSON.stringify(matches), top, strong, status, JSON.stringify(north_star)],
  );
  // Every match shown is a trust line, whatever its kind (a loop or a Codex log as much as a build pattern).
  await trust.recordShown(matches.filter((m) => m.kind !== 'pattern').map((m) => m.id), gate_id, str(b.thread, 80) || null);
  await event('build_gate_started', gate_id, requester, { surface, in_scope: scope.in_scope, top_score: top, strong, matches: matches.map((m) => m.id), north_star: { aligned: north_star.aligned, why_asked: north_star.why_asked, top: north_star.top.map((t) => t.lane), build_lanes: north_star.build_lanes.map((l) => l.lane) } });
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

export async function choose(b: { gate_id?: string; choice?: string; target?: string | null; reason?: string | null; why?: unknown; exploration?: boolean; upside?: string | null; by?: string; interaction_id?: string | null; dry_run?: boolean }, db: Queryable = { query } as Queryable): Promise<Row> {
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
  const upside = str(b.upside, 1000) || null;
  const v = judgeChoice(g, { choice: str(b.choice, 20), target: b.target, reason: b.reason, by, why: parsed.why, why_required: whyRequired, exploration, upside });
  if (!v.ok) {
    if (!b.dry_run) {
      await db.query(`UPDATE engine_build_gates SET attempts = attempts || $2::jsonb, updated_at = now() WHERE gate_id = $1`, [gate_id, JSON.stringify([{ at: new Date().toISOString(), by, choice: str(b.choice, 20), target: str(b.target, 80) || null, refused: v.reason }])]);
      await event('build_gate_refused', gate_id, by, { choice: str(b.choice, 20), reason: v.reason });
    }
    return { ok: false, gate_id, accepted: false, reason: v.reason, message: v.message, ...(v.reason === 'why_required' ? { why_template: WHY_TEMPLATE, why_missing_parts: parsed.missing, north_star: ns.proposal ?? null } : {}), ...(b.dry_run ? { dry_run: true } : {}) };
  }
  const choice = str(b.choice, 20) as Choice;
  const target = choice === 'new' ? null : str(b.target, 80);
  const status = choice === 'use_existing' ? 'reused' : 'accepted';
  const whyMissing = whyAsked && !parsed.why;
  const reasonText = str(b.reason, 2000) || (parsed.why ? whyText(parsed.why) : '') || null;
  if (b.dry_run) return { ok: true, dry_run: true, gate_id, would: { choice, target, status, exempt: v.exempt, why: parsed.why, why_missing: whyMissing, exploration }, ...(v.warning ? { warning: v.warning } : {}) };
  const done = await db.query<Row>(
    `UPDATE engine_build_gates SET choice = $2, choice_target = $3, choice_reason = $4, choice_by = $5, exempt = $6, status = $7, chosen_at = now(),
            interaction_id = coalesce($8, interaction_id), why = $9::jsonb, why_missing = $10, exploration = $11, upside = $12, updated_at = now()
      WHERE gate_id = $1 AND status = 'awaiting_choice' RETURNING *`,
    [gate_id, choice, target, reasonText, by, v.exempt, status, str(b.interaction_id, 80) || null, parsed.why ? JSON.stringify(parsed.why) : null, whyMissing, exploration, exploration ? upside : null],
  );
  if (!done.rows[0]) throw new GateError(409, 'already_chosen', `${gate_id} was chosen on a moment ago.`);
  const thread = null;
  if (target) await trust.vote({ pattern_id: target, kind: 'up', reason: choice, voter: by, thread, source_ref: `${gate_id}:choice` });
  // An exploration build is a different track: going ahead over a match is not a vote against it.
  if (choice === 'new' && !exploration) for (const m of g.matches.filter((x) => x.score >= RULE.strong)) await trust.vote({ pattern_id: m.id, kind: 'down', reason: 'overridden', voter: by, thread, source_ref: `${gate_id}:choice` });
  await event('build_gate_chosen', gate_id, by, { choice, target, exempt: v.exempt, in_scope: row.in_scope, aligned: ns.aligned ?? null, why: parsed.why, why_missing: whyMissing, exploration, upside: exploration ? upside : null });
  const notes = [v.warning, whyMissing ? 'The WHY was asked for and not given (Genie\'s chat app has no box for it yet): recorded as missing.' : null].filter(Boolean).join(' ');
  return { ok: true, gate_id, accepted: true, choice, target, exempt: v.exempt, status, why: parsed.why, why_missing: whyMissing, exploration, ...(notes ? { warning: notes } : {}), next: row.in_scope ? 'In scope: record used or not used (record_build_outcome) before this build is marked done.' : 'Record used or not used when the build is finished.' };
}

export async function outcome(b: { gate_id?: string; used?: unknown; reason?: string | null; by?: string; interaction_id?: string | null; dry_run?: boolean }, db: Queryable = { query } as Queryable): Promise<Row> {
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
  if (b.dry_run) return { ok: true, dry_run: true, gate_id, would: { outcome: out, reason: reason || null } };
  await db.query(
    `UPDATE engine_build_gates SET outcome = $2, outcome_reason = $3, outcome_by = $4, outcome_at = now(), status = 'done',
            interaction_id = coalesce($5, interaction_id), updated_at = now() WHERE gate_id = $1 AND outcome IS NULL`,
    [gate_id, out, reason || null, by, str(b.interaction_id, 80) || null],
  );
  // What was recommended: the record the build chose to build on, else the strongest match shown.
  const recommended = str(row.choice_target, 80) || matchesOf(row).sort((a, c) => c.score - a.score)[0]?.id || null;
  if (recommended) await trust.vote({ pattern_id: recommended, kind: b.used ? 'up' : 'down', reason: b.used ? 'used' : 'not_useful', voter: by, thread: null, source_ref: `${gate_id}:outcome` });
  await event('build_gate_outcome', gate_id, by, { outcome: out, reason: reason || null, recommended });
  return { ok: true, gate_id, outcome: out, status: 'done', trust_vote_on: recommended };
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
  if (g) return doneBlockers({ in_scope: g.in_scope === true, status: String(g.status), outcome: (g.outcome as string | null) ?? null });
  const at = Date.parse(String(h.queued_at ?? h.received_at ?? ''));
  if (Number.isNaN(at) || at < Date.parse(RULE.effective)) return [];
  const scope = inGenieBuilderScope({ text: h.plan_summary, build_ref: h.build_ref, income_board_ids: await incomeBoardIds(db) });
  return scope.in_scope ? [`it is in Jason's mandatory scope (${scope.why.join('; ')}) and did not start through the start-a-build gate (start_build)`] : [];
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
            count(*) FILTER (WHERE choice IS NOT NULL AND status <> 'logged')::int AS chosen
       FROM engine_build_gates`,
  );
  const choices = await db.query<{ choice: string; n: number }>(`SELECT choice, count(*)::int AS n FROM engine_build_gates WHERE choice IS NOT NULL GROUP BY 1`);
  const surfaces = await db.query<{ surface: string; n: number }>(`SELECT surface, count(*)::int AS n FROM engine_build_gates GROUP BY 1`);
  const rows = await db.query<Row>(
    `SELECT gate_id, surface, requester, build_ref, in_scope, scope_why, top_score, strong, status, choice, choice_target, choice_reason, choice_by, exempt,
            attempts, outcome, outcome_reason, interaction_id, matches, north_star, why, why_missing, exploration, upside, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM engine_build_gates ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  const sum = (s.rows[0] ?? {}) as Record<string, number>;
  const share = sum.chosen ? Math.round((sum.exploration / sum.chosen) * 1000) / 10 : null;
  return {
    exploration_track: { builds: sum.exploration ?? 0, of_chosen: sum.chosen ?? 0, share_pct: share, target_pct: RULE.exploration_target.map((x) => x * 100), note: share === null ? 'No build has a choice yet.' : share < RULE.exploration_target[0] * 100 ? 'Under Jason\'s 5 to 10%.' : share > RULE.exploration_target[1] * 100 ? 'Over Jason\'s 5 to 10%.' : 'Inside Jason\'s 5 to 10%.' },
    what: 'The start-a-build gate (2 Dec 2026): every build starts here. The reuse check runs first and every match is stored with its score; the builder\'s choice (new, extend, fork, use_existing) is logged before the work; at 70% or more "new" is refused unless it extends or forks with a reason or Destiny or Jason exempt it; a build in Jason\'s mandatory scope needs its used / not used answer before it is done. Each gate also carries North Star\'s counter-proposal (aligned with a top-3 lane, or not), the WHY in three parts where the build did not follow it, and the exploration flag.',
    threshold: RULE.strong,
    summary: { ...(s.rows[0] ?? {}), by_choice: Object.fromEntries(choices.rows.map((x) => [x.choice, x.n])), by_surface: Object.fromEntries(surfaces.rows.map((x) => [x.surface, x.n])) },
    gates: rows.rows,
  };
}
