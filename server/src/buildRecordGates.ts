/**
 * Two gates on the records that open new work (5 Dec 2026, Destiny — LOOP-1796309798841-7UTG; Jason in C0ASMPYQLG3
 * 1794986400.960859). Both run inside create_record and update_record (the dashboard rail every agent and the
 * connector write through), before the Tools Router guards, and refuse with nothing written.
 *
 * EDVU, "check before build" (BG-1796309018686-EDVU, SOP 284d1972 "approve with constraints"): a new loop or
 * commercial card that is build work (software or hardware) opens only with
 *   - reuse_check: filled here by the server from reuseCheck.check on the record's own text, never typed;
 *   - build_choice: new, extend, fork or use_existing;
 *   - extends_pattern: the id it extends (required for extend, fork and use_existing);
 *   - net_new_reason: why it is not a duplicate of the matches (required for new);
 *   - commercial_job: the revenue path or BHA objective it serves (every build);
 *   - scope: software or hardware.
 * At a word match of 70% or more, "new" is refused unless it extends or forks a match, or Destiny or Jason write an
 * exemption (edvu_exemption). Work that is not a build (a follow-up, a decision, a question) says so in
 * not_a_build with a reason, which is kept on the record; a record whose text reads as a build and sets none of
 * this is refused.
 *
 * WRY3, P1 "this slips" (BG-1796308632461-WRY3, SOP a57e913f): a VFARM_P1 loop (its text names P1, P1.0 or
 * Pilot 1, or it carries p1: true) that is created, or reassigned (a new assignee or working_builder), must set
 * this_slips: the existing LOOP- or TASK- that slips if no second pair of hands is added, held and not this loop,
 * or "nothing slips: <why>". No backfill: an update that does not reassign is never gated.
 *
 * RXRS, P1 needs a milestone (22 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797908384.025509): a P1 loop that is created,
 * made P1, reassigned, started or closed must sit under a live milestone with one owner, one date and a proof
 * condition: already linked to it, or named in milestone_id, which links it. Without one it is refused
 * p1_loop_needs_milestone. A note, a date or any other edit is never gated. Destiny or Jason may write
 * milestone_exemption with a reason. A loop they took off P1 (p1: false on the record) is not P1 here.
 *
 * Every refusal writes one engine event (edvu_build_blocked, p1_this_slips_blocked, p1_milestone_blocked) so the first blocked attempts
 * can be read, as Jason asked. The rules are pure functions; only the reuse check and the id lookup read the
 * database.
 */
import { query } from './pg';
import * as reuse from './reuseCheck';
import * as engineEvents from './engineEvents';
import * as milestones from './milestones';
import * as usMains from './usMainsGuard';
import * as usMainsLabels from './usMainsLabels';
import type { Check } from './writeGuards';

export const RULE = {
  strong: 0.7,
  net_new_min: 20,
  commercial_min: 10,
  not_a_build_min: 15,
  exemption_min: 10,
  nothing_slips_min: 20,
} as const;
export const CHOICES = ['new', 'extend', 'fork', 'use_existing'] as const;
export const SCOPES = ['software', 'hardware'] as const;
const APPROVERS = ['U0AEW3TBYH1', 'U0A9V97949F'];

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

export interface GateRefusal { ok: false; gate: 'EDVU' | 'WRY3' | 'RXRS' | 'COOLER' | 'US_MAINS'; reason: string; message: string; missing?: string[] }
export type GateResult = { ok: true; fields: Record<string, unknown>; checks: Array<Check>; attach?: string | null } | GateRefusal;

const BUILD_WORDS = /\b(build|builds|building|implement\w*|wire|wiring|integrat\w*|automat\w*|ship|deploy\w*|develop\w*|prototyp\w*|refactor\w*|migrat\w*|firmware|pcb|fabricat\w*|assembl\w*|3d[- ]?print\w*|new (?:tool|route|endpoint|page|tab|workflow|gate|feature|agent|service|table|migration)s?)\b/i;
/** Pure: does a record's text read as build work? */
export function readsAsBuild(text: string): boolean {
  return BUILD_WORDS.test(text);
}

