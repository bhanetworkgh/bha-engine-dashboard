/**
 * The P1 build debrief (25 Dec 2026, Destiny; Jason approved the shape and the storage in C0ASMPYQLG3
 * 1798160434.086219; LOOP-1796999749131-8KZ0, SOP a478ab43). One JSON on the build gate (`debrief.structured`) and one
 * evidence record holding the same text, linked by proposal_ref. `checkDebrief` is pure and names everything missing.
 *
 * A P1 gate (`needsDebrief`) cannot be answered or marked production without one. The builder's own answer (adopted, why
 * and a 1 to 5 rating) is written onto it by record_build_outcome, never by whoever wrote the plan.
 *
 * The Self-Improvement Twin's read is `scan`: once each weekday it reads the last 7 days and opens a task in the lane
 * backlog when the same fault repeats. It opens tasks and nothing else. DEBRIEF_SCAN=off stops it, =dry only plans.
 */
import * as evidence from './evidence';
import * as engineEvents from './engineEvents';
import * as timers from './timers';
import { query, type Queryable } from './pg';

type Row = Record<string, unknown>;

/** Genie's autonomy. A move needs Jason's logged decision naming SOP a478ab43, and the code that makes the level real. */
export const AUTONOMY = { level: 'L0', sop_id: 'a478ab43-d828-43ad-9aba-7234d373a653' } as const;

export const RULE = {
  effective: '2026-12-26T00:00:00Z',
  platforms: ['n8n', 'dashboard_code', 'github_pr', 'supabase', 'render', 'twilio', 'elevenlabs', 'vfarm', 'manual', 'other'],
  scan_every_ms: 30 * 60_000,
  scan_hour_utc: 8,
  scan_days: 7,
  /** Jason, 25 Dec: 3 in 7 days, at most 3 new proposals a week, defaults to adjust later. Two debriefs on one SOP gap. */
  repeats: 3,
  sop_repeats: 2,
  max_new_per_week: 3,
  quiet_days: 30,
  days_off: ['2026-12-25'],
} as const;

export class DebriefError extends Error {
  constructor(readonly reason: string, message: string, readonly missing: string[] = []) {
    super(message);
  }
}

export interface Source { id: string; read_at: string; used_for: string }
export interface Debrief {
  request: { asker: string; lane: string; thread: string };
  internal_sources_used: Source[];
  external_sources_used: Source[];
  options: Array<{ option: string; summary: string; reason: string }>;
  reuse_check: string;
  sop_gates: Array<{ sop: string; status: 'satisfied' | 'pending' | 'violated' | 'missing' | 'not_applicable'; note: string }>;
  plan: Array<{ step: string; role: string; window: string }>;
  automation_plan: Array<{ node: string; status: 'LIVE' | 'HYPOTHETICAL'; detail: string }>;
  proof_path: { evidence: string; proof_type: 'test_forced' | 'live_natural'; run_time: string; pass: string; fail: string };
  build_platform_choice: { chosen: string; why: string; alternates: Array<{ platform: string; why_not: string }>; gates_applied: string[]; reversibility: string };
  caveats: Array<{ text: string; owner: string }>;
  open_questions: Array<{ text: string; owner: string }>;
  autonomy_level: string;
  recommendation: { verdict: 'APPROVE' | 'REJECT' | 'DEFER'; because: string };
}
export interface Adoption { adopted: boolean; adoption_reason: string; rating: number; by: string; at: string }
export interface Stored extends Debrief { evidence_id: string | null; written_by: string; written_at: string; adoption: Adoption | null }

const s = (v: unknown, n = 2000): string => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const obj = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {});

