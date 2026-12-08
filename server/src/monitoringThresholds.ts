/**
 * Threshold records: one device's metric judged on its own bands, not on the crop profile.
 *
 * Built 8 Dec 2026 (Destiny; Jason in C0ASMPYQLG3 1796657547.133819, DW-1796658247253-80B4).
 * RACK1_WTEMP, the water sensor on farm 21dde23e, was being judged against the tomato
 * profile's air temperature range for its stage, so a 27.4 °C water reading opened an
 * incident against "26" that was never a water limit. A threshold record gives a device
 * and metric its own warning and critical bands, owned by a named person, with an id
 * Genie, vFarm Assist, Media Twin and alerts can cite.
 *
 * Rules:
 * - One active record per farm, device and metric. A change is a new version that
 *   supersedes the old one; a record is never edited or deleted.
 * - While a device and metric have an active record, that metric is judged on the record
 *   and the crop profile's stage range for it is not used.
 * - A reading in the warning band opens a warning incident; in the critical band, a
 *   critical one. An open incident that moves from warning to critical is raised.
 * - Only Destiny or Jason set a record.
 */
import { query, withTransaction, type Queryable } from './pg';

export const SETTERS = ['U0AEW3TBYH1', 'U0A9V97949F'] as const;

export interface Threshold {
  threshold_id: string;
  farm_id: string;
  device_id: string;
  metric: string;
  unit: string | null;
  warning_low: number | null;
  warning_high: number | null;
  critical_low: number | null;
  critical_high: number | null;
  owner_id: string;
  note: string | null;
  version: number;
  status: 'active' | 'superseded';
}

export type Band = 'ok' | 'warning' | 'critical';

/** Which band a reading falls in. Critical wins over warning; a null bound is no bound. */
export function bandOf(value: number, t: Pick<Threshold, 'warning_low' | 'warning_high' | 'critical_low' | 'critical_high'>): Band {
  if ((t.critical_high !== null && value >= t.critical_high) || (t.critical_low !== null && value <= t.critical_low)) return 'critical';
  if ((t.warning_high !== null && value >= t.warning_high) || (t.warning_low !== null && value <= t.warning_low)) return 'warning';
  return 'ok';
}

/** The sentence an agent says about a reading, citing the record. */
export function sayFor(t: Threshold, value: number | null): string {
  const u = t.unit ? ` ${t.unit}` : '';
  const bounds = [
    t.warning_high !== null ? `the warning band starts at ${t.warning_high}${u}` : null,
    t.critical_high !== null ? `the critical band at ${t.critical_high}${u}` : null,
    t.warning_low !== null ? `the low warning band at ${t.warning_low}${u}` : null,
    t.critical_low !== null ? `the low critical band at ${t.critical_low}${u}` : null,
  ].filter(Boolean).join(', ');
  const reading = value === null ? '' : ` Today's reading was ${value}${u} (${bandOf(value, t).toUpperCase()}).`;
  return `Per threshold record ${t.threshold_id}, ${bounds}.${reading}`;
}

/** Shape check for a new record. Returns the problem, or null. */
export function problemWith(b: Partial<Threshold>): string | null {
  if (!b.farm_id || !b.device_id || !b.metric) return 'farm_id, device_id and metric are required';
  const n = [b.warning_low, b.warning_high, b.critical_low, b.critical_high];
  if (n.every((x) => x === null || x === undefined)) return 'at least one band bound is required';
  if (n.some((x) => x !== null && x !== undefined && !Number.isFinite(x))) return 'bounds must be numbers';
  if (b.warning_high != null && b.critical_high != null && b.critical_high < b.warning_high) return 'critical_high must be at or above warning_high';
  if (b.warning_low != null && b.critical_low != null && b.critical_low > b.warning_low) return 'critical_low must be at or below warning_low';
  if (!b.owner_id || !/^U[A-Z0-9]{6,}$/.test(b.owner_id)) return 'owner_id must be a Slack id';
  return null;
}

const idFor = (farm: string, device: string, metric: string, version: number) =>
  `TH-${farm.slice(0, 8)}-${device}-${metric}-v${version}`.replace(/[^A-Za-z0-9_.-]/g, '_');

