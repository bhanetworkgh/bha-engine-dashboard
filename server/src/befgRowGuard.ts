/**
 * BEFG Honest Gate row guard (6 Dec 2026, Destiny; LOOP-1796491309878-70X6, Jason in C0ASMPYQLG3 1796490271.605749).
 *
 * A READ-ONLY check over the charge-gate rows (engine_charge_gate, the CG- rows: acceptance_pass and
 * offer_approval). It never writes, and never changes CHARGE_GATE_OPEN or STAGE1_PASSED: it only says,
 * row by row, whether each real gate row carries what Jason's Honest Gate rulings ask of it:
 *   - loop_id (IE1O)
 *   - runtime_verification_status runtime_proof (IE1O; acceptance_pass, green only)
 *   - contract_version (M6OF; acceptance_pass, green only)
 *   - a BHARAG history id and a Drive bundle link (KJYC; engine_charge_gate_archive, migration 199)
 * and whether NNNO can pass: at least one logged production drill of a Stripe repeat answered 200
 * duplicate (engine_writes on /api/public/stripe/webhook) and of a conflicting gate write refused
 * (decision_conflict, the 409 case) on engine_mcp_writes, not a dry run.
 *
 * It reads columns that migration 199 adds, so it works before and after that migration: a column or
 * table that is not there yet counts as missing, never as present.
 */
import { query } from './pg';

export const RUNTIME_PROOF = 'runtime_proof';

export interface GuardRow {
  gate_id: string;
  kind: string;
  verdict: string;
  rail: string;
  created_at: string;
  loop_id: string | null;
  runtime_verification_status: string | null;
  contract_version: string | null;
  bharag_id: string | null;
  drive_link: string | null;
}

export interface RowVerdict {
  gate_id: string;
  kind: string;
  verdict: string;
  created_at: string;
  required: string[];
  missing: string[];
  carries_all: boolean;
}

/** Which fields a row must carry. A red pass and a withdrawn offer only ever close the gate, so they need only their history copies. */
export function requiredFor(row: Pick<GuardRow, 'kind' | 'verdict'>): string[] {
  if (row.kind === 'acceptance_pass' && row.verdict === 'green') return ['loop_id', 'runtime_verification_status', 'contract_version', 'bharag_id', 'drive_link'];
  if (row.kind === 'offer_approval' && row.verdict === 'approved') return ['loop_id', 'bharag_id', 'drive_link'];
  return ['bharag_id', 'drive_link'];
}

/** The pure verdict for one row. */
export function judge(row: GuardRow): RowVerdict {
  const required = requiredFor(row);
  const missing = required.filter((f) => {
    if (f === 'runtime_verification_status') return row.runtime_verification_status !== RUNTIME_PROOF;
    const v = (row as unknown as Record<string, unknown>)[f];
    return typeof v !== 'string' || !v.trim();
  });
  return { gate_id: row.gate_id, kind: row.kind, verdict: row.verdict, created_at: row.created_at, required, missing, carries_all: missing.length === 0 };
}

export interface DrillState {
  repeat_200: { count: number; latest: { at: string; natural_id: string | null; detail: string | null } | null };
  conflict_409: { count: number; latest: { at: string; id: number; detail: string | null } | null };
  nnno_can_pass: boolean;
}

/** The pure NNNO rule: both drills logged at least once. */
export function nnno(repeatCount: number, conflictCount: number): boolean {
  return repeatCount > 0 && conflictCount > 0;
}

async function has(sql: string, params: unknown[]): Promise<boolean> {
  const r = await query<{ ok: boolean }>(sql, params);
  return Boolean(r.rows[0]?.ok);
}

