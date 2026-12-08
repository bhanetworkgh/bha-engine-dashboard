/**
 * The Builder trail on a Codex log (30 Nov 2026, LOOP-1795644054401-YUTA; SOP 0e0128ce-81ad-42d6-a257-ef84afc4ff68,
 * "Every serious build goes through Genie Builder", effective 1 Dec 2026, Jason in #bha-coordination
 * 1795640088.857839). Rule 5: serious work that does not go through Genie Builder is treated as experiment or
 * scratch, not production work, unless an exemption is recorded in writing.
 *
 * On a Codex write that carries the review's work parts, a log submitted from 1 Dec 2026 whose parts include code
 * (a serious build) is checked for a Builder trail by its builder in the window around the log: a Genie Builder
 * interaction (a Genie build, or a not_used record with its reason), or a Genie change request behind an Approve
 * card. The answer is stored on the row as `Builder Trail` (a new field name) and, when there is none, Jason's card
 * carries a flag. An exemption is the row's own `Builder Trail Exemption`, written by Destiny or Jason.
 *
 * It flags and never changes pay: whether a flagged log is counted is the reviewer's call, as the SOP says.
 */
import { query, type Queryable } from './pg';
import { inGenieBuilderScope } from './buildGate';

type Obj = Record<string, unknown>;

export const RULE = {
  sop_id: '0e0128ce-81ad-42d6-a257-ef84afc4ff68',
  effective: '2026-12-01T00:00:00.000Z',
  /** A build is usually recorded before the log that narrates it; this far back, and this far after. */
  before_hours: 36,
  after_hours: 6,
} as const;

export type TrailState = 'before_rule' | 'report' | 'not_serious' | 'exempt' | 'recorded' | 'recorded_without_genie' | 'missing' | 'violation';
export interface Trail {
  state: TrailState;
  sop: string;
  builds: string[];
  why: string;
  checked_at: string;
  /** Jason's mandatory scope (2 Dec 2026, Phase 1): in it, a missing trail is a violation, not a flag. */
  in_scope?: boolean;
  scope_why?: string[];
  /**
   * A reason filed after the build (8 Dec 2026, Jason on the Phase 1 thread, C0ASMPYQLG3 1796140937.447999): a
   * not_used record naming this log by its CODEX- id, made after the window. It is put on the trail with its text,
   * and the state stays violation (or missing): a late reason is not a trail and not an exemption.
   */
  reasons?: Array<{ id: string; at: string | null; reason: string }>;
}
export interface Found { genie: Array<{ id: string; used_genie: boolean; queued_at?: string | null; not_used_reason?: string | null }>; approvals: string[]; gates?: string[]; p1_loops?: string[] }

function parts(fields: Obj): Array<{ kind?: string }> {
  const raw = fields['Work Parts'];
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? (v as Array<{ kind?: string }>) : [];
  } catch {
    return [];
  }
}

const textOf = (fields: Obj) => [fields['Session Description'], fields.Summary, fields['Work Parts']].map((v) => (typeof v === 'string' ? v : v ? JSON.stringify(v) : '')).join(' ');
const HARDWARE = /\b(pcb|schematic|gerber|kicad|firmware|hardware|sensor board|rack board|wiring harness)\b/i;

/** PCB or hardware work, with or without a code part (Phase 1, item 5). Pure. */
export function isHardware(fields: Obj): boolean {
  return HARDWARE.test(textOf(fields));
}

/**
 * Whether the log is a serious build under the SOP: any of its work parts is code, or (from 2 Dec 2026, Jason's
 * Phase 1) it is PCB or hardware work even with no code part, or it works a P1 infra loop (a loop on the Income
 * Board). Pure: the P1 loops it names are passed in.
 */
export function isSerious(fields: Obj, p1Loops: string[] = []): boolean {
  return parts(fields).some((p) => p && p.kind === 'code') || isHardware(fields) || p1Loops.length > 0;
}

