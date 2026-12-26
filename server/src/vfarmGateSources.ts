/**
 * A Stage 1 record tied to one physical rack, and what feeds each of its fields
 * (26 Dec 2026, Destiny — LOOP-1798235330010-K5JB; Jason in C0ASMPYQLG3
 * 1798234757.000479: "the TEVS record must be linked to exactly one physical
 * Stage 1 rack/farm id. The link must be auditable: show which sensors and
 * farms feed each TEVS field").
 *
 * One farm can hold more than one cabinet, so a farm id alone lets one rack's
 * sensors (and water probes, which also report `temperature`) judge another.
 * A record that names `monitoring_cabinet_id` reads that cabinet's devices only,
 * and the Monitoring Twin never records a check on it: it shows the readings and
 * a person decides.
 *
 * Pure: it changes nothing.
 */

export interface SourceDevice {
  device_id: string;
  cabinet_id: string | null;
  state: string | null;
  latest: unknown;
  checks: Array<{ metric: string; value: number; min: number | null; max: number | null; unit: string | null; ok: boolean | null }>;
  trust: { status: string; reason: string } | null;
}

export interface SourceFarm {
  farm_id: string;
  name: string;
  devices: SourceDevice[];
  cycle: { profile_id: string; transplanted_at: string } | null;
  blind_spots: Array<{ what: string; why: string }>;
}

export interface Reading {
  device_id: string;
  metric: string;
  value: number;
  unit: string | null;
  state: string | null;
  min: number | null;
  max: number | null;
  in_range: boolean | null;
  trust: string | null;
}

export interface FieldSource {
  field: string;
  fed_by: string;
  readings: Reading[];
  blind: string | null;
}

