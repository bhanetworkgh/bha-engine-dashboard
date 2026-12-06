/**
 * The X6W2 template for VFARM_P1 rover and Monitoring Twin evidence (Jason, 6 Dec 2026,
 * C0ASMPYQLG3 thread 1794986400.960859, messages 1796573657.795139 and 1796573953.363149).
 *
 * Which records it covers: a record whose gate is `monitoring` or `rover`, or whose name has
 * `rover` or `monitoring-twin` in it. Everything else is untouched.
 *
 * What such a record must carry in its text, so agents can quote it without losing what matters:
 *   1. An `Evidence:` line naming an EV id (EV-<ms>-<4>), or `Evidence: this record` for a new pack.
 *   2. An `Edge/firmware:` line with the edge or firmware label (e.g. "first real passes on the new Pi, edge 0.7.0").
 *   3. At least one incident id (INC-...) or pass id ("pass 60cc0658").
 * A record missing any of them is refused before anything is written, naming what is missing.
 * Pure: no database, no network.
 */

export const MONITORING_GATES = ['monitoring', 'rover'] as const;

export interface MonitoringEvidenceInput {
  name?: string | null;
  gate?: string | null;
  text: string;
}

export interface MonitoringEvidenceCheck {
  applies: boolean;
  ok: boolean;
  missing: string[];
  why: string;
}

/** True when the X6W2 template applies to this record. */
export function isMonitoringEvidence(input: { name?: string | null; gate?: string | null }): boolean {
  const gate = String(input.gate ?? '').trim().toLowerCase();
  if ((MONITORING_GATES as readonly string[]).includes(gate)) return true;
  const name = String(input.name ?? '').toLowerCase();
  return /rover/.test(name) || /monitoring-twin/.test(name);
}

const EVIDENCE_LINE = /^[ \t]*[-*•]?[ \t]*\**evidence\**[ \t]*:[ \t]*(.+)$/im;
const EDGE_LINE = /^[ \t]*[-*•]?[ \t]*\**edge[ \t]*\/[ \t]*firmware\**[ \t]*:[ \t]*\**[ \t]*(\S.*)$/im;
const EV_ID = /\bEV-\d{10,}-[A-Z0-9]{4}\b/;
const INCIDENT_ID = /\bINC-[A-Z0-9_.-]+-\d+\b/;
const PASS_ID = /\bpass(?:\s+id)?\s+[0-9a-f]{6,}\b/i;

/** Checks one record against the template. `applies: false` means the template does not cover it. */
export function checkMonitoringEvidence(input: MonitoringEvidenceInput): MonitoringEvidenceCheck {
  if (!isMonitoringEvidence(input)) return { applies: false, ok: true, missing: [], why: 'not a rover or Monitoring Twin record' };
  const text = String(input.text ?? '');
  const missing: string[] = [];
  const ev = EVIDENCE_LINE.exec(text);
  if (!ev || !(EV_ID.test(ev[1]) || /\bthis record\b/i.test(ev[1]))) missing.push('Evidence: line with an EV id (or "Evidence: this record")');
  if (!EDGE_LINE.test(text)) missing.push('Edge/firmware: line with the edge or firmware label');
  if (!INCIDENT_ID.test(text) && !PASS_ID.test(text)) missing.push('at least one incident id (INC-...) or pass id ("pass 60cc0658")');
  return {
    applies: true,
    ok: missing.length === 0,
    missing,
    why: missing.length ? `A rover or Monitoring Twin evidence record follows the X6W2 template; this one is missing: ${missing.join('; ')}.` : 'follows the X6W2 template',
  };
}
