/**
 * The Monitoring Twin (2026-10-01, Destiny — Jason's tomato-first memo,
 * #bha-coordination 1790871181.672289, and UN9D's runtime half).
 *
 * vFarm already pushes its state here every three minutes (`vfarm.snapshot.v1`,
 * systemFeeds.ts): every device, where it sits, when it last read, and its
 * latest values. This module is the layer on top that **judges** that state —
 * the part Hardik's reconciliation marks RUNTIME_WIRING_PENDING_DESTINY — and is
 * the one place everything else reads the judgement from: this page, North Star
 * and Genie (`read_monitoring_twin`), and later the kiosk and app, so the twin
 * and every screen show the same truth (Jason, point 4 of the memo).
 *
 * What it decides, per device, on every snapshot and once a minute:
 *   - **freshness**: online and offline from vFarm's own `devices.status` when it is sent
 *     (20 Oct 2026, see `freshness`), and for a device that reads, Jason's locked thresholds
 *     (IMFX, 2026-10-01): a reading
 *     at most 90 s old when vFarm looked is LIVE, at most 900 s STALE, older
 *     OFFLINE; a device that has never read is NOT_WIRED; a device vFarm stopped
 *     listing is GONE. The age is measured at the snapshot, not now, because a
 *     snapshot only comes every three minutes — measuring against now would call
 *     every sensor stale between snapshots.
 *   - **the feed itself**: no snapshot for 600 s means nothing about the farm is
 *     known, so its devices read NO_FEED rather than keeping the last verdict.
 *   - **readings against the crop profile** for the stage the cycle is in now: a
 *     versioned table of textbook targets per growth stage, every change kept with
 *     its reason (Jason: "version the agronomy profiles").
 *
 * What it raises: one incident per fault, `INC-VFARM.<SUBSYSTEM>-…` — SENSOR for
 * a device gone OFFLINE, ENVIRONMENT for a reading outside its stage's range,
 * FEED for a real farm whose snapshots stopped — opened once and closed when the
 * fault clears, never re-opened every minute. Uptime is Jason's definition: the
 * share of observed time with no enrolled device OFFLINE, over the last 24 h,
 * with time when the feed was silent left out of the denominator rather than
 * counted as up or down.
 *
 * **Simulated farms** (`synthetic: true` on the farm in the snapshot) take the
 * same path as real ones, which is the point of testing with them, but are
 * labelled everywhere, hidden from the vFarm page, and never raise a FEED
 * incident — a test farm going quiet when the test stops is expected.
 *
 * **Every incident is also a BHARAG ledger record** (2026-10-03, Destiny —
 * Jason's UN9D close-out ask of 1 Oct: "incidents are durable Engine records,
 * not just dashboard UI state"). `syncLedger` below opens each one in the
 * ledger after the judging transaction commits, and closes it there when it
 * clears here. The row keeps the ledger's id, where it stands there, and the
 * last refusal word for word; a send that fails is retried on the next pass
 * and is never folded into success.
 */
import * as engineEvents from './engineEvents';
import * as readingOffsets from './readingOffsets';
import * as sensorTrust from './sensorTrust';
import { hostname } from 'node:os';
import * as vfarmHistory from './vfarmHistory';
import { query, withTransaction, type Queryable } from './pg';
import * as events from './events';
import * as bharag from './bharag';
import * as recurrence from './monitoringRecurrence';
import * as rangeDoubt from './rangeDoubt';
import * as mirror from './mirror';
import * as monitoringCst from './monitoringCst';
import * as monitoringNotify from './monitoringNotify';
import * as timers from './timers';
import * as farmHealthLedger from './farmHealthLedger';
import { evidenceBlock } from './evidenceRules';
import * as windows from './monitoringWindows';
import * as thresholds from './monitoringThresholds';
import * as drainRules from './drainRules';
import * as incidentVerify from './incidentVerify';

export class TwinError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const THRESHOLDS = { stale_s: 90, offline_s: 900, feed_silent_s: 600 } as const;
export const UPTIME_WINDOW_H = 24;
const TICK_MS = 60_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};
/** JSON with object keys sorted, so a jsonb read back from Postgres (which
 *  reorders keys) compares equal to the same content as it was posted. */
export const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, val) => (isObj(val) ? Object.fromEntries(Object.keys(val).sort().map((k) => [k, val[k]])) : val));

export interface Range {
  min: number | null;
  max: number | null;
  unit?: string | null;
  source?: string | null;
  note?: string | null;
}
export interface Stage {
  stage: string;
  label: string | null;
  from_day: number;
  to_day: number;
  targets: Record<string, Range>;
}

/* ------------------------------------------------------------- profiles */

/**
 * A crop profile, versioned. `(profile_id, version)` is unique; the same
 * version posted again with identical content is unchanged, and with different
 * content is a 409 — a correction is the next version, carrying the reason, and
 * the old one stays readable. Versions go up by one, so none is skipped.
 */
/** Where a profile's day 0 is. A profile that does not say counts from transplant. */
export const DAY0 = ['transplant', 'first_flower_entry'] as const;
const DAY0_WORDS: Record<string, string> = {
  transplant: 'Day 0 is the day the plants were transplanted.',
  first_flower_entry: 'Day 0 is the day the plants entered the cabinet at first flower. Everything before it happened at the supplier, not in the cabinet.',
};

