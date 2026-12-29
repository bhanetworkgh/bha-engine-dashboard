/**
 * Planned maintenance windows on a farm (4 Dec 2026, Destiny — Jason's approval in C0ASMPYQLG3 1796409571.836749,
 * LOOP-1796409616586-KZTN: the Coimbatore rack's NFT install and sensor rewiring, until end of day Fri 11 Dec 2026).
 * Until this a window was only a loop's text: nothing read it, so planned offline cards still posted, opened
 * incidents and counted against uptime.
 *
 * A window names a farm, the devices it covers (an entry ending in `*` is a prefix: `relay*` is every relay),
 * whether it also covers the farm's feed going silent (when the gateway is in it), from and to, and the loop it
 * rests on. An offline incident (and feed_silent, when covered) that opens inside a window carries its id
 * (`planned_window_id`). Such an incident:
 * - is never posted to the monitoring channel (monitoringNotify.notifyDue);
 * - goes to the ledger tagged `planned_maintenance`, which Logstream and the self-healing scorecard count apart
 *   (logstream.excludedReason);
 * - is left out of the farm's uptime (monitoringTwin.monitoringData).
 * Out-of-range readings are never covered: a reading is data, and the window is about devices going dark.
 * Outside the window the normal rules hold. Written only by set_monitoring_window (Destiny or Jason).
 */
import { query, type Queryable } from './pg';

export type MonitoringWindow = {
  window_id: string;
  farm_id: string;
  devices: string[];
  covers_feed: boolean;
  starts_at: string;
  ends_at: string;
  loop_id: string | null;
  reason: string;
  set_by: string;
  ended_at?: string | null;
  /** Covered devices reporting inside the window are flagged (powerHold.ts). */
  must_stay_off?: boolean;
};

/** The kinds a window covers. */
export const COVERED_KINDS = ['offline', 'feed_silent'] as const;

/** Does this device name match one of the window's entries? Case-blind; `x*` is a prefix. Pure. */
export function deviceMatches(entries: string[], device: string | null): boolean {
  if (!device) return false;
  const d = device.toLowerCase();
  return entries.some((e) => {
    const p = e.trim().toLowerCase();
    if (!p) return false;
    return p.endsWith('*') ? d.startsWith(p.slice(0, -1)) : d === p;
  });
}

/** The window that covers this fault at this time, or null. Pure. */
export function windowFor(
  windows: MonitoringWindow[],
  f: { farm_id: string; device_id: string | null; kind: string },
  atMs: number,
): MonitoringWindow | null {
  if (!(COVERED_KINDS as readonly string[]).includes(f.kind)) return null;
  for (const w of windows) {
    if (w.farm_id !== f.farm_id) continue;
    const from = Date.parse(w.starts_at);
    const to = Math.min(Date.parse(w.ends_at), w.ended_at ? Date.parse(w.ended_at) : Infinity);
    if (!(atMs >= from && atMs < to)) continue;
    if (f.kind === 'feed_silent' ? w.covers_feed : deviceMatches(w.devices, f.device_id)) return w;
  }
  return null;
}

const ISO = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const COLS = `window_id, farm_id, devices, covers_feed, ${ISO('starts_at')} AS starts_at, ${ISO('ends_at')} AS ends_at, loop_id, reason, set_by, ${ISO('ended_at')} AS ended_at, must_stay_off`;

/** Windows that are running now or start later. */
export async function current(db: Queryable = { query }): Promise<MonitoringWindow[]> {
  return (await db.query<MonitoringWindow>(`SELECT ${COLS} FROM engine_monitoring_windows WHERE ended_at IS NULL AND ends_at > now() ORDER BY starts_at`)).rows;
}

/** Every window, newest first (the read). */
export async function recent(limit = 20): Promise<MonitoringWindow[]> {
  return (await query<MonitoringWindow>(`SELECT ${COLS} FROM engine_monitoring_windows ORDER BY starts_at DESC LIMIT $1`, [limit])).rows;
}

/**
 * Marks every covered incident that opened inside the window (and is not yet marked). Run when a window is set,
 * so the faults from before the code knew of it are counted apart too. Returns the incident ids marked.
 */
export async function backfill(w: MonitoringWindow): Promise<string[]> {
  const rows = await query<{ incident_id: string; device_id: string | null; kind: string }>(
    `SELECT incident_id, device_id, kind FROM engine_monitoring_incidents
      WHERE farm_id = $1 AND planned_window_id IS NULL AND kind = ANY($2) AND opened_at >= $3 AND opened_at < LEAST($4::timestamptz, coalesce($5::timestamptz, 'infinity'))`,
    [w.farm_id, COVERED_KINDS, w.starts_at, w.ends_at, w.ended_at ?? null],
  );
  const ids = rows.rows.filter((r) => (r.kind === 'feed_silent' ? w.covers_feed : deviceMatches(w.devices, r.device_id))).map((r) => r.incident_id);
  if (!ids.length) return [];
  await query(`UPDATE engine_monitoring_incidents SET planned_window_id = $2 WHERE incident_id = ANY($1)`, [ids, w.window_id]);
  // The dashboard's own copy of each one already in the ledger gets the tag too, so Logstream counts it apart.
  await query(
    `UPDATE engine_incidents e SET fields = jsonb_set(e.fields, '{payload,impact_tags}', coalesce(e.fields->'payload'->'impact_tags', '[]'::jsonb) || '["planned_maintenance"]'::jsonb)
      FROM engine_monitoring_incidents m
     WHERE m.incident_id = ANY($1) AND m.ledger_id IS NOT NULL AND e.natural_id = m.ledger_id
       AND NOT coalesce(e.fields->'payload'->'impact_tags', '[]'::jsonb) ? 'planned_maintenance'`,
    [ids],
  );
  return ids;
}

export function newWindowId(now = Date.now()): string {
  return `MW-${now}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}
