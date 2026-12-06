/**
 * The charge gate's outside history (6 Dec 2026, Destiny: BEFG point 4, Jason's Honest Gate ruling KJYC,
 * DW-1796484756083-375E): every real gate event, beside its append-only row in engine_charge_gate, is
 *   1. written to a Google Doc in the charge-gate Drive folder (the Drive evidence bundle link), and
 *   2. ingested into BHARAG's codex workspace as its own document, carrying that link,
 * so the history Jason asked for lives in BHARAG and Drive, not only on the dashboard.
 *
 * engine_charge_gate_archive (migration 199) holds one row per gate event: the Drive doc, the BHARAG id and
 * the last error. A step that is done is never redone: a retry only fills what is missing, and once both are
 * held the row is complete and is never changed again. Test rows are never archived.
 *
 * Nothing here fails quietly. An archive that could not be made is kept with its error and returned to the
 * caller, and chargeGate.decide() does not count a pass or an approval whose archive is not complete.
 */
import { query } from './pg';
import { getMeta, setMeta } from './db';
import { record } from './engineEvents';
import * as google from './google';
import * as bharag from './bharag';
import type { GateRow } from './chargeGate';

export interface ArchiveState {
  gate_id: string;
  drive_doc_id: string | null;
  drive_link: string | null;
  bharag_workspace: string | null;
  bharag_id: string | null;
  complete: boolean;
  attempts: number;
  last_error: string | null;
  archived_at: string | null;
}

const FOLDER_META = 'charge_gate.drive_folder';
const FOLDER_NAME = 'BHA Charge Gate Evidence (append-only)';

const toState = (r: Record<string, unknown>): ArchiveState => ({
  gate_id: String(r.gate_id),
  drive_doc_id: (r.drive_doc_id as string) ?? null,
  drive_link: (r.drive_link as string) ?? null,
  bharag_workspace: (r.bharag_workspace as string) ?? null,
  bharag_id: (r.bharag_id as string) ?? null,
  complete: Boolean(r.drive_link) && Boolean(r.bharag_id),
  attempts: Number(r.attempts ?? 0),
  last_error: (r.last_error as string) ?? null,
  archived_at: r.archived_at instanceof Date ? r.archived_at.toISOString() : ((r.archived_at as string) ?? null),
});

/** The archive state of each gate id given (missing ids have none). */
export async function statesFor(gateIds: string[]): Promise<Map<string, ArchiveState>> {
  const out = new Map<string, ArchiveState>();
  if (!gateIds.length) return out;
  const r = await query<Record<string, unknown>>(`SELECT * FROM engine_charge_gate_archive WHERE gate_id = ANY($1::text[])`, [gateIds]);
  for (const row of r.rows) out.set(String(row.gate_id), toState(row));
  return out;
}

/** The Drive folder the gate docs go in: CHARGE_GATE_DRIVE_FOLDER, or one made once and remembered. */
async function folder(): Promise<string> {
  const set = process.env.CHARGE_GATE_DRIVE_FOLDER?.trim();
  if (set) return set;
  const held = await getMeta(FOLDER_META);
  if (held) return held;
  const f = await google.createFolder(FOLDER_NAME, process.env.CHARGE_GATE_DRIVE_PARENT?.trim() || null);
  await setMeta(FOLDER_META, f.id);
  return f.id;
}

/** The text of one gate event: the row as recorded, and the acceptance bundle it rests on, if any. */
export async function eventText(row: GateRow): Promise<{ title: string; content: string }> {
  const title = `Charge gate event ${row.gate_id}: ${row.kind} ${row.verdict} (${row.rail}, ${row.created_at.slice(0, 10)})`;
  const lines = [
    title,
    '',
    'Append-only record of one charge-gate event. Copied from the dashboard table engine_charge_gate; never edited.',
    '',
    `gate_id: ${row.gate_id}`,
    `kind: ${row.kind}`,
    `verdict: ${row.verdict}`,
    `rail: ${row.rail}`,
    `decided_by: ${row.decided_by}`,
    `recorded_by: ${row.recorded_by} (via ${row.via})`,
    `evidence_link (the decider's own Slack message): ${row.evidence_link}`,
    `created_at: ${row.created_at}`,
    `loop_id: ${row.loop_id ?? '(none)'}`,
    `runtime_verification_status: ${row.runtime_verification_status ?? '(none)'}`,
    `contract_version: ${row.contract_version ?? '(none)'}`,
    `bundle_ref: ${row.bundle_ref ?? '(none)'}`,
    `offer_id: ${row.offer_id ?? '(none)'}`,
    `scope: ${row.scope ?? '(none)'}`,
    `conditions: ${row.conditions === null ? '(none)' : JSON.stringify(row.conditions)}`,
    `notes: ${row.notes ?? '(none)'}`,
  ];
  if (row.bundle_ref && /^EV-\d+-[A-Z0-9]{4}$/.test(row.bundle_ref)) {
    try {
      const ev = await (await import('./evidence')).get(row.bundle_ref);
      if (ev) {
        const text = String((ev as unknown as { text?: string }).text ?? '');
        lines.push('', `Acceptance bundle ${ev.evidence_id} (${ev.name} v${ev.version}):`, '', text.slice(0, 60000));
      } else lines.push('', `Acceptance bundle ${row.bundle_ref}: not held in the evidence store.`);
    } catch (e) {
      lines.push('', `Acceptance bundle ${row.bundle_ref}: could not be read (${e instanceof Error ? e.message : String(e)}).`);
    }
  }
  return { title, content: lines.join('\n') };
}