export async function storeProfile(body: Obj) {
  const profileId = str(body.profile_id);
  if (!profileId || !/^[A-Za-z0-9_.-]{2,60}$/.test(profileId)) throw new TwinError(422, 'profile_id is required: letters, digits, _ . - (2 to 60), e.g. "tomato-dwarf-determinate".');
  const version = num(body.version);
  if (version === null || !Number.isInteger(version) || version < 1) throw new TwinError(422, 'version is required, a whole number from 1.');
  const crop = str(body.crop);
  if (!crop) throw new TwinError(422, 'crop is required, e.g. "tomato".');
  const reason = str(body.reason);
  if (!reason) throw new TwinError(422, 'reason is required: why this version exists. Every change keeps its reason (versioned agronomy profiles).');
  const previous = body.previous_version === undefined || body.previous_version === null ? null : num(body.previous_version);
  if (version > 1 && previous !== version - 1) throw new TwinError(422, `version ${version} must name previous_version ${version - 1}: a profile changes one version at a time, so the reason for each change stays attached to it.`);
  if (version === 1 && previous !== null) throw new TwinError(422, 'version 1 has no previous_version.');
  if (!Array.isArray(body.stages) || body.stages.length === 0) throw new TwinError(422, 'stages is required: at least one { stage, from_day, to_day, targets }.');
  const stages: Stage[] = body.stages.map((s, i) => {
    if (!isObj(s)) throw new TwinError(422, `stages[${i}] is not an object.`);
    const stage = str(s.stage);
    const from = num(s.from_day);
    const to = num(s.to_day);
    if (!stage) throw new TwinError(422, `stages[${i}].stage is required.`);
    if (from === null || to === null || from < 0 || to < from) throw new TwinError(422, `stages[${i}] (${stage}): from_day and to_day are days after transplant, with to_day ≥ from_day ≥ 0.`);
    if (!isObj(s.targets)) throw new TwinError(422, `stages[${i}] (${stage}).targets is required: { metric: { min, max, unit, source } }.`);
    const targets: Record<string, Range> = {};
    for (const [metric, r] of Object.entries(s.targets)) {
      if (!isObj(r)) throw new TwinError(422, `stages[${i}].targets.${metric} is not an object.`);
      const min = r.min === null || r.min === undefined ? null : num(r.min);
      const max = r.max === null || r.max === undefined ? null : num(r.max);
      if ((r.min !== null && r.min !== undefined && min === null) || (r.max !== null && r.max !== undefined && max === null)) throw new TwinError(422, `stages[${i}].targets.${metric}: min and max are numbers or null.`);
      if (min !== null && max !== null && min > max) throw new TwinError(422, `stages[${i}].targets.${metric}: min ${min} is above max ${max}.`);
      targets[metric] = { min, max, unit: str(r.unit), source: str(r.source), note: str(r.note) };
    }
    return { stage, label: str(s.label), from_day: from, to_day: to, targets };
  });
  for (let i = 1; i < stages.length; i++) {
    if (stages[i].from_day <= stages[i - 1].to_day) throw new TwinError(422, `stages[${i}] (${stages[i].stage}) starts on day ${stages[i].from_day}, inside ${stages[i - 1].stage} (to day ${stages[i - 1].to_day}). Stages run in order and do not overlap.`);
  }
  // Where day 0 is, and which stages happen somewhere else (IMFX, 4 Oct 2026). Both optional;
  // a profile that says neither counts from transplant and has no reference-only stage, as v1 does.
  const day0 = body.day0 === undefined || body.day0 === null ? null : str(body.day0);
  if (day0 !== null && !(DAY0 as readonly string[]).includes(day0)) throw new TwinError(422, `day0 "${day0}" is not one of ${DAY0.join(', ')}.`);
  const refOnly = body.reference_only_stages === undefined || body.reference_only_stages === null ? [] : body.reference_only_stages;
  if (!Array.isArray(refOnly) || refOnly.some((r) => !isObj(r) || !str(r.stage) || !str(r.where))) throw new TwinError(422, 'reference_only_stages is a list of { stage, where, note? }: stages of the crop that happen outside the cabinet.');
  for (const r of refOnly as Obj[]) {
    if (stages.some((s) => s.stage === str(r.stage))) throw new TwinError(422, `reference_only_stages names "${str(r.stage)}", which is also one of this profile's own stages. A stage is judged in the cabinet or it is reference only, never both.`);
  }
  const content: { crop: string; stages: Stage[]; sources: unknown[]; day0?: string; reference_only_stages?: unknown[] } = { crop, stages, sources: Array.isArray(body.sources) ? body.sources : [] };
  if (day0 !== null) content.day0 = day0;
  if ((refOnly as unknown[]).length) content.reference_only_stages = (refOnly as Obj[]).map((r) => ({ stage: str(r.stage), where: str(r.where), note: str(r.note) }));
  const dry = body.dry_run === true;
  return withTransaction(async (db) => {
    const held = await db.query<{ content: unknown; reason: string }>(`SELECT content, reason FROM engine_monitoring_profiles WHERE profile_id = $1 AND version = $2`, [profileId, version]);
    if (held.rows[0]) {
      if (canonical(held.rows[0].content) === canonical(content)) return { stored: 'unchanged' as const, profile_id: profileId, version, dry_run: dry };
      throw new TwinError(409, `${profileId} v${version} is already held with different content. Post v${version + 1} with previous_version ${version} and the reason for the change.`);
    }
    const newest = await db.query<{ v: number | null }>(`SELECT max(version)::int AS v FROM engine_monitoring_profiles WHERE profile_id = $1`, [profileId]);
    const top = newest.rows[0]?.v ?? 0;
    if (version !== top + 1) throw new TwinError(409, `${profileId} is at v${top}; the next version is v${top + 1}, not v${version}.`);
    if (!dry) {
      await db.query(
        `INSERT INTO engine_monitoring_profiles (profile_id, version, previous_version, crop, reason, changed_by, content) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [profileId, version, previous, crop, reason, str(body.changed_by), JSON.stringify(content)],
      );
      events.changed('monitoring_twin', null, db);
    }
    return { stored: dry ? ('dry_run' as const) : ('inserted' as const), profile_id: profileId, version, stages: stages.length, dry_run: dry };
  });
}

/* --------------------------------------------------------------- cycles */

/**
 * Which crop cycle a farm is running: the profile and version it is judged
 * against, when it was transplanted, and how fast its clock runs. `time_scale`
 * is 1 for a real farm; a simulated farm can run a whole cycle in minutes.
 */
export async function storeCycle(body: Obj) {
  const farmId = str(body.farm_id);
  if (!farmId) throw new TwinError(422, 'farm_id is required: the id vFarm sends for the farm in its snapshot.');
  const profileId = str(body.profile_id);
  if (!profileId) throw new TwinError(422, 'profile_id is required.');
  const at = str(body.transplanted_at);
  const t = at ? Date.parse(at) : NaN;
  if (Number.isNaN(t)) throw new TwinError(422, 'transplanted_at is required, as an ISO 8601 time: day 0 of the cycle.');
  const scale = body.time_scale === undefined ? 1 : num(body.time_scale);
  if (scale === null || scale <= 0 || scale > 100_000) throw new TwinError(422, 'time_scale is a number above 0 and at most 100,000 (1 = real time).');
  const synthetic = body.synthetic === true;
  if (!synthetic && scale !== 1) throw new TwinError(422, 'Only a simulated farm (synthetic: true) can run a fast clock. A real farm runs at time_scale 1.');
  return withTransaction(async (db) => {
    const p = await db.query<{ v: number | null }>(
      `SELECT max(version)::int AS v FROM engine_monitoring_profiles WHERE profile_id = $1`,
      [profileId],
    );
    const newest = p.rows[0]?.v ?? null;
    if (newest === null) throw new TwinError(422, `No profile "${profileId}" is held. Post it to /api/engine/monitoring-profile first.`);
    const version = body.profile_version === undefined || body.profile_version === null ? newest : num(body.profile_version);
    if (version === null || version < 1 || version > newest) throw new TwinError(422, `profile_version must be one of ${profileId}'s held versions, 1 to ${newest}.`);
    await db.query(
      `INSERT INTO engine_monitoring_cycles (farm_id, profile_id, profile_version, transplanted_at, time_scale, synthetic, note, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       ON CONFLICT (farm_id) DO UPDATE SET profile_id = EXCLUDED.profile_id, profile_version = EXCLUDED.profile_version, transplanted_at = EXCLUDED.transplanted_at,
         time_scale = EXCLUDED.time_scale, synthetic = EXCLUDED.synthetic, note = EXCLUDED.note, updated_at = now()`,
      [farmId, profileId, version, new Date(t).toISOString(), scale, synthetic, str(body.note)],
    );
    events.changed('monitoring_twin', null, db);
    return { farm_id: farmId, profile_id: profileId, profile_version: version, transplanted_at: new Date(t).toISOString(), time_scale: scale, synthetic };
  });
}

/**
 * Record (or clear) the first-flower milestone on a farm's cycle (13 Dec 2026, Destiny; LOOP-1796714600427-E2BV).
 * It is a milestone inside the rack-day count: transplanted_at and crop_day are never touched. Pass `first_flower_at`
 * null to clear a wrong entry. Not in the future, not before transplant. The caller (tool or route) has already
 * decided who may ask.
 */
export async function recordFirstFlower(body: { farm_id: string; first_flower_at: string | null; by: string; note?: string | null }) {
  const farmId = str(body.farm_id);
  if (!farmId) throw new TwinError(422, 'farm_id is required.');
  let at: string | null = null;
  if (body.first_flower_at !== null) {
    const t = Date.parse(String(body.first_flower_at));
    if (Number.isNaN(t)) throw new TwinError(422, 'first_flower_at must be an ISO 8601 time (the day the first flower showed), or null to clear it.');
    if (t > Date.now() + 60_000) throw new TwinError(422, 'first_flower_at is in the future. Record a first flower on the day it shows.');
    at = new Date(t).toISOString();
  }
  return withTransaction(async (db) => {
    const c = await db.query<{ transplanted_at: string; profile_id: string; profile_version: number; first_flower_at: string | null; synthetic: boolean }>(
      `SELECT ${ISO('transplanted_at')} AS transplanted_at, profile_id, profile_version, ${ISO('first_flower_at')} AS first_flower_at, synthetic FROM engine_monitoring_cycles WHERE farm_id = $1 FOR UPDATE`,
      [farmId],
    );
    const cur = c.rows[0];
    if (!cur) throw new TwinError(404, `No crop cycle is set for farm ${farmId}. Set one first (set_crop_cycle).`);
    if (at !== null && Date.parse(at) < Date.parse(cur.transplanted_at)) throw new TwinError(422, `first_flower_at ${at} is before transplant (${cur.transplanted_at}).`);
    await db.query(
      `UPDATE engine_monitoring_cycles SET first_flower_at = $2, first_flower_by = $3, first_flower_recorded_at = CASE WHEN $2::timestamptz IS NULL THEN NULL ELSE now() END, updated_at = now() WHERE farm_id = $1`,
      [farmId, at, at === null ? null : body.by],
    );
    await engineEvents.record({ event_type: 'monitoring_first_flower_recorded', subject_id: farmId, lane: 'VFARM_HARDWARE', actor: body.by, detail: { farm_id: farmId, first_flower_at: at, previous: cur.first_flower_at, note: body.note ?? null } }, db);
    events.changed('monitoring_twin', null, db);
    return { farm_id: farmId, first_flower_at: at, previous: cur.first_flower_at, profile_id: cur.profile_id, profile_version: cur.profile_version, synthetic: cur.synthetic };
  });
}

/* ------------------------------------------------------------- judgement */

/**
 * The other farms holding a device of the same name, as `[{farm_id, name}]`, or null (21 Oct 2026).
 * A device is one row per farm and name (migration 86); the tag says a name is shared, so two
 * devices that read alike are never taken for one. Gone devices are not counted.
 */
export const SHARED_WITH = `(SELECT json_agg(json_build_object('farm_id', o.farm_id, 'name', fo.name) ORDER BY o.farm_id)
     FROM engine_vfarm_devices o LEFT JOIN engine_vfarm_farms fo ON fo.farm_id = o.farm_id
    WHERE o.device_id = d.device_id AND o.farm_id <> d.farm_id AND o.gone_at IS NULL)`;

export type DeviceState = 'LIVE' | 'STALE' | 'OFFLINE' | 'NOT_WIRED' | 'NO_FEED' | 'GONE';

/** Freshness at the moment vFarm looked. Pure, so it can be tested without a database. */
/**
 * A device's state when vFarm last looked.
 *
 * **Online and offline come from vFarm's own `devices.status`** when the snapshot sends it
 * (20 Oct 2026, Destiny, from Jegan's handover of 19 Oct): vFarm keeps that column current
 * (ingest, heartbeat and MQTT presence set `online`; its API's presence backstop flips it to
 * `offline` after 180 s), and `last_reading_at` is written only by the sensor ingest path, so
 * a camera never has one. So: `offline` is OFFLINE; `online` with no reading ever is LIVE by
 * presence (a camera, a gateway), aged from `last_seen_at`. **A device that has read still
 * goes STALE and OFFLINE on the age of its last reading** (90 s and 900 s, Jason's IMFX
 * thresholds): a sensor whose readings stopped is not reporting, whatever its heartbeat says.
 * `unknown`, or no status at all (an older sender, the simulator), is the reading rule alone.
 *
 * **A switch, pump, valve or light is judged on presence, not on its last reading** (21 Oct
 * 2026, Destiny). These report a reading only when they change state, so a relay that last
 * switched on 8 Sep and has sat in position since carries an 8 Sep reading while vFarm sees it
 * every few minutes. On the first real rack snapshot (21 Oct) that opened eight false OFFLINE
 * incidents. When vFarm says such a device is `online`, it is LIVE, aged from `last_seen_at`,
 * exactly as a camera is; `offline` still wins, and with no status the reading rule is unchanged.
 */
export const REPORTS_ON_CHANGE: readonly string[] = ['relay_controller', 'relay', 'pump', 'valve', 'light', 'actuator'];
export const reportsOnChange = (deviceType: string | null | undefined) =>
  REPORTS_ON_CHANGE.includes((deviceType ?? '').trim().toLowerCase());

export function freshness(
  lastReadingAt: string | null,
  snapshotAt: string,
  status: string | null = null,
  lastSeenAt: string | null = null,
  deviceType: string | null = null,
): { state: DeviceState; age_s: number | null } {
  const ageOf = (iso: string | null) => (iso ? Math.max(0, Math.round((Date.parse(snapshotAt) - Date.parse(iso)) / 1000)) : null);
  const st = (status ?? '').trim().toLowerCase();
  if (st === 'offline') return { state: 'OFFLINE', age_s: ageOf(lastSeenAt ?? lastReadingAt) };
  if (st === 'online' && reportsOnChange(deviceType)) return { state: 'LIVE', age_s: ageOf(lastSeenAt ?? lastReadingAt) };
  if (!lastReadingAt) return st === 'online' ? { state: 'LIVE', age_s: ageOf(lastSeenAt) } : { state: 'NOT_WIRED', age_s: null };
  const age = ageOf(lastReadingAt) as number;
  if (age <= THRESHOLDS.stale_s) return { state: 'LIVE', age_s: age };
  if (age <= THRESHOLDS.offline_s) return { state: 'STALE', age_s: age };
  return { state: 'OFFLINE', age_s: age };
}

/**
 * The crop day and stage now, from the cycle. Null stage before day 0 or after the last stage.
 *
 * First-flower milestone (13 Dec 2026, Destiny; LOOP-1796714600427-E2BV, Jason's 7 Dec lock): on a profile
 * that counts from transplant and has a `flowering` stage, the fixed day count no longer decides the
 * flowering and later stages. Until a first flower is recorded the cycle holds the stage before flowering
 * (day 0 is not restarted and crop_day keeps counting rack days); once it is, flowering, fruit set and
 * harvest run from that date, each for the length the profile gives it.
 *
 * `held` says so out loud (26 Dec 2026, Destiny; LOOP-1798243347102-3IOL): once the crop day is past the held stage's
 * own range, the answer read "vegetative, days 0 to 27" on day 58 and looked wrong. `counted_from` says which clock
 * picked the stage: the rack day, or the recorded first flower.
 */
export function stageAt(stages: Stage[], transplantedAt: string, timeScale: number, now = Date.now(), firstFlowerAt: string | null = null, day0: string | null = null) {
  const day = ((now - Date.parse(transplantedAt)) * timeScale) / 86_400_000;
  const last = stages[stages.length - 1];
  const anchor = (day0 ?? 'transplant') === 'transplant' ? stages.find((s) => s.stage === 'flowering') ?? null : null;
  let lookup = day;
  let milestone: 'not_recorded' | 'recorded' | null = null;
  if (anchor) {
    const ff = firstFlowerAt ? Date.parse(firstFlowerAt) : NaN;
    if (!Number.isNaN(ff) && ff <= now) {
      lookup = anchor.from_day + ((now - ff) * timeScale) / 86_400_000;
      milestone = 'recorded';
    } else {
      lookup = Math.min(day, anchor.from_day - 0.001);
      milestone = 'not_recorded';
    }
  }
  const stage = stages.find((s) => lookup >= s.from_day && lookup < s.to_day + 1) ?? null;
  const held = milestone === 'not_recorded' && stage && day >= stage.to_day + 1
    ? `Days ${stage.from_day} to ${stage.to_day} are over. Held at ${(stage.label ?? stage.stage).toLowerCase()} until a first flower is recorded.`
    : null;
  const counted_from: 'first_flower' | 'day0' = milestone === 'recorded' ? 'first_flower' : 'day0';
  return { crop_day: Math.round(day * 10) / 10, stage, held, counted_from, before_start: day < 0, after_end: !!last && lookup >= last.to_day + 1, first_flower: milestone };
}

/** A reading's value as vFarm sends it: `{ value, unit, status }` or a bare number. */
export function readingValue(v: unknown): number | null {
  if (isObj(v)) return num(v.value);
  return num(v);
}

export interface Check {
  metric: string;
  value: number;
  min: number | null;
  max: number | null;
  unit: string | null;
  ok: boolean;
}
export function checkReadings(latest: unknown, targets: Record<string, Range> | null): Check[] {
  if (!isObj(latest) || !targets) return [];
  const out: Check[] = [];
  for (const [metric, raw] of Object.entries(latest)) {
    const t = targets[metric];
    const value = readingValue(raw);
    if (!t || value === null || (t.min === null && t.max === null)) continue;
    const ok = (t.min === null || value >= t.min) && (t.max === null || value <= t.max);
    out.push({ metric, value, min: t.min, max: t.max, unit: t.unit ?? null, ok });
  }
  return out;
}

/**
 * A reading outside its band is not "ok" (26 Dec 2026, Destiny; Jason: cab02_ph out of band but shown ok). The
 * status vFarm sent says the sensor answered; this says what the twin's own check found. A held or low-confidence
 * label, or a fault the sensor reported, is left as it is.
 */
export function latestWithChecks(latest: unknown, checks: Array<{ metric: string; ok: boolean | null }>): unknown {
  if (!isObj(latest)) return latest;
  const failed = new Set(checks.filter((c) => c.ok === false).map((c) => c.metric));
  return Object.fromEntries(Object.entries(latest).map(([metric, r]) => [metric, failed.has(metric) && isObj(r) && r.status === 'ok' ? { ...r, status: 'out_of_range' } : r]));
}

/**
 * The stage's targets with this farm's own threshold records put where they apply (26 Dec 2026): the profile said
 * OWNER_THRESHOLD_REQUIRED for soil moisture while the twin was already judging rack1_soil on a record.
 * Only a band the profile leaves empty is filled; where two devices hold records that differ, it stays empty.
 */
export function targetsWithRecords(targets: Record<string, Range>, records: Array<{ threshold_id: string; device_id: string; metric: string; warning_low: number | null; warning_high: number | null }>): Record<string, Range> {
  const out = { ...targets };
  for (const [metric, t] of Object.entries(targets)) {
    if (t.min !== null || t.max !== null) continue;
    const own = records.filter((r) => r.metric === metric && (r.warning_low !== null || r.warning_high !== null));
    if (!own.length || new Set(own.map((r) => `${r.warning_low}|${r.warning_high}`)).size > 1) continue;
    out[metric] = { ...t, min: own[0].warning_low, max: own[0].warning_high, source: own.map((r) => r.threshold_id).join(', '), note: `From this farm's threshold record for ${own.map((r) => r.device_id).join(', ')}; the crop profile holds no band.` };
  }
  return out;
}

/** A band's edges in words (26 Dec 2026): a low reading was shown only the high edge ("warning from 85" at 50%). */
export const bandEdges = (low: number | null, high: number | null): string => [low !== null ? `at ${low} or lower` : '', high !== null ? `at ${high} or higher` : ''].filter(Boolean).join(' or ') || 'not set';

/** Readings judged on threshold records (migration 233): the band, and the record it was judged on. */
export function checkThresholds(latest: unknown, own: thresholds.Threshold[]) {
  if (!isObj(latest)) return [];
  const out: Array<{ metric: string; value: number; unit: string | null; band: thresholds.Band; threshold_id: string; warning_low: number | null; warning_high: number | null; critical_low: number | null; critical_high: number | null }> = [];
  for (const t of own) {
    const raw = (latest as Record<string, unknown>)[t.metric];
    const value = readingValue(raw);
    if (value === null) continue;
    const unit = isObj(raw) && typeof raw.unit === 'string' ? raw.unit : t.unit;
    out.push({ metric: t.metric, value, unit, band: thresholds.bandOf(value, t), threshold_id: t.threshold_id, warning_low: t.warning_low, warning_high: t.warning_high, critical_low: t.critical_low, critical_high: t.critical_high });
  }
  return out;
}

/**
 * A relay left on (27 Dec 2026, Destiny; Jason in C0AFPJ5S1C1 1798376534.495569: a real-fault
 * proof or a precise tested alert). From 26 Dec 01:30 UTC five channels of the v-farm rack stayed
 * ON for 31 hours with no schedule and no command (UNO test keys; Kavin in C0ASMPYQLG3
 * 1798367142.135999), and nothing told a person. Judged from the board's own relay events, so it
 * does not depend on the Pi knowing it switched the channel.
 *
 * Only the channels that move water or power on that rack, and the unused ones. The light
 * (relay_m2_3) runs 12 h by design and is not judged; the NFT rack (cab02_*) is not judged.
 * 35 minutes: the longest planned run is the 30 minute supply valve safety stop. A change to a
 * number or a channel is an edit here and a BUILD_LOG line.
 */
export const RELAY_LEFT_ON = {
  farm_id: '21dde23e-f7f6-46bc-9b54-e97fabaaafd7',
  devices: ['relay_m1_1', 'relay_m1_2', 'relay_m1_3', 'relay_m1_4', 'relay_m2_1', 'relay_m2_2', 'relay_m3_1'],
  max_on_s: 2100,
} as const;

/**
 * Pure: how long a relay has been on, from its events. `rows` are one device's events in any
 * order. On since the first ON after the last OFF, so a repeated ON (a board restart) never
 * restarts the clock. vFarm's current state saying off wins over a lost OFF event.
 */
export function relayLeftOn(rows: Array<{ at: string; state: string }>, currentState: string | null, now: number, maxOnS: number = RELAY_LEFT_ON.max_on_s) {
  if ((currentState ?? '').toLowerCase() === 'off') return null;
  const sorted = rows.map((r) => ({ t: Date.parse(r.at), state: String(r.state).toLowerCase() })).filter((r) => Number.isFinite(r.t) && r.t <= now).sort((a, b) => a.t - b.t);
  let since: number | null = null;
  for (const r of sorted) {
    if (r.state === 'off') since = null;
    else if (r.state === 'on' && since === null) since = r.t;
  }
  if (since === null) return null;
  const on_s = Math.round((now - since) / 1000);
  return on_s > maxOnS ? { on_since: new Date(since).toISOString(), on_s } : null;
}

const SUBSYSTEM: Record<string, string> = { offline: 'SENSOR', out_of_range: 'ENVIRONMENT', feed_silent: 'FEED', ledger_refused: 'LEDGER', rover_pass: 'ROVER', relay_left_on: 'RELAY' };

/**
 * Why an open incident is closing. A fault that stopped being true is "cleared"; one whose device
 * or farm vFarm stopped listing did not recover, it was taken out (24 Oct 2026, D2), and saying
 * "cleared" would count a retirement as the engine healing itself. Pure, so it is tested alone.
 */
export const NOT_LISTED_DEVICE = 'vFarm stopped listing this device (removed or retired there); it did not recover';
export const NOT_LISTED_FARM = 'vFarm stopped listing this farm (its snapshot no longer names it); it did not recover';
export function closeReason(
  o: { farm_id: string; device_id: string | null },
  trigger: string,
  unlistedFarms: Set<string>,
  goneDevices: Set<string>,
): string {
  if (unlistedFarms.has(o.farm_id)) return NOT_LISTED_FARM;
  if (o.device_id && goneDevices.has(`${o.farm_id}|${o.device_id}`)) return NOT_LISTED_DEVICE;
  return `cleared on the ${trigger === 'snapshot' ? 'next snapshot' : 'next check'}`;
}
const newIncidentId = (kind: string) => `INC-VFARM.${SUBSYSTEM[kind] ?? 'MONITORING'}-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

interface Fault {
  farm_id: string;
  device_id: string | null;
  kind: 'offline' | 'out_of_range' | 'feed_silent' | 'ledger_refused' | 'rover_pass' | 'relay_left_on';
  metric: string | null;
  severity: 'warning' | 'critical';
  detail: string;
  value: number | null;
  min: number | null;
  max: number | null;
  stage: string | null;
  synthetic: boolean;
  threshold_id?: string | null;
}
const faultKey = (f: { farm_id: string; device_id: string | null; kind: string; metric: string | null }) => `${f.farm_id}|${f.device_id ?? ''}|${f.kind}|${f.metric ?? ''}`;

/** A farm's newest ledger writes report, as the snapshot stored it (migration 100). */
export interface LedgerReportRow {
  taken_at: string;
  synthetic: boolean;
  lanes: Array<{ lane: string; farm_id: string; corpus: string | null; sent: number; written: number; refused: number; reasons: Array<{ code: string; count: number }>; window_from?: string | null; window_to?: string | null }>;
}

/**
 * Refused ledger writes as faults (28 Oct 2026, D3 — Kavin's rover log of 26 Oct, NAFB). Pure.
 *
 * vFarm's ledger lanes count, per farm, what they sent, what the ledger wrote and what it refused,
 * and the snapshot carries it (`ledger_writes`). Any refused entry is one fault per lane and farm,
 * named by the lane in `metric`, so the incident says which lane and closes on its own once a later
 * report shows that lane writing everything again. **A lane that stops reporting is not fine**: an
 * incident already open for a lane missing from the newest report stays open and says so, because
 * silence after a refusal is exactly the failure this exists to end. A farm vFarm no longer lists
 * is left to closeReason. Reports from a simulated snapshot only ever judge simulated farms.
 */
export function ledgerFaults(
  reports: LedgerReportRow[],
  farms: Array<{ farm_id: string; synthetic: boolean; unlisted: boolean }>,
  openLedger: Array<{ farm_id: string; metric: string | null }>,
): Fault[] {
  const out: Fault[] = [];
  const farmOf = new Map(farms.map((f) => [f.farm_id, f]));
  const reported = new Set<string>();
  for (const rep of reports) {
    for (const l of rep.lanes) {
      const f = farmOf.get(l.farm_id);
      if (!f || f.unlisted || f.synthetic !== rep.synthetic) continue;
      reported.add(`${l.farm_id}|${l.lane}`);
      if (l.refused <= 0) continue;
      const why = l.reasons.length ? ` Reasons: ${l.reasons.map((r) => `${r.code} ×${r.count}`).join(', ')}.` : '';
      // The window vFarm says the report covers, so whoever reads the incident knows which history to look for.
      const span = l.window_from && l.window_to ? ` Window covered: ${l.window_from} to ${l.window_to}.` : '';
      out.push({
        farm_id: l.farm_id,
        device_id: null,
        kind: 'ledger_refused',
        metric: l.lane,
        severity: 'critical',
        detail: `The ledger refused ${l.refused} of ${l.sent} ${l.lane}${l.corpus ? ` (${l.corpus})` : ''} entries in the report of ${rep.taken_at}; ${l.written} were written.${why}${span} History sent there in that window has a gap until it is re-sent or documented.`,
        value: l.refused,
        min: null,
        max: 0,
        stage: null,
        synthetic: f.synthetic,
      });
    }
  }
  for (const o of openLedger) {
    if (!o.metric || reported.has(`${o.farm_id}|${o.metric}`)) continue;
    const f = farmOf.get(o.farm_id);
    if (!f || f.unlisted) continue;
    out.push({
      farm_id: o.farm_id,
      device_id: null,
      kind: 'ledger_refused',
      metric: o.metric,
      severity: 'critical',
      detail: `The ${o.metric} lane refused entries and has not reported since, so it is not known to be writing again. It closes once a report shows the lane writing everything.`,
      value: null,
      min: null,
      max: 0,
      stage: null,
      synthetic: f.synthetic,
    });
  }
  return out;
}

let running = false;

/**
 * Which server instance judges (21 Oct 2026, Destiny — LOOP-1792602989664-YRKG).
 * During a Render deploy the old and new instances overlap for a few seconds.
 * The advisory lock below stops two passes running at once, but not the old
 * instance running one more pass, after the new one, under the old rules: at
 * 14:28:02 UTC on 21 Oct that reopened 8 relay incidents the new instance had
 * closed at 14:28:08. So the newest-started instance owns judging, and an older
 * one stands down. An owner that has not judged for OWNER_STALE_MS gives way,
 * so a new instance that started and then died never leaves judging switched
 * off. Decided under the advisory lock, so two instances cannot both claim.
 */
export const OWNER_KEY = 'monitoring.judge_owner';
export const OWNER_STALE_MS = 3 * 60_000;
const STARTED_AT = Date.now();
const INSTANCE = `${process.env.RENDER_INSTANCE_ID || hostname()}:${process.pid}:${STARTED_AT}`;

export interface JudgeOwner {
  instance: string;
  started_at: number;
  last_pass_at: number;
}

/** Pure. Whether this instance may judge, given the owner on record. */
export function mayJudge(stored: JudgeOwner | null, me: { instance: string; started_at: number }, now: number): { judge: boolean; reason: string } {
  if (!stored) return { judge: true, reason: 'no owner on record' };
  if (stored.instance === me.instance) return { judge: true, reason: 'this instance is the owner' };
  if (me.started_at > stored.started_at) return { judge: true, reason: `this instance started after the owner ${stored.instance}` };
  if (me.started_at === stored.started_at && me.instance > stored.instance) return { judge: true, reason: 'same start time, taken by instance id' };
  if (now - stored.last_pass_at > OWNER_STALE_MS) return { judge: true, reason: `the owner ${stored.instance} has not judged for ${Math.round((now - stored.last_pass_at) / 1000)} s` };
  return { judge: false, reason: `a newer instance (${stored.instance}, started ${new Date(stored.started_at).toISOString()}) owns judging; this one stands down` };
}

let lastStandDownLog = 0;

/**
 * One pass over every farm vFarm has sent: judge each device, write its state,
 * open an incident for each new fault and close each cleared one. Safe to call
 * from the snapshot route and the minute tick at once: the second caller waits
 * on the same advisory lock rather than judging twice.
 */

/**
 * The rover's own state (INC-BAYS.MONITORING-632, 18 Nov 2026). The rover sleeps between
 * scheduled passes, so "not heard from" is not "offline". vFarm judges it from the pass start
 * and end (backend `rover_state.judge`) and sends one row per rover in
 * `history.sections.rover_state`. Read here, a fresh row decides the rover:
 *   - in_pass, resting, off_rover: no offline fault, whatever presence says;
 *   - stalled, missed_pass, ended_away (`alarm: true`): one `rover_pass` fault, metric the state;
 *   - unknown, or a row older than ROVER_STATE_FRESH_S: nothing is decided here and the
 *     presence rule stands, so a vFarm that stops sending the row is still watched.
 */
export const ROVER_STATE_FRESH_S = 900;
export const ROVER_QUIET_STATES = ['in_pass', 'resting', 'off_rover'] as const;
export type RoverStateRow = { state?: unknown; alarm?: unknown; reason?: unknown; at?: unknown; overdue_s?: unknown; pass_id?: unknown };
export function roverVerdict(row: RoverStateRow | null | undefined, now: number): { decides: boolean; quiet: boolean; fault: { metric: string; detail: string; value: number | null } | null; why: string } {
  if (!row) return { decides: false, quiet: false, fault: null, why: 'no rover_state row from vFarm' };
  const at = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
  if (!Number.isFinite(at) || (now - at) / 1000 > ROVER_STATE_FRESH_S) return { decides: false, quiet: false, fault: null, why: 'the rover_state row is stale, so presence decides' };
  const state = String(row.state ?? '');
  if (row.alarm === true) {
    const reason = typeof row.reason === 'string' && row.reason ? row.reason : `the rover is ${state.replace(/_/g, ' ')}`;
    const overdue = typeof row.overdue_s === 'number' ? row.overdue_s : null;
    return { decides: true, quiet: false, fault: { metric: state || 'pass_fault', detail: `${reason}${row.pass_id ? ` (pass ${String(row.pass_id)})` : ''}.`, value: overdue }, why: `rover ${state}` };
  }
  if ((ROVER_QUIET_STATES as readonly string[]).includes(state)) return { decides: true, quiet: true, fault: null, why: `rover ${state}` };
  return { decides: false, quiet: false, fault: null, why: `rover ${state || 'unknown'}, so presence decides` };
}

/**
 * Rover pass failure thresholds (17 Dec 2026, Destiny: Kavin's 10 Nov thresholds "wired as written",
 * TH2G / DW-1795727234970-X1EN). Read from a rover's own finished passes (`rover_passes`), whatever
 * their age, newest last once sorted. A failed pass is one vFarm marks `status: 'failed'` (stalled,
 * aborted or no_movement end it); a pass still running is not judged.
 *   - 1 failed pass (the newest): an advisory shown on the twin, never an incident;
 *   - 2 failed in a row, or 3 or more failed of the last 8, or `needs_manual_check` still set on the
 *     next pass (the newest two passes both carry it): an incident;
 *   - an open one clears only after 2 clean passes in a row (complete, no manual check).
 * Replayed pass by pass from the oldest, so "still open" is a fact of the history and not stored state.
 * Pure: no database, no network.
 */
export const ROVER_PASS_RULE = { advisory_failed: 1, incident_in_a_row: 2, incident_of_last: 3, window: 8, clear_clean_in_a_row: 2 } as const;
export type RoverPassRow = { id?: unknown; status?: unknown; started_at?: unknown; ended_at?: unknown; needs_manual_check?: unknown };
export type RoverPassVerdict = { state: 'none' | 'advisory' | 'incident'; fault: { metric: string; detail: string; value: number | null } | null; advisory: string | null; why: string };
export function roverPassVerdict(passes: RoverPassRow[] | null | undefined): RoverPassVerdict {
  const t = (p: RoverPassRow) => Date.parse(String(p.started_at ?? p.ended_at ?? ''));
  const done = (passes ?? [])
    .filter((p) => (p.status === 'complete' || p.status === 'failed') && Number.isFinite(t(p)))
    .sort((a, b) => t(a) - t(b));
  if (!done.length) return { state: 'none', fault: null, advisory: null, why: 'no finished rover pass is held' };
  const R = ROVER_PASS_RULE;
  const failed = (p: RoverPassRow) => p.status === 'failed';
  const manual = (p: RoverPassRow) => p.needs_manual_check === true;
  let open: string | null = null;
  let clean = 0;
  for (let i = 0; i < done.length; i++) {
    const win = done.slice(Math.max(0, i + 1 - R.window), i + 1);
    const p = done[i];
    let trigger: string | null = null;
    const lastN = done.slice(Math.max(0, i + 1 - R.incident_in_a_row), i + 1);
    if (lastN.length === R.incident_in_a_row && lastN.every(failed)) trigger = `${R.incident_in_a_row} failed passes in a row`;
    else if (win.filter(failed).length >= R.incident_of_last) trigger = `${win.filter(failed).length} failed passes in the last ${win.length}`;
    else if (i > 0 && manual(done[i - 1]) && manual(p)) trigger = 'needs_manual_check still set at the next pass';
    if (trigger) { open = trigger; clean = 0; continue; }
    if (open) {
      if (!failed(p) && !manual(p)) { clean++; if (clean >= R.clear_clean_in_a_row) { open = null; clean = 0; } } else clean = 0;
    }
  }
  const newest = done[done.length - 1];
  if (open) {
    const win = done.slice(-R.window);
    return { state: 'incident', fault: { metric: 'pass_failures', detail: `${open} (${win.filter(failed).length} failed of the last ${win.length}); clears after ${R.clear_clean_in_a_row} clean passes in a row.`, value: win.filter(failed).length }, advisory: null, why: open };
  }
  if (failed(newest)) return { state: 'advisory', fault: null, advisory: 'The newest rover pass failed. One failed pass is an advisory; 2 in a row opens an incident.', why: '1 failed pass' };
  return { state: 'none', fault: null, advisory: null, why: 'no rover pass threshold is crossed' };
}

/**
 * Each rover's newest rover_state row on one farm with the verdict the twin judges it by (3 Dec 2026, APA3:
 * CST's topology read the sleeping rover as offline). `GET /api/engine/rover-state?farm_id=` serves it, so
 * CST asks this one rule instead of keeping a second copy of it.
 */
export async function roverStates(farmId: string, db: Queryable = { query }) {
  const now = Date.now();
  const rs = await db.query<{ device_id: string; row: RoverStateRow }>(
    `SELECT coalesce(device_id, source_id) AS device_id, row FROM engine_vfarm_history
      WHERE section = 'rover_state' AND gone_at IS NULL AND farm_id = $1`,
    [farmId],
  );
  return rs.rows.map((r) => {
    const v = roverVerdict(r.row, now);
    return { device_id: r.device_id, state: r.row?.state ?? null, alarm: r.row?.alarm === true, at: r.row?.at ?? null, decides: v.decides, quiet: v.quiet, fault: v.fault, why: v.why };
  });
}

export async function evaluate(trigger: 'snapshot' | 'tick' | 'manual' = 'manual') {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  return withTransaction(async (db) => {
    await db.query(`SELECT pg_advisory_xact_lock(8134207612)`);
    const ownerRow = await db.query<{ value: string }>(`SELECT value FROM meta WHERE key = $1`, [OWNER_KEY]);
    let stored: JudgeOwner | null = null;
    try {
      stored = ownerRow.rows[0] ? (JSON.parse(ownerRow.rows[0].value) as JudgeOwner) : null;
    } catch {
      stored = null;
    }
    const may = mayJudge(stored, { instance: INSTANCE, started_at: STARTED_AT }, now);
    if (!may.judge) {
      if (now - lastStandDownLog > 10 * 60_000) {
        lastStandDownLog = now;
        console.log(`[monitoring-twin] not judging (${trigger}): ${may.reason}`);
      }
      return { evaluated_at: nowIso, trigger, farms: 0, devices: 0, faults: 0, opened: 0, closed: 0, skipped: may.reason };
    }
    await db.query(
      `INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [OWNER_KEY, JSON.stringify({ instance: INSTANCE, started_at: STARTED_AT, last_pass_at: now } satisfies JudgeOwner)],
    );
    if (!stored || stored.instance !== INSTANCE) console.log(`[monitoring-twin] this instance (${INSTANCE}) now judges: ${may.reason}`);
    const farms = await db.query<{ farm_id: string; name: string | null; snapshot_at: string; synthetic: boolean; unlisted: boolean }>(
      `SELECT farm_id, name, to_char(snapshot_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS snapshot_at,
              coalesce((fields->>'synthetic')::boolean, false) AS synthetic, unlisted_at IS NOT NULL AS unlisted
         FROM engine_vfarm_farms`,
    );
    const devices = await db.query<{ device_id: string; farm_id: string; device_type: string | null; last_reading_at: string | null; last_seen_at: string | null; status: string | null; latest: unknown; relay_state: string | null; gone: boolean }>(
      `SELECT device_id, farm_id, device_type, to_char(last_reading_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_reading_at,
              to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_seen_at, status, latest, fields->'relay'->>'state' AS relay_state, gone_at IS NOT NULL AS gone
         FROM engine_vfarm_devices`,
    );
    const cycles = await db.query<{ farm_id: string; transplanted_at: string; first_flower_at: string | null; time_scale: number; content: { stages: Stage[]; day0?: string } }>(
      `SELECT c.farm_id, to_char(c.transplanted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS transplanted_at, to_char(c.first_flower_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first_flower_at, c.time_scale::float8 AS time_scale, p.content
         FROM engine_monitoring_cycles c JOIN engine_monitoring_profiles p ON p.profile_id = c.profile_id AND p.version = c.profile_version`,
    );
  const cycleOf = new Map(cycles.rows.map((c) => [c.farm_id, c]));
    // Threshold records (migration 233): a device and metric judged on its own bands.
    let thresholdOf = new Map<string, thresholds.Threshold>();
    await db.query('SAVEPOINT thresholds');
    try {
      thresholdOf = await thresholds.active(db);
      await db.query('RELEASE SAVEPOINT thresholds');
    } catch (e) {
      await db.query('ROLLBACK TO SAVEPOINT thresholds');
      console.error(`[monitoring-twin] threshold records not read: ${(e as Error).message}`);
    }
    // The rover's own state (INC-BAYS.MONITORING-632). Read on its own, so a database without
    // the section costs this rule and never the pass.
    const roverState = new Map<string, RoverStateRow>();
    await db.query('SAVEPOINT rover_state');
    try {
      const rs = await db.query<{ farm_id: string; device_id: string; row: RoverStateRow }>(
        `SELECT farm_id, coalesce(device_id, source_id) AS device_id, row FROM engine_vfarm_history
          WHERE section = 'rover_state' AND gone_at IS NULL AND farm_id IS NOT NULL`,
      );
      for (const r of rs.rows) roverState.set(`${r.farm_id}|${r.device_id}`, r.row);
      await db.query('RELEASE SAVEPOINT rover_state');
    } catch (e) {
      await db.query('ROLLBACK TO SAVEPOINT rover_state');
      console.log(`[monitoring-twin] rover_state not read: ${(e as Error).message}`);
    }
    // Each rover's finished passes, for the failure thresholds (17 Dec 2026). Read on its own too.
    const roverPasses = new Map<string, RoverPassRow[]>();
    await db.query('SAVEPOINT rover_passes');
    try {
      const ps = await db.query<{ farm_id: string; device_id: string; row: RoverPassRow }>(
        `SELECT farm_id, coalesce(row->>'device_id', device_id, source_id) AS device_id, row FROM (
           SELECT farm_id, device_id, source_id, row, row_number() OVER (PARTITION BY farm_id, coalesce(row->>'device_id', device_id) ORDER BY row->>'started_at' DESC) AS rn
             FROM engine_vfarm_history WHERE section = 'rover_passes' AND gone_at IS NULL AND farm_id IS NOT NULL) x
          WHERE rn <= 30`,
      );
      for (const r of ps.rows) {
        const k = `${r.farm_id}|${r.device_id}`;
        (roverPasses.get(k) ?? roverPasses.set(k, []).get(k)!).push(r.row);
      }
      await db.query('RELEASE SAVEPOINT rover_passes');
    } catch (e) {
      await db.query('ROLLBACK TO SAVEPOINT rover_passes');
      console.log(`[monitoring-twin] rover_passes not read: ${(e as Error).message}`);
    }
    // The watched relay channels' events, for a relay left on. Read on their own, as above.
    const relayEvents = new Map<string, Array<{ at: string; state: string }>>();
    let relayRead = true;
    await db.query('SAVEPOINT relay_events');
    try {
      const ev = await db.query<{ device_id: string; at: string; state: string }>(
        `SELECT row->>'device_id' AS device_id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, row->>'state' AS state
           FROM engine_vfarm_history
          WHERE section = 'relay_events' AND farm_id = $1 AND gone_at IS NULL AND at >= now() - interval '14 days' AND row->>'device_id' = ANY($2)`,
        [RELAY_LEFT_ON.farm_id, RELAY_LEFT_ON.devices],
      );
      for (const r of ev.rows) (relayEvents.get(r.device_id) ?? relayEvents.set(r.device_id, []).get(r.device_id)!).push(r);
      await db.query('RELEASE SAVEPOINT relay_events');
    } catch (e) {
      await db.query('ROLLBACK TO SAVEPOINT relay_events');
      relayRead = false;
      console.error(`[monitoring-twin] relay events not read: ${(e as Error).message}`);
    }
    const faults: Fault[] = [];
    const unlistedFarms = new Set<string>();
    const goneDevices = new Set<string>();
    let judged = 0;
    for (const f of farms.rows) {
      await db.query(
        `INSERT INTO engine_monitoring_watch (farm_id, first_watched_at, last_evaluated_at) VALUES ($1, now(), now())
         ON CONFLICT (farm_id) DO UPDATE SET last_evaluated_at = now()`,
        [f.farm_id],
      );
      const feedAge = Math.round((now - Date.parse(f.snapshot_at)) / 1000);
      // A farm vFarm stopped listing (migration 90) is not a silent feed: the feed is arriving and
      // no longer names it. Nothing about it is judged, and its devices read GONE.
      const feedSilent = !f.unlisted && feedAge > THRESHOLDS.feed_silent_s;
      if (f.unlisted) unlistedFarms.add(f.farm_id);
      if (feedSilent && !f.synthetic) {
        faults.push({ farm_id: f.farm_id, device_id: null, kind: 'feed_silent', metric: null, severity: 'critical', detail: `No snapshot from vFarm for ${Math.round(feedAge / 60)} min (the job runs every 3). Nothing about this farm is known until one arrives.`, value: feedAge, min: null, max: THRESHOLDS.feed_silent_s, stage: null, synthetic: false });
      }
      const cyc = cycleOf.get(f.farm_id);
      const st = cyc ? stageAt(cyc.content.stages, cyc.transplanted_at, cyc.time_scale, now, cyc.first_flower_at, cyc.content.day0 ?? null) : null;
      for (const d of devices.rows.filter((x) => x.farm_id === f.farm_id)) {
        judged++;
        let state: DeviceState;
        let age: number | null = null;
        if (d.gone) goneDevices.add(`${f.farm_id}|${d.device_id}`);
        if (d.gone || f.unlisted) state = 'GONE';
        else if (feedSilent) state = 'NO_FEED';
        else {
          const fr = freshness(d.last_reading_at, f.snapshot_at, d.status, d.last_seen_at, d.device_type);
          state = fr.state;
          age = fr.age_s;
        }
        const live = state === 'LIVE' || state === 'STALE';
        const own = [...thresholdOf.values()].filter((t) => t.farm_id === f.farm_id && t.device_id === d.device_id);
        const ownMetrics = new Set(own.map((t) => t.metric));
        const checks = live ? checkReadings(d.latest, st?.stage?.targets ?? null).filter((c) => !ownMetrics.has(c.metric)).map((c) => readingOffsets.qualify(c, f.farm_id, d.device_id)) : [];
        const thChecks = live ? checkThresholds(d.latest, own) : [];
        const rover = d.gone || f.unlisted || feedSilent ? null : roverState.has(`${f.farm_id}|${d.device_id}`) ? roverVerdict(roverState.get(`${f.farm_id}|${d.device_id}`), now) : null;
        if (rover?.fault) {
          faults.push({ farm_id: f.farm_id, device_id: d.device_id, kind: 'rover_pass', metric: rover.fault.metric, severity: 'warning', detail: rover.fault.detail, value: rover.fault.value, min: null, max: null, stage: st?.stage?.stage ?? null, synthetic: f.synthetic });
        }
        const passV = d.gone || f.unlisted || feedSilent ? null : roverPassVerdict(roverPasses.get(`${f.farm_id}|${d.device_id}`));
        if (passV?.fault) {
          faults.push({ farm_id: f.farm_id, device_id: d.device_id, kind: 'rover_pass', metric: passV.fault.metric, severity: 'warning', detail: passV.fault.detail, value: passV.fault.value, min: null, max: null, stage: st?.stage?.stage ?? null, synthetic: f.synthetic });
        }
        if (!d.gone && !f.unlisted && f.farm_id === RELAY_LEFT_ON.farm_id && (RELAY_LEFT_ON.devices as readonly string[]).includes(d.device_id)) {
          const on = relayLeftOn(relayEvents.get(d.device_id) ?? [], d.relay_state, now);
          if (on) {
            faults.push({ farm_id: f.farm_id, device_id: d.device_id, kind: 'relay_left_on', metric: null, severity: 'critical', detail: `${d.device_id} has been ON since ${on.on_since.slice(0, 16).replace('T', ' ')} UTC, over ${RELAY_LEFT_ON.max_on_s / 60} min. No planned run on this channel is that long (the longest is the 30 min supply safety stop). Switch it off and check the board.`, value: on.on_s, min: null, max: RELAY_LEFT_ON.max_on_s, stage: st?.stage?.stage ?? null, synthetic: f.synthetic });
          }
        }
        if (state === 'OFFLINE' && !rover?.decides) {
          faults.push({ farm_id: f.farm_id, device_id: d.device_id, kind: 'offline', metric: null, severity: 'warning', detail: (d.status ?? '').trim().toLowerCase() === 'offline' ? `vFarm reports it offline${age !== null ? ` (last seen ${Math.round(age / 60)} min before vFarm looked)` : ''}.` : `No reading for ${Math.round((age ?? 0) / 60)} min when vFarm last looked (offline after ${THRESHOLDS.offline_s / 60} min).`, value: age, min: null, max: THRESHOLDS.offline_s, stage: st?.stage?.stage ?? null, synthetic: f.synthetic });
        }
        for (const c of checks.filter((x) => !x.ok)) {
          faults.push({ farm_id: f.farm_id, device_id: d.device_id, kind: 'out_of_range', metric: c.metric, severity: 'warning', detail: `${c.metric} ${c.value}${c.unit ? ` ${c.unit}` : ''} is outside ${c.min ?? '−∞'}–${c.max ?? '∞'} for the ${st?.stage?.stage ?? '?'} stage.`, value: c.value, min: c.min, max: c.max, stage: st?.stage?.stage ?? null, synthetic: f.synthetic });
        }
        for (const c of thChecks.filter((x) => x.band !== 'ok')) {
          faults.push({ farm_id: f.farm_id, device_id: d.device_id, kind: 'out_of_range', metric: c.metric, severity: c.band === 'critical' ? 'critical' : 'warning', detail: `${c.metric} ${c.value}${c.unit ? ` ${c.unit}` : ''} is in the ${c.band.toUpperCase()} band per threshold record ${c.threshold_id} (warning ${bandEdges(c.warning_low, c.warning_high)}, critical ${bandEdges(c.critical_low, c.critical_high)}).`, value: c.value, min: c.warning_low, max: c.warning_high, stage: st?.stage?.stage ?? null, synthetic: f.synthetic, threshold_id: c.threshold_id });
        }
        await db.query(
          `INSERT INTO engine_monitoring_device_state (device_id, farm_id, state, since, age_s, checks, evaluated_at)
           VALUES ($1,$2,$3, now(), $4, $5, now())
           ON CONFLICT (farm_id, device_id) DO UPDATE SET
             since = CASE WHEN engine_monitoring_device_state.state = EXCLUDED.state THEN engine_monitoring_device_state.since ELSE now() END,
             state = EXCLUDED.state, age_s = EXCLUDED.age_s, checks = EXCLUDED.checks, evaluated_at = now()`,
          [d.device_id, f.farm_id, state, age, JSON.stringify([...checks, ...thChecks.map((c) => ({ metric: c.metric, value: c.value, min: c.warning_low, max: c.warning_high, unit: c.unit, ok: c.band === 'ok', band: c.band, threshold_id: c.threshold_id }))])],
        );
      }
    }
    // Refused ledger writes (migration 100): the newest report each kind of snapshot carried.
    // Read on its own, so a database not yet migrated costs this check and never the pass.
    await db.query('SAVEPOINT ledger_writes');
    try {
      const reps = await db.query<{ taken_at: string; synthetic: boolean; ledger_writes: { lanes?: LedgerReportRow['lanes'] } }>(
        `SELECT DISTINCT ON (synthetic) to_char(taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS taken_at, synthetic, ledger_writes
           FROM engine_vfarm_snapshots WHERE ledger_writes IS NOT NULL ORDER BY synthetic, taken_at DESC`,
      );
      const openLedger = await db.query<{ farm_id: string; metric: string | null }>(
        `SELECT farm_id, metric FROM engine_monitoring_incidents WHERE closed_at IS NULL AND kind = 'ledger_refused'`,
      );
      faults.push(
        ...ledgerFaults(
          reps.rows.map((r) => ({ taken_at: r.taken_at, synthetic: r.synthetic, lanes: Array.isArray(r.ledger_writes?.lanes) ? r.ledger_writes.lanes : [] })),
          farms.rows.map((f) => ({ farm_id: f.farm_id, synthetic: f.synthetic, unlisted: f.unlisted })),
          openLedger.rows,
        ),
      );
      await db.query('RELEASE SAVEPOINT ledger_writes');
    } catch (e) {
      await db.query('ROLLBACK TO SAVEPOINT ledger_writes');
      console.error(`[monitoring-twin] ledger writes not judged: ${(e as Error).message}`);
    }
    // Open what is new, keep what is still true, close what has cleared.
    const open = await db.query<{ incident_id: string; farm_id: string; device_id: string | null; kind: string; metric: string | null }>(
      `SELECT incident_id, farm_id, device_id, kind, metric FROM engine_monitoring_incidents WHERE closed_at IS NULL`,
    );
    const openKeys = new Map(open.rows.map((o) => [faultKey(o), o.incident_id]));
    const nowKeys = new Set(faults.map(faultKey));
    let opened = 0;
    let closed = 0;
    const planned = await windows.current(db);
    for (const f of faults) {
      const k = faultKey(f);
      if (openKeys.has(k)) {
        // A reading that moves from the warning band to the critical band raises the open incident.
        await db.query(
          `UPDATE engine_monitoring_incidents SET last_value = $2, last_seen_at = now(),
                  severity = CASE WHEN $3 = 'critical' THEN 'critical' ELSE severity END,
                  detail = CASE WHEN $3 = 'critical' AND severity <> 'critical' THEN $4 ELSE detail END
            WHERE incident_id = $1`,
          [openKeys.get(k), f.value, f.severity, f.detail],
        );
        continue;
      }
      await db.query(
        `INSERT INTO engine_monitoring_incidents (incident_id, farm_id, device_id, kind, metric, severity, detail, first_value, last_value, range_min, range_max, stage, synthetic, opened_at, last_seen_at, planned_window_id, threshold_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12, now(), now(), $13, $14)`,
        [newIncidentId(f.kind), f.farm_id, f.device_id, f.kind, f.metric, f.severity, f.detail, f.value, f.min, f.max, f.stage, f.synthetic, windows.windowFor(planned, f, now)?.window_id ?? null, f.threshold_id ?? null],
      );
      opened++;
    }
    for (const o of open.rows) {
      if (nowKeys.has(faultKey(o))) continue;
      // Events that could not be read are not a relay that switched off.
      if (o.kind === 'relay_left_on' && !relayRead) continue;
      await db.query(`UPDATE engine_monitoring_incidents SET closed_at = now(), close_reason = $2 WHERE incident_id = $1`, [o.incident_id, closeReason(o, trigger, unlistedFarms, goneDevices)]);
      closed++;
    }
    if (opened || closed) events.changed('monitoring_twin', null, db);
    return { evaluated_at: nowIso, trigger, farms: farms.rows.length, devices: judged, faults: faults.length, opened, closed, skipped: null as string | null };
  });
}