const P1_WORDS = /(?:\bP1(?:\.0)?\b|\bPilot[ -]?1\b|\bVFARM_P1\b)/i;
/** Pure: has somebody set this loop P1 (Priority or p1), whatever its words say? */
export function isMarkedP1(fields: Record<string, unknown>): boolean {
  if (fields.p1 === true || str(fields.p1).toLowerCase() === 'true') return true;
  return str(fields.Priority).toUpperCase() === 'P1';
}

/** Pure: is this a VFARM_P1 loop? */
export function isP1(fields: Record<string, unknown>): boolean {
  if (isMarkedP1(fields)) return true;
  return P1_WORDS.test(`${str(fields.What)} ${str(fields.lane_tag)}`);
}

const ID_RE = /\b(LOOP-\d{10,}-[A-Z0-9]{4}|BP-[A-Z0-9]+(?:-[A-Z0-9]+)*|CAND-\d{10,}-[A-Z0-9]{4}|TASK-[A-Z0-9-]{4,}|CODEX-\d{8}-[a-z0-9-]+|CARD-\d{10,}-[A-Z0-9]{4}|[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)\b/;

/** The text EDVU judges: the loop's What, or a card's name and problem. */
export function workText(kind: string, f: Record<string, unknown>): string {
  if (kind === 'loops') return str(f.What);
  return [f.opportunity_title, f.problem, f.description].map(str).filter(Boolean).join(' ');
}

/**
 * Pure EDVU judgement over the fields sent and the server's reuse result (topScore over word matches only, so a
 * record naming its own parent by id is not a "duplicate" of it).
 */
export function judgeEdvu(f: Record<string, unknown>, topScore: number, requester: string): { ok: true; build: boolean } | GateRefusal {
  const notBuild = str(f.not_a_build);
  const choice = str(f.build_choice).toLowerCase();
  const declared = Boolean(choice || str(f.commercial_job) || str(f.scope));
  if (notBuild && !declared) {
    if (notBuild.length < RULE.not_a_build_min) return { ok: false, gate: 'EDVU', reason: 'not_a_build_reason_short', message: `not_a_build needs a reason of at least ${RULE.not_a_build_min} characters saying why this is not build work.` };
    return { ok: true, build: false };
  }
  const missing: string[] = [];
  if (!(CHOICES as readonly string[]).includes(choice)) missing.push('build_choice (new, extend, fork or use_existing)');
  if (choice && choice !== 'new' && !ID_RE.test(str(f.extends_pattern))) missing.push('extends_pattern (the id of the pattern, SOP, loop or card it extends)');
  if (choice === 'new' && str(f.net_new_reason).length < RULE.net_new_min) missing.push(`net_new_reason (why this is not a duplicate, ${RULE.net_new_min}+ characters)`);
  if (str(f.commercial_job).length < RULE.commercial_min) missing.push(`commercial_job (the revenue path or BHA objective it serves, ${RULE.commercial_min}+ characters)`);
  if (!(SCOPES as readonly string[]).includes(str(f.scope).toLowerCase())) missing.push('scope (software or hardware)');
  if (missing.length) {
    return {
      ok: false,
      gate: 'EDVU',
      reason: 'edvu_fields_missing',
      missing,
      message: `Check before build (EDVU): this record reads as new build work and does not open without ${missing.join('; ')}. If it is not build work, set not_a_build with the reason. Nothing was written.`,
    };
  }
  if (choice === 'new' && topScore >= RULE.strong) {
    const ex = str(f.edvu_exemption);
    if (!(ex.length >= RULE.exemption_min && APPROVERS.includes(requester))) {
      return {
        ok: false,
        gate: 'EDVU',
        reason: 'edvu_strong_match',
        message: `Check before build (EDVU): the reuse check found existing work at ${Math.round(topScore * 100)}%, so "new" is refused. Extend or fork that match (build_choice extend or fork with extends_pattern), use it, or have Destiny or Jason write edvu_exemption. Nothing was written.`,
      };
    }
  }
  return { ok: true, build: true };
}

/** Pure WRY3 judgement: is this_slips present and well-formed? (The id is checked as held separately.) */
export function judgeThisSlips(v: unknown, selfId: string): { ok: true; slips: string | null } | GateRefusal {
  const t = str(v);
  if (/^nothing slips\b/i.test(t)) {
    if (t.length < RULE.nothing_slips_min + 'nothing slips'.length) return { ok: false, gate: 'WRY3', reason: 'this_slips_reason_short', message: `"nothing slips" needs the reason: why the builder has the hands for this without anything moving (${RULE.nothing_slips_min}+ characters).` };
    return { ok: true, slips: null };
  }
  const m = t.match(/\b(LOOP-\d{10,}-[A-Z0-9]{4}|TASK-[A-Z0-9-]{4,})\b/);
  if (!m) {
    return {
      ok: false,
      gate: 'WRY3',
      reason: 'this_slips_missing',
      message: 'P1 capacity (SOP a57e913f, WRY3): new or reassigned P1 work must set this_slips, the existing LOOP- or TASK- that slips if no second pair of hands is added, or "nothing slips: <why>". Nothing was written.',
    };
  }
  if (selfId && m[1] === selfId) return { ok: false, gate: 'WRY3', reason: 'this_slips_self', message: 'this_slips names this same loop; name the existing item that moves if this one is taken on.' };
  return { ok: true, slips: m[1] };
}

/** Pure: is this update a new P1 assignment? */
export function reassigns(before: Record<string, unknown>, change: Record<string, unknown>): boolean {
  for (const k of ['Assignee Slack User ID', 'working_builder']) {
    if (k in change && str(change[k]) && str(change[k]) !== str(before[k])) return true;
  }
  return false;
}

/** Pure: does the milestone rule treat this loop as P1? p1: false counts only once it is on the record, or from Destiny or Jason. */
export function needsMilestone(before: Record<string, unknown> | null, after: Record<string, unknown>, requester: string): boolean {
  const off = (f: Record<string, unknown> | null) => f !== null && (f.p1 === false || str(f.p1).toLowerCase() === 'false');
  if (off(after) && (off(before) || APPROVERS.includes(requester))) return false;
  return isP1(after);
}

/** Pure: the update that the milestone rule gates, in words, or null. */
export function milestoneMoment(before: Record<string, unknown>, change: Record<string, unknown>): string | null {
  const after = { ...before, ...change };
  if (!isP1(before) && isP1(after)) return 'made P1';
  if (reassigns(before, change)) return 'reassigned';
  const to = str(change.Status);
  if (to && to !== str(before.Status) && (to === 'In Progress' || to === 'Closed')) return to === 'Closed' ? 'closed' : 'started';
  return null;
}

const MS_HOW = 'Link it to one with link_milestone, or send milestone_id (MS-...) in this same call. If none fits, read propose_milestone_dates for a default date and make one with create_milestone (one owner, one date, a proof_condition). Destiny or Jason can write milestone_exemption with a reason instead. Nothing was written.';

/** Pure: may this P1 loop go ahead, given the milestones it is linked to and the one it names? */
export function judgeMilestone(
  loop: string, how: string, fields: Record<string, unknown>, sentExemption: unknown, requester: string,
  linked: milestones.Milestone[], named: { id: string; row: milestones.Milestone | null } | null,
): { ok: true; note: string; attach: string | null } | GateRefusal {
  const refuse = (why: string): GateRefusal => ({ ok: false, gate: 'RXRS', reason: 'p1_loop_needs_milestone', message: `${loop || 'This loop'} is P1 and cannot be ${how} without a milestone: ${why}. ${MS_HOW}` });
  const ex = str(sentExemption);
  if (ex) {
    if (APPROVERS.includes(requester) && ex.length >= RULE.exemption_min) return { ok: true, note: `exemption by ${requester}: ${ex.slice(0, 120)}`, attach: null };
    return refuse(`only Destiny or Jason can write milestone_exemption, with a reason of ${RULE.exemption_min}+ characters`);
  }
  if (named) {
    if (!named.row) return refuse(`${named.id} is not a milestone on record`);
    const no = milestones.cannotStand(named.row);
    return no ? refuse(no) : { ok: true, note: `${how} under ${named.id}`, attach: named.id };
  }
  const good = linked.find((m) => !milestones.cannotStand(m));
  if (good) return { ok: true, note: `${how} under ${good.milestone_id}`, attach: null };
  if (str(fields.milestone_exemption)) return { ok: true, note: 'exempted earlier by Destiny or Jason', attach: null };
  return refuse(linked.length ? linked.map((m) => milestones.cannotStand(m)).join('; ') : 'none is linked to it');
}

async function milestoneCheck(loop: string, how: string, fields: Record<string, unknown>, sent: Record<string, unknown>, requester: string, opts: { dry_run?: boolean }): Promise<{ ok: true; check: Check; attach: string | null } | GateRefusal> {
  const id = str(sent.milestone_id);
  const [linked, row] = await Promise.all([loop ? milestones.forLoop(loop) : [], id ? milestones.get(id) : null]);
  const j = judgeMilestone(loop, how, fields, sent.milestone_exemption, requester, linked, id ? { id, row } : null);
  if (!j.ok) {
    if (!opts.dry_run) await blocked('p1_milestone_blocked', j, loop || 'new-loop', requester, { how });
    return j;
  }
  return { ok: true, check: { guard: 'rxrs_p1_milestone', result: 'pass', note: j.note }, attach: j.attach };
}

async function held(id: string): Promise<boolean> {
  if (id.startsWith('TASK-')) {
    const r = await query(`SELECT 1 FROM engine_lane_backlog WHERE natural_id = $1 LIMIT 1`, [id]);
    return r.rows.length > 0;
  }
  const r = await query(`SELECT 1 FROM engine_loops WHERE natural_id = $1 LIMIT 1`, [id]);
  return r.rows.length > 0;
}

async function openP1For(assignee: string): Promise<number | null> {
  if (!assignee) return null;
  try {
    const r = await query<{ n: string }>(
      `SELECT count(*) n FROM (SELECT DISTINCT ON (natural_id) fields FROM engine_loops WHERE natural_id IS NOT NULL ORDER BY natural_id, updated_at DESC) l
        WHERE l.fields->>'Status' IN ('Open','In Progress') AND (l.fields->>'Assignee Slack User ID' = $1 OR l.fields->>'working_builder' = $1)
          AND (l.fields->>'What' ~* '(\\mP1(\\.0)?\\M|pilot[ -]?1)' OR l.fields->>'p1' = 'true' OR upper(l.fields->>'Priority') = 'P1')`,
      [assignee],
    );
    return Number(r.rows[0]?.n ?? 0);
  } catch {
    return null;
  }
}

async function blocked(type: string, r: GateRefusal, subject: string, requester: string, extra: Record<string, unknown>): Promise<void> {
  await engineEvents
    .record({ event_type: type, subject_id: subject || 'new-record', lane: 'GENIE', actor: requester || 'unknown', source_ref: 'mcp:create_record/update_record', detail: { gate: r.gate, reason: r.reason, message: r.message, missing: r.missing ?? [], ...extra } })
    .catch((e) => console.error(`[buildRecordGates] could not record ${type}: ${e instanceof Error ? e.message : e}`));
}

/**
 * The cooler run gate (29 Dec 2026; Jason in C0ASMPYQLG3 1798553482.497169, SOP 25a30fe7, LOOP-1798553594889-8QO8):
 * a loop that approves or runs a 24-hour or direct-mains cooler run opens, is reworded or starts only when the run
 * meets the four conditions, each named on the record. A direct-mains run is refused outright. There is no
 * exemption: the rule changes only by Jason's DECISION SAFETY_RULE_CHANGE, which is an edit here.
 * Reads the loop's words only, so a loop that words the run some other way is not caught.
 */
const COOLER_RULE_LOOP = 'LOOP-1798553594889-8QO8';
const RUN_KIND = String.raw`(?:24[- ]?(?:h|hr|hrs|hour)s?\b|direct[- ](?:on[- ])?mains|mains[- ]direct)`;
const DIRECT_MAINS = /\bdirect[- ](?:on[- ])?mains\b|\bmains[- ]direct\b|\bdirectly (?:on|from|to) (?:the )?mains\b|\bon mains\b/i;
/** A sentence that forbids the run is not a request for it. */
const FORBIDS = new RegExp(String.raw`\b(?:no|never|block(?:s|ed|ing)?|refuse[sd]?|reject(?:s|ed)?)\s+(?:(?:a|an|any|the|every)\s+)?(?:approve[ -]+)?['"]?(?:${RUN_KIND}|cooler[ -](?:run|trial))[^.;]*|\bnot (?:approved|allowed|permitted)\b`, 'i');

/** Pure: what kind of cooler run a loop's text asks for, or null. */
export function coolerRunAsked(text: string): { direct: boolean } | null {
  const said = text.split(/(?<=[.;!?])\s+/).filter((t) => !FORBIDS.test(t)).join(' ');
  if (!/\bcooler\b/i.test(said) || !/\b(?:run|runs|running|trial|soak)\b/i.test(said)) return null;
  const direct = DIRECT_MAINS.test(said);
  const long = new RegExp(String.raw`\b24[- ]?(?:h|hr|hrs|hour)s?\b`, 'i').test(said);
  const approving = /\bapprov\w*[^.;]{0,30}\bcooler\b[^.;]{0,20}\b(?:run|trial)\b/i.test(said);
  return direct || long || approving ? { direct } : null;
}

const PROOF_REF = /https?:\/\/\S+|\b(?:EV-\d{10,}-[A-Z0-9]{4}|MS-\d{10,}-[A-Z0-9]{4})\b/;

/** Pure: may a loop with these fields ask for this cooler run? */
export function judgeCoolerRun(f: Record<string, unknown>): { ok: true; asked: boolean } | GateRefusal {
  const run = coolerRunAsked(str(f.What));
  if (!run) return { ok: true, asked: false };
  const missing: string[] = [];
  if (!PROOF_REF.test(str(f.cooler_f2_f3))) missing.push('cooler_f2_f3 (link or EV id showing F2 and F3 fitted on CAB-02)');
  if (!PROOF_REF.test(str(f.cooler_low_test))) missing.push('cooler_low_test (link or EV id of the LOW test passed on the fused board)');
  if (!/^(?:bench\b|approved rack\b)/i.test(str(f.cooler_board_location))) missing.push('cooler_board_location ("bench" or "approved rack: ...")');
  if (run.direct || !/^yes\b/i.test(str(f.cooler_cutoff_in_path))) missing.push('cooler_cutoff_in_path ("yes": the tank-low cut-off switches this run)');
  if (!missing.length) return { ok: true, asked: true };
  return {
    ok: false,
    gate: 'COOLER',
    reason: run.direct ? 'cooler_direct_mains_refused' : 'cooler_run_conditions_unmet',
    missing,
    message: `Cooler safety rule (SOP 25a30fe7, ${COOLER_RULE_LOOP}): ${run.direct ? 'a direct-mains cooler run is not permitted, the tank-low cut-off must be in the path. ' : ''}This cooler run does not open without ${missing.join('; ')}. Only Jason's DECISION SAFETY_RULE_CHANGE changes this rule. Nothing was written.`,
  };
}

async function coolerCheck(fields: Record<string, unknown>, loop: string, requester: string, opts: { dry_run?: boolean }): Promise<{ ok: true; check: Check | null } | GateRefusal> {
  const j = judgeCoolerRun(fields);
  if (!j.ok) {
    if (!opts.dry_run) await blocked('cooler_run_blocked', j, loop || 'new-loop', requester, { text: str(fields.What).slice(0, 300) });
    return j;
  }
  return { ok: true, check: j.asked ? { guard: 'cooler_run_rule', result: 'pass', note: 'the four cooler conditions are named on the loop' } : null };
}

async function mainsPartsCheck(before: Record<string, unknown> | null, change: Record<string, unknown>, loop: string, requester: string, opts: { dry_run?: boolean }): Promise<{ ok: true; check: Check | null } | GateRefusal> {
  if (!(usMains.FIELD in change) && !(loop === usMains.GATE_LOOP && str(change.Status) === 'Closed')) return { ok: true, check: null };
  let gate = before;
  if (loop !== usMains.GATE_LOOP) {
    const r = await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [usMains.GATE_LOOP]);
    gate = r.rows[0]?.fields ?? null;
  }
  const v = usMains.judge(loop, before, change, gate);
  if (!v.ok) {
    const refusal: GateRefusal = { ok: false, gate: 'US_MAINS', reason: v.reason, message: v.message, missing: v.problems };
    if (!opts.dry_run) await blocked('us_mains_blocked', refusal, loop || 'new-loop', requester, {});
    return refusal;
  }
  return { ok: true, check: v.asked ? { guard: 'us_mains_guard', result: 'pass', note: v.note } : null };
}