export interface GateSources {
  farm_id: string;
  farm_name: string;
  cabinet_id: string | null;
  fields: FieldSource[];
  left_out: Array<{ device_id: string; why: string }>;
  blind_spots: Array<{ what: string; why: string }>;
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The farm as one rack sees it: only that cabinet's devices. With no cabinet, the farm as it is. */
export function rackOf<D extends { cabinet_id: string | null }, F extends { devices: D[] }>(farm: F, cabinet: string | null): F {
  return cabinet ? { ...farm, devices: farm.devices.filter((d) => d.cabinet_id === cabinet) } : farm;
}

/**
 * The record's own pass bar for one metric (`thresholds` on its check), which a rack-tied record is judged on
 * instead of the crop profile's range (26 Dec 2026, Destiny: the Stage 1 canopy bar is under 27 °C while the
 * profile allows 29.5 °C, so the screen called 28.8 °C in range). `rule: 'under'` is strictly less than max.
 */
function barOf(check: unknown, metric: string): { min: number | null; max: number | null; under: boolean } | null {
  const t = asObj(asObj(asObj(check).thresholds)[metric]);
  const min = typeof t.min === 'number' ? t.min : null;
  const max = typeof t.max === 'number' ? t.max : null;
  return min === null && max === null ? null : { min, max, under: t.rule === 'under' };
}

function reading(d: SourceDevice, metric: string, check?: unknown): Reading | null {
  const r = asObj(asObj(d.latest)[metric]);
  if (typeof r.value !== 'number') return null;
  const c = d.checks.find((x) => x.metric === metric);
  const bar = check === undefined ? null : barOf(check, metric);
  const value = r.value;
  const held = d.trust?.status === 'HELD';
  return {
    device_id: d.device_id,
    metric,
    value,
    unit: typeof r.unit === 'string' && r.unit ? r.unit : (c?.unit ?? null),
    state: d.state,
    min: bar ? bar.min : (c?.min ?? null),
    max: bar ? bar.max : (c?.max ?? null),
    in_range: bar
      ? held ? null : (bar.min === null || value >= bar.min) && (bar.max === null || (bar.under ? value < bar.max : value <= bar.max))
      : c ? c.ok : null,
    trust: d.trust?.status ?? null,
  };
}

/** Canopy is air, so only a sensor that reports humidity counts: a water probe's temperature is not canopy air. */
const FEEDS: ReadonlyArray<{ field: string; needs: string; metrics: string[] }> = [
  { field: 'canopy_climate_check', needs: 'humidity', metrics: ['temperature', 'humidity'] },
  { field: 'root_zone_moisture_check', needs: 'soil_moisture', metrics: ['soil_moisture'] },
];
const NO_SENSOR = ['airflow_velocity_check', 'early_disease_detection_check'];

/**
 * The canopy and root-zone devices of one rack, for readings shown beside a person's decision. `check` is the
 * record's own check for this field; its thresholds apply only when the record names a rack, because the twin
 * judges every other record and writes the profile's range onto it.
 */
export function readingsFor(farm: SourceFarm, cabinet: string | null, field: string, check?: unknown): Reading[] {
  const feed = FEEDS.find((f) => f.field === field);
  if (!feed) return [];
  return rackOf(farm, cabinet)
    .devices.filter((d) => d.state !== 'GONE' && reading(d, feed.needs))
    .flatMap((d) => feed.metrics.map((m) => reading(d, m, cabinet ? check : undefined)).filter((r): r is Reading => !!r));
}

export function sourcesFor(farm: SourceFarm, cabinet: string | null, typedFields: string[], checks: Record<string, unknown> = {}): GateSources {
  const fields: FieldSource[] = [];
  const left = new Map<string, string>();
  for (const feed of FEEDS) {
    const readings = readingsFor(farm, cabinet, feed.field, checks[feed.field]);
    fields.push({
      field: feed.field,
      fed_by: !readings.length
        ? `a person: no sensor on ${cabinet ?? 'this farm'} reports it`
        : cabinet
          ? 'a person decides; the sensor readings are shown beside it'
          : 'the Monitoring Twin, from every sensor on the farm',
      readings,
      blind: readings.some((r) => r.trust === 'LOW_CONFIDENCE') ? 'low confidence sensor: the reading is not proof on its own' : readings.some((r) => r.trust === 'HELD') ? 'sensor on hold' : null,
    });
    if (cabinet) {
      for (const d of farm.devices) {
        if (d.cabinet_id === cabinet || d.state === 'GONE' || !feed.metrics.some((m) => reading(d, m))) continue;
        left.set(d.device_id, d.cabinet_id ? `on ${d.cabinet_id}` : 'vFarm gives it no cabinet id');
      }
    }
  }
  for (const field of NO_SENSOR) fields.push({ field, fed_by: 'a person', readings: [], blind: 'no sensor measures it' });
  fields.push({
    field: 'growth_stage',
    fed_by: farm.cycle ? `the crop cycle set on farm ${farm.farm_id} (${farm.cycle.profile_id}, from ${farm.cycle.transplanted_at.slice(0, 10)}): the whole farm, not one rack` : 'a person: no crop cycle is set on this farm',
    readings: [],
    blind: null,
  });
  if (typedFields.length) fields.push({ field: typedFields.join(', '), fed_by: 'typed on the record by a person; no sensor or farm feeds them', readings: [], blind: null });

  // The farm's blind spots, narrowed to the devices this rack holds, plus what a relay reading does not prove.
  const onRack = new Set(rackOf(farm, cabinet).devices.map((d) => d.device_id));
  const elsewhere = farm.devices.map((d) => d.device_id).filter((id) => !onRack.has(id));
  const blind_spots = farm.blind_spots.flatMap((b) => {
    const named = elsewhere.filter((id) => b.what.includes(id));
    if (!named.length) return [{ what: b.what, why: b.why }];
    const what = named.reduce((w, id) => w.replace(new RegExp(`(, )?\\b${id}\\b`), ''), b.what).replace(/\b(from|at) , /, '$1 ').trim();
    return /\b(from|at)$/.test(what) ? [] : [{ what, why: b.why }];
  });
  blind_spots.push({ what: 'whether a relay’s load really switched', why: 'the board reports the state it set, and nothing confirms the pump, light or fan followed' });

  return { farm_id: farm.farm_id, farm_name: farm.name, cabinet_id: cabinet, fields, left_out: [...left].map(([device_id, why]) => ({ device_id, why })), blind_spots };
}