/** Jason's mandatory scope for a log (buildGate.inGenieBuilderScope, plus hardware and P1 loops). Pure. */
export function scopeOf(fields: Obj, p1Loops: string[] = []): { in_scope: boolean; why: string[] } {
  const s = inGenieBuilderScope({ text: textOf(fields) });
  const why = [...s.why];
  if (isHardware(fields) && !why.some((w) => /hardware/i.test(w))) why.push('PCB or hardware work');
  if (p1Loops.length) why.push(`P1 infra loop ${p1Loops.slice(0, 3).join(', ')} (on the Income Board)`);
  return { in_scope: why.length > 0, why };
}

/** The trail, from what the log says and the builds found. Pure, exported for the test. */
export function judge(fields: Obj, found: Found, now = new Date()): Trail {
  const p1 = found.p1_loops ?? [];
  const scope = scopeOf(fields, p1);
  const base = { sop: RULE.sop_id, checked_at: now.toISOString(), in_scope: scope.in_scope, scope_why: scope.why };
  const at = Date.parse(String(fields.Timestamp ?? '')) || now.getTime();
  if (String(fields['Log Kind'] ?? '') === 'Report') return { ...base, state: 'report', builds: [], why: 'A report, not a build.' };
  if (at < Date.parse(RULE.effective)) return { ...base, state: 'before_rule', builds: [], why: 'Logged before 1 Dec 2026, when the SOP takes effect.' };
  if (!isSerious(fields, p1)) return { ...base, state: 'not_serious', builds: [], why: 'No part of this log is code, PCB or hardware work, or a P1 infra loop, so it is not a serious build under the SOP.' };
  const exemption = typeof fields['Builder Trail Exemption'] === 'string' ? (fields['Builder Trail Exemption'] as string).trim() : '';
  if (exemption) return { ...base, state: 'exempt', builds: [], why: `Exempt in writing: ${exemption.slice(0, 300)}` };
  const late = (g: Found['genie'][number]) => !!g.queued_at && Date.parse(g.queued_at) > at + RULE.after_hours * 3_600_000;
  const lateReasons = found.genie.filter((g) => !g.used_genie && late(g) && (g.not_used_reason ?? '').trim());
  const inTime = found.genie.filter((g) => !lateReasons.includes(g));
  const withGenie = inTime.filter((g) => g.used_genie).map((g) => g.id);
  const without = inTime.filter((g) => !g.used_genie).map((g) => g.id);
  const gates = found.gates ?? [];
  if (withGenie.length || found.approvals.length || gates.length) {
    const ids = [...gates, ...withGenie, ...found.approvals];
    return { ...base, state: 'recorded', builds: ids, why: `Built through Genie Builder: ${ids.slice(0, 5).join(', ')}.` };
  }
  if (without.length) return { ...base, state: 'recorded_without_genie', builds: without, why: `Recorded as built without Genie, with its reason: ${without.slice(0, 5).join(', ')}.` };
  const reasons = lateReasons.map((g) => ({ id: g.id, at: g.queued_at ?? null, reason: String(g.not_used_reason).trim().slice(0, 1000) }));
  const said = reasons.length
    ? ` The reason was recorded after the build, on ${reasons.map((r) => r.id).join(', ')}: ${reasons[0].reason.slice(0, 400)} It stays a ${scope.in_scope ? 'violation' : 'missing trail'}: a reason filed late is on record, not a trail and not an exemption.`
    : '';
  const more = reasons.length ? { reasons } : {};
  const none = `No Genie Builder record by this builder in the ${RULE.before_hours} hours before the log or the ${RULE.after_hours} after it: no start-a-build gate, no Genie build, no not_used record with its reason, and no Genie change request.`;
  if (scope.in_scope) return { ...base, ...more, state: 'violation', builds: [], why: `Violation of SOP 0e0128ce: this build is in Jason's mandatory scope (${scope.why.join('; ')}). ${none}${said}` };
  return { ...base, ...more, state: 'missing', builds: [], why: `${none}${said}` };
}

