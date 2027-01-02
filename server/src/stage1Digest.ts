/**
 * R2, the daily Stage 1 evidence digest (2 Jan 2027, Destiny; LOOP-1798531545987-FOE6; Jason in C0ASMPYQLG3, 26 Dec 2026).
 *
 * Once a day from day 0, for the one Stage 1 record that counts (stage1Run.ts), Genie posts what the rack's readings
 * and the people's checks say about the day just ended. Day 0 is the India date the record moved to in_progress
 * (which happens only after the logged 24-hour air hold); nothing is posted while it is planned, passed or failed.
 * The digest reports. It passes nothing, changes no record, and only a person's check passes a check.
 * STAGE1_DIGEST=off stops it.
 */
import * as engineEvents from './engineEvents';
import { postAsGenie } from './genieSlack';
import { query } from './pg';
import { countsForStage1 } from './stage1Run';
import * as timers from './timers';

type Row = Record<string, unknown>;

export const RULE = {
  days: 28,
  every_minutes: 30,
  /** The day is the rack's (India, no daylight saving). It is reported once it has been over for this long. */
  offset_minutes: 330,
  post_after_hours: 6,
  canopy: { temp_under: 27, rh_min: 60, rh_max: 80 },
  soil: { min: 55, max: 85, share_pct: 90, never_under: 45 },
  airflow: { min: 0.3, max: 0.5 },
  air_device: 'rack2_dht',
  soil_device: 'rack1_soil',
} as const;
export const CHANNEL = () => process.env.STAGE1_DIGEST_CHANNEL?.trim() || 'C0B8JTE51PG'; // #bha-vfarm-monitoring-twin

const MS_DAY = 86_400_000;
const shift = (t: number) => t + RULE.offset_minutes * 60_000;
/** The rack's date of an instant. Pure. */
export const rackDate = (at: string | number | Date): string => new Date(shift(new Date(at).getTime())).toISOString().slice(0, 10);
/** The UTC instants a rack date starts and ends at. Pure. */
export function dayWindow(date: string): { from: string; to: string } {
  const start = Date.parse(`${date}T00:00:00Z`) - RULE.offset_minutes * 60_000;
  return { from: new Date(start).toISOString(), to: new Date(start + MS_DAY).toISOString() };
}
/** The day that is due for a report at this time: the last one that has been over for post_after_hours. Pure. */
export const dueDate = (now: Date): string => rackDate(now.getTime() - MS_DAY - RULE.post_after_hours * 3_600_000);
export const dayNumber = (day0: string, date: string): number => Math.round((Date.parse(date) - Date.parse(day0)) / MS_DAY);

export interface Check { status?: string; value?: unknown; checked_by?: string; checked_at?: string; evidence_ref?: string }
export interface Input {
  record_id: string;
  loop_ref: string;
  status: string;
  day0: string | null;
  date: string;
  temps: number[];
  humidity: number[];
  soil: number[];
  checks: Record<string, Check | undefined>;
  disease_alerts: number;
}

const pct = (values: number[], ok: (v: number) => boolean) => Math.floor((values.filter(ok).length / values.length) * 100);
const range = (values: number[], unit: string) => `${Math.min(...values)} to ${Math.max(...values)}${unit}`;
const person = (c: Check | undefined): string => {
  if (!c || !c.status || c.status === 'pending' || !c.checked_by) return 'no person has recorded it';
  const value = c.value === undefined || c.value === null || c.value === '' ? '' : `, value ${String(c.value)}`;
  return `${c.status}${value}, by <@${c.checked_by}> ${c.checked_at ? rackDate(c.checked_at) : 'on no stated date'}`;
};

export function canopyVerdict(temps: number[], humidity: number[]): 'within' | 'outside' | 'no readings' {
  if (!temps.length || !humidity.length) return 'no readings';
  const r = RULE.canopy;
  return temps.every((t) => t < r.temp_under) && humidity.every((h) => h >= r.rh_min && h <= r.rh_max) ? 'within' : 'outside';
}
export function soilVerdict(soil: number[]): 'within' | 'outside' | 'no readings' {
  if (!soil.length) return 'no readings';
  const r = RULE.soil;
  return pct(soil, (v) => v >= r.min && v <= r.max) >= r.share_pct && soil.every((v) => v >= r.never_under) ? 'within' : 'outside';
}

