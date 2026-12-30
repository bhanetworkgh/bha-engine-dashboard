/**
 * Everything vFarm records, as the dashboard holds it (24 Oct 2026, Destiny — D5).
 *
 * The snapshot's `history`, `layout` and `rover_config` blocks land in engine_vfarm_history
 * (migration 91, systemFeeds.storeHistory). This file reads them back: a per-farm summary for
 * the Monitoring Twin read, the six rover signals Jegan and Kavin's rover plan needs watched,
 * and the rows themselves for `read_vfarm_history`.
 *
 * Nothing here judges or opens an incident. A signal whose input vFarm does not send yet says
 * "not sent by vFarm yet" and is null, never zero: a zero and an unknown must never look alike.
 */
import { query } from './pg';

type Obj = Record<string, unknown>;
type Queryable = { query: typeof query };
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const ms = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
};
const NOT_SENT = 'not sent by vFarm yet';
export const DAY_MS = 24 * 3600 * 1000;

/** Which sections a farm holds, how many rows in the last 24 h and in all, and the newest. */
export interface SectionCount {
  section: string;
  rows: number;
  last_24h: number;
  latest_at: string | null;
}

export async function historyByFarm(db: Queryable = { query }): Promise<Map<string, SectionCount[]> | null> {
  try {
    const r = await db.query<{ farm_id: string; section: string; rows: string; last_24h: string; latest_at: string | null }>(
      `SELECT farm_id, section, count(*)::text AS rows,
              count(*) FILTER (WHERE at > now() - interval '24 hours')::text AS last_24h,
              to_char(max(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS latest_at
         FROM engine_vfarm_history WHERE gone_at IS NULL AND farm_id IS NOT NULL
        GROUP BY farm_id, section ORDER BY farm_id, section`,
    );
    const m = new Map<string, SectionCount[]>();
    for (const x of r.rows) {
      const list = m.get(x.farm_id) ?? [];
      list.push({ section: x.section, rows: Number(x.rows), last_24h: Number(x.last_24h), latest_at: x.latest_at });
      m.set(x.farm_id, list);
    }
    return m;
  } catch {
    return null;
  }
}

