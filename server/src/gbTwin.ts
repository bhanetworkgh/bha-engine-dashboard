/**
 * GB-5, Monitoring Twin correctness (26 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798243192.132949). Six fixed checks on
 * the twin's own answer for every real, listed farm: the same read the Monitoring Twin page and
 * read_monitoring_twin give. They grade the twin, not the rack. Pure: it changes nothing and asks nobody.
 * gbChecks.ts runs it once a day beside GB-1 to GB-4.
 */

export interface TwinDevice {
  device_id: string;
  model: string | null;
  state: string | null;
  trust: { status: string } | null;
  latest: unknown;
  checks: Array<{ metric: string; ok: boolean | null; min: number | null; max: number | null; calibration?: unknown }>;
}
export interface TwinFarm {
  farm_id: string;
  synthetic: boolean;
  listed?: boolean;
  cycle: { crop_day: number | null; first_flower_milestone?: string | null; stage: { stage: string; from_day: number; to_day: number; held?: string | null; counted_from?: string; targets?: Record<string, { min?: number | null; max?: number | null } | undefined> } | null } | null;
  uptime: { pct: number | null };
  devices: TwinDevice[];
}
export interface Hold { farm_id: string; device_id: string }

export type CheckId = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6';
export interface TwinCheck {
  id: CheckId;
  domain_twin: 'environment' | 'water' | 'device';
  expected: string;
  result: 'PASS' | 'FAIL';
  failures: string[];
  /** The loop a failure is written on. null: no loop holds it, so the run files one. */
  loop: string | null;
}

/** PKU3's soil band, from the Stage 1 offer's four pass values. */
export const SOIL_BAND = { min: 55, max: 85 } as const;
export const LOOPS: Record<CheckId, string | null> = {
  C1: null,
  C2: 'LOOP-1798243347102-3IOL',
  C3: 'LOOP-1798287109988-ZCFT',
  C4: 'LOOP-1798287111688-GWOS',
  C5: null,
  C6: 'LOOP-1798287112253-M46I',
};

const EXPECTED: Record<CheckId, [TwinCheck['domain_twin'], string]> = {
  C1: ['water', 'a sensor on a calibration hold reads HELD, with no value judged ok or not ok'],
  C2: ['environment', 'the crop stage agrees with the crop day and with whether first flower is recorded'],
  C3: ['water', `the soil moisture band is ${SOIL_BAND.min} to ${SOIL_BAND.max}% and no soil check lacks a threshold`],
  C4: ['device', 'uptime is not 0% while most counted devices are LIVE'],
  C5: ['environment', 'a sensor with a known bias (DHT) is labelled low confidence, held or corrected'],
  C6: ['water', 'a reading that fails its check is never shown ok'],
};

const LATE_STAGES = ['flowering', 'fruit_set', 'fruiting', 'harvest'];
const EARLY_STAGES = ['seedling', 'nursery', 'vegetative'];
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const reporting = (d: TwinDevice) => d.state === 'LIVE' || d.state === 'STALE';

/** null when there is no real, listed farm: nothing was graded. */
export function gradeTwin(farms: TwinFarm[], holds: Hold[]): TwinCheck[] | null {
  const real = farms.filter((f) => !f.synthetic && f.listed !== false);
  if (!real.length) return null;
  const found: Record<CheckId, string[]> = { C1: [], C2: [], C3: [], C4: [], C5: [], C6: [] };
  const cycled = real.filter((f) => f.cycle);
  if (!cycled.length) {
    found.C2.push('no real farm has a crop cycle set');
    found.C3.push('no real farm has a crop cycle set');
  }
  for (const f of real) {
    const at = (d: TwinDevice) => `${d.device_id} (farm ${f.farm_id.slice(0, 8)})`;
    for (const h of holds.filter((x) => x.farm_id === f.farm_id)) {
      const d = f.devices.find((x) => x.device_id === h.device_id);
      if (!d || d.state === 'GONE') continue;
      if (d.trust?.status !== 'HELD') found.C1.push(`${at(d)} is on hold but reads ${d.trust?.status ?? 'trusted'}`);
      else if (d.checks.some((c) => c.ok !== null)) found.C1.push(`${at(d)} is HELD but a check still judges it`);
    }
    if (f.cycle) {
      const { crop_day: day, stage: s, first_flower_milestone: ff } = f.cycle;
      if (!s) found.C2.push(`crop day ${day} has no stage`);
      else if (ff === 'recorded' && EARLY_STAGES.includes(s.stage)) found.C2.push(`first flower is recorded but the stage is ${s.stage} on crop day ${day}`);
      else if (ff === 'not_recorded' && LATE_STAGES.includes(s.stage)) found.C2.push(`no first flower is recorded but the stage is ${s.stage} on crop day ${day}`);
      // A day outside the stage's own range is only honest when the answer says why: held for the first
      // flower, or counted from it (3IOL). `ff` is 'not_recorded' on a transplant profile, so `!ff` never caught it.
      else if (ff !== 'recorded' && !s.held && day !== null && (day < s.from_day || day >= s.to_day + 1)) found.C2.push(`crop day ${day} is outside ${s.stage} (days ${s.from_day} to ${s.to_day}) and nothing says the stage is held`);
      const band = s?.targets?.soil_moisture;
      if (band?.min !== SOIL_BAND.min || band?.max !== SOIL_BAND.max) found.C3.push(`the stage band is ${band?.min ?? 'none'} to ${band?.max ?? 'none'}`);
      for (const d of f.devices.filter(reporting)) {
        for (const c of d.checks) if (c.metric === 'soil_moisture' && c.ok !== null && (c.min === null || c.max === null)) found.C3.push(`${at(d)} soil check has no full band`);
      }
    }
    const counted = f.devices.filter((d) => d.state !== 'GONE' && d.state !== 'NOT_WIRED' && !/rover/i.test(d.device_id));
    const live = counted.filter((d) => d.state === 'LIVE').length;
    if (live * 2 > counted.length && f.uptime.pct === 0) found.C4.push(`uptime reads 0% with ${live} of ${counted.length} devices LIVE (farm ${f.farm_id.slice(0, 8)})`);
    for (const d of f.devices.filter(reporting)) {
      if (/dht/i.test(d.model ?? '') && !d.trust && !d.checks.some((c) => c.calibration)) found.C5.push(`${at(d)} is a ${d.model} with no low-confidence label or correction`);
      for (const c of d.checks) {
        if (c.ok === false && asObj(asObj(d.latest)[c.metric]).status === 'ok') found.C6.push(`${at(d)} ${c.metric} fails ${c.min ?? '-'} to ${c.max ?? '-'} and is shown ok`);
      }
    }
  }
  return (Object.keys(EXPECTED) as CheckId[]).map((id) => ({ id, domain_twin: EXPECTED[id][0], expected: EXPECTED[id][1], result: found[id].length ? 'FAIL' : 'PASS', failures: found[id], loop: LOOPS[id] }));
}