/** Pure. The debrief as it is stored, or every missing or wrong field by name. */
export function checkDebrief(input: unknown): { ok: true; debrief: Debrief } | { ok: false; missing: string[] } {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return { ok: false, missing: ['debrief must be a JSON object'] }; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, missing: ['debrief must be a JSON object'] };
  const d = raw as Row;
  const missing: string[] = [];
  const need = (o: Row, key: string, path: string, n = 2000): string => {
    const v = s(o[key], n);
    if (!v) missing.push(`${path}.${key}`);
    return v;
  };
  const oneOf = <T extends string>(o: Row, key: string, path: string, allowed: readonly T[]): T => {
    const v = s(o[key], 60) as T;
    if (!allowed.includes(v)) missing.push(`${path}.${key} (one of ${allowed.join(', ')})`);
    return v;
  };
  /** A list. An empty one is an answer only where `min` is 0, and leaving it out never is. */
  const list = <T>(o: Row, key: string, min: number, each: (r: Row, path: string) => T, path = key): T[] => {
    const v = o[key];
    if (!Array.isArray(v)) { missing.push(`${path} (a list${min ? '' : ', [] when there is none'})`); return []; }
    if (v.length < min) missing.push(`${path} (at least ${min})`);
    return v.slice(0, 60).map((r, i) => each(obj(r), `${path}[${i}]`));
  };
  const source = (r: Row, p: string): Source => {
    const read_at = need(r, 'read_at', p, 40);
    if (read_at && !Number.isFinite(Date.parse(read_at))) missing.push(`${p}.read_at (a time)`);
    return { id: need(r, 'id', p, 400), read_at, used_for: need(r, 'used_for', p, 600) };
  };
  const owned = (r: Row, p: string) => ({ text: need(r, 'text', p), owner: need(r, 'owner', p, 80) });

  const rq = obj(d.request);
  const proof = obj(d.proof_path);
  const platform = obj(d.build_platform_choice);
  const rec = obj(d.recommendation);
  const debrief: Debrief = {
    request: { asker: need(rq, 'asker', 'request', 80), lane: need(rq, 'lane', 'request', 40), thread: need(rq, 'thread', 'request', 400) },
    internal_sources_used: list(d, 'internal_sources_used', 1, source),
    external_sources_used: list(d, 'external_sources_used', 0, source),
    options: list(d, 'options', 2, (r, p) => ({ option: need(r, 'option', p, 80), summary: need(r, 'summary', p), reason: need(r, 'reason', p) })),
    reuse_check: need(d, 'reuse_check', 'debrief'),
    sop_gates: list(d, 'sop_gates', 1, (r, p) => ({ sop: need(r, 'sop', p, 200), status: oneOf(r, 'status', p, ['satisfied', 'pending', 'violated', 'missing', 'not_applicable'] as const), note: s(r.note) })),
    plan: list(d, 'plan', 1, (r, p) => ({ step: need(r, 'step', p), role: need(r, 'role', p, 120), window: need(r, 'window', p, 120) })),
    automation_plan: list(d, 'automation_plan', 1, (r, p) => ({ node: need(r, 'node', p, 300), status: oneOf(r, 'status', p, ['LIVE', 'HYPOTHETICAL'] as const), detail: need(r, 'detail', p) })),
    proof_path: { evidence: need(proof, 'evidence', 'proof_path'), proof_type: oneOf(proof, 'proof_type', 'proof_path', ['test_forced', 'live_natural'] as const), run_time: need(proof, 'run_time', 'proof_path', 300), pass: need(proof, 'pass', 'proof_path'), fail: need(proof, 'fail', 'proof_path') },
    build_platform_choice: {
      chosen: oneOf(platform, 'chosen', 'build_platform_choice', RULE.platforms),
      why: need(platform, 'why', 'build_platform_choice'),
      alternates: list(platform, 'alternates', 1, (r, p) => ({ platform: need(r, 'platform', p, 80), why_not: need(r, 'why_not', p) }), 'build_platform_choice.alternates'),
      gates_applied: Array.isArray(platform.gates_applied) ? platform.gates_applied.map((x) => s(x, 200)).filter(Boolean) : [],
      reversibility: need(platform, 'reversibility', 'build_platform_choice'),
    },
    caveats: list(d, 'caveats', 0, owned),
    open_questions: list(d, 'open_questions', 0, owned),
    autonomy_level: s(d.autonomy_level, 10) || AUTONOMY.level,
    recommendation: { verdict: oneOf(rec, 'verdict', 'recommendation', ['APPROVE', 'REJECT', 'DEFER'] as const), because: need(rec, 'because', 'recommendation') },
  };
  if (!Array.isArray(platform.gates_applied) || !debrief.build_platform_choice.gates_applied.length) missing.push('build_platform_choice.gates_applied (at least 1)');
  if (debrief.autonomy_level !== AUTONOMY.level) missing.push(`autonomy_level (Genie is at ${AUTONOMY.level}, SOP a478ab43; a debrief cannot raise it)`);
  return missing.length ? { ok: false, missing: missing.slice(0, 40) } : { ok: true, debrief };
}