/* ------------------------------------------------- the BHARAG ledger copy */

/**
 * The lane whose key writes these incidents. The Monitoring Twin is Destiny's
 * engine runtime (UN9D: RUNTIME_WIRING_PENDING_DESTINY), so they go in on the
 * Bays (engine) lane, the same key the Bays error handler opens with, under a
 * subsystem of their own so they never read as an agent failure. The dashboard
 * holds no vFarm key, and a guessed one would be a 401.
 */
export const LEDGER_LANE = 'bays';
export const LEDGER_SUBSYSTEM = 'MONITORING';
const LEDGER_CLASS: Record<string, string> = { offline: 'SENSOR_OFFLINE', out_of_range: 'ENVIRONMENT_OUT_OF_RANGE', feed_silent: 'FEED_SILENT', ledger_refused: 'LEDGER_WRITE_REFUSED', rover_pass: 'ROVER_PASS_FAULT', relay_left_on: 'RELAY_LEFT_ON' };
const LEDGER_SEVERITY: Record<string, string> = { warning: 'warning', critical: 'critical' };

type LedgerRow = {
  incident_id: string;
  farm_id: string;
  device_id: string | null;
  kind: string;
  metric: string | null;
  severity: string;
  detail: string;
  stage: string | null;
  synthetic: boolean;
  closed_at: string | null;
  close_reason: string | null;
  ledger_id: string | null;
  ledger_state: string;
  planned_window_id?: string | null;
};

