/**
 * Who starts the Stage 1 run is Kavin, and the engine holds it (29 Dec 2026, Destiny; Jason in C0AESH975CY
 * 1798565825.280079: "Stage-1 start owner = Kavin; refuse any conflicting assignment without a spec-change entry ...
 * the enforcement must live in the engine, not memory"). Recorded on LOOP-1798441517216-MFDB, which opened because the
 * Stage 1 records named two people.
 *
 * A **spec-change entry** is a dated line on PKU3's `decision_log` by Jason or Destiny:
 *   `YYYY-MM-DD (Jason): DECISION Stage 1 start owner: U0XXXXXXXXX <why>`
 * The newest one names the owner. With none, it is Kavin (Jason, 27 Dec, confirmed 29 Dec).
 *
 * What is refused is a write that *changes* one of these to somebody else: PKU3's or L4WA's assignee or working
 * builder, a "Blocked By" item that gives the run's start to another person, or the owner of a Stage 1 gate record
 * filed on PKU3. A value already held is never refused, so L4WA keeps its lane owner as assignee. Every loop write
 * meets it in mirror.upsert and mirror.patchFields, and every gate write in vfarmGates.plan, so no door skips it.
 * Pure: no import of anything that reads or writes.
 */
import { STAGE1_LOOPS, countsForStage1 } from './stage1Run';

export const RULING = { owner: 'U0BNQGG020Y', said: 'Jason, 27 Dec 2026, confirmed 29 Dec 2026' } as const;
export const DECISION_NAME = 'Stage 1 start owner';
const PKU3 = STAGE1_LOOPS[0];
/** The run, and the loop that closes on the same record. */
export const GUARDED_LOOPS: readonly string[] = [PKU3, 'LOOP-1791587880697-L4WA'];
export const RUN_LOOP: string = PKU3;

const NAMES: Record<string, RegExp> = { U0BNQGG020Y: /^kavin/i, U0AF011R821: /^jega/i, U0AEW3TBYH1: /^destiny/i, U0A9V97949F: /^jason/i };
/** The header of a decider's log line: a date, then Jason or Destiny (or Genie writing for one of them). */
const BY_DECIDER = /^\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2} [A-Za-z]{3,9} \d{4})\s*\(\s*(?:(?:Jason|Destiny)\b|Genie,? (?:per|for|from|on behalf of) (?:Jason|Destiny)\b)[^)]*\)\s*:?\s*/i;
const SPEC_CHANGE = new RegExp(`^DECISION\\s+${DECISION_NAME.replace(/ /g, '[\\s-]+')}\\s*:\\s*<?@?(U[A-Z0-9]{8,})\\b`, 'i');

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Who starts the run, from PKU3's fields: the newest spec-change entry, else the ruling. Pure. */
export function startOwner(runLoop: Obj | null | undefined): string {
  const log = runLoop?.decision_log;
  let owner: string = RULING.owner;
  for (const entry of Array.isArray(log) ? log.map(str) : [str(log)]) {
    const h = BY_DECIDER.exec(entry);
    const d = h ? SPEC_CHANGE.exec(entry.slice(h[0].length)) : null;
    if (d) owner = d[1].toUpperCase();
  }
  return owner;
}

/** The items of a "Blocked By" that give the start of the run to somebody who is not the owner. Pure. */
export function wrongStarters(blockedBy: string, owner: string): string[] {
  return blockedBy.split(';').map((x) => x.trim()).filter((item) => {
    const m = /^([A-Za-z]+)\s*:\s*(.*)$/s.exec(item);
    return !!m && /\bstarts?\b.*(\bstage 1\b|\b28-day\b|\brun on PKU3\b)/is.test(m[2]) && !NAMES[owner]?.test(m[1]);
  });
}

const HOW = (owner: string): string =>
  `Stage 1's start owner is ${owner} (${owner === RULING.owner ? `Kavin: ${RULING.said}` : `the newest spec-change entry on ${PKU3}`}). To change it, Jason or Destiny first adds a spec-change entry to ${PKU3}'s decision_log: "YYYY-MM-DD (Name): DECISION ${DECISION_NAME}: <Slack id> <why>". Nothing was written (stage1_start_owner).`;

/**
 * Why a loop write is refused, or null. `before` is the loop as held and `after` as it would be; `runLoop` is PKU3 as it
 * would be after this write, so a spec-change entry sent with the change counts. Pure.
 */
export function loopRefusal(loopId: string, before: Obj, after: Obj, runLoop: Obj | null): string | null {
  if (!GUARDED_LOOPS.includes(loopId)) return null;
  const owner = startOwner(loopId === PKU3 ? after : runLoop);
  for (const [field, mayBeEmpty] of [['Assignee Slack User ID', false], ['working_builder', true]] as const) {
    const [was, now] = [str(before[field]), str(after[field])];
    if (now === was || now === owner || (!now && mayBeEmpty)) continue;
    return `${loopId}: "${field}" cannot change to ${now || 'nobody'}. ${HOW(owner)}`;
  }
  const blocked = str(after['Blocked By']);
  if (blocked !== str(before['Blocked By'])) {
    const held = wrongStarters(str(before['Blocked By']), owner);
    const added = wrongStarters(blocked, owner).filter((x) => !held.includes(x));
    if (added.length) return `${loopId}: "Blocked By" gives the start of the run to somebody else ("${added[0].slice(0, 120)}"). ${HOW(owner)}`;
  }
  return null;
}

/** Why a Stage 1 gate record write is refused, or null. `before` is null when the record is new. Pure. */
export function gateRefusal(before: Obj | null, after: Obj, runLoop: Obj | null): string | null {
  if (!countsForStage1(str(after.loop_ref))) return null;
  const [was, now] = [str(before?.owner_slack_id), str(after.owner_slack_id)];
  const owner = startOwner(runLoop);
  const newlyFiled = !before || !countsForStage1(str(before.loop_ref));
  if (now === owner || (now === was && !newlyFiled) || (!now && !was)) return null;
  return `The Stage 1 record on ${PKU3} cannot name ${now || 'nobody'} as owner. ${HOW(owner)}`;
}
