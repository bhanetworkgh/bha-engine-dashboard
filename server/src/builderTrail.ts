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

type Obj = Record<string, unknown>;

export const RULE = {
  sop_id: '0e0128ce-81ad-42d6-a257-ef84afc4ff68',
  effective: '2026-12-01T00:00:00.000Z',
  /** A build is usually recorded before the log that narrates it; this far back, and this far after. */
  before_hours: 36,
  after_hours: 6,
} as const;

export type TrailState = 'before_rule' | 'report' | 'not_serious' | 'exempt' | 'recorded' | 'recorded_without_genie' | 'missing';
export interface Trail {
  state: TrailState;
  sop: string;
  builds: string[];
  why: string;
  checked_at: string;
}

function parts(fields: Obj): Array<{ kind?: string }> {
  const raw = fields['Work Parts'];
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? (v as Array<{ kind?: string }>) : [];
  } catch {
    return [];
  }
}

/** Whether the log is a serious build under the SOP: any of its work parts is code. Pure. */
export function isSerious(fields: Obj): boolean {
  return parts(fields).some((p) => p && p.kind === 'code');
}

/** The trail, from what the log says and the builds found. Pure, exported for the test. */
export function judge(fields: Obj, found: { genie: Array<{ id: string; used_genie: boolean }>; approvals: string[] }, now = new Date()): Trail {
  const base = { sop: RULE.sop_id, checked_at: now.toISOString() };
  const at = Date.parse(String(fields.Timestamp ?? '')) || now.getTime();
  if (String(fields['Log Kind'] ?? '') === 'Report') return { ...base, state: 'report', builds: [], why: 'A report, not a build.' };
  if (at < Date.parse(RULE.effective)) return { ...base, state: 'before_rule', builds: [], why: 'Logged before 1 Dec 2026, when the SOP takes effect.' };
  if (!isSerious(fields)) return { ...base, state: 'not_serious', builds: [], why: 'No part of this log is code, so it is not a serious build under the SOP.' };
  const exemption = typeof fields['Builder Trail Exemption'] === 'string' ? (fields['Builder Trail Exemption'] as string).trim() : '';
  if (exemption) return { ...base, state: 'exempt', builds: [], why: `Exempt in writing: ${exemption.slice(0, 300)}` };
  const withGenie = found.genie.filter((g) => g.used_genie).map((g) => g.id);
  const without = found.genie.filter((g) => !g.used_genie).map((g) => g.id);
  if (withGenie.length || found.approvals.length) {
    const ids = [...withGenie, ...found.approvals];
    return { ...base, state: 'recorded', builds: ids, why: `Built through Genie Builder: ${ids.slice(0, 5).join(', ')}.` };
  }
  if (without.length) return { ...base, state: 'recorded_without_genie', builds: without, why: `Recorded as built without Genie, with its reason: ${without.slice(0, 5).join(', ')}.` };
  return {
    ...base,
    state: 'missing',
    builds: [],
    why: `No Genie Builder record by this builder in the ${RULE.before_hours} hours before the log or the ${RULE.after_hours} after it: no Genie build, no not_used record with its reason, and no Genie change request.`,
  };
}

/** The builds and change requests by this builder around the log, read from this database. */
export async function find(fields: Obj, db: Queryable = { query } as Queryable): Promise<{ genie: Array<{ id: string; used_genie: boolean }>; approvals: string[] }> {
  const builder = String(fields['Builder User ID'] ?? '').trim();
  const at = new Date(Date.parse(String(fields.Timestamp ?? '')) || Date.now());
  const from = new Date(at.getTime() - RULE.before_hours * 3_600_000).toISOString();
  const to = new Date(at.getTime() + RULE.after_hours * 3_600_000).toISOString();
  const ids = [fields['Submission ID'], fields['Codex Entry ID']].map((v) => String(v ?? '').trim()).filter(Boolean);
  const g = await db.query<{ id: string; used_genie: boolean }>(
    `SELECT interaction_id AS id, used_genie FROM engine_genie_builder_interactions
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
  return { genie: g.rows, approvals: a.rows.map((r) => r.id) };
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
    const t = judge(fields, isSerious(fields) && Date.parse(String(fields.Timestamp ?? '')) >= Date.parse(RULE.effective) ? await find(fields, db) : { genie: [], approvals: [] });
    return { ...fields, 'Builder Trail': JSON.stringify(t) };
  } catch (e) {
    return { ...fields, 'Builder Trail': JSON.stringify({ state: 'unchecked', sop: RULE.sop_id, builds: [], why: `The Builder trail could not be checked: ${e instanceof Error ? e.message : String(e)}`, checked_at: new Date().toISOString() }) };
  }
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
  if (t.state === 'missing') return `No Genie Builder trail for this build (SOP 0e0128ce): it is not counted as done unless an exemption is recorded. ${t.why ?? ''}`.trim();
  if ((t as { state?: string }).state === 'unchecked') return `The Builder trail could not be checked (SOP 0e0128ce). ${t.why ?? ''}`.trim();
  return null;
}