/** Who buys and receives first (usMainsGuard.ts), then the label photos (usMainsLabels.ts). */
async function mainsCheck(before: Record<string, unknown> | null, change: Record<string, unknown>, loop: string, requester: string, opts: { dry_run?: boolean }): Promise<{ ok: true; check: Check | null } | GateRefusal> {
  const parts = await mainsPartsCheck(before, change, loop, requester, opts);
  if (!parts.ok) return parts;
  const labels = await usMainsLabels.check(loop, before, change);
  if (labels.ok) return parts;
  const refusal: GateRefusal = { ok: false, gate: 'US_MAINS', reason: labels.reason, message: labels.message, missing: labels.problems };
  if (!opts.dry_run) await blocked('us_mains_blocked', refusal, loop || 'new-loop', requester, {});
  return refusal;
}

/** On create_record (loops, commercial). Returns the fields to write (reuse_check added) or a refusal. */
export async function onCreate(kind: string, fields: Record<string, unknown>, requester: string, opts: { dry_run?: boolean } = {}): Promise<GateResult> {
  const checks: Array<Check> = [];
  let attach: string | null = null;
  const out = { ...fields };
  if (kind !== 'loops' && kind !== 'commercial') return { ok: true, fields: out, checks };
  if (kind === 'loops') {
    const c = await coolerCheck(out, str(out.loop_id), requester, opts);
    if (!c.ok) return c;
    if (c.check) checks.push(c.check);
    const m = await mainsCheck(null, out, str(out.loop_id), requester, opts);
    if (!m.ok) return m;
    if (m.check) checks.push(m.check);
  }
  const text = workText(kind, out);
  const declared = Boolean(str(out.build_choice) || str(out.commercial_job) || str(out.scope));
  if (readsAsBuild(text) || declared || str(out.not_a_build)) {
    let top = 0;
    if (!str(out.not_a_build) || declared) {
      const v = await reuse.check({ text, source_ref: 'create_record' }).catch((e) => ({ ok: true as const, ran: false, reason: e instanceof Error ? e.message : String(e), matches: [] as reuse.Match[], steps: [], choices: ['reuse', 'extend', 'go_ahead'] as reuse.Verdict['choices'], summary: '' }));
      top = Math.max(0, ...v.matches.filter((m) => m.how === 'words').map((m) => m.score));
      out.reuse_check = { ran: v.ran, ...(v.ran ? {} : { reason: v.reason }), top_score: Math.round(top * 100) / 100, matches: v.matches.map((m) => ({ id: m.id, kind: m.kind, score: Math.round(m.score * 100) / 100, how: m.how })), at: new Date().toISOString() };
    }
    const j = judgeEdvu(out, top, requester);
    if (!j.ok) {
      if (!opts.dry_run) await blocked('edvu_build_blocked', j, kind, requester, { kind, text: text.slice(0, 300), reuse_top: top });
      return j;
    }
    if (j.build) {
      out.build_choice = str(out.build_choice).toLowerCase();
      out.scope = str(out.scope).toLowerCase();
      checks.push({ guard: 'edvu_check_before_build', result: 'pass', note: `${out.build_choice}, reuse top ${Math.round(top * 100)}%${str(out.edvu_exemption) ? ', exemption by ' + requester : ''}` });
    } else checks.push({ guard: 'edvu_check_before_build', result: 'skipped', note: `not a build: ${str(out.not_a_build)}` });
  } else checks.push({ guard: 'edvu_check_before_build', result: 'skipped', note: 'the text does not read as build work' });

  if (kind === 'loops' && isP1(out)) {
    const r = await p1Check(out, '', requester, opts, 'created');
    if (!r.ok) return r;
    checks.push(r.check);
  }
  if (kind === 'loops' && needsMilestone(null, out, requester)) {
    const m = await milestoneCheck(str(out.loop_id), 'opened', out, out, requester, opts);
    if (!m.ok) return m;
    checks.push(m.check);
    attach = m.attach;
  }
  return { ok: true, fields: out, checks, attach };
}

