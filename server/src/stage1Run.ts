/**
 * The one Stage 1 run that counts (24 Dec 2026, Jason in C0ASMPYQLG3 1798140618.240659): "Stage 1 is single-sourced from
 * PKU3". STAGE1_PASSED, the media claim checks and L4WA all read the 4-of-4 record filed on PKU3 and no other, so one
 * 28-day run is never filed twice. No import here, so every reader can use the same rule.
 */
export const STAGE1_LOOPS = ['LOOP-1798115749370-PKU3'] as const;
/** Loops whose Stage 1 records are history or duplicates of the same run: shown as such, never counted, passed or not. */
export const STAGE1_HISTORY_LOOPS = ['LOOP-1794856525804-H9KF', 'LOOP-1791587880697-L4WA'] as const;

/** Whether a record's loop_ref names this loop, whole or by its last four. Pure. */
export function namesLoop(ref: string | null | undefined, loop: string): boolean {
  return !!ref && (ref === loop || ref.endsWith(loop.slice(-4)));
}
/** Whether a Stage 1 record is on the run that counts. Pure. */
export function countsForStage1(ref: string | null | undefined): boolean {
  return STAGE1_LOOPS.some((l) => namesLoop(ref, l));
}