const P1_WORK = /\bP1(\.0)?\b|\bpilot[ -]?1\b|\bstage[ -]?1\b|\bsafety\b|\bcharge[ -](gate|path)\b|\bfront[ -]door\b|\bPY34\b/i;

/** Pure. Jason's P1 builds: Stage 1, safety, charge path, front door, PY34. A single approved call (GAP-) is not a build. */
export function needsDebrief(g: { in_scope?: unknown; created_at?: unknown; surface?: unknown; source_ref?: unknown; text?: unknown; scope_why?: unknown; build_ref?: unknown }): boolean {
  if (g.in_scope !== true || g.surface === 'codex' || /^GAP-/.test(s(g.source_ref, 60))) return false;
  const made = Date.parse(g.created_at instanceof Date ? g.created_at.toISOString() : String(g.created_at ?? ''));
  if (!Number.isFinite(made) || made < Date.parse(RULE.effective)) return false;
  return P1_WORK.test(`${s(g.text, 6000)} ${s(g.build_ref, 200)} ${(Array.isArray(g.scope_why) ? g.scope_why : []).join(' ')}`);
}

export const structuredOf = (g: Row): Stored | null => (obj(obj(g.debrief).structured) as unknown as Stored).request ? (obj(g.debrief).structured as Stored) : null;