async function p1Check(fields: Record<string, unknown>, selfId: string, requester: string, opts: { dry_run?: boolean }, how: string): Promise<{ ok: true; check: Check } | GateRefusal> {
  const assignee = str(fields.working_builder) || str(fields['Assignee Slack User ID']);
  const j = judgeThisSlips(fields.this_slips, selfId);
  let refusal: GateRefusal | null = j.ok ? null : j;
  if (j.ok && j.slips && !(await held(j.slips))) refusal = { ok: false, gate: 'WRY3', reason: 'this_slips_not_found', message: `this_slips names ${j.slips}, which is not held. Name an existing LOOP- or TASK-.` };
  if (refusal) {
    const load = await openP1For(assignee);
    if (load !== null) refusal = { ...refusal, message: `${refusal.message} Capacity context: ${assignee} already holds ${load} open P1 loop(s).` };
    if (!opts.dry_run) await blocked('p1_this_slips_blocked', refusal, selfId || 'new-loop', requester, { assignee, how, open_p1: load });
    return refusal;
  }
  return { ok: true, check: { guard: 'wry3_p1_this_slips', result: 'pass', note: `${how}: ${str(fields.this_slips).slice(0, 120)}` } };
}

/** On update_record of a loop: this_slips when a P1 loop is reassigned or made P1; a milestone then and when it is started or closed. */
export async function onUpdate(kind: string, before: Record<string, unknown>, change: Record<string, unknown>, selfId: string, requester: string, opts: { dry_run?: boolean } = {}): Promise<{ ok: true; checks: Check[]; attach: string | null } | GateRefusal> {
  const checks: Check[] = [];
  let attach: string | null = null;
  if (kind !== 'loops') return { ok: true, checks, attach };
  const after: Record<string, unknown> = { ...before, ...change };
  const mains = await mainsCheck(before, change, selfId, requester, opts);
  if (!mains.ok) return mains;
  if (mains.check) checks.push(mains.check);
  const reworded = 'What' in change && str(change.What) !== str(before.What);
  const started = str(change.Status) === 'In Progress' && str(before.Status) !== 'In Progress';
  if (selfId !== COOLER_RULE_LOOP && (reworded || started)) {
    const c = await coolerCheck(after, selfId, requester, opts);
    if (!c.ok) return c;
    if (c.check) checks.push(c.check);
  }
  if (!isP1(after)) return { ok: true, checks, attach };
  const becameP1 = !isP1(before);
  if (reassigns(before, change) || becameP1) {
    const slips = 'this_slips' in change ? change.this_slips : undefined;
    const r = await p1Check({ ...after, this_slips: slips }, selfId, requester, opts, becameP1 ? 'made P1' : 'reassigned');
    if (!r.ok) return r;
    checks.push(r.check);
  }
  const how = needsMilestone(before, after, requester) ? milestoneMoment(before, change) : null;
  if (how || str(change.milestone_id) || str(change.milestone_exemption)) {
    const m = await milestoneCheck(selfId, how ?? 'changed', before, change, requester, opts);
    if (!m.ok) return m;
    checks.push(m.check);
    attach = m.attach;
  }
  return { ok: true, checks, attach };
}