/**
 * The body the ledger is sent. `payload` carries **only** the keys the error
 * handlers send (`Compute Incident Payload`), because the ledger's payload
 * schema refuses any other: farm, device, metric, stage and our own incident id
 * travel in `failed_node_or_component`, `error_message` and `execution_id`
 * rather than as new keys.
 */
export function ledgerBody(r: LedgerRow) {
  const where = r.device_id ? `${r.farm_id} / ${r.device_id}` : r.farm_id;
  const what = r.kind === 'offline' ? 'sensor offline' : r.kind === 'out_of_range' ? `${r.metric ?? 'reading'} out of range` : r.kind === 'ledger_refused' ? `ledger refused writes on ${r.metric ?? 'a lane'}` : r.kind === 'rover_pass' ? `rover ${(r.metric ?? 'pass fault').replace(/_/g, ' ')}` : r.kind === 'relay_left_on' ? 'relay left on' : 'vFarm feed silent';
  const sim = r.synthetic ? '[SIMULATED] ' : '';
  return {
    type: 'INC' as const,
    subsystem: LEDGER_SUBSYSTEM,
    source: LEDGER_LANE,
    severity: LEDGER_SEVERITY[r.severity] ?? 'warning',
    summary: `${sim}Monitoring Twin / ${where}: ${what}`.slice(0, 200),
    payload: {
      // The rack's own lane (Jason, 23 Dec 2026). `source` and the key that writes it stay the engine's.
      lane: 'VFARM_HARDWARE',
      workflow_or_scenario: r.synthetic ? 'Monitoring Twin (simulated farm)' : 'Monitoring Twin',
      failed_node_or_component: where + (r.metric ? ` · ${r.metric}` : ''),
      error_class: LEDGER_CLASS[r.kind] ?? 'MONITORING',
      error_message: `${sim}${r.detail}${r.stage ? ` Stage: ${r.stage}.` : ''}${r.planned_window_id ? ` Planned maintenance (${r.planned_window_id}): not an outage.` : ''} Dashboard incident ${r.incident_id}.`,
      error_message_original_bytes: null,
      execution_id: r.incident_id,
      impact_tags: [...(r.synthetic ? ['vfarm', 'monitoring', 'simulated'] : ['vfarm', 'monitoring']), ...(r.planned_window_id ? ['planned_maintenance'] : [])],
      retry_policy: { retryable: false, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
      self_healing_strategy: 'Raised by the Monitoring Twin on the BHA Engine Dashboard. It closes itself in the ledger when the fault clears on the next snapshot or minute check; nothing here is retried.',
      research_needed: false,
      research_id: null,
      commercial_hint: null,
      resolved_at: null,
      resolved_by: null,
    },
  };
}

/**
 * Engine health's copy of a monitoring incident (2026-10-04, Destiny — the
 * downstream reader for UN9D path 2). Engine health reads the ledger every
 * three minutes and only what is live at that moment, so an incident that
 * opened and cleared between two reads never reached it: on the 4 Oct dry run
 * a 15-second incident was in the ledger and on no page but this twin's. So
 * the row is written into `engine_incidents` here, at the moment the ledger
 * takes it, through the same `mirror.upsert` the ledger poll uses, and marked
 * closed here when the ledger closes it. Same ledger id on both pages.
 * Never throws: a copy that fails is logged, and the poll still catches any
 * incident open long enough to be read.
 */
async function copyToHealth(r: LedgerRow, ledgerId: string, raw: unknown): Promise<void> {
  try {
    const res = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const inc = (res.incident && typeof res.incident === 'object' ? res.incident : res) as Record<string, unknown>;
    const fields = { ...ledgerBody(r), resolution_status: 'open', created_at: new Date().toISOString(), ...inc, entity_id: ledgerId };
    await mirror.upsert('incidents', { fields, lane_id: LEDGER_LANE }, 'engine');
    await query(`UPDATE engine_incidents SET open_now = true, last_seen_open = $2 WHERE natural_id = $1`, [ledgerId, new Date().toISOString()]);
    events.changed('incidents');
  } catch (e) {
    console.error(`[monitoring-twin] Engine health copy of ${ledgerId} (${r.incident_id}) was not written: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function closeOnHealth(r: LedgerRow, ledgerId: string): Promise<void> {
  try {
    await query(
      `UPDATE engine_incidents SET open_now = false, resolved_at = COALESCE(resolved_at, $2), resolved_by = COALESCE(resolved_by, $3) WHERE natural_id = $1`,
      [ledgerId, r.closed_at, `monitoring-twin (${r.close_reason ?? 'the fault cleared'})`],
    );
    events.changed('incidents');
  } catch (e) {
    console.error(`[monitoring-twin] Engine health copy of ${ledgerId} (${r.incident_id}) was not marked closed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** True when the ledger answered that the incident does not exist, which no retry will change. */
export function notInLedger(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /INCIDENT_NOT_FOUND/.test(msg) || (e instanceof bharag.BharagError && e.status === 404);
}

let syncing = false;

/**
 * Send every incident the ledger does not yet have, and close there every one
 * that has cleared here. Runs outside the judging transaction, after it
 * commits, so a slow or refusing ledger never holds the lock or fails a
 * snapshot. Never throws. A send that fails keeps `pending` (or `open`) with
 * BHARAG's reason in `ledger_error` and is tried again on the next pass;
 * `ledger_attempts` counts every try.
 */
export async function syncLedger(): Promise<{ opened: number; closed: number; failed: number; skipped: string | null }> {
  if (syncing) return { opened: 0, closed: 0, failed: 0, skipped: 'a sync is already running' };
  if (!bharag.laneConfigured(LEDGER_LANE)) return { opened: 0, closed: 0, failed: 0, skipped: `${bharag.LANE_KEY_VARS[LEDGER_LANE]} is not set` };
  syncing = true;
  let opened = 0;
  let closed = 0;
  let failed = 0;
  try {
    const rows = await query<LedgerRow>(
      `SELECT incident_id, farm_id, device_id, kind, metric, severity, detail, stage, synthetic,
              to_char(closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS closed_at, close_reason, ledger_id, ledger_state, planned_window_id
         FROM engine_monitoring_incidents
        WHERE ledger_state = 'pending' OR (ledger_state = 'open' AND closed_at IS NOT NULL)
        ORDER BY opened_at
        LIMIT 50`,
    );
    for (const r of rows.rows) {
      let ledgerId = r.ledger_id;
      let state = r.ledger_state;
      try {
        if (state === 'pending') {
          const res = await bharag.openIncident(LEDGER_LANE, ledgerBody(r));
          ledgerId = res.id;
          state = 'open';
          opened++;
          await query(
            `UPDATE engine_monitoring_incidents SET ledger_id = $2, ledger_state = 'open', ledger_error = NULL, ledger_attempts = ledger_attempts + 1, ledger_synced_at = now() WHERE incident_id = $1`,
            [r.incident_id, ledgerId],
          );
          await copyToHealth(r, ledgerId, res.raw);
        }
        if (state === 'open' && r.closed_at && ledgerId) {
          // The ledger's lifecycle reaches self_healed only through retrying,
          // the path Self Healer Reports and the recovery watcher take.
          try {
            await bharag.markRetrying(LEDGER_LANE, ledgerId);
          } catch (e) {
            if (!(e instanceof bharag.BharagError) || !/retrying|transition/i.test(e.message)) throw e;
          }
          await bharag.closeIncident(LEDGER_LANE, ledgerId, 'monitoring-twin', r.closed_at, 'self_healed');
          closed++;
          await query(
            `UPDATE engine_monitoring_incidents SET ledger_state = 'closed', ledger_error = NULL, ledger_attempts = ledger_attempts + 1, ledger_synced_at = now() WHERE incident_id = $1`,
            [r.incident_id],
          );
          await closeOnHealth(r, ledgerId);
          // The ledger took the close; ask it what it holds, so the page never calls it closed on this dashboard's word alone.
          await incidentVerify.verify(ledgerId, LEDGER_LANE);
        }
      } catch (e) {
        failed++;
        const msg = e instanceof Error ? e.message : String(e);
        // The ledger has no such incident: retrying every minute forever (INC-BAYS.MONITORING-1838 was tried 2,226 times)
        // changes nothing. Say so on the row, stop retrying, and record it as not in BHARAG.
        if (state === 'open' && ledgerId && notInLedger(e)) {
          await query(
            `UPDATE engine_monitoring_incidents SET ledger_state = 'not_in_bharag', ledger_error = $2, ledger_attempts = ledger_attempts + 1, ledger_synced_at = now() WHERE incident_id = $1`,
            [r.incident_id, msg.slice(0, 500)],
          );
          await closeOnHealth(r, ledgerId);
          await incidentVerify.verify(ledgerId, LEDGER_LANE);
          console.error(`[monitoring-twin] ${r.incident_id}: BHARAG has no incident ${ledgerId}; stopped retrying its close and recorded it as not in BHARAG.`);
          continue;
        }
        console.error(`[monitoring-twin] BHARAG ${state === 'pending' ? 'open' : 'close'} of ${r.incident_id} failed: ${msg}`);
        await query(`UPDATE engine_monitoring_incidents SET ledger_error = $2, ledger_attempts = ledger_attempts + 1, ledger_synced_at = now() WHERE incident_id = $1`, [r.incident_id, msg.slice(0, 500)]);
      }
    }
    if (opened || closed || failed) events.changed('monitoring_twin');
    return { opened, closed, failed, skipped: null };
  } catch (e) {
    console.error(`[monitoring-twin] BHARAG sync failed: ${(e as Error).message}`);
    return { opened, closed, failed: failed + 1, skipped: null };
  } finally {
    syncing = false;
  }
}

/** After a snapshot lands. Never throws: a judgement that fails must not fail vFarm's post. */
export async function afterSnapshot() {
  try {
    const judged = await evaluate('snapshot');
    const ledger = await syncLedger();
    // After the ledger, so a job's context can carry each incident's ledger id.
    const recurring = await recurrence.sweep();
    const range_doubt = await rangeDoubt.sweep();
    // After the ledger, so an alert names the ledger id (V9JB).
    const alerts = await monitoringNotify.pass();
    const farm_health = await farmHealthLedger.write().catch((e: Error) => {
      console.error(`[monitoring-twin] Farm Health ledger write failed: ${e.message}`);
      return null;
    });
    return { ...judged, ledger, recurring, range_doubt, alerts, farm_health };
  } catch (e) {
    console.error(`[monitoring-twin] evaluation after a snapshot failed: ${(e as Error).message}`);
    return null;
  }
}

/** Once a minute, so a farm whose snapshots stop is noticed without waiting for one. */
export function startWatching() {
  timers.every(() => {
    timers.beat('monitoring twin');
    if (running) return;
    running = true;
    evaluate('tick')
      .then(() => syncLedger())
      .then(() => recurrence.sweep())
      .then(() => rangeDoubt.sweep())
      .then(() => monitoringNotify.pass())
      .then(() => farmHealthLedger.write())
      .catch((e) => console.error(`[monitoring-twin] minute check failed: ${(e as Error).message}`))
      .finally(() => {
        running = false;
      });
  }, TICK_MS).unref();
}

/* ---------------------------------------------------------------- reads */

interface Interval {
  from: number;
  to: number;
}
/** Total length of the union of intervals, clipped to [lo, hi]. */
export function unionMs(intervals: Interval[], lo: number, hi: number): number {
  const xs = intervals.map((i) => ({ from: Math.max(lo, i.from), to: Math.min(hi, i.to) })).filter((i) => i.to > i.from).sort((a, b) => a.from - b.from);
  let total = 0;
  let cur: Interval | null = null;
  for (const i of xs) {
    if (!cur || i.from > cur.to) {
      if (cur) total += cur.to - cur.from;
      cur = { ...i };
    } else cur.to = Math.max(cur.to, i.to);
  }
  if (cur) total += cur.to - cur.from;
  return total;
}

/** A rover rests between passes, so it is not part of the farm's uptime (26 Dec 2026). */
export const isRover = (d: { device_id: string; device_type: string | null }): boolean => /rover/i.test(d.device_type ?? '') || /rover/i.test(d.device_id);

/**
 * The farm's uptime, pure (26 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798243192.132949: the twin said 0% while
 * 42 of 50 devices were LIVE). Each counted device's own offline time, averaged: one dead device no longer makes
 * the whole farm 0%. Rovers and GONE devices are left out of the count and named, never dropped silently.
 */
export function fleetUptime(
  devs: Array<{ device_id: string; device_type: string | null; state: string | null }>,
  offline: Array<{ device_id: string | null; from: number; to: number }>,
  observedMs: number,
  lo: number,
  now: number,
) {
  const gone = devs.filter((d) => d.state === 'GONE').map((d) => d.device_id);
  const rovers = devs.filter((d) => d.state !== 'GONE' && isRover(d)).map((d) => ({ device_id: d.device_id, state: d.state }));
  const counted = devs.filter((d) => d.state !== 'GONE' && !isRover(d));
  const reported = counted.filter((d) => d.state && d.state !== 'NOT_WIRED' && d.state !== 'NO_FEED');
  const total = reported.reduce((n, d) => n + unionMs(offline.filter((o) => o.device_id === d.device_id), lo, now), 0);
  const downMs = reported.length ? total / reported.length : 0;
  const figure = uptimeOf(observedMs, downMs, counted.map((d) => d.state));
  const left = [rovers.length ? `${rovers.length} rover(s)` : '', gone.length ? `${gone.length} no longer listed` : ''].filter(Boolean).join(' and ');
  if (left) figure.covers = `${figure.covers} Not counted: ${left}.`;
  return { downMs, figure, excluded: { rovers, gone } };
}

/**
 * A farm's uptime figure, pure (29 Nov 2026, Destiny; Jason's Rule-1 checklist ask on the 28 Nov log,
 * #workflow-logs-destiny 1794599763.338649: a partly wired farm must never be smoothed over).
 * Uptime is the share of observed time with no device OFFLINE, and only a device that has reported
 * can ever be OFFLINE. So: no devices, or none that has ever reported, is null, never 100; and when
 * some devices have never reported, the figure says it covers only the others (`partial`), by count.
 */
export function uptimeOf(observedMs: number, downMs: number, states: Array<string | null | undefined>): { pct: number | null; devices: number; covered: number; never_reported: number; partial: boolean; covers: string } {
  const devices = states.length;
  const never = states.filter((x) => !x || x === 'NOT_WIRED' || x === 'NO_FEED').length;
  const covered = devices - never;
  const pct = observedMs > 0 && covered > 0 ? Math.round((1 - Math.min(downMs, observedMs) / observedMs) * 1000) / 10 : null;
  const covers = !devices
    ? 'vFarm lists no devices on this farm, so there is no uptime to state.'
    : !covered
      ? `None of the ${devices} listed device(s) has ever reported, so there is no uptime to state.`
      : never
        ? `Covers ${covered} of ${devices} listed devices: ${never} ${never === 1 ? 'has' : 'have'} never reported and ${never === 1 ? 'is' : 'are'} not in this figure. It is not the whole farm's uptime.`
        : `Covers all ${devices} listed devices.`;
  return { pct, devices, covered, never_reported: never, partial: never > 0 && covered > 0, covers };
}

const ISO = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/* ------------------------------------------------------------------ the twin envelope (LOOP-…-3FP4) */

/** Jason's three burn-in states (14 Sep 2026). Anything else on a snapshot is refused by the feed. */
export const BURN_IN_STATES = ['not_started', 'burn_in', 'passed'] as const;
export type BurnInState = (typeof BURN_IN_STATES)[number];
/**
 * An incident still open after this long is no longer counted as retrying: it reads open.
 * 29 Nov 2026 (Destiny; Jason in C0AFPJ5S1C1 1789344409.182359): the states follow the locked
 * Customer Loop words (open, retrying, self_healed, manually_resolved); there is no state for
 * "a person is needed", and manually_resolved is the human signal.
 */
export const STILL_OPEN_AFTER_S = 3600;
export type RetryState = 'self_healed' | 'retrying' | 'open' | 'manually_resolved' | 'not_listed';

const NOT_SENT = 'not sent by vFarm yet';
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** One of the three burn-in states, or null. Hyphens, spaces and case are forgiven; an unknown word is null. */
export function burnInState(v: unknown): BurnInState | null {
  const k = String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return (BURN_IN_STATES as readonly string[]).includes(k) ? (k as BurnInState) : null;
}

/** healthy / unhealthy from the alert worker's own status on the last snapshot; null where none was sent. */
export function workerHealth(pipeline: unknown): { state: 'healthy' | 'unhealthy' | null; status: string | null; lag: number | null; last_processed_at: string | null; last_processed_age_s: number | null; note: string } {
  const p = asObj(pipeline);
  const status = text(p.status);
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    state: status === null ? null : ['ok', 'healthy'].includes(status.toLowerCase()) ? 'healthy' : 'unhealthy',
    status,
    lag: n(p.lag),
    last_processed_at: text(p.last_processed_at),
    last_processed_age_s: n(p.last_processed_age_s),
    note: status === null ? `alert_pipeline ${NOT_SENT}` : 'vFarm\'s alert worker, as its last snapshot reported it (alert_pipeline.status). "ok" is healthy; anything else is unhealthy.',
  };
}

/**
 * The identity half of the envelope for a farm or a device: cabinet_id,
 * config_hash, cad_revision and burn-in state, read from what vFarm sent and never guessed.
 * A device falls back to its farm's value, and says which of the two answered.
 */
export function identityOf(own: unknown, farm?: unknown) {
  const o = asObj(own);
  const f = asObj(farm);
  const pick = (k: string, read: (v: unknown) => string | null) => {
    const mine = read(o[k]);
    if (mine !== null) return { value: mine, source: farm === undefined ? 'snapshot (farm)' : 'snapshot (device)' };
    const theirs = farm === undefined ? null : read(f[k]);
    return theirs !== null ? { value: theirs, source: 'snapshot (farm)' } : { value: null, source: NOT_SENT };
  };
  const cabinet = pick('cabinet_id', text);
  const hash = pick('config_hash', text);
  // A CAD version belongs to one config. A device on another config never takes its farm's.
  const cad = text(o.config_hash) !== null && farm !== undefined && text(o.config_hash) !== text(f.config_hash)
    ? { value: text(o.cad_revision), source: text(o.cad_revision) === null ? NOT_SENT : 'snapshot (device)' }
    : pick('cad_revision', text);
  const burn = pick('burn_in_state', burnInState);
  return {
    cabinet_id: cabinet.value,
    config_hash: hash.value,
    cad_revision: cad.value,
    burn_in_state: burn.value as BurnInState | null,
    sources: { cabinet_id: cabinet.source, config_hash: hash.source, cad_revision: cad.source, burn_in_state: burn.source },
  };
}

/**
 * Where an incident stands, in the locked Customer Loop words: self_healed (it
 * cleared on its own, or the healer or recovery watcher recovered it), retrying
 * (open, and judged again every minute), open (the healer gave up, a recovery
 * failed again, or it has been open over an hour; why says which),
 * manually_resolved (a person closed it), not_listed (vFarm stopped listing it).
 */
export function retryEnvelope(
  i: { closed_at: string | null; close_reason: string | null; opened_at: string },
  healer: { retry_status?: string | null; recovery_status?: string | null } = {},
  now = Date.now(),
): { state: RetryState; why: string; open_for_s: number | null } {
  const retry = String(healer.retry_status ?? '').toLowerCase();
  const recov = String(healer.recovery_status ?? '').toLowerCase();
  if (i.closed_at) {
    if (/person|manual|human|close_incidents/i.test(i.close_reason ?? '')) return { state: 'manually_resolved', why: i.close_reason ?? 'closed by a person', open_for_s: null };
    if (/stopped listing/i.test(i.close_reason ?? '')) return { state: 'not_listed', why: i.close_reason ?? 'vFarm stopped listing it', open_for_s: null };
    return { state: 'self_healed', why: i.close_reason ?? 'cleared on its own', open_for_s: null };
  }
  const openFor = Math.max(0, Math.round((now - Date.parse(i.opened_at)) / 1000));
  if (retry === 'exhausted') return { state: 'open', why: 'still open: the healer used its three attempts', open_for_s: openFor };
  if (recov === 'failed_again' || recov === 'data_gone') return { state: 'open', why: `still open: the recovery watcher ended at ${recov}`, open_for_s: openFor };
  if (openFor > STILL_OPEN_AFTER_S) return { state: 'open', why: `still open: over ${STILL_OPEN_AFTER_S / 60} minutes without clearing`, open_for_s: openFor };
  return { state: 'retrying', why: retry === 'retrying' ? 'the healer is retrying it' : 'open; the twin judges it again every minute and closes it when the fault clears', open_for_s: openFor };
}


/**
 * One farm as the Monitoring Twin judges it, read lean for vFarm Assist's call line (3 Dec 2026, D5): the farm,
 * its devices with the twin's own judged state, and its open incidents with their ledger ids, from the same
 * tables `monitoringData` reads, so `vfarmEvidence.evidenceStatus` gives the same verdict. None of the
 * history, uptime, rover or ledger-report reads, which took 80 s on 3 Dec. The farm is found by id, code or
 * name; anything but exactly one match is an empty list.
 */
export async function farmForStatus(ref: string, db: Queryable = { query }) {
  const now = Date.now();
  const farms = await db.query<{ farm_id: string; name: string | null; code: string | null; snapshot_at: string; synthetic: boolean; fields: unknown; unlisted_at: string | null }>(
    `SELECT farm_id, name, code, ${ISO('snapshot_at')} AS snapshot_at, coalesce((fields->>'synthetic')::boolean, false) AS synthetic, fields, ${ISO('unlisted_at')} AS unlisted_at
       FROM engine_vfarm_farms
      WHERE farm_id = $1 OR lower(regexp_replace(coalesce(code, ''), '[^a-z0-9]', '', 'gi')) = lower(regexp_replace($1, '[^a-z0-9]', '', 'gi'))
         OR lower(regexp_replace(coalesce(name, ''), '[^a-z0-9]', '', 'gi')) = lower(regexp_replace($1, '[^a-z0-9]', '', 'gi'))`,
    [ref],
  );
  if (farms.rows.length !== 1) return [];
  const f = farms.rows[0];
  const [devices, incidents] = await Promise.all([
    db.query<{ device_id: string; state: string | null }>(
      `SELECT d.device_id, s.state FROM engine_vfarm_devices d
         LEFT JOIN engine_monitoring_device_state s ON s.farm_id = d.farm_id AND s.device_id = d.device_id
        WHERE d.farm_id = $1 ORDER BY d.device_id`,
      [f.farm_id],
    ),
    db.query<{ incident_id: string; device_id: string | null; kind: string; ledger_id: string | null }>(
      `SELECT incident_id, device_id, kind, ledger_id FROM engine_monitoring_incidents WHERE farm_id = $1 AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 50`,
      [f.farm_id],
    ),
  ]);
  const feedAge = Math.round((now - Date.parse(f.snapshot_at)) / 1000);
  const identity = identityOf(f.fields);
  return [{
    farm_id: f.farm_id,
    name: f.name ?? f.code ?? f.farm_id,
    code: f.code,
    synthetic: f.synthetic,
    listed: !f.unlisted_at,
    unlisted_since: f.unlisted_at,
    feed: { last_snapshot_at: f.snapshot_at, age_s: feedAge, silent: !f.unlisted_at && feedAge > THRESHOLDS.feed_silent_s },
    envelope: { cabinet_id: identity.cabinet_id, burn_in_state: identity.burn_in_state },
    devices: devices.rows,
    open_incidents: incidents.rows.map((i) => ({ ...i, canonical_id: i.ledger_id })),
  }];
}

/**
 * Which farm holds which cabinet, read lean for vFarm Assist's rack check (L2KX, SOP 64a268b0): every farm
 * with its evidence class, whether vFarm still lists it, its feed age and the cabinet id its snapshot
 * carries, in the same field names and from the same row `monitoringData` reads, so both give the same
 * answer. `cabinets` lists every cabinet the farm's listed devices name, with the devices naming each:
 * a farm with two cabinets carries no farm cabinet id (engine_snapshot.farm_cabinet), so without this
 * list neither cabinet could be found (27 Dec 2026: a second rack put on v-farm stopped every rack check).
 * Two small queries, the farms and their devices' cabinet ids. None of the incident, history, uptime or rover reads: on
 * 14 Dec 2026 the whole twin read took 4.9 to 41 s from outside, against the call line's 8 s.
 */
export async function cabinetFarms(db: Queryable = { query }) {
  const now = Date.now();
  const farms = await db.query<{ farm_id: string; name: string | null; code: string | null; snapshot_at: string; synthetic: boolean; fields: unknown; unlisted_at: string | null }>(
    `SELECT farm_id, name, code, ${ISO('snapshot_at')} AS snapshot_at, coalesce((fields->>'synthetic')::boolean, false) AS synthetic, fields, ${ISO('unlisted_at')} AS unlisted_at
       FROM engine_vfarm_farms ORDER BY farm_id`,
  );
  const devices = await db.query<{ farm_id: string; cabinet_id: string; device_id: string }>(
    `SELECT farm_id, btrim(fields->>'cabinet_id') AS cabinet_id, device_id
       FROM engine_vfarm_devices WHERE gone_at IS NULL AND btrim(coalesce(fields->>'cabinet_id', '')) <> ''
      ORDER BY farm_id, cabinet_id, device_id`,
  );
  const cabinetsOf = (farmId: string) => {
    const byCabinet = new Map<string, string[]>();
    for (const d of devices.rows.filter((x) => x.farm_id === farmId)) byCabinet.set(d.cabinet_id, [...(byCabinet.get(d.cabinet_id) ?? []), d.device_id]);
    return [...byCabinet].map(([cabinet_id, device_ids]) => ({ cabinet_id, device_ids }));
  };
  return {
    schema: 'monitoring.cabinet-farms.v1',
    as_of: new Date(now).toISOString(),
    farms: farms.rows.map((f) => {
      const feedAge = Math.round((now - Date.parse(f.snapshot_at)) / 1000);
      const identity = identityOf(f.fields);
      return {
        farm_id: f.farm_id,
        evidence_class: f.synthetic ? 'simulated' : 'cabinet_telemetry',
        name: f.name ?? f.code ?? f.farm_id,
        code: f.code,
        synthetic: f.synthetic,
        listed: !f.unlisted_at,
        unlisted_since: f.unlisted_at,
        feed: { last_snapshot_at: f.snapshot_at, age_s: feedAge, silent: !f.unlisted_at && feedAge > THRESHOLDS.feed_silent_s },
        envelope: { farm_id: f.farm_id, cabinet_id: identity.cabinet_id, sources: { cabinet_id: identity.sources.cabinet_id } },
        cabinets: cabinetsOf(f.farm_id),
      };
    }),
  };
}

export async function monitoringData(db: Queryable = { query }) {
  const now = Date.now();
  // Reading history (migration 87): how much each farm has, and from when. Read on its own so a
  // missing table (a database not yet migrated) costs the history line, never the twin's answer.
  const history = await db
    .query<{ farm_id: string; readings: string; since: string | null; latest: string | null }>(`SELECT farm_id, count(*)::text AS readings, ${ISO('min(read_at)')} AS since, ${ISO('max(read_at)')} AS latest FROM engine_vfarm_readings GROUP BY farm_id`)
    .then((r) => new Map(r.rows.map((x) => [x.farm_id, x])))
    .catch(() => null);
  const [farms, devices, cycles, profiles, incidents, watch] = await Promise.all([
    db.query<{ farm_id: string; name: string | null; code: string | null; snapshot_at: string; synthetic: boolean; fields: unknown; unlisted_at: string | null }>(
      `SELECT farm_id, name, code, ${ISO('snapshot_at')} AS snapshot_at, coalesce((fields->>'synthetic')::boolean, false) AS synthetic, fields, ${ISO('unlisted_at')} AS unlisted_at
         FROM engine_vfarm_farms ORDER BY synthetic, (unlisted_at IS NOT NULL), (coalesce(device_count, 0) = 0), name NULLS LAST`,
      // 7 Dec 2026 (Destiny, thread 1795156446.221919): vFarm lists an empty "Test 001" farm, which sorted
      // ahead of the real rack v-farm by name, so a reader taking the first farm read the empty one. Farms
      // with devices now come before farms with none; the empty farm still answers absent, never live.
    ),
    db.query<{ device_id: string; farm_id: string; place: string | null; device_type: string | null; model: string | null; latest: unknown; fields: unknown; last_reading_at: string | null; last_seen_at: string | null; state: string | null; since: string | null; age_s: number | null; checks: Check[] | null; evaluated_at: string | null; name_shared_with: Array<{ farm_id: string; name: string | null }> | null }>(
      `SELECT d.device_id, d.farm_id, d.place, d.device_type, d.model, d.latest, d.fields, ${ISO('d.last_reading_at')} AS last_reading_at, ${ISO('d.last_seen_at')} AS last_seen_at,
              s.state, ${ISO('s.since')} AS since, s.age_s, s.checks, ${ISO('s.evaluated_at')} AS evaluated_at,
              ${SHARED_WITH} AS name_shared_with
         FROM engine_vfarm_devices d LEFT JOIN engine_monitoring_device_state s ON s.farm_id = d.farm_id AND s.device_id = d.device_id
        ORDER BY d.farm_id, d.device_id`,
    ),
    db.query<{ farm_id: string; profile_id: string; profile_version: number; transplanted_at: string; first_flower_at: string | null; first_flower_by: string | null; time_scale: number; synthetic: boolean; note: string | null; content: { crop: string; stages: Stage[]; day0?: string; reference_only_stages?: Array<{ stage: string; where: string; note: string | null }> } }>(
      `SELECT c.farm_id, c.profile_id, c.profile_version, ${ISO('c.transplanted_at')} AS transplanted_at, ${ISO('c.first_flower_at')} AS first_flower_at, c.first_flower_by, c.time_scale::float8 AS time_scale, c.synthetic, c.note, p.content
         FROM engine_monitoring_cycles c JOIN engine_monitoring_profiles p ON p.profile_id = c.profile_id AND p.version = c.profile_version`,
    ),
    db.query<{ profile_id: string; version: number; previous_version: number | null; crop: string; reason: string; changed_by: string | null; created_at: string; content: { stages: Stage[]; sources?: unknown[]; day0?: string; reference_only_stages?: unknown[] } }>(
      `SELECT profile_id, version, previous_version, crop, reason, changed_by, ${ISO('created_at')} AS created_at, content FROM engine_monitoring_profiles ORDER BY profile_id, version DESC`,
    ),
    db.query<{ incident_id: string; farm_id: string; device_id: string | null; kind: string; metric: string | null; severity: string; detail: string; first_value: number | null; last_value: number | null; range_min: number | null; range_max: number | null; stage: string | null; synthetic: boolean; opened_at: string; closed_at: string | null; close_reason: string | null; ledger_id: string | null; ledger_state: string; ledger_error: string | null; ledger_attempts: number; ledger_synced_at: string | null; notify_channel: string | null; notify_ts: string | null; notify_to: string | null; notify_error: string | null; notified_at: string | null; cleared_posted_at: string | null; action_by: string | null; action_text: string | null; action_at: string | null; action_link: string | null; planned_window_id: string | null; opened_ms: string; closed_ms: string | null }>(
      `SELECT incident_id, farm_id, device_id, kind, metric, severity, detail, first_value, last_value, range_min, range_max, stage, synthetic,
              ${ISO('opened_at')} AS opened_at, ${ISO('closed_at')} AS closed_at, close_reason,
              ledger_id, ledger_state, ledger_error, ledger_attempts, ${ISO('ledger_synced_at')} AS ledger_synced_at,
              notify_channel, notify_ts, notify_to, notify_error, ${ISO('notified_at')} AS notified_at, ${ISO('cleared_posted_at')} AS cleared_posted_at,
              action_by, action_text, ${ISO('action_at')} AS action_at, action_link, planned_window_id,
              (extract(epoch FROM opened_at) * 1000)::bigint::text AS opened_ms, (extract(epoch FROM closed_at) * 1000)::bigint::text AS closed_ms
         FROM engine_monitoring_incidents
        WHERE closed_at IS NULL OR closed_at > now() - interval '7 days'
        ORDER BY opened_at DESC LIMIT 500`,
    ),
    db.query<{ farm_id: string; first_watched_ms: string; last_evaluated_at: string }>(
      `SELECT farm_id, (extract(epoch FROM first_watched_at) * 1000)::bigint::text AS first_watched_ms, ${ISO('last_evaluated_at')} AS last_evaluated_at FROM engine_monitoring_watch`,
    ),
  ]);
    // The envelope's other two halves: the alert worker's health off the newest snapshot of
  // each kind (real, simulated), and what the healer and the recovery watcher hold per ledger id.
  const [pipes, healer] = await Promise.all([
    db.query<{ synthetic: boolean; pipeline: unknown; taken_at: string }>(
      // One index lookup per kind; DISTINCT ON read every snapshot held to find two (24 Dec 2026, 11 s a call). The
      // kind is written out, not joined, so the planner knows simulated ones are rare and does not walk past the rest.
      ['false', 'true'].map((kind) => `(SELECT synthetic, pipeline, ${ISO('taken_at')} AS taken_at FROM engine_vfarm_snapshots WHERE synthetic = ${kind} ORDER BY engine_vfarm_snapshots.taken_at DESC LIMIT 1)`).join(' UNION ALL '),
    ),
    db.query<{ ledger_id: string; retry_status: string | null; recovery_status: string | null }>(
      `SELECT i.ledger_id,
              (SELECT ra.fields->>'status' FROM engine_retry_attempts ra WHERE ra.natural_id = i.ledger_id ORDER BY ra.id DESC LIMIT 1) AS retry_status,
              (SELECT rc.status FROM engine_recovery rc WHERE rc.incident_id = i.ledger_id LIMIT 1) AS recovery_status
         FROM engine_monitoring_incidents i
        WHERE i.ledger_id IS NOT NULL AND (i.closed_at IS NULL OR i.closed_at > now() - interval '7 days')`,
    ),
  ]);
  const pipeOf = new Map(pipes.rows.map((r) => [r.synthetic, r]));
  // Everything else vFarm records (migration 91, D5): what each farm holds by section, what the
  // newest snapshot's history block reported, and the six rover signals. Each read on its own, so a
  // database not yet migrated costs these lines and never the twin's answer.
  const [feedHistory, historyReport] = await Promise.all([vfarmHistory.historyByFarm(db), vfarmHistory.lastHistoryReport(db)]);
  // The ledger lanes' newest write report per kind of snapshot (migration 100). Read on its own:
  // an unmigrated database costs this card, never the twin's answer.
  const ledgerReports = await db
    .query<{ synthetic: boolean; taken_at: string; ledger_writes: { lanes?: unknown[]; refused_rows?: unknown[] } }>(
      `SELECT DISTINCT ON (synthetic) synthetic, ${ISO('taken_at')} AS taken_at, ledger_writes
         FROM engine_vfarm_snapshots WHERE ledger_writes IS NOT NULL ORDER BY synthetic, taken_at DESC`,
    )
    .then((r) => new Map(r.rows.map((x) => [x.synthetic, x])))
    .catch(() => null);
  const roverOf = new Map<string, ReturnType<typeof vfarmHistory.roverSignals> | null>();
  for (const f of farms.rows) {
    const inputs = await vfarmHistory.roverInputs(
      f.farm_id,
      devices.rows
        .filter((d) => d.farm_id === f.farm_id)
        .map((d) => ({ device_id: d.device_id, device_type: d.device_type, last_seen_at: d.last_seen_at, status: (d.fields && typeof d.fields === 'object' ? ((d.fields as Record<string, unknown>).status as string | undefined) : undefined) ?? null })),
      db,
    );
    roverOf.set(f.farm_id, inputs ? vfarmHistory.roverSignals(inputs) : null);
  }
  const healerOf = new Map(healer.rows.map((r) => [r.ledger_id, r]));
  // The Farm Health ledger entry each farm stands on (F1V5): the same row Genie reads.
  const farmHealthOf = await farmHealthLedger.latest().catch(() => null);
  const withRetry = <T extends { closed_at: string | null; close_reason: string | null; opened_at: string; ledger_id: string | null }>(i: T) => ({
    ...i,
    canonical_id: i.ledger_id,
    retry_envelope: retryEnvelope(i, i.ledger_id ? healerOf.get(i.ledger_id) : undefined, now),
  });
  const cycleOf = new Map(cycles.rows.map((c) => [c.farm_id, c]));
  const watchOf = new Map(watch.rows.map((w) => [w.farm_id, w]));
  const windowMs = UPTIME_WINDOW_H * 3_600_000;

  // For the stage targets: a band the crop profile leaves empty is taken from the farm's threshold record.
  const thresholdRecords = await thresholds.active(db).then((m) => [...m.values()]).catch(() => []);
  const farmsOut = farms.rows.map((f) => {
    const feedAge = Math.round((now - Date.parse(f.snapshot_at)) / 1000);
    const cyc = cycleOf.get(f.farm_id) ?? null;
    const st = cyc ? stageAt(cyc.content.stages, cyc.transplanted_at, cyc.time_scale, now, cyc.first_flower_at, cyc.content.day0 ?? null) : null;
    const devs = devices.rows.filter((d) => d.farm_id === f.farm_id);
    const inc = incidents.rows.filter((i) => i.farm_id === f.farm_id);
    const w = watchOf.get(f.farm_id);
    const lo = Math.max(now - windowMs, w ? Number(w.first_watched_ms) : now);
    // Planned maintenance (monitoringWindows) is never downtime.
    const offline = inc.filter((i) => i.kind === 'offline' && !i.planned_window_id).map((i) => ({ device_id: i.device_id, from: Number(i.opened_ms), to: i.closed_ms ? Number(i.closed_ms) : now }));
    const silent = inc.filter((i) => i.kind === 'feed_silent').map((i) => ({ from: Number(i.opened_ms), to: i.closed_ms ? Number(i.closed_ms) : now }));
    const observed = now - lo - unionMs(silent, lo, now);
    const up = fleetUptime(devs, offline, observed, lo, now);
    const counts: Record<string, number> = {};
    for (const d of devs) counts[d.state ?? 'NOT_JUDGED'] = (counts[d.state ?? 'NOT_JUDGED'] ?? 0) + 1;
    const identity = identityOf(f.fields);
    const pipe = pipeOf.get(f.synthetic);
    const openInc = inc.filter((i) => !i.closed_at).map(({ opened_ms, closed_ms, ...i }) => withRetry(i));
    const recentInc = inc.filter((i) => i.closed_at).slice(0, 50).map(({ opened_ms, closed_ms, ...i }) => withRetry(i));
    const retryCounts: Record<string, number> = { self_healed: 0, retrying: 0, open: 0, manually_resolved: 0, not_listed: 0 };
    for (const i of [...openInc, ...recentInc]) retryCounts[i.retry_envelope.state]++;
    return {
      farm_id: f.farm_id,
      evidence_class: f.synthetic ? 'simulated' : 'cabinet_telemetry',
      envelope: {
        farm_id: f.farm_id,
        cabinet_id: identity.cabinet_id,
        config_hash: identity.config_hash,
        cad_revision: identity.cad_revision,
        burn_in_state: identity.burn_in_state,
        worker_health: { ...workerHealth(pipe?.pipeline), as_of: pipe?.taken_at ?? null },
        retry_envelope: { ...retryCounts, window: 'open now, and closed in the last 7 days (the newest 50)' },
        sources: identity.sources,
      },
      name: f.name ?? f.code ?? f.farm_id,
      code: f.code,
      synthetic: f.synthetic,
      // listed: false when vFarm's snapshot no longer names this farm (migration 90); then the feed
      // is not silent, it simply stopped carrying this farm, and nothing about it is current.
      listed: !f.unlisted_at,
      unlisted_since: f.unlisted_at,
      farm_health: farmHealthOf?.get(f.farm_id) ?? null,
      feed: { last_snapshot_at: f.snapshot_at, age_s: feedAge, silent: !f.unlisted_at && feedAge > THRESHOLDS.feed_silent_s },
      cycle: cyc
        ? {
            profile_id: cyc.profile_id,
            profile_version: cyc.profile_version,
            crop: cyc.content.crop,
            transplanted_at: cyc.transplanted_at,
            first_flower_at: cyc.first_flower_at,
            first_flower_by: cyc.first_flower_by,
            first_flower_milestone: st?.first_flower ?? null,
            time_scale: cyc.time_scale,
            note: cyc.note,
            crop_day: st?.crop_day ?? null,
            stage: st?.stage ? { stage: st.stage.stage, label: st.stage.label, from_day: st.stage.from_day, to_day: st.stage.to_day, held: st.held, counted_from: st.counted_from, targets: targetsWithRecords(st.stage.targets, thresholdRecords.filter((t) => t.farm_id === f.farm_id)) } : null,
            before_start: st?.before_start ?? false,
            after_end: st?.after_end ?? false,
            day0: cyc.content.day0 ?? 'transplant',
            day0_means: DAY0_WORDS[cyc.content.day0 ?? 'transplant'],
            reference_only_stages: cyc.content.reference_only_stages ?? [],
          }
        : null,
      uptime: {
        window_h: UPTIME_WINDOW_H,
        observed_s: Math.max(0, Math.round(observed / 1000)),
        offline_s: Math.round(up.downMs / 1000),
        // No devices on the farm: nothing could be offline, so 100% would be a claim about
        // nothing (28 Nov 2026, DW-1794181771227-53O8). Unknown, never 100.
        // 29 Nov 2026: nor is it a farm-wide figure while some devices have never reported (uptimeOf).
        ...up.figure,
        excluded: up.excluded,
        note: `Average share of the observed time (the last ${UPTIME_WINDOW_H} h, or since the twin started watching this farm if later, less any time the feed was silent) that each counted device was not OFFLINE. Rovers and devices vFarm no longer lists (GONE) are not counted and are named under excluded. Offline time inside a planned maintenance window is not counted.`,
      },
      state_counts: counts,
      reading_history: history
        ? { readings_held: Number(history.get(f.farm_id)?.readings ?? 0), since: history.get(f.farm_id)?.since ?? null, latest: history.get(f.farm_id)?.latest ?? null, note: 'Every sensor reading a snapshot carries, stored once per device, metric and reading time, from 21 Oct 2026 (migration 87). Nothing before that was kept: the devices table held the latest value only.' }
        : { readings_held: null, since: null, latest: null, note: 'The reading history could not be read.' },
      feed_history: feedHistory
        ? {
            sections: feedHistory.get(f.farm_id) ?? [],
            last_report: f.synthetic ? null : historyReport,
            note: 'What vFarm records beyond current state, held here from 24 Oct 2026 (migration 91): rover runs, stops, detections and videos, camera frames, automation, relay and drain events, commands, device events, alert history, and the layout and rover setup. Rows per section, in all and in the last 24 h. last_report says what the newest snapshot marked truncated, failed or refused; a truncated section continues on the next tick.',
          }
        : { sections: null, last_report: null, note: 'The vFarm history could not be read.' },
      rover: roverOf.get(f.farm_id) ?? { note: 'The rover signals could not be read.' },
      ledger_writes: ((): { taken_at: string | null; lanes: Array<{ lane: string; corpus: string | null; sent: number; written: number; refused: number; reasons: Array<{ code: string; count: number }>; window_from: string | null; window_to: string | null; last_pass_at: string | null }>; note: string } => {
        if (!ledgerReports) return { taken_at: null, lanes: [], note: 'The ledger write reports could not be read.' };
        const rep = ledgerReports.get(f.synthetic);
        if (!rep) return { taken_at: null, lanes: [], note: 'Ledger write reports are not sent by vFarm yet. Until they are, a write the ledger refuses is only a line in vFarm\'s own log.' };
        const lanes = (Array.isArray(rep.ledger_writes?.lanes) ? rep.ledger_writes.lanes : [])
          .filter((l): l is Record<string, unknown> => typeof l === 'object' && l !== null && (l as Record<string, unknown>).farm_id === f.farm_id)
          .map((l) => ({ lane: String(l.lane), corpus: (l.corpus as string | null) ?? null, sent: Number(l.sent), written: Number(l.written), refused: Number(l.refused), reasons: Array.isArray(l.reasons) ? (l.reasons as Array<{ code: string; count: number }>) : [], window_from: (l.window_from as string | null) ?? null, window_to: (l.window_to as string | null) ?? null, last_pass_at: (l.last_pass_at as string | null) ?? null }));
        return {
          taken_at: rep.taken_at,
          lanes,
          note: lanes.length
            ? 'What each vFarm ledger lane sent to BHARAG for this farm since its last report, what was written, what was refused and why (reasons), and the window it covered (window_from to window_to). vFarm re-sends an unwritten entry by itself; no person or separate sender is named. Any refused entry opens an incident, closed once a later report shows the lane writing everything.'
            : 'The newest report names no ledger lane for this farm, so nothing it sent there is known to have landed.',
        };
      })(),
      blind_spots: sensorTrust.blindSpots({
        devices: devs.map((d) => ({ device_id: d.device_id, trust: d.state === 'LIVE' || d.state === 'STALE' ? sensorTrust.trustFor(f.farm_id, d.device_id, d.model) : null })),
        ledger_reported: !!ledgerReports?.get(f.synthetic),
        burn_in_state: identity.burn_in_state,
        cad_revision: identity.cad_revision,
      }),
      devices: devs.map((d) => ({
        device_id: d.device_id,
        ...(({ sources, ...id }) => ({ ...id, identity_sources: sources }))(identityOf(d.fields, f.fields)),
        place: d.place,
        device_type: d.device_type,
        model: d.model,
        name_shared_with: d.name_shared_with ?? [],
        trust: sensorTrust.trustFor(f.farm_id, d.device_id, d.model),
        latest: latestWithChecks(sensorTrust.latestWithTrust(d.latest, sensorTrust.trustFor(f.farm_id, d.device_id, d.model)), d.checks ?? []),
        last_reading_at: d.last_reading_at,
        last_seen_at: d.last_seen_at,
        state: d.state,
        since: d.since,
        age_s: d.age_s,
        checks: sensorTrust.checksWithTrust(d.checks ?? [], sensorTrust.trustFor(f.farm_id, d.device_id, d.model)),
        evaluated_at: d.evaluated_at,
      })),
      open_incidents: openInc,
      recent_incidents: recentInc,
      last_evaluated_at: w?.last_evaluated_at ?? null,
    };
  });
  const byId = new Map<string, typeof profiles.rows>();
  for (const p of profiles.rows) byId.set(p.profile_id, [...(byId.get(p.profile_id) ?? []), p]);
  return {
    schema: 'monitoring.twin.v1',
    as_of: new Date(now).toISOString(),
    thresholds: THRESHOLDS,
    states: {
      LIVE: `a reading at most ${THRESHOLDS.stale_s} s old when vFarm last looked`,
      STALE: `older than ${THRESHOLDS.stale_s} s, at most ${THRESHOLDS.offline_s} s`,
      OFFLINE: `no reading for over ${THRESHOLDS.offline_s} s — opens an INC-VFARM.SENSOR incident`,
      NOT_WIRED: 'listed by vFarm but has never sent a reading',
      NO_FEED: `the farm's snapshots stopped over ${THRESHOLDS.feed_silent_s} s ago, so nothing is judged`,
      GONE: 'vFarm no longer lists the device',
    },
    farms: farmsOut,
    // Planned maintenance windows (monitoringWindows): offline cards inside one are not posted, not outages and not downtime.
    planned_windows: await windows.recent(10).catch(() => [] as windows.MonitoringWindow[]),
    // Threshold records (migration 233): devices judged on their own bands; agents cite the id and say `say`.
    threshold_records: await thresholds.list({}, db).catch(() => []),
    // The drain lane's accepted Research Twin rules, read from vFarm's drain rows (drainRules, 9 Dec 2026).
    drain_rules: await drainRules.read(db, now).catch((e: unknown) => ({ error: `The drain rules could not be read: ${e instanceof Error ? e.message : String(e)}` })),
    customer_service: await monitoringCst.read(db, now),
    profiles: [...byId.entries()].map(([profile_id, versions]) => ({
      profile_id,
      crop: versions[0].crop,
      current_version: versions[0].version,
      evidence_class: 'agronomy_reference',
      versions: versions.map((v) => ({
        version: v.version,
        previous_version: v.previous_version,
        reason: v.reason,
        changed_by: v.changed_by,
        created_at: v.created_at,
        day0: v.content.day0 ?? 'transplant',
        day0_means: DAY0_WORDS[v.content.day0 ?? 'transplant'],
        reference_only_stages: v.content.reference_only_stages ?? [],
        stages: v.content.stages,
        sources: v.content.sources ?? [],
      })),
    })),
    ledger: {
      lane: LEDGER_LANE,
      subsystem: LEDGER_SUBSYSTEM,
      configured: bharag.laneConfigured(LEDGER_LANE),
      note: `Every incident is also opened in the BHARAG incident ledger on the ${LEDGER_LANE} (engine) lane, subsystem ${LEDGER_SUBSYSTEM}, and closed there as self_healed when it clears here. Simulated farms' incidents go too, marked [SIMULATED]. Incidents closed before 3 Oct 2026 were never sent and say so.`,
      identity: 'One incident, one canonical id: the ledger id (INC-BAYS.MONITORING-nnn), given here as canonical_id and ledger_id, and the id Engine health shows. incident_id (INC-VFARM…) is this twin\'s own reference for the same incident; the ledger carries it as execution_id. canonical_id is null only until the ledger has taken the incident.',
      downstream: 'Engine health holds every incident the ledger took, written at the moment it was opened and marked closed when it clears, under the same ledger id.',
    },
    envelope: {
      fields: ['farm_id', 'cabinet_id', 'config_hash', 'cad_revision', 'burn_in_state', 'worker_health', 'retry_envelope'],
      burn_in_states: BURN_IN_STATES,
      retry_states: {
        self_healed: 'it cleared on its own, or the healer or the recovery watcher recovered it',
        retrying: 'open; the twin judges it again every minute and closes it when the fault clears',
        open: `still open and no longer retrying: the healer used its attempts, a recovery failed again, or it has been open over ${STILL_OPEN_AFTER_S / 60} minutes`,
        manually_resolved: 'a person closed it, the one human-resolution signal',
        not_listed: 'vFarm stopped listing the device or farm (removed or retired there); it did not recover and is not counted as healed',
      },
      note: 'Every farm carries envelope; every device carries cabinet_id, config_hash, cad_revision and burn_in_state (its own, else its farm\'s); every incident carries retry_envelope. cabinet_id, config_hash, cad_revision and burn_in_state are read from the vFarm snapshot and are null, with the source saying so, until vFarm sends them. Nothing here is guessed.',
    },
    evidence: evidenceBlock(),
    recurrence: await recurrence.recent(),
    counts: {
      farms: farmsOut.filter((f) => !f.synthetic).length,
      simulated_farms: farmsOut.filter((f) => f.synthetic).length,
      open_incidents: farmsOut.reduce((n, f) => n + f.open_incidents.length, 0),
    },
    not_yet: [
      'Thresholds for launch (uptime X%, incident envelope Y, yield N) are Jegan’s to propose from the first real snapshots (IMFX); nothing here is gated on them yet.',
    ],
  };
}
