/**
 * The Farm Health ledger path (F1V5, Jason, 19 Dec 2026: "farm health as a proper
 * ledger signal, not just a visual on the Twin").
 *
 * vFarm works out each farm's health (neutral, healthy, warning, critical) and
 * sends it on every snapshot; until this it stopped at the dashboard's farm row.
 * Each change is now one `farm_health_signal` engine event in lane GENIE, which
 * Genie reads with read_engine_events or read_monitoring_twin, and the same
 * entry is shown on the Monitoring Twin page. Simulated and unlisted farms and
 * farms with no device are never written.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';

export const EVENT = 'farm_health_signal';
/** A change of counts alone (same status) is written at most this often. */
export const COUNTS_GAP_MS = 60 * 60_000;

export interface Health {
  status: string;
  device_count: number | null;
  online_count: number | null;
  offline_count: number | null;
  unhealthy_count: number | null;
}

export interface Entry extends Health {
  event_id: number;
  farm_id: string;
  farm_name: string | null;
  at: string;
  previous_status: string | null;
}

/** Why a reading is a new ledger entry, or null. Pure. */
export function changeOf(prev: (Health & { at: string }) | null, now: Health, atMs: number): 'first' | 'status' | 'counts' | null {
  if (!prev) return 'first';
  if (prev.status !== now.status) return 'status';
  const moved = prev.device_count !== now.device_count || prev.offline_count !== now.offline_count || prev.unhealthy_count !== now.unhealthy_count;
  return moved && atMs - Date.parse(prev.at) >= COUNTS_GAP_MS ? 'counts' : null;
}

/** The newest ledger entry for each farm. */
export async function latest(): Promise<Map<string, Entry>> {
  const r = await query<{ id: string; subject_id: string; at: Date; detail: Record<string, unknown> }>(
    `SELECT DISTINCT ON (subject_id) id, subject_id, at, detail FROM engine_events WHERE event_type = $1 ORDER BY subject_id, at DESC, id DESC`,
    [EVENT],
  );
  return new Map(
    r.rows.map((e) => [e.subject_id, { ...(e.detail as unknown as Health & { farm_name: string | null; previous_status: string | null }), event_id: Number(e.id), farm_id: e.subject_id, at: new Date(e.at).toISOString() }]),
  );
}

/** Writes an entry for every real farm whose health moved. Called after a snapshot; returns how many. */
export async function write(): Promise<number> {
  const farms = await query<Health & { farm_id: string; name: string | null; snapshot_at: Date }>(
    `SELECT farm_id, name, status, device_count, online_count, offline_count, unhealthy_count, snapshot_at
       FROM engine_vfarm_farms
      WHERE unlisted_at IS NULL AND coalesce((fields->>'synthetic')::boolean, false) = false
        AND status IS NOT NULL AND coalesce(device_count, 0) > 0`,
  );
  const last = await latest();
  let n = 0;
  for (const f of farms.rows) {
    const taken = new Date(f.snapshot_at);
    const prev = last.get(f.farm_id) ?? null;
    const why = changeOf(prev, f, taken.getTime());
    if (!why) continue;
    const r = await engineEvents.record({
      event_type: EVENT,
      at: taken.toISOString(),
      subject_id: f.farm_id,
      lane: 'GENIE',
      actor: 'monitoring-twin',
      source_ref: 'https://dashboard.bhanetwork.org/monitoring-twin',
      detail: {
        farm_name: f.name,
        status: f.status,
        previous_status: prev?.status ?? null,
        device_count: f.device_count,
        online_count: f.online_count,
        offline_count: f.offline_count,
        unhealthy_count: f.unhealthy_count,
        why_written: why,
      },
      dedupe_key: `${EVENT}:${f.farm_id}:${taken.toISOString()}`,
    });
    if (r.recorded) n++;
  }
  return n;
}