/** The builds and change requests by this builder around the log, read from this database. */
/** The loops a log names that are on the Income Board (P1 is tagged by its loop). */
export async function p1LoopsIn(fields: Obj, db: Queryable = { query } as Queryable): Promise<string[]> {
  const ids = [...new Set(textOf(fields).match(/\bLOOP-\d{10,}-[A-Z0-9]{4}\b/g) ?? [])];
  if (!ids.length) return [];
  const r = await db.query<{ record_id: string }>(`SELECT record_id FROM engine_income_board_items WHERE removed_at IS NULL AND record_id = ANY($1)`, [ids]);
  return r.rows.map((x) => x.record_id);
}

export async function find(fields: Obj, db: Queryable = { query } as Queryable): Promise<Found> {
  const builder = String(fields['Builder User ID'] ?? '').trim();
  const at = new Date(Date.parse(String(fields.Timestamp ?? '')) || Date.now());
  const from = new Date(at.getTime() - RULE.before_hours * 3_600_000).toISOString();
  const to = new Date(at.getTime() + RULE.after_hours * 3_600_000).toISOString();
  const ids = [fields['Submission ID'], fields['Codex Entry ID']].map((v) => String(v ?? '').trim()).filter(Boolean);
  const g = await db.query<{ id: string; used_genie: boolean; queued_at: string | null; not_used_reason: string | null }>(
    `SELECT interaction_id AS id, used_genie, to_char(coalesce(queued_at, received_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS queued_at, not_used_reason FROM engine_genie_builder_interactions
      WHERE (requester_id = $1 AND coalesce(queued_at, received_at) BETWEEN $2 AND $3)
         OR (cardinality($4::text[]) > 0 AND (build_ref = ANY($4::text[]) OR EXISTS (SELECT 1 FROM unnest($4::text[]) x WHERE strpos(coalesce(plan_summary, ''), x) > 0)))
      ORDER BY coalesce(queued_at, received_at) DESC LIMIT 20`,
    [builder, from, to, ids],
  );
  const a = builder
    ? await db.query<{ id: string }>(
        `SELECT id FROM engine_genie_approvals WHERE requester = $1 AND created_at BETWEEN $2 AND $3 AND status IN ('approved', 'done') ORDER BY created_at DESC LIMIT 20`,
        [builder, from, to],
      )
    : { rows: [] as Array<{ id: string }> };
  const gates = builder
    ? await db.query<{ gate_id: string }>(
        `SELECT gate_id FROM engine_build_gates WHERE requester = $1 AND surface <> 'codex' AND status IN ('accepted','reused','done') AND created_at BETWEEN $2 AND $3 ORDER BY created_at DESC LIMIT 20`,
        [builder, from, to],
      )
    : { rows: [] as Array<{ gate_id: string }> };
  return { genie: g.rows, approvals: a.rows.map((r) => r.id), gates: gates.rows.map((r) => r.gate_id), p1_loops: await p1LoopsIn(fields, db) };
}

/**
 * On a Codex write: the trail, stored as `Builder Trail`, on a log still waiting for Jason. A decided log is left
 * as it is. A read that fails never stops the write: the field says it could not be checked.
 */
export async function onSubmission(fields: Obj, db: Queryable = { query } as Queryable): Promise<Obj> {
  if (!('Work Parts' in fields)) return fields;
  const status = String(fields['Jason Status'] ?? '');
  if (status && status !== 'Pending') return fields;
  try {
    return { ...fields, 'Builder Trail': JSON.stringify(await trailFor(fields, db)) };
  } catch (e) {
    return { ...fields, 'Builder Trail': JSON.stringify({ state: 'unchecked', sop: RULE.sop_id, builds: [], why: `The Builder trail could not be checked: ${e instanceof Error ? e.message : String(e)}`, checked_at: new Date().toISOString() }) };
  }
}