/** Pure. The evidence record's text: read by a person first, with the exact JSON under it. */
export function asText(gate: Row, d: Stored): string {
  const lines = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- none');
  const src = (x: Source) => `${x.id} (read ${x.read_at}): ${x.used_for}`;
  const p = d.build_platform_choice;
  return [
    `# Build debrief for ${String(gate.gate_id)}`,
    `Proposal: ${String(gate.proposal_ref)}. Asked by ${d.request.asker}, lane ${d.request.lane}, ${d.request.thread}. Autonomy level ${d.autonomy_level}. Written by ${d.written_by} at ${d.written_at}.`,
    `## Recommendation\n${d.recommendation.verdict}: ${d.recommendation.because}`,
    `## Options\n${lines(d.options.map((o) => `${o.option}: ${o.summary}. ${o.reason}`))}`,
    `## Internal sources\n${lines(d.internal_sources_used.map(src))}`,
    `## External sources\n${lines(d.external_sources_used.map(src))}`,
    `## Reuse check\n${d.reuse_check}`,
    `## SOP gates\n${lines(d.sop_gates.map((g) => `${g.sop}: ${g.status}${g.note ? `. ${g.note}` : ''}`))}`,
    `## Plan\n${lines(d.plan.map((x) => `${x.step} (${x.role}, ${x.window})`))}`,
    `## Automation\n${lines(d.automation_plan.map((x) => `${x.status} ${x.node}: ${x.detail}`))}`,
    `## Platform\n${p.chosen}: ${p.why}. Reversibility: ${p.reversibility}. Gates: ${p.gates_applied.join('; ')}\n${lines(p.alternates.map((a) => `not ${a.platform}: ${a.why_not}`))}`,
    `## Proof path\n${d.proof_path.evidence}. Proof type ${d.proof_path.proof_type}, ${d.proof_path.run_time}. Pass: ${d.proof_path.pass}. Fail: ${d.proof_path.fail}`,
    `## Caveats\n${lines(d.caveats.map((c) => `${c.text} (${c.owner})`))}`,
    `## Open questions\n${lines(d.open_questions.map((c) => `${c.text} (${c.owner})`))}`,
    `## Builder's answer\n${d.adoption ? `${d.adoption.adopted ? 'Adopted' : 'Not adopted'}, rated ${d.adoption.rating} of 5 by ${d.adoption.by} at ${d.adoption.at}: ${d.adoption.adoption_reason}` : 'Not answered yet.'}`,
    `## JSON\n\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``,
  ].join('\n\n');
}

/** Saves the evidence record, then puts the JSON and its id on the gate. A changed debrief is a new version of the record. */
async function put(gate: Row, d: Stored, by: string, via: string, db: Queryable): Promise<Stored> {
  const gate_id = String(gate.gate_id);
  const saved = await evidence.save(
    {
      name: `debrief-${gate_id.toLowerCase()}`,
      title: `Build debrief ${gate_id}`,
      proves: `The plan, sources, options, platform choice and proof path for build ${gate_id} (${String(gate.proposal_ref)}), as they stood when it was written. It does not prove the build works.`,
      gate: gate_id,
      loop_id: /LOOP-\d{10,}-[A-Z0-9]{4}/.exec(String(gate.proposal_ref))?.[0] ?? null,
      proof_type: d.proof_path.proof_type,
      author_id: by,
      requester_user_id: by,
      text: asText(gate, { ...d, evidence_id: null }),
      supersedes: d.evidence_id ?? undefined,
    } as evidence.SaveInput,
    { via },
  );
  const next: Stored = { ...d, evidence_id: saved.record.evidence_id };
  const r = await db.query(
    `UPDATE engine_build_gates SET debrief = coalesce(debrief, '{}'::jsonb) || jsonb_build_object('structured', $2::jsonb), proposal_ref = coalesce(proposal_ref, $3), updated_at = now() WHERE gate_id = $1 RETURNING gate_id`,
    [gate_id, JSON.stringify(next), String(gate.proposal_ref)],
  );
  if (!r.rows[0]) throw new DebriefError('gate_not_updated', `${gate_id} did not take the debrief. It is saved as ${saved.record.evidence_id}; send it again.`);
  return next;
}

const same = (a: Stored, b: Debrief): boolean => {
  const { evidence_id: _e, written_by: _w, written_at: _t, adoption: _a, ...rest } = a;
  const flat = (v: unknown): unknown => (Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Row).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, flat(x)])) : v);
  return JSON.stringify(flat(rest)) === JSON.stringify(flat(b));
};

export interface WriteInput { gate_id: string; debrief: unknown; by: string; proposal_ref?: string | null; via?: string; dry_run?: boolean }

/** `tags` is buildGate.proposalTags, handed in so the two modules do not import each other. */
export async function write(b: WriteInput, tags: (lane: unknown, ref: unknown) => { ok: true; proposal_ref: string | null } | { ok: false; reason: string; message: string }, db: Queryable = { query } as Queryable): Promise<Row> {
  const by = s(b.by, 40);
  if (!/^[UW][A-Z0-9]{6,}$/.test(by)) throw new DebriefError('requester_required', 'requester_user_id is the Slack id of the person whose build this is.');
  const gate = (await db.query<Row>(`SELECT * FROM engine_build_gates WHERE gate_id = $1`, [s(b.gate_id, 40)])).rows[0];
  if (!gate) throw new DebriefError('not_found', `No gate ${s(b.gate_id, 40)}. Start the build with start_build first.`);
  const held = structuredOf(gate);
  if (held?.adoption) throw new DebriefError('already_answered', `${String(gate.gate_id)} already carries the builder's answer, so its debrief is final (${held.evidence_id}).`);
  const given = s(b.proposal_ref, 80);
  if (given && gate.proposal_ref && given !== gate.proposal_ref) throw new DebriefError('proposal_ref_differs', `${String(gate.gate_id)} already answers ${String(gate.proposal_ref)}.`);
  const ref = tags(null, gate.proposal_ref || given);
  if (!ref.ok) throw new DebriefError(ref.reason, ref.message);
  if (!ref.proposal_ref) throw new DebriefError('proposal_ref_required', 'The debrief and its evidence are linked by proposal_ref, "<proposal id>:<loop id>", e.g. GENIE-DEBRIEF-001:LOOP-1796999749131-8KZ0. This gate has none, so send one.');
  const loop = ref.proposal_ref.split(':')[1];
  if (!(await db.query(`SELECT 1 FROM engine_loops WHERE natural_id = $1 LIMIT 1`, [loop])).rows.length) throw new DebriefError('loop_not_found', `${loop} is not a loop the dashboard holds.`);
  const c = checkDebrief(b.debrief);
  if (!c.ok) throw new DebriefError('debrief_incomplete', `Nothing was stored. Still missing: ${c.missing.join('; ')}.`, c.missing);
  if (held && same(held, c.debrief)) return { ok: true, written: false, gate_id: gate.gate_id, proposal_ref: ref.proposal_ref, evidence_id: held.evidence_id, message: 'The same debrief is already stored.' };
  if (b.dry_run) return { ok: true, dry_run: true, written: false, gate_id: gate.gate_id, proposal_ref: ref.proposal_ref, debrief: c.debrief };
  const stored = await put({ ...gate, proposal_ref: ref.proposal_ref }, { ...c.debrief, evidence_id: held?.evidence_id ?? null, written_by: by, written_at: new Date().toISOString(), adoption: null }, by, b.via ?? 'debrief', db);
  await engineEvents.record({ event_type: 'build_debrief_stored', subject_id: String(gate.gate_id), lane: 'SELF_IMPROVEMENT', actor: by, source_ref: c.debrief.request.thread, detail: { evidence_id: stored.evidence_id, proposal_ref: ref.proposal_ref, platform: stored.build_platform_choice.chosen, recommendation: stored.recommendation.verdict } });
  return { ok: true, written: true, gate_id: gate.gate_id, proposal_ref: ref.proposal_ref, evidence_id: stored.evidence_id, message: `Stored on ${String(gate.gate_id)} and as ${stored.evidence_id}.`, next: 'The builder answers in their own message (record_build_outcome: used or not, why, usefulness_rating 1 to 5). Ask them; never answer for them.' };
}

/** What a P1 gate still owes before it can be answered or marked production. Pure. */
export const blockers = (g: Row): string[] => (needsDebrief(g) && !structuredOf(g) ? ['this is a P1 build and it has no stored debrief: write it with write_build_debrief'] : []);

/** Pure. The builder's answer for a gate that holds a debrief, or what is missing from it. */
export function adoptionOf(a: { used: boolean; reason: string; rating: number | null; by: string }): Adoption | string {
  if (a.reason.length < 10) return 'adoption_reason (reason, 10 characters or more)';
  if (a.rating === null) return 'rating (usefulness_rating, 1 to 5)';
  return { adopted: a.used, adoption_reason: a.reason, rating: a.rating, by: a.by, at: new Date().toISOString() };
}

export async function recordAdoption(gate: Row, adoption: Adoption, db: Queryable = { query } as Queryable): Promise<Stored | null> {
  const held = structuredOf(gate);
  return held ? put(gate, { ...held, adoption }, adoption.by, 'record_build_outcome', db) : null;
}

/* ------------------------------------------------------------------ the Self-Improvement Twin's read */

export interface Finding { signature: string; gates: string[]; task: string }

/** Pure. The faults that repeated in these gates (all from the last 7 days), each with the gates it was seen on. */
export function findings(gates: Row[], now = Date.now()): Finding[] {
  const seen = new Map<string, Set<string>>();
  const add = (sig: string, g: Row) => void (seen.get(sig) ?? seen.set(sig, new Set()).get(sig)!).add(String(g.gate_id));
  for (const g of gates) {
    const d = structuredOf(g);
    const made = Date.parse(g.created_at instanceof Date ? g.created_at.toISOString() : String(g.created_at));
    if (!d) {
      if (needsDebrief(g) && now - made > 24 * 3600_000) add('no_debrief', g);
      continue;
    }
    if (d.adoption && !d.adoption.adopted) add(`not_adopted:${s(g.not_used_category, 40) || 'other'}`, g);
    if (d.adoption && d.adoption.rating <= 2) add('rated_low', g);
    for (const x of d.sop_gates) if (x.status === 'missing' || x.status === 'violated') add(`sop_${x.status}:${x.sop.toLowerCase()}`, g);
  }
  const say = (sig: string, ids: string[]): string => {
    const [kind, what] = [sig.split(':')[0], sig.slice(sig.indexOf(':') + 1)];
    const on = `Seen on ${ids.join(', ')} in the last ${RULE.scan_days} days.`;
    if (kind === 'no_debrief') return `P1 builds are starting without a stored debrief. Find why the builder or Genie did not write one and fix that step. ${on}`;
    if (kind === 'not_adopted') return `Builders did not use Genie's plan, for the same reason each time (${what}). Read their reasons and change how the plan is made. ${on}`;
    if (kind === 'rated_low') return `Builders rated Genie's plans 1 or 2 out of 5. Read their reasons and fix the common one. ${on}`;
    return `The same SOP is ${kind === 'sop_missing' ? 'missing' : 'broken'} on several builds: ${what}. ${kind === 'sop_missing' ? 'Write it' : 'Fix the step or the SOP'}. ${on}`;
  };
  return [...seen].map(([signature, ids]) => ({ signature, gates: [...ids].sort(), task: say(signature, [...ids].sort()) }))
    .filter((f) => f.gates.length >= (f.signature.startsWith('sop_') ? RULE.sop_repeats : RULE.repeats))
    .sort((a, b) => b.gates.length - a.gates.length || a.signature.localeCompare(b.signature));
}

export type OpenTask = (fields: Row) => Promise<{ ok: boolean; id: string | null; message: string }>;

/** One pass: at most 3 new tasks in 7 days, and one fault is not raised again for 30. `open` writes the backlog task. */
export async function scan(opts: { open: OpenTask; dry_run?: boolean; now?: number }, db: Queryable = { query } as Queryable): Promise<Row> {
  const now = opts.now ?? Date.now();
  const gates = (await db.query<Row>(`SELECT * FROM engine_build_gates WHERE created_at > $1::timestamptz - make_interval(days => $2) AND created_at <= $1::timestamptz ORDER BY created_at`, [new Date(now).toISOString(), RULE.scan_days])).rows;
  const past = (await db.query<{ signature: string; at: Date }>(`SELECT detail->>'signature' AS signature, at FROM engine_events WHERE event_type = 'debrief_improvement_opened' AND at > $1::timestamptz - make_interval(days => $2)`, [new Date(now).toISOString(), RULE.quiet_days])).rows;
  let room = RULE.max_new_per_week - past.filter((p) => now - new Date(p.at).getTime() < 7 * 86_400_000).length;
  const quiet = new Set(past.map((p) => p.signature));
  const found = findings(gates, now);
  const opened: Row[] = [];
  const held: Row[] = [];
  const failed: Row[] = [];
  for (const f of found) {
    if (quiet.has(f.signature)) { held.push({ signature: f.signature, why: `raised in the last ${RULE.quiet_days} days` }); continue; }
    if (room <= 0) { held.push({ signature: f.signature, why: `already ${RULE.max_new_per_week} new tasks this week` }); continue; }
    room -= 1;
    if (opts.dry_run) { opened.push({ signature: f.signature, task: f.task, dry_run: true }); continue; }
    const r = await opts.open({ task: f.task, lane: 'SELF_IMPROVEMENT', origin: 'debrief_scan', signature: f.signature, gate_ids: f.gates });
    if (!r.ok || !r.id) { failed.push({ signature: f.signature, message: r.message }); continue; }
    await engineEvents.record({ event_type: 'debrief_improvement_opened', subject_id: r.id, lane: 'SELF_IMPROVEMENT', actor: 'self-improvement-twin', detail: { signature: f.signature, gates: f.gates } });
    opened.push({ signature: f.signature, task_id: r.id, gates: f.gates });
  }
  return { ok: failed.length === 0, dry_run: opts.dry_run === true, gates_read: gates.length, with_debrief: gates.filter(structuredOf).length, p1_without: gates.filter((g) => blockers(g).length).map((g) => g.gate_id), found: found.length, opened, held, failed };
}

/** Pure. Weekdays from 08:00 UTC, never on a day off. */
export function scanDue(at: Date): boolean {
  const day = at.getUTCDay();
  return day >= 1 && day <= 5 && at.getUTCHours() >= RULE.scan_hour_utc && !(RULE.days_off as readonly string[]).includes(at.toISOString().slice(0, 10));
}

export function startScan(open: OpenTask): void {
  const mode = (process.env.DEBRIEF_SCAN || 'on').trim().toLowerCase();
  if (/^(off|false|0|no)$/.test(mode)) { console.log('[debrief-scan] off (DEBRIEF_SCAN)'); return; }
  const tick = async () => {
    timers.beat('debrief scan');
    const at = new Date();
    if (!scanDue(at)) return;
    const claim = await engineEvents.record({ event_type: 'debrief_scan_started', subject_id: 'debrief-scan', lane: 'SELF_IMPROVEMENT', actor: 'self-improvement-twin', dedupe_key: `debrief-scan:${at.toISOString().slice(0, 10)}` });
    if (!claim.recorded) return;
    const r = await scan({ open, dry_run: mode === 'dry' });
    await engineEvents.record({ event_type: 'debrief_scan_pass', subject_id: 'debrief-scan', lane: 'SELF_IMPROVEMENT', actor: 'self-improvement-twin', detail: r });
    if (!r.ok) console.error(`[debrief-scan] tasks not opened: ${JSON.stringify(r.failed).slice(0, 600)}`);
  };
  timers.every(() => void tick().catch((e) => console.error(`[debrief-scan] ${e instanceof Error ? e.message : String(e)}`)), RULE.scan_every_ms);
}