/** The digest's words. Pure. */
export function build(i: Input): string[] {
  const n = i.day0 ? dayNumber(i.day0, i.date) : null;
  const c = RULE.canopy;
  const s = RULE.soil;
  const canopy = canopyVerdict(i.temps, i.humidity);
  const soil = soilVerdict(i.soil);
  const air = i.checks.airflow_velocity_check;
  return [
    `*Stage 1 digest, ${n === null ? 'not started' : `day ${n} of ${RULE.days}`}* (${i.date}, India time) ${i.record_id}`,
    canopy === 'no readings'
      ? `• Canopy: no readings from ${RULE.air_device}, so not passed.`
      : `• Canopy (under ${c.temp_under} °C, ${c.rh_min} to ${c.rh_max}% RH): *${canopy === 'within' ? 'passed' : 'not passed'}* for the day. Under ${c.temp_under} °C ${pct(i.temps, (t) => t < c.temp_under)}% of readings (${range(i.temps, ' °C')}), humidity in band ${pct(i.humidity, (h) => h >= c.rh_min && h <= c.rh_max)}% (${range(i.humidity, '%')}). ${RULE.air_device} is low confidence (DHT bias). Person's check: ${person(i.checks.canopy_climate_check)}.`,
    soil === 'no readings'
      ? `• Root zone: no readings from ${RULE.soil_device}, so not passed.`
      : `• Root zone (${s.min} to ${s.max}% in ${s.share_pct}% of readings, none under ${s.never_under}%): *${soil === 'within' ? 'passed' : 'not passed'}* for the day. In band ${pct(i.soil, (v) => v >= s.min && v <= s.max)}%, lowest ${Math.min(...i.soil)}%. Person's check: ${person(i.checks.root_zone_moisture_check)}.`,
    `• Airflow (${RULE.airflow.min} to ${RULE.airflow.max} m/s, meter photo, whole ${RULE.days} days): ${person(air)}; ${air?.evidence_ref ? `photo ${air.evidence_ref}` : 'no meter photo on the record'}.`,
    `• Disease (none seen and no alert, whole ${RULE.days} days): ${i.disease_alerts} disease alert${i.disease_alerts === 1 ? '' : 's'} so far; ${person(i.checks.early_disease_detection_check)}.`,
    '• CO2: NOT MEASURED on this rack.',
    '• Blind: ledger writes, relay state, DHT bias, rack1_ph (on hold).',
    "Nothing here is passed on the record: only a person's check does that.",
  ];
}

interface Record1 { object_id: string; status: string; fields: Row }

async function records(): Promise<Record1[]> {
  const r = await query<Record1>(`SELECT object_id, status, fields FROM engine_vfarm_gates WHERE kind = 'stage1' AND NOT is_fixture ORDER BY updated_at DESC`);
  return r.rows.filter((x) => countsForStage1(x.fields.loop_ref as string | undefined));
}

/** The rack date the record last moved to in_progress. */
async function day0Of(objectId: string): Promise<string | null> {
  const r = await query<{ at: Date | string }>(
    `SELECT at FROM engine_events WHERE event_type = 'VFARM_STAGE1_STATE_CHANGED' AND subject_id = $1 AND detail->>'new_status' = 'in_progress' ORDER BY at DESC, id DESC LIMIT 1`,
    [objectId],
  );
  return r.rows[0] ? rackDate(r.rows[0].at) : null;
}