const COLS = `threshold_id, farm_id, device_id, metric, unit, warning_low::float8 AS warning_low, warning_high::float8 AS warning_high,
  critical_low::float8 AS critical_low, critical_high::float8 AS critical_high, owner_id, note, version, status`;

/** Every active record, keyed farm|device|metric. */
export async function active(db: Queryable = { query }): Promise<Map<string, Threshold>> {
  const r = await db.query<Threshold>(`SELECT ${COLS} FROM engine_monitoring_thresholds WHERE status = 'active'`);
  return new Map(r.rows.map((t) => [`${t.farm_id}|${t.device_id}|${t.metric}`, t]));
}

/** Records for reading: active first, then the history, newest first. */
export async function list(opts: { threshold_id?: string; farm_id?: string } = {}, db: Queryable = { query }) {
  const r = await db.query<Threshold & { set_by: string; set_at: string; reason: string | null; source_link: string | null; superseded_by: string | null }>(
    `SELECT ${COLS}, set_by, to_char(set_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS set_at, reason, source_link, superseded_by
       FROM engine_monitoring_thresholds
      WHERE ($1::text IS NULL OR threshold_id = $1) AND ($2::text IS NULL OR farm_id = $2)
      ORDER BY (status = 'active') DESC, set_at DESC`,
    [opts.threshold_id ?? null, opts.farm_id ?? null],
  );
  return r.rows.map((t) => ({ ...t, say: sayFor(t, null) }));
}

/** Set a record: a new version that supersedes the active one, in one transaction. */
export async function set(
  b: Partial<Threshold> & { requester_user_id?: string; reason?: string; source_link?: string; dry_run?: boolean },
) {
  if (!b.requester_user_id || !(SETTERS as readonly string[]).includes(b.requester_user_id)) return { ok: false as const, reason: 'not_permitted', message: 'Only Destiny or Jason set a threshold record.' };
  if (!b.reason || b.reason.trim().length < 8) return { ok: false as const, reason: 'reason_required', message: 'Say why, in 8 characters or more.' };
  const p = problemWith(b);
  if (p) return { ok: false as const, reason: 'bad_threshold', message: p };
  return withTransaction(async (db) => {
    const cur = await db.query<{ threshold_id: string; version: number }>(
      `SELECT threshold_id, version FROM engine_monitoring_thresholds WHERE farm_id = $1 AND device_id = $2 AND metric = $3 AND status = 'active' FOR UPDATE`,
      [b.farm_id, b.device_id, b.metric],
    );
    const prev = cur.rows[0] ?? null;
    const version = (prev?.version ?? 0) + 1;
    const id = idFor(b.farm_id!, b.device_id!, b.metric!, version);
    const row = {
      threshold_id: id, farm_id: b.farm_id!, device_id: b.device_id!, metric: b.metric!, unit: b.unit ?? null,
      warning_low: b.warning_low ?? null, warning_high: b.warning_high ?? null, critical_low: b.critical_low ?? null, critical_high: b.critical_high ?? null,
      owner_id: b.owner_id!, note: b.note ?? null, version, status: 'active' as const,
    };
    if (b.dry_run) return { ok: true as const, dry_run: true, would_write: row, supersedes: prev?.threshold_id ?? null, say: sayFor(row, null) };
    if (prev) await db.query(`UPDATE engine_monitoring_thresholds SET status = 'superseded', superseded_by = $2 WHERE threshold_id = $1`, [prev.threshold_id, id]);
    await db.query(
      `INSERT INTO engine_monitoring_thresholds (threshold_id, farm_id, device_id, metric, unit, warning_low, warning_high, critical_low, critical_high, owner_id, note, version, status, set_by, reason, source_link)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13,$14,$15)`,
      [id, row.farm_id, row.device_id, row.metric, row.unit, row.warning_low, row.warning_high, row.critical_low, row.critical_high, row.owner_id, row.note, version, b.requester_user_id, b.reason, b.source_link ?? null],
    );
    return { ok: true as const, written: true, threshold: row, supersedes: prev?.threshold_id ?? null, say: sayFor(row, null) };
  });
}