/** The trail for one log, reading what it needs. */
export async function trailFor(fields: Obj, db: Queryable = { query } as Queryable): Promise<Trail> {
  const after = Date.parse(String(fields.Timestamp ?? '')) >= Date.parse(RULE.effective);
  const found = after && String(fields['Log Kind'] ?? '') !== 'Report' ? await find(fields, db) : { genie: [], approvals: [] };
  return judge(fields, found);
}

/**
 * The trail check run again over every Codex log from 1 Dec 2026 (Phase 1, 2 Dec 2026), stored on each row as
 * `Builder Trail` whatever its review status: the field is a check result, and it never changes pay. Returns the
 * count per state and the violations.
 */
export async function rerun(opts: { since?: string; dry_run?: boolean } = {}, db: Queryable = { query } as Queryable): Promise<{ checked: number; by_state: Record<string, number>; violations: Array<{ id: string; builder: string; why: string }>; changed: number; dry_run: boolean }> {
  const since = opts.since && !Number.isNaN(Date.parse(opts.since)) ? opts.since : RULE.effective;
  const r = await db.query<{ id: string; fields: Obj }>(
    `SELECT id::text, fields FROM engine_codex_submissions WHERE coalesce(fields->>'Timestamp','') >= $1 ORDER BY fields->>'Timestamp'`,
    [since],
  );
  const by: Record<string, number> = {};
  const violations: Array<{ id: string; builder: string; why: string }> = [];
  let changed = 0;
  for (const row of r.rows) {
    const t = await trailFor(row.fields, db);
    by[t.state] = (by[t.state] ?? 0) + 1;
    if (t.state === 'violation') violations.push({ id: String(row.fields['Codex Entry ID'] || row.fields['Submission ID'] || row.id), builder: String(row.fields['Builder Name'] ?? row.fields['Builder User ID'] ?? ''), why: t.why.slice(0, 300) });
    const next = JSON.stringify(t);
    let prev: Obj = {};
    try { prev = JSON.parse(String(row.fields['Builder Trail'] ?? '{}')); } catch { prev = {}; }
    if (prev.state === t.state && JSON.stringify(prev.builds ?? []) === JSON.stringify(t.builds) && JSON.stringify(prev.reasons ?? []) === JSON.stringify(t.reasons ?? [])) continue;
    changed++;
    if (!opts.dry_run) await db.query(`UPDATE engine_codex_submissions SET fields = jsonb_set(fields, '{Builder Trail}', to_jsonb($2::text)) WHERE id = $1::bigint`, [row.id, next]);
  }
  return { checked: r.rows.length, by_state: by, violations, changed, dry_run: opts.dry_run === true };
}

/** The flag for Jason's card, or null. Pure. */
export function cardFlag(fields: Obj): string | null {
  const raw = fields['Builder Trail'];
  let t: Partial<Trail> | null = null;
  try {
    t = typeof raw === 'string' ? JSON.parse(raw) : (raw as Partial<Trail> | null);
  } catch {
    t = null;
  }
  if (!t) return null;
  if (t.state === 'violation' && t.reasons?.length) return `Genie Builder violation (SOP 0e0128ce): an in-scope build with no Builder trail and no exemption; the builder's reason was recorded after the build (${t.reasons.map((r) => r.id).join(', ')}). It is not done. ${t.why ?? ''}`.trim();
  if (t.state === 'violation') return `Genie Builder violation (SOP 0e0128ce): an in-scope build with no Builder trail and no exemption. It is not done. ${t.why ?? ''}`.trim();
  if (t.state === 'missing') return `No Genie Builder trail for this build (SOP 0e0128ce): it is not counted as done unless an exemption is recorded. ${t.why ?? ''}`.trim();
  if ((t as { state?: string }).state === 'unchecked') return `The Builder trail could not be checked (SOP 0e0128ce). ${t.why ?? ''}`.trim();
  return null;
}