/** What the newest real snapshot said about its history block: truncated or failed sections are shown, never hidden. */
export async function lastHistoryReport(db: Queryable = { query }): Promise<{ taken_at: string; truncated: string[]; errors: Record<string, string>; refused: Record<string, number> } | null> {
  try {
    const r = await db.query<{ taken_at: string; history: unknown }>(
      `SELECT to_char(taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS taken_at, history
         FROM engine_vfarm_snapshots WHERE synthetic = false AND history IS NOT NULL ORDER BY taken_at DESC LIMIT 1`,
    );
    const row = r.rows[0];
    if (!row || !isObj(row.history)) return null;
    const secs = isObj(row.history.sections) ? row.history.sections : {};
    const truncated: string[] = [];
    const refused: Record<string, number> = {};
    for (const [k, v] of Object.entries(secs)) {
      if (!isObj(v)) continue;
      if (v.truncated === true) truncated.push(k);
      if (Number(v.refused) > 0) refused[k] = Number(v.refused);
    }
    const errors: Record<string, string> = {};
    if (isObj(row.history.errors)) for (const [k, v] of Object.entries(row.history.errors)) errors[k] = String(v);
    return { taken_at: row.taken_at, truncated, errors, refused };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ rover signals */

export interface RoverInputs {
  now: number;
  /** Devices of the farm that are rovers (by type or id), with their stored presence. */
  rovers: Array<{ device_id: string; status: string | null; last_seen_at: string | null }>;
  runs: Obj[];
  stops: Obj[];
  videos: Obj[];
  schedules: Obj[];
  /**
   * The rover's scheduled passes (28 Oct 2026, D3): vFarm's `rover_passes` section, one row per
   * pass with rover_pass.summarize's facts (stops, distance, photos, where it ended), the same
   * function vFarm's own ledger lane uses. Optional: older callers send none.
   */
  passes?: Obj[];
}

/** One rover pass as the twin shows it: vFarm's own facts, nothing worked out here but the duration. */
export interface RoverPass {
  id: string;
  device_id: string | null;
  place: string | null;
  status: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_s: number | null;
  stops_done: number | null;
  stops_planned: number | null;
  distance_mm: number | null;
  images_taken: number | null;
  images_sent: number | null;
  images_not_sent: number;
  failed_stops: Array<{ seq: unknown; reason: string | null }>;
  position_mm: number | null;
  position_known: boolean | null;
  returned_home: boolean | null;
  needs_manual_check: boolean | null;
  edge_version: string | null;
}

export interface RoverSignal<T> {
  value: T | null;
  note: string;
}

export interface RoverSignals {
  rover_devices: string[];
  heartbeat_age_s: RoverSignal<Array<{ device_id: string; age_s: number | null; status: string | null }>>;
  runs_24h: RoverSignal<{ expected: number | null; started: number; completed: number; failed: number; in_progress: number }>;
  run_duration_vs_expected: RoverSignal<{ runs: number; median_s: number | null; max_s: number | null; expected_s: number | null; over_expected: number | null }>;
  limit_hit_24h: RoverSignal<number>;
  stops_without_frame_24h: RoverSignal<{ stops: number; without_frame: number }>;
  upload_backlog: RoverSignal<{ waiting: number; failed: number; oldest_age_s: number | null }>;
  /** The newest passes, newest first (at most 20 over the last 8 days). Null when vFarm sends none. */
  passes: RoverSignal<RoverPass[]>;
  /** Where the run figures came from: vFarm's run rows, its pass summaries, or nothing. */
  run_source: 'runs' | 'passes' | 'none';
  thresholds: string;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};
const metaOf = (r: Obj): Obj => (isObj(r.meta) ? r.meta : {});
/** A run's own time budget, where vFarm sends one (Kavin's per-run budget, Sun 25 Oct). */
const budgetOf = (r: Obj): number | null => {
  const m = metaOf(r);
  for (const k of ['time_budget_s', 'budget_s', 'max_duration_s', 'expected_duration_s']) {
    const v = Number((m as Obj)[k] ?? (r as Obj)[k]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
};
/** A run that ended on its limit or budget, where vFarm says so. Null when the run carries no such field. */
const limitHitOf = (r: Obj): boolean | null => {
  const m = metaOf(r);
  if (typeof m.limit_hit === 'boolean') return m.limit_hit;
  if (typeof r.limit_hit === 'boolean') return r.limit_hit as boolean;
  const reason = String(m.end_reason ?? m.stop_reason ?? r.end_reason ?? '').toLowerCase();
  if (!reason) return null;
  return /limit|timeout|budget/.test(reason);
};

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));
const failedStopsOf = (p: Obj): Array<{ seq: unknown; reason: string | null }> =>
  Array.isArray(p.failed_stops) ? p.failed_stops.filter(isObj).map((f) => ({ seq: f.seq ?? null, reason: str(f.reason) })) : [];

/** One pass row as vFarm sent it, in the twin's shape. */
export function passOf(p: Obj): RoverPass {
  const a = ms(p.started_at);
  const b = ms(p.ended_at);
  return {
    id: String(p.id ?? ''),
    device_id: str(p.device_id),
    place: str(p.place),
    status: str(p.status),
    started_at: str(p.started_at),
    ended_at: str(p.ended_at),
    duration_s: a !== null && b !== null && b >= a ? Math.round((b - a) / 1000) : null,
    stops_done: num(p.stops_done),
    stops_planned: num(p.stops_planned),
    distance_mm: num(p.distance_mm),
    images_taken: num(p.images_taken),
    images_sent: num(p.images_sent),
    images_not_sent: Array.isArray(p.images_not_sent) ? p.images_not_sent.length : 0,
    failed_stops: failedStopsOf(p),
    position_mm: num(p.position_mm),
    position_known: bool(p.position_known),
    returned_home: bool(p.returned_home),
    needs_manual_check: bool(p.needs_manual_check),
    edge_version: str(p.edge_version),
  };
}

/** The six rover signals, pure. Thresholds are not set: these are readings, not verdicts. */
export function roverSignals(x: RoverInputs): RoverSignals {
  const since = x.now - DAY_MS;
  const inDay = (v: unknown) => {
    const t = ms(v);
    return t !== null && t > since && t <= x.now + 60_000;
  };
  // vFarm's run rows win where it sends them; otherwise its pass summaries stand in (28 Oct 2026):
  // a pass is one scheduled run, with the same status, start and end. The note says which.
  const passes = x.passes ?? [];
  const runSource: RoverSignals['run_source'] = x.runs.length ? 'runs' : passes.length ? 'passes' : 'none';
  const runRows = runSource === 'passes' ? passes : x.runs;
  const fromPasses = runSource === 'passes' ? ' Counted from the rover\'s pass summaries (vFarm sends passes, not run rows).' : '';
  const runs = runRows.filter((r) => inDay(r.started_at) || inDay(r.ended_at) || inDay(r.updated_at));
  const started = runRows.filter((r) => inDay(r.started_at));
  const status = (r: Obj) => String(r.status ?? '').toLowerCase();

  const heartbeat = x.rovers.map((d) => {
    const t = ms(d.last_seen_at);
    return { device_id: d.device_id, age_s: t === null ? null : Math.max(0, Math.round((x.now - t) / 1000)), status: d.status };
  });

  const enabled = x.schedules.filter((s) => s.enabled !== false && Number(s.interval_minutes) > 0);
  const expected = enabled.length ? enabled.reduce((n, s) => n + Math.floor(1440 / Number(s.interval_minutes)), 0) : null;

  const done = runs.filter((r) => status(r) === 'complete' && ms(r.started_at) !== null && ms(r.ended_at) !== null);
  const durations = done.map((r) => Math.max(0, Math.round(((ms(r.ended_at) as number) - (ms(r.started_at) as number)) / 1000)));
  const budgets = done.map(budgetOf).filter((v): v is number => v !== null);
  const expectedS = budgets.length ? median(budgets) : null;
  const over = expectedS === null ? null : done.filter((r, i) => durations[i] > (budgetOf(r) ?? expectedS)).length;

  const limitFlags = runs.map(limitHitOf);
  const limitKnown = limitFlags.some((v) => v !== null);

  const stops = x.stops.filter((s) => inDay(s.arrived_at) && (s.left_at !== null && s.left_at !== undefined));
  const noFrame = stops.filter((s) => s.snapshot_key === null || s.snapshot_key === undefined || s.snapshot_key === '');
  // Without stop rows, a pass still says it: a stop is reached when it is done or failed only on
  // its camera (snapshot_failed), and that camera failure is the stop with no frame.
  const dayPasses = passes.filter((p) => inDay(p.started_at) || inDay(p.ended_at));
  const passStops = dayPasses.reduce((n, p) => n + (num(p.stops_done) ?? 0) + failedStopsOf(p).filter((f) => f.reason === 'snapshot_failed').length, 0);
  const passNoFrame = dayPasses.reduce((n, p) => n + failedStopsOf(p).filter((f) => f.reason === 'snapshot_failed').length, 0);
  const stopsFromPasses = !x.stops.length && dayPasses.length > 0;
  const unsent = dayPasses.filter((p) => Array.isArray(p.images_not_sent) && p.images_not_sent.length > 0);
  const backlogFromPasses = !x.videos.length && dayPasses.length > 0;
  const recent = [...passes]
    .filter((p) => { const t = ms(p.ended_at) ?? ms(p.started_at) ?? ms(p.at); return t !== null && t > x.now - 8 * DAY_MS; })
    .sort((p, q) => (ms(q.ended_at) ?? ms(q.started_at) ?? 0) - (ms(p.ended_at) ?? ms(p.started_at) ?? 0))
    .slice(0, 20)
    .map(passOf);

  const waiting = x.videos.filter((v) => String(v.upload_state ?? '') === 'pending');
  const failedVideos = x.videos.filter((v) => String(v.upload_state ?? '') === 'failed');
  const oldest = waiting.map((v) => ms(v.created_at) ?? ms(v.at)).filter((v): v is number => v !== null);

  return {
    rover_devices: x.rovers.map((d) => d.device_id),
    heartbeat_age_s: x.rovers.length
      ? { value: heartbeat, note: 'Seconds since vFarm last saw each rover (its stored last_seen_at), with its stored status. Presence is vFarm\'s rule, not worked out here.' }
      : { value: null, note: 'No rover device is listed for this farm.' },
    runs_24h: {
      value: {
        expected,
        started: started.length,
        completed: runs.filter((r) => status(r) === 'complete').length,
        failed: runs.filter((r) => status(r) === 'failed').length,
        in_progress: runs.filter((r) => ['recording', 'uploading'].includes(status(r))).length,
      },
      note: (expected === null
        ? 'Runs in the last 24 h by status. No enabled rover schedule is sent, so the expected count is unknown.'
        : 'Runs in the last 24 h by status; expected is 1,440 minutes over each enabled schedule\'s interval, summed.') + fromPasses,
    },
    run_duration_vs_expected: {
      value: { runs: done.length, median_s: median(durations), max_s: durations.length ? Math.max(...durations) : null, expected_s: expectedS, over_expected: over },
      note: (expectedS === null
        ? `Durations of complete runs in the last 24 h. The expected duration (a run's time budget) is ${NOT_SENT}, so nothing is compared.`
        : 'Durations of complete runs in the last 24 h against each run\'s own time budget.') + fromPasses,
    },
    limit_hit_24h: limitKnown
      ? { value: limitFlags.filter((v) => v === true).length, note: 'Runs in the last 24 h that ended on their limit or time budget, as vFarm marks them.' }
      : { value: null, note: `Whether a run ended on its limit is ${NOT_SENT} (no run carries limit_hit or an end reason).` },
    stops_without_frame_24h: stopsFromPasses
      ? { value: { stops: passStops, without_frame: passNoFrame }, note: 'Stops the rover reached in the last 24 h, from its pass summaries, and those where only the camera failed (snapshot_failed), so no photo was taken.' }
      : { value: { stops: stops.length, without_frame: noFrame.length }, note: 'Finished stops in the last 24 h, and those with no frame stored for them (no snapshot_key).' },
    upload_backlog: backlogFromPasses
      ? (() => {
          const t = unsent.map((p) => ms(p.ended_at) ?? ms(p.started_at)).filter((v): v is number => v !== null);
          return {
            value: { waiting: unsent.reduce((n, p) => n + (p.images_not_sent as unknown[]).length, 0), failed: 0, oldest_age_s: t.length ? Math.round((x.now - Math.min(...t)) / 1000) : null },
            note: 'Photos taken in the last 24 h that the pass reports as not sent yet, from its pass summaries, and how long ago the oldest such pass ended. vFarm sends no run videos, so none are counted.',
          };
        })()
      : {
          value: { waiting: waiting.length, failed: failedVideos.length, oldest_age_s: oldest.length ? Math.round((x.now - Math.min(...oldest)) / 1000) : null },
          note: 'Run videos vFarm still holds as pending upload, the oldest one\'s age, and those marked failed.',
        },
    passes: passes.length
      ? { value: recent, note: 'The rover\'s scheduled passes as vFarm summarises them (stops, distance, photos, where it ended), newest first, at most 20 over the last 8 days. The same facts vFarm writes to its own ledger.' }
      : { value: null, note: `Rover pass summaries are ${NOT_SENT} for this farm.` },
    run_source: runSource,
    thresholds: 'Rover pass failure thresholds are live (17 Dec 2026): 1 failed pass is an advisory; 2 failed in a row, 3 or more of the last 8, or needs_manual_check still set at the next pass opens a rover_pass incident, cleared after 2 clean passes in a row. The other readings here have no limits set.',
  };
}

/** The inputs for one farm, read from the history table and the devices table. */
export async function roverInputs(farmId: string, devices: Array<{ device_id: string; device_type: string | null; status: string | null; last_seen_at: string | null }>, db: Queryable = { query }): Promise<RoverInputs | null> {
  try {
    const r = await db.query<{ section: string; row: Obj }>(
      `SELECT section, row FROM engine_vfarm_history
        WHERE farm_id = $1 AND gone_at IS NULL
          AND (section IN ('rover_schedules') OR (section IN ('rover_runs', 'rover_stops', 'rover_videos', 'rover_passes') AND (at IS NULL OR at > now() - interval '8 days')))`,
      [farmId],
    );
    const by = (s: string) => r.rows.filter((x) => x.section === s).map((x) => x.row);
    const runs = by('rover_runs');
    const passes = by('rover_passes');
    const runDevices = new Set([...runs, ...passes].map((x) => String(x.device_id ?? '')).filter(Boolean));
    const rovers = devices.filter((d) => /rover/i.test(d.device_type ?? '') || /rover/i.test(d.device_id) || runDevices.has(d.device_id));
    return { now: Date.now(), rovers: rovers.map((d) => ({ device_id: d.device_id, status: d.status, last_seen_at: d.last_seen_at })), runs, stops: by('rover_stops'), videos: by('rover_videos'), schedules: by('rover_schedules'), passes };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ rows, for the read tool */

/**
 * A device named the way a person sees it (9 Dec 2026, Destiny — UO5J: Genie asked for "Ph_01", the pH
 * sensor's screen name, and the history read found nothing, because the rows are keyed rack1_ph). An exact
 * device id wins; otherwise a device whose vFarm name matches, ignoring case, spaces, hyphens and underscores.
 * Pure. Returns every id that fits, so a name two devices share is not quietly read as one of them.
 */
export function matchDevice(devices: Array<{ device_id: string; name: string | null }>, ref: string): { ids: string[]; matched_by: 'id' | 'name' | null } {
  const r = ref.trim();
  if (!r) return { ids: [], matched_by: null };
  if (devices.some((d) => d.device_id === r)) return { ids: [r], matched_by: 'id' };
  const norm = (v: string) => v.toLowerCase().replace(/[\s_-]+/g, '');
  const want = norm(r);
  const byName = devices.filter((d) => d.name && norm(d.name) === want).map((d) => d.device_id);
  if (byName.length) return { ids: [...new Set(byName)], matched_by: 'name' };
  const byId = devices.filter((d) => norm(d.device_id) === want).map((d) => d.device_id);
  return byId.length ? { ids: [...new Set(byId)], matched_by: 'id' } : { ids: [], matched_by: null };
}

/** The devices of these farms with their vFarm names, for matchDevice. */
export async function devicesOf(farmIds: string[], db: Queryable = { query }) {
  const r = await db.query<{ device_id: string; name: string | null }>(
    `SELECT device_id, fields->>'name' AS name FROM engine_vfarm_devices WHERE farm_id = ANY($1::text[])`, [farmIds]);
  return r.rows;
}

export async function readRows(opts: { farm_ids: string[]; section: string; since?: string | null; until?: string | null; device_id?: string | null; device_ids?: string[] | null; limit: number; include_gone?: boolean; row_id?: string | null; contains?: string | null }, db: Queryable = { query }) {
  const params: unknown[] = [opts.farm_ids, opts.section];
  const where = [`farm_id = ANY($1::text[])`, `section = $2`];
  if (!opts.include_gone) where.push('gone_at IS NULL');
  if (opts.since) { params.push(opts.since); where.push(`at >= $${params.length}::timestamptz`); }
  if (opts.until) { params.push(opts.until); where.push(`at <= $${params.length}::timestamptz`); }
  if (opts.device_ids?.length) { params.push(opts.device_ids); where.push(`device_id = ANY($${params.length}::text[])`); }
  else if (opts.device_id) { params.push(opts.device_id); where.push(`device_id = $${params.length}`); }
  // 17 Dec 2026: find one row by its own key (a relay event id, a request id) or by text inside it (a log line). strpos, never LIKE, so % and _ are characters.
  if (opts.row_id) { params.push(opts.row_id); where.push(`source_id = $${params.length}`); }
  if (opts.contains) { params.push(opts.contains.toLowerCase()); where.push(`strpos(lower(row::text), $${params.length}) > 0`); }
  const count = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM engine_vfarm_history WHERE ${where.join(' AND ')}`, params);
  params.push(opts.limit);
  const rows = await db.query<{ source_id: string; farm_id: string; device_id: string | null; at: string | null; row: Obj; gone_at: string | null }>(
    `SELECT source_id, farm_id, device_id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, row,
            to_char(gone_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS gone_at
       FROM engine_vfarm_history WHERE ${where.join(' AND ')} ORDER BY at DESC NULLS LAST, source_id LIMIT $${params.length}`,
    params,
  );
  return { matched: Number(count.rows[0]?.n ?? 0), rows: rows.rows };
}

/**
 * An empty answer says where the rows are (30 Dec 2026: Genie wrote on WH6L that vFarm held no rows for a drain
 * test while hw_events held rows 1248 and 1260 for it). Same farms, devices and window, every other section; and
 * this section with no window, for a time given in the wrong zone.
 */
export async function elsewhere(opts: { farm_ids: string[]; section: string; since?: string | null; until?: string | null; device_ids?: string[] | null }, db: Queryable = { query }) {
  const params: unknown[] = [opts.farm_ids];
  const where = (col: string) => {
    const w = ['farm_id = ANY($1::text[])'];
    if (opts.since) { params.push(opts.since); w.push(`${col} >= $${params.length}::timestamptz`); }
    if (opts.until) { params.push(opts.until); w.push(`${col} <= $${params.length}::timestamptz`); }
    if (opts.device_ids?.length) { params.push(opts.device_ids); w.push(`device_id = ANY($${params.length}::text[])`); }
    return w.join(' AND ');
  };
  const history = where('at');
  const readings = where('read_at');
  const same = await db.query<{ section: string; n: number }>(
    `SELECT section, count(*)::int AS n FROM engine_vfarm_history WHERE ${history} AND gone_at IS NULL GROUP BY section
     UNION ALL SELECT 'readings', count(*)::int FROM engine_vfarm_readings WHERE ${readings} HAVING count(*) > 0`,
    params,
  );
  const anyTime = await db.query<{ n: number; newest_at: string | null }>(
    opts.section === 'readings'
      ? `SELECT count(*)::int AS n, to_char(max(read_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS newest_at FROM engine_vfarm_readings WHERE farm_id = ANY($1::text[])`
      : `SELECT count(*)::int AS n, to_char(max(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS newest_at FROM engine_vfarm_history WHERE farm_id = ANY($1::text[]) AND section = $2`,
    opts.section === 'readings' ? [opts.farm_ids] : [opts.farm_ids, opts.section],
  );
  return {
    other_sections_same_window: Object.fromEntries(same.rows.filter((r) => r.section !== opts.section).map((r) => [r.section, r.n])),
    this_section_any_time: { rows: anyTime.rows[0]?.n ?? 0, newest_at: anyTime.rows[0]?.newest_at ?? null },
  };
}

/**
 * The alerts vFarm fired, as it posted each one (23 Dec 2026, Destiny): engine_vfarm_alert_events, the only place a
 * "device silent" alert is held. Genie asked for those got 0 from the history sections while 11 were here. With no farm
 * named, an alert that names no farm or one no longer listed still counts; only a simulated farm's is left out.
 * `counts` covers every match, so "how many" never depends on the limit.
 */
export interface AlertEventCount { rule_id: string | null; rule_name: string | null; kind: string | null; meaning: string; count: number }
const alertMeaning = (kind: string | null): string =>
  kind === 'device_offline' ? 'went silent' : kind === 'device_online' ? 'came back online' : kind === 'clear' ? 'cleared' : 'fired';

const span = (ms: number): string => {
  const min = Math.max(0, Math.floor(ms / 60000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
};

/**
 * How long a silence lasted, worked out here so no reader has to (30 Dec 2026: Genie subtracted two times itself and
 * told Jegan "about 2 hours" overstated a silence that was already 2 h 39 min). Counted from the alert, which fires
 * after the silence starts, so it is a floor.
 */
export function silentFor(firedAt: string, backAt: string | null, now: Date = new Date()): { back_at: string | null; silent_for_at_least: string; still_silent: boolean } | null {
  const from = Date.parse(firedAt);
  const to = backAt ? Date.parse(backAt) : now.getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return { back_at: backAt, silent_for_at_least: span(to - from), still_silent: !backAt };
}

export async function readAlertEvents(opts: { farm_ids: string[] | null; exclude_farm_ids?: string[]; rule_id?: string | null; since?: string | null; until?: string | null; device_ids?: string[] | null; limit: number; row_id?: string | null; contains?: string | null }, db: Queryable = { query }) {
  const params: unknown[] = [];
  const where = ['true'];
  const add = (v: unknown, clause: (n: string) => string) => { params.push(v); where.push(clause(`$${params.length}`)); };
  if (opts.farm_ids) add(opts.farm_ids, (n) => `farm_id = ANY(${n}::text[])`);
  else if (opts.exclude_farm_ids?.length) add(opts.exclude_farm_ids, (n) => `(farm_id IS NULL OR NOT (farm_id = ANY(${n}::text[])))`);
  if (opts.rule_id) add(opts.rule_id, (n) => `rule_id = ${n}`);
  if (opts.since) add(opts.since, (n) => `fired_at >= ${n}::timestamptz`);
  if (opts.until) add(opts.until, (n) => `fired_at <= ${n}::timestamptz`);
  if (opts.device_ids?.length) add(opts.device_ids, (n) => `device_id = ANY(${n}::text[])`);
  if (opts.row_id) add(opts.row_id, (n) => `event_id = ${n}`);
  if (opts.contains) add(opts.contains.toLowerCase(), (n) => `strpos(lower(payload::text), ${n}) > 0`);
  const counts = await db.query<{ rule_id: string | null; rule_name: string | null; kind: string | null; n: number }>(
    `SELECT rule_id, max(rule_name) AS rule_name, kind, count(*)::int AS n FROM engine_vfarm_alert_events
      WHERE ${where.join(' AND ')} GROUP BY rule_id, kind ORDER BY n DESC, rule_id, kind`,
    params,
  );
  const rows = await db.query<Record<string, unknown> & { kind: string | null; rule_id: string | null; fired_at: string; back_at: string | null }>(
    `SELECT event_id, rule_id, rule_name, kind, severity, metric, value, device_id, farm_id, farm, place_path,
            to_char(fired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS fired_at,
            (SELECT to_char(min(o.fired_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM engine_vfarm_alert_events o
              WHERE o.kind = 'device_online' AND o.device_id = e.device_id AND o.farm_id IS NOT DISTINCT FROM e.farm_id AND o.fired_at > e.fired_at) AS back_at
       FROM engine_vfarm_alert_events e WHERE ${where.join(' AND ')} ORDER BY fired_at DESC, event_id LIMIT $${params.length + 1}`,
    [...params, opts.limit],
  );
  return {
    matched: counts.rows.reduce((t, r) => t + r.n, 0),
    counts: counts.rows.map((r): AlertEventCount => ({ rule_id: r.rule_id, rule_name: r.rule_name, kind: r.kind, meaning: alertMeaning(r.kind), count: r.n })),
    rows: rows.rows.map(({ back_at, ...r }) => (r.kind === 'device_offline' || (r.rule_id === 'device_silent' && r.kind === 'single') ? { ...r, ...silentFor(r.fired_at, back_at) } : r)),
  };
}

export async function readReadings(opts: { farm_ids: string[]; since?: string | null; until?: string | null; device_id?: string | null; device_ids?: string[] | null; metric?: string | null; limit: number }, db: Queryable = { query }) {
  const params: unknown[] = [opts.farm_ids];
  const where = ['farm_id = ANY($1::text[])', 'synthetic = false'];
  if (opts.since) { params.push(opts.since); where.push(`read_at >= $${params.length}::timestamptz`); }
  if (opts.until) { params.push(opts.until); where.push(`read_at <= $${params.length}::timestamptz`); }
  if (opts.device_ids?.length) { params.push(opts.device_ids); where.push(`device_id = ANY($${params.length}::text[])`); }
  else if (opts.device_id) { params.push(opts.device_id); where.push(`device_id = $${params.length}`); }
  if (opts.metric) { params.push(opts.metric); where.push(`metric = $${params.length}`); }
  const count = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM engine_vfarm_readings WHERE ${where.join(' AND ')}`, params);
  params.push(opts.limit);
  const rows = await db.query(
    `SELECT farm_id, device_id, metric, value, unit, status, to_char(read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS read_at
       FROM engine_vfarm_readings WHERE ${where.join(' AND ')} ORDER BY read_at DESC LIMIT $${params.length}`,
    params,
  );
  return { matched: Number(count.rows[0]?.n ?? 0), rows: rows.rows };
}
