/**
 * Known sensor offsets: "stable but offset" (11 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797002780.832139, LOOP-1796137546803-G3VH).
 *
 * The PH-4502C board and probe put on Kavin's rack on 10 Dec read about 0.25 pH high in the 6.86 buffer (board 7.10,
 * hand meter 6.85) because the firmware stores that calibration point as 7.00. At pH 4 it matches the meter (3.96 against
 * 3.97), and the 11 Dec re-check shows no drift (pH 7 moved -0.016 V, pH 4 moved +0.006 V, limit 0.05 V). Jason's doctrine: the
 * Twin and Assist treat trend and delta as reliable, carry the +0.25 neutral shift as configuration, and never state an
 * absolute pH near neutral as exact, until a firmware recalibration has its own evidence record.
 *
 * A hold (23 Dec 2026) turns the note round: the sensor is reporting, and its readings may not be used.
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

/**
 * The note is off and so are the readings (23 Dec 2026, Destiny): the probe failed, or was recalibrated, after the
 * calibration the offset was measured on. Nothing is known about how far the sensor reads from the truth until a new
 * calibration has its own evidence record; then the new offset replaces the old one and the hold goes.
 */
export interface Hold {
  since: string;
  why: string;
  lifts_when: string;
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

/** Lifted by editing MAPPED once the new calibration is on record: the new offset in, the hold out. */
export const PH_HOLD_22DEC: Hold = {
  since: '2026-12-22T01:48:51Z',
  why: 'the reading fell from about 5.6 on 22 Dec to 0.02 on 23 Dec; Kavin says it was the probe, not the water, and recalibrated it on 23 Dec, so the 10 Dec calibration no longer applies',
  lifts_when: 'the new calibration (pH 7 and pH 4 points) and a hand meter reading beside the probe have their own evidence record',
  sources: ['LOOP-1796137546803-G3VH', 'LOOP-1797971773688-XE9Z', 'INC-BAYS.MONITORING-2142', 'https://bayshorizonnetwork.slack.com/archives/C0B8JTE51PG/p1797905032141179'],
};

/** Devices that carry the offset. Kavin named the board on 14 Dec 2026 (Slack C0ASMPYQLG3 1797246170.120679): farm v-farm, device rack1_ph (Ph_01), fitted 10 Dec. */
export const MAPPED: ReadonlyArray<{ farm_id: string; device_id: string; offset: Offset; hold?: Hold }> = [
  { farm_id: '21dde23e-f7f6-46bc-9b54-e97fabaaafd7', device_id: 'rack1_ph', offset: PH_4502C_10DEC, hold: PH_HOLD_22DEC },
];

export interface Calibration {
  offset_id: string;
  /** on_hold: the reading itself may not be quoted, raw or corrected. */
  status: 'in_force' | 'on_hold';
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
  const name = o.metric === 'ph' ? 'pH' : o.metric;
  if (hit.hold) {
    const h = hit.hold;
    return {
      offset_id: o.id,
      status: 'on_hold',
      summary: `Not usable since ${h.since}: ${h.why}.`,
      near_neutral: `unknown; the earlier +${o.offset} ${o.unit} was measured on a calibration that no longer applies`,
      at_ph_4: 'unknown since the recalibration',
      trend: 'not reliable since the hold began: a move may be the sensor and not the water',
      claim_rule: `quote no ${name} value from this sensor as the water's ${name}, raw or corrected, and dose nothing on it, until ${h.lifts_when}`,
      sources: h.sources,
    };
  }
  return {
    offset_id: o.id,
    status: 'in_force',
    summary: `Stable but offset: this ${name} sensor reads about +${o.offset} ${o.unit} high near neutral.`,
    near_neutral: o.near,
    at_ph_4: o.checked_at_4,
    trend: o.trend,
    claim_rule: o.claim_rule,
    sources: o.sources,
  };
}

/** The hold on a device's readings, or null. Pure. */
export function holdFor(farmId: string, deviceId: string, mapped: typeof MAPPED = MAPPED): Hold | null {
  return mapped.find((m) => m.farm_id === farmId && m.device_id === deviceId)?.hold ?? null;
}

/** A check with its calibration note, or the check unchanged. The reading is never altered. Pure. */
export function qualify<T extends { metric: string }>(check: T, farmId: string, deviceId: string, mapped: typeof MAPPED = MAPPED): T & { calibration?: Calibration } {
  const note = noteFor(farmId, deviceId, check.metric, mapped);
  return note ? { ...check, calibration: note } : check;
}