/** Read every real gate row with its archive copies, columns that exist only. */
export async function readRows(): Promise<GuardRow[]> {
  const col = (c: string) => has(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'engine_charge_gate' AND column_name = $1) AS ok`, [c]);
  const [hasRuntime, hasContract, hasArchive] = await Promise.all([
    col('runtime_verification_status'),
    col('contract_version'),
    has(`SELECT to_regclass('public.engine_charge_gate_archive') IS NOT NULL AS ok`, []),
  ]);
  const r = await query<Record<string, unknown>>(
    `SELECT g.gate_id, g.kind, g.verdict, g.rail, g.created_at, g.loop_id,
            ${hasRuntime ? 'g.runtime_verification_status' : 'NULL::text'} AS runtime_verification_status,
            ${hasContract ? 'g.contract_version' : 'NULL::text'} AS contract_version,
            ${hasArchive ? 'a.bharag_id, a.drive_link' : 'NULL::text AS bharag_id, NULL::text AS drive_link'}
       FROM engine_charge_gate g
       ${hasArchive ? 'LEFT JOIN engine_charge_gate_archive a ON a.gate_id = g.gate_id' : ''}
      WHERE g.test = false
      ORDER BY g.created_at DESC`,
    [],
  );
  return r.rows.map((x) => ({
    gate_id: String(x.gate_id),
    kind: String(x.kind),
    verdict: String(x.verdict),
    rail: String(x.rail),
    created_at: x.created_at instanceof Date ? x.created_at.toISOString() : String(x.created_at),
    loop_id: (x.loop_id as string) ?? null,
    runtime_verification_status: (x.runtime_verification_status as string) ?? null,
    contract_version: (x.contract_version as string) ?? null,
    bharag_id: (x.bharag_id as string) ?? null,
    drive_link: (x.drive_link as string) ?? null,
  }));
}

/** The logged drills: a Stripe repeat answered 200 duplicate, and a real (not dry-run) gate write refused as a conflict. */
export async function readDrills(): Promise<DrillState> {
  const rep = await query<Record<string, unknown>>(
    `SELECT count(*)::int AS n, max(at) AS at,
            (array_agg(natural_id ORDER BY at DESC))[1] AS natural_id, (array_agg(detail ORDER BY at DESC))[1] AS detail
       FROM engine_writes WHERE endpoint = '/api/public/stripe/webhook' AND detail LIKE 'duplicate:%'`,
    [],
  );
  const con = await query<Record<string, unknown>>(
    `SELECT count(*)::int AS n, max(at) AS at, (array_agg(id ORDER BY at DESC))[1] AS id, (array_agg(detail ORDER BY at DESC))[1] AS detail
       FROM engine_mcp_writes
      WHERE tool = 'record_charge_gate' AND outcome = 'refused' AND coalesce(dry_run, false) = false AND detail LIKE 'decision_conflict%'`,
    [],
  );
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : '');
  const rn = Number(rep.rows[0]?.n ?? 0);
  const cn = Number(con.rows[0]?.n ?? 0);
  return {
    repeat_200: { count: rn, latest: rn ? { at: iso(rep.rows[0].at), natural_id: (rep.rows[0].natural_id as string) ?? null, detail: (rep.rows[0].detail as string) ?? null } : null },
    conflict_409: { count: cn, latest: cn ? { at: iso(con.rows[0].at), id: Number(con.rows[0].id), detail: (con.rows[0].detail as string) ?? null } : null },
    nnno_can_pass: nnno(rn, cn),
  };
}

export interface GuardReport {
  rows_checked: number;
  rows_carrying_all: number;
  rows_missing: RowVerdict[];
  all_rows_carry_fields: boolean;
  drills: DrillState;
  answer: string;
}

/** The whole read: every real gate row judged, and the drills. Writes nothing. */
export async function run(): Promise<GuardReport> {
  const [rows, drills] = await Promise.all([readRows(), readDrills()]);
  const verdicts = rows.map(judge);
  const missing = verdicts.filter((v) => !v.carries_all);
  const all = rows.length > 0 && missing.length === 0;
  const parts = [
    rows.length === 0
      ? 'No real charge-gate rows are recorded.'
      : `${verdicts.length - missing.length} of ${verdicts.length} real charge-gate rows carry everything the Honest Gate asks of them.`,
    missing.length ? `Missing: ${missing.map((v) => `${v.gate_id} (${v.kind} ${v.verdict}): ${v.missing.join(', ')}`).join('; ')}.` : '',
    drills.nnno_can_pass
      ? `NNNO can pass: ${drills.repeat_200.count} logged Stripe repeat(s) answered 200 and ${drills.conflict_409.count} refused conflicting gate write(s).`
      : `NNNO cannot pass yet: ${drills.repeat_200.count} logged Stripe repeat(s) answered 200 and ${drills.conflict_409.count} refused conflicting gate write(s); both are needed.`,
    'This check is read only and changes no gate.',
  ].filter(Boolean);
  return { rows_checked: rows.length, rows_carrying_all: verdicts.length - missing.length, rows_missing: missing, all_rows_carry_fields: all, drills, answer: parts.join(' ') };
}