/**
 * Archives one real gate row: the Drive doc first, then BHARAG with the doc's link. Each step that is already
 * held is skipped. Returns the state as it now stands, with the error of a step that failed; never throws for
 * a step failing (a database failure still throws).
 */
export async function archive(row: GateRow, opts: { dry_run?: boolean } = {}): Promise<{ ok: boolean; state: ArchiveState | null; did: string[]; error: string | null; dry_run?: boolean }> {
  if (row.test) return { ok: false, state: null, did: [], error: 'test rows are never archived' };
  const held = (await statesFor([row.gate_id])).get(row.gate_id) ?? null;
  if (held?.complete) return { ok: true, state: held, did: [], error: null };
  if (opts.dry_run) {
    const would = [held?.drive_link ? null : 'drive_doc', held?.bharag_id ? null : 'bharag'].filter(Boolean) as string[];
    return { ok: true, state: held, did: would.map((w) => `would write ${w}`), error: null, dry_run: true };
  }
  await query(
    `INSERT INTO engine_charge_gate_archive (gate_id) VALUES ($1) ON CONFLICT (gate_id) DO NOTHING`,
    [row.gate_id],
  );
  await query(`UPDATE engine_charge_gate_archive SET attempts = attempts + 1, updated_at = now() WHERE gate_id = $1`, [row.gate_id]);
  const did: string[] = [];
  let error: string | null = null;
  let driveLink = held?.drive_link ?? null;
  let driveId = held?.drive_doc_id ?? null;
  const text = await eventText(row);

  if (!driveLink) {
    if (!google.googleConfigured()) error = `drive: ${google.notConfiguredMessage()}`;
    else {
      try {
        const d = await google.createDoc(await folder(), text.title, text.content);
        if (!d.content_written) error = `drive: the Doc ${d.doc_id} was made but its text did not land (${d.error ?? 'unknown'})`;
        else {
          driveLink = d.link;
          driveId = d.doc_id;
          await query(`UPDATE engine_charge_gate_archive SET drive_doc_id = $2, drive_link = $3, updated_at = now() WHERE gate_id = $1 AND drive_link IS NULL`, [row.gate_id, driveId, driveLink]);
          did.push('drive_doc');
        }
      } catch (e) {
        error = `drive: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }

  if (driveLink && !held?.bharag_id) {
    const r = await bharag.ingest(
      'codex',
      {
        title: text.title,
        content: `${text.content}\n\nDrive evidence bundle: ${driveLink}`,
        source_type: 'manual',
        content_type: 'doc',
        project_tags: ['charge-gate', 'befg', 'honest-gate', row.kind],
        metadata: { doc_type: 'charge_gate_event', gate_id: row.gate_id, kind: row.kind, verdict: row.verdict, rail: row.rail, decided_by: row.decided_by, created_at: row.created_at, drive_bundle_link: driveLink, append_only: true, watch: 'DW-1796484756083-375E' },
      },
      { source: 'dashboard:charge_gate', kind: 'record' },
    );
    if (r.ok) {
      const id = r.id ?? `ingested ${new Date().toISOString()} (no id returned)`;
      await query(`UPDATE engine_charge_gate_archive SET bharag_workspace = $2, bharag_id = $3, updated_at = now() WHERE gate_id = $1 AND bharag_id IS NULL`, [row.gate_id, r.key_variable ?? 'codex', id]);
      did.push('bharag');
    } else error = `bharag: ${r.detail}`;
  }

  await query(
    `UPDATE engine_charge_gate_archive SET last_error = $2, archived_at = CASE WHEN drive_link IS NOT NULL AND bharag_id IS NOT NULL THEN coalesce(archived_at, now()) ELSE archived_at END, updated_at = now() WHERE gate_id = $1`,
    [row.gate_id, error],
  );
  const state = (await statesFor([row.gate_id])).get(row.gate_id) ?? null;
  await record({
    event_type: state?.complete ? 'charge_gate_archived' : 'charge_gate_archive_failed',
    subject_id: row.gate_id,
    lane: 'VFARM',
    actor: 'dashboard',
    source_ref: driveLink ?? row.evidence_link,
    detail: { gate_id: row.gate_id, did, drive_link: driveLink, bharag_id: state?.bharag_id ?? null, error },
    dedupe_key: `charge_gate_archive:${row.gate_id}:${state?.attempts ?? 0}`,
  }).catch(() => undefined);
  return { ok: Boolean(state?.complete), state, did, error };
}

/** Archives every real gate row that is not complete yet, oldest first. */
export async function archivePending(opts: { dry_run?: boolean; limit?: number } = {}): Promise<{ results: Array<{ gate_id: string; ok: boolean; did: string[]; error: string | null; drive_link: string | null; bharag_id: string | null }> }> {
  const { history } = await import('./chargeGate');
  const rows = (await history({ limit: 200 })).filter((r) => !r.test).reverse();
  const states = await statesFor(rows.map((r) => r.gate_id));
  const pending = rows.filter((r) => !states.get(r.gate_id)?.complete).slice(0, Math.max(1, Math.min(50, opts.limit ?? 50)));
  const results = [];
  for (const row of pending) {
    const a = await archive(row, { dry_run: opts.dry_run });
    results.push({ gate_id: row.gate_id, ok: a.ok, did: a.did, error: a.error, drive_link: a.state?.drive_link ?? null, bharag_id: a.state?.bharag_id ?? null });
  }
  return { results };
}