export async function gather(rec: Record1, date: string): Promise<Input> {
  const { from, to } = dayWindow(date);
  const farm = String(rec.fields.monitoring_farm_id ?? '');
  const read = async (device: string, metric: string) =>
    (await query<{ value: number }>(
      `SELECT value FROM engine_vfarm_readings WHERE farm_id = $1 AND device_id = $2 AND metric = $3 AND read_at >= $4::timestamptz AND read_at < $5::timestamptz`,
      [farm, device, metric, from, to],
    )).rows.map((x) => Number(x.value));
  const day0 = await day0Of(rec.object_id);
  const alerts = day0
    ? await query<{ n: string }>(
        `SELECT count(*)::text AS n FROM engine_vfarm_alert_events WHERE farm_id = $1 AND fired_at >= $2::timestamptz AND fired_at < $3::timestamptz AND (rule_id ILIKE '%disease%' OR rule_name ILIKE '%disease%')`,
        [farm, dayWindow(day0).from, to],
      )
    : null;
  return {
    record_id: rec.object_id,
    loop_ref: String(rec.fields.loop_ref ?? ''),
    status: rec.status,
    day0,
    date,
    temps: await read(RULE.air_device, 'temperature'),
    humidity: await read(RULE.air_device, 'humidity'),
    soil: await read(RULE.soil_device, 'soil_moisture'),
    checks: {
      canopy_climate_check: rec.fields.canopy_climate_check as Check | undefined,
      root_zone_moisture_check: rec.fields.root_zone_moisture_check as Check | undefined,
      airflow_velocity_check: rec.fields.airflow_velocity_check as Check | undefined,
      early_disease_detection_check: rec.fields.early_disease_detection_check as Check | undefined,
    },
    disease_alerts: Number(alerts?.rows[0]?.n ?? 0),
  };
}

/** Whether a day is one the digest is owed for, and why not. Pure. */
export function owed(status: string, day0: string | null, date: string): { owed: boolean; why: string } {
  if (status !== 'in_progress') return { owed: false, why: `the record is ${status}` };
  if (!day0) return { owed: false, why: 'no day 0 is on record (no move to in_progress)' };
  const n = dayNumber(day0, date);
  if (n < 0) return { owed: false, why: 'before day 0' };
  if (n > RULE.days) return { owed: false, why: `past day ${RULE.days}` };
  return { owed: true, why: `day ${n} of ${RULE.days}` };
}

/** What the digest would say now, for a read. Writes and posts nothing. */
export async function preview(now: Date = new Date()): Promise<Row[]> {
  const date = dueDate(now);
  const out: Row[] = [];
  for (const rec of await records()) {
    const input = await gather(rec, date);
    const due = owed(rec.status, input.day0, date);
    out.push({ record_id: rec.object_id, date, day0: input.day0, would_post: due.owed, why: due.why, channel: CHANNEL(), text: build(input).join('\n') });
  }
  return out;
}

export async function sweep(now: Date = new Date(), post: typeof postAsGenie = postAsGenie): Promise<Row> {
  const date = dueDate(now);
  let posted = 0;
  const errors: string[] = [];
  for (const rec of await records()) {
    const input = await gather(rec, date);
    if (!owed(rec.status, input.day0, date).owed) continue;
    const dedupe = `stage1_digest:${rec.object_id}:${date}`;
    const claim = await engineEvents.record({ event_type: 'stage1_digest_posted', subject_id: rec.object_id, lane: 'VFARM_HARDWARE', actor: 'stage1-digest', source_ref: 'stage1Digest', dedupe_key: dedupe, detail: { date, day: dayNumber(input.day0 as string, date), loop_ref: input.loop_ref, text: build(input).join('\n') } });
    if (!claim.recorded) continue;
    const text = build(input).join('\n');
    const res = await post(CHANNEL(), text, [{ type: 'section', text: { type: 'mrkdwn', text } }], undefined, { guarded: true });
    if (res.ok) posted++;
    else {
      // Given back so the next pass tries again.
      await query(`DELETE FROM engine_events WHERE dedupe_key = $1`, [dedupe]);
      errors.push(res.error);
    }
  }
  if (errors.length) console.error(`[stage1-digest] ${errors.join(' | ')}`);
  return { ok: !errors.length, date, posted, errors };
}

let timer: NodeJS.Timeout | null = null;
export function startSweeping(): void {
  if (timer || process.env.STAGE1_DIGEST === 'off') return;
  const tick = () => {
    timers.beat('stage 1 digest');
    sweep().catch((e) => console.error(`[stage1-digest] ${e instanceof Error ? e.message : String(e)}`));
  };
  timer = timers.every(tick, RULE.every_minutes * 60_000);
  timer.unref?.();
}
