/**
 * The live value behind an admin view, read from data and compared in code (31 Dec 2026, Destiny — Jason in
 * C0ASMPYQLG3 1798737644.262129, LOOP-1797699463548-LPS9: "favor reading structured data", no eyeball override).
 *
 * The Drain rules tab draws the watering program's state from the automations rows vFarm sends. A screenshot of it
 * was judged by two models, which disagreed run to run. A loop now says what its view must show in a `View Check`
 * field, and the media check settles that part here, from the same rows the tab reads. The screenshot still has to
 * show the page; it no longer has to prove the value.
 *
 * `View Check`: { "view": "drain_rules", "program": "fdbc4719", "expect": "disabled" }. `expect` may be left out:
 * then any state vFarm really sends passes and the answer says which. A value not sent, or older than
 * STALE_AFTER_MIN, is ours to fix and never a pass.
 */
import { query } from './pg';
import { programState, RULE as DRAIN, type ProgramState } from './drainRules';
import type { Outcome } from './documentCheck';

export const STALE_AFTER_MIN = 30;
export interface ViewSpec { view: 'drain_rules'; program: string; expect: 'enabled' | 'disabled' | null }
export interface ViewRow { id: 'view_value'; ask: string; outcome: Outcome; why: string[]; files_offered: number; value: string; received_at: string | null }

/** Pure: the loop's `View Check`, null when it has none, a sentence when it cannot be read. */
export function viewSpec(v: unknown): ViewSpec | string | null {
  if (v === undefined || v === null || v === '') return null;
  let j = v as Record<string, unknown>;
  if (typeof v === 'string') {
    try { j = JSON.parse(v) as Record<string, unknown>; } catch { return 'View Check is not JSON.'; }
  }
  const program = String(j?.program ?? '').trim();
  const expect = j?.expect === undefined || j.expect === null || j.expect === '' ? null : String(j.expect);
  if (j?.view !== 'drain_rules') return 'View Check names no known view. Known: drain_rules.';
  if (program.length < 8) return 'View Check needs `program`, at least the first 8 characters of its id.';
  if (expect !== null && expect !== 'enabled' && expect !== 'disabled') return 'View Check `expect` is enabled or disabled.';
  return { view: 'drain_rules', program, expect };
}

/** Pure: the program's state against what the loop expects. */
export function settleView(spec: ViewSpec, state: ProgramState, receivedAt: string | null, now: number): ViewRow {
  const ask = `Live value from vFarm data: program ${spec.program}${spec.expect ? ` is ${spec.expect}` : ' has a state'} (the Drain rules tab draws this value)`;
  const out = (outcome: Outcome, value: string, why: string[]): ViewRow => ({ id: 'view_value', ask, outcome, why, files_offered: 0, value, received_at: receivedAt });
  if (state.state === 'not_sent') return out('not_checked', 'not sent', [`vFarm sends no state for program ${spec.program}`]);
  const age = receivedAt ? (now - Date.parse(receivedAt)) / 60_000 : Infinity;
  if (!(age <= STALE_AFTER_MIN)) return out('not_checked', state.state, [`the last state received for program ${spec.program} is from ${receivedAt ?? 'an unknown time'}, older than ${STALE_AFTER_MIN} minutes`]);
  if (spec.expect && state.state !== spec.expect) return out('gaps', state.state, [`vFarm data reads program ${spec.program} as ${state.state}, not ${spec.expect}`]);
  return out('pass', state.state, []);
}

export async function read(spec: ViewSpec, now = Date.now()): Promise<ViewRow> {
  const rows = (await query<{ source_id: string; row: Record<string, unknown>; updated_at: Date }>(
    `SELECT source_id, row, updated_at FROM engine_vfarm_history
      WHERE section = 'automations' AND farm_id = $1 AND gone_at IS NULL AND synthetic = false AND source_id LIKE $2 ORDER BY updated_at DESC`,
    [DRAIN.farm_id, `${spec.program.replace(/[%_\\]/g, '')}%`],
  )).rows;
  return settleView(spec, programState(rows, spec.program), rows[0] ? new Date(rows[0].updated_at).toISOString() : null, now);
}

/** Pure: the decision_log lines that record a person overruling a check, so a loop's past overrides are seen. */
export function overridesIn(decisionLog: unknown): string[] {
  const lines = Array.isArray(decisionLog) ? decisionLog : decisionLog ? [decisionLog] : [];
  return lines.map(String).filter((l) => /\b(HUMAN OVERRIDE|OVERRULE)\b/.test(l)).map((l) => l.replace(/\s+/g, ' ').slice(0, 300));
}
