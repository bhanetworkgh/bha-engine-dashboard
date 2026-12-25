/**
 * Whether a reading may be believed, not just what it says (A1 and A4 of the Monitoring Twin list;
 * 25 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798234757.000479).
 *
 * HELD: the sensor is on a hold (readingOffsets), so its reading is not ok and not out of range, it is unknown.
 * LOW_CONFIDENCE: the sensor's own accuracy is wider than what it is asked to judge, and nothing corrects it.
 *
 * Pure. The stored reading is never altered and no incident is opened, closed or moved here: this changes only
 * what the Twin says about a reading.
 */
import * as readingOffsets from './readingOffsets';

export interface Trust {
  status: 'HELD' | 'LOW_CONFIDENCE';
  reason: string;
  sources: string[];
}

/** Models that cannot carry a pass on their own. Add one only with the record that shows it. */
export const MODEL_LIMITS: Readonly<Record<string, { reason: string; sources: string[] }>> = {
  dht11: {
    reason: 'DHT11 is accurate to about 2 °C and 5% RH either way, and no reference reading or bias correction is on record',
    sources: ['EV-1798200471632-KF5A'],
  },
};

export function trustFor(farmId: string, deviceId: string, model: string | null, mapped = readingOffsets.MAPPED): Trust | null {
  const hold = readingOffsets.holdFor(farmId, deviceId, mapped);
  if (hold) return { status: 'HELD', reason: `On hold since ${hold.since}: ${hold.why}. Lifts when ${hold.lifts_when}.`, sources: hold.sources };
  const limit = MODEL_LIMITS[(model ?? '').trim().toLowerCase()];
  return limit ? { status: 'LOW_CONFIDENCE', reason: limit.reason, sources: limit.sources } : null;
}

/** A reading's status said with its trust: a sensor's "ok" is never passed on as ok when the sensor is not trusted. */
export function latestWithTrust(latest: unknown, trust: Trust | null): unknown {
  if (!trust || !latest || typeof latest !== 'object' || Array.isArray(latest)) return latest;
  const said = trust.status === 'HELD' ? 'held' : 'low_confidence';
  return Object.fromEntries(
    Object.entries(latest as Record<string, unknown>).map(([metric, r]) => {
      if (!r || typeof r !== 'object' || Array.isArray(r)) return [metric, r];
      const status = (r as { status?: unknown }).status;
      // A held reading is held whatever the sensor said; a low-confidence one keeps a fault the sensor reported.
      return [metric, trust.status === 'HELD' || status === 'ok' || status === undefined ? { ...r, status: said } : r];
    }),
  );
}

/** A held sensor's check has no verdict (ok: null): neither in range nor out of it. */
export function checksWithTrust<T extends { ok: boolean }>(checks: T[], trust: Trust | null): Array<Omit<T, 'ok'> & { ok: boolean | null }> {
  return trust?.status === 'HELD' ? checks.map((c) => ({ ...c, ok: null })) : checks;
}

export interface BlindSpot {
  what: string;
  status: 'BLIND';
  why: string;
}

/** What this farm's read cannot see, said out loud so silence is not taken for health. */
export function blindSpots(f: {
  devices: Array<{ device_id: string; trust: Trust | null }>;
  ledger_reported: boolean;
  burn_in_state: unknown;
  cad_revision: unknown;
}): BlindSpot[] {
  const out: BlindSpot[] = [];
  const blind = (what: string, why: string) => out.push({ what, status: 'BLIND', why });
  if (!f.ledger_reported) blind('ledger writes', 'vFarm sends no ledger write report, so a write the ledger refuses is not seen here');
  const held = f.devices.filter((d) => d.trust?.status === 'HELD').map((d) => d.device_id);
  if (held.length) blind(`readings from ${held.join(', ')}`, 'the sensor is on hold, so its value may not be quoted or judged');
  const low = f.devices.filter((d) => d.trust?.status === 'LOW_CONFIDENCE').map((d) => d.device_id);
  if (low.length) blind(`true air temperature and humidity at ${low.join(', ')}`, 'no reference reading or bias correction is on record for these sensors');
  blind('airflow and early disease', 'no sensor measures them: a person has to check and record them');
  if (f.burn_in_state == null) blind('burn-in state', 'not sent by vFarm yet');
  if (f.cad_revision == null) blind('CAD revision', 'not sent by vFarm yet');
  return out;
}