/**
 * The log door (5 Dec 2026, Destiny). Loops made from builders' session logs come in through
 * POST /api/engine/loops, not the MCP rail, and never carry the check-before-build fields, so refusing them would
 * drop every log's loops. Instead a new log loop that reads as build work and declares nothing is tagged
 * `check_before_build: missing` (a new field name) and one `edvu_build_flagged` event is written, so it is visible
 * and owed, never silent. Pure: decides only; the caller writes.
 */
export function flagFromLog(f: Record<string, unknown>): Record<string, unknown> | null {
  if (str(f.build_choice) || str(f.not_a_build) || str(f.check_before_build)) return null;
  if (!readsAsBuild(workText('loops', f))) return null;
  return { ...f, check_before_build: 'missing', check_before_build_note: 'Opened from a session log with no check-before-build fields (build_choice, extends_pattern or net_new_reason, commercial_job, scope). The owner adds them on the loop.' };
}

export async function flaggedEvent(loopId: string, f: Record<string, unknown>): Promise<void> {
  await engineEvents
    .record({ event_type: 'edvu_build_flagged', subject_id: loopId || 'new-loop', lane: 'GENIE', actor: str(f['Raised By']) || 'session log', source_ref: '/api/engine/loops', detail: { text: workText('loops', f).slice(0, 300), assignee: str(f['Assignee Slack User ID']) } })
    .catch((e) => console.error(`[buildRecordGates] could not record edvu_build_flagged: ${e instanceof Error ? e.message : e}`));
}
