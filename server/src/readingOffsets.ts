/**
 * Known sensor offsets: "stable but offset" (11 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797002780.832139, LOOP-1796137546803-G3VH).
 *
 * The PH-4502C board and probe put on Kavin's rack on 10 Dec read about 0.25 pH high in the 6.86 buffer (board 7.10,
 * hand meter 6.85) because the firmware stores that calibration point as 7.00. At pH 4 it matches the meter (3.96 against
 * 3.97), and the 11 Dec re-check shows no drift (pH 7 moved -0.016 V, pH 4 moved +0.006 V, limit 0.05 V). Jason's doctrine: the
 * Twin and Assist treat trend and delta as reliable, carry the +0.25 neutral shift as configuration, and never state an
 * absolute pH near neutral as exact, until a firmware recalibration has its own evidence record.
 *
 * What this module does: when a pH check belongs to a device in MAPPED, the check carries a `calibration` note saying so, and
 * the reading itself is never changed (the stored value is what the sensor sent). What it does not do: it does not move
 * a range, a band or an incident, and it is applied only to the devices in MAPPED: farm 21dde23e-f7f6-46bc-9b54-e97fabaaafd7, device rack1_ph (named by Kavin, 14 Dec 2026).
 */
export interface Offset {
  id: string;
  metric: string;
  /** How much the sensor reads above the reference near neutral. */
  offset: number;
  unit: string;
  near: string;
  checked_at_4: string;
  trend: string;
  claim_rule: string;
  sources: string[];
}

export const PH_4502C_10DEC: Offset = {
  id: 'PH4502C-2026-12-10',
  metric: 'ph',
  offset: 0.25,
  unit: 'pH',
  near: 'pH 6.86 to 7: the board reads 7.10 where the hand meter reads 6.85',
  checked_at_4: 'at pH 4 the board matches the hand meter (3.96 against 3.97); the offset is not measured above pH 7',
  trend: 'trend and delta are reliable; the 11 Dec re-check shows no drift against the 10 Dec calibration',
  claim_rule: 'do not state an absolute pH near neutral as exact; say it reads about 0.25 pH high until a firmware recalibration has its own evidence record',
  sources: ['LOOP-1796137546803-G3VH', 'EV-1796984792803-THZ8'],
};

/** Devices that carry the offset. Kavin named the board on 14 Dec 2026 (Slack C0ASMPYQLG3 1797246170.120679): farm v-farm, device rack1_ph (Ph_01), fitted 10 Dec. */
export const MAPPED: ReadonlyArray<{ farm_id: string; device_id: string; offset: Offset }> = [
  { farm_id: '21dde23e-f7f6-46bc-9b54-e97fabaaafd7', device_id: 'rack1_ph', offset: PH_4502C_10DEC },
];

export interface Calibration {
  offset_id: string;
  summary: string;
  near_neutral: string;
  at_ph_4: string;
  trend: string;
  claim_rule: string;
  sources: string[];
}

export function noteFor(farmId: string, deviceId: string, metric: string, mapped: typeof MAPPED = MAPPED): Calibration | null {
  const hit = mapped.find((m) => m.farm_id === farmId && m.device_id === deviceId && m.offset.metric === metric);
  if (!hit) return null;
  const o = hit.offset;
  return {
    offset_id: o.id,
    summary: `Stable but offset: this ${o.metric === 'ph' ? 'pH' : o.metric} sensor reads about +${o.offset} ${o.unit} high near neutral.`,
    near_neutral: o.near,
    at_ph_4: o.checked_at_4,
    trend: o.trend,
    claim_rule: o.claim_rule,
    sources: o.sources,
  };
}

/** A check with its calibration note, or the check unchanged. The reading is never altered. Pure. */
export function qualify<T extends { metric: string }>(check: T, farmId: string, deviceId: string, mapped: typeof MAPPED = MAPPED): T & { calibration?: Calibration } {
  const note = noteFor(farmId, deviceId, check.metric, mapped);
  return note ? { ...check, calibration: note } : check;
}
