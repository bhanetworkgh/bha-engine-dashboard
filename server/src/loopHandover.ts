/**
 * Handing a leaver's open loops to active owners (29 Nov 2026, Destiny, LOOP-1795831817336-S0AD).
 *
 * Hardik left BHA on 25 Nov and about 125 open loops still sat on his own table, where no reminder,
 * digest or blocker round reaches an active person: the builder IS the table a loop sits on, so an
 * edit cannot fix it, only a move can. This file decides which loops move and to whom, and nothing
 * else. It is pure: `reassign_loops` (mcp/loopTools.ts) reads the rows, asks here, and then moves
 * each loop through store.editLoop, the same function move_loop and the Open loops page use.
 *
 * The rule, the same one a leaver's Decision Watches follow (watchClassify.heirFor):
 *   - only a loop whose row says Open or In Progress moves; a closed loop is history and stays;
 *   - each goes to its lane's owner when that person is still at BHA, else to Destiny, unless one
 *     destination is named for all of them;
 *   - a loop held more than once under one loop_id is never picked between: it is listed as not
 *     moved, with its rows, exactly as move_loop refuses it;
 *   - a row with no loop_id cannot be named in an audit line, so it is listed and not moved.
 */
import { LOOP_TABLES, SLACK_TO_BUILDER, isFormerBuilder } from './sources';
import { heirFor } from './watchClassify';

export interface HandoverRow {
  id: string | number;
  natural_id: string | null;
  builder_id: string | null;
  status: string | null;
  lane: string | null;
  what?: string | null;
}
export interface HandoverMove { loop_id: string; row_id: string; lane: string; status: string; what: string; to: string }
export interface HandoverSkip { loop_id: string | null; reason: 'held_twice' | 'no_loop_id' | 'no_destination'; message: string; rows: Array<{ id: string; builder: string | null; status: string | null }> }
export interface HandoverPlan { moves: HandoverMove[]; not_moved: HandoverSkip[]; by_new_owner: Record<string, number>; by_lane: Record<string, number> }

export const OPEN_STATUSES: readonly string[] = ['Open', 'In Progress'];
const TABLE_OWNERS: readonly string[] = LOOP_TABLES.map((t) => t.owner);
const SLACK_OF: Record<string, string> = Object.fromEntries(Object.entries(SLACK_TO_BUILDER).map(([slack, builder]) => [builder, slack]));

/** True when this builder table belongs to someone who has left BHA. */
export const isLeaverTable = (builder: string): boolean => TABLE_OWNERS.includes(builder) && isFormerBuilder(SLACK_OF[builder]);

/**
 * The builder table a lane's loops go to: its owner's table when the owner is still at BHA and has
 * one, else Destiny's. Never a leaver's table.
 */
export function heirTable(lane: string | null | undefined): string {
  const builder = SLACK_TO_BUILDER[heirFor((lane ?? '').trim())];
  return builder && TABLE_OWNERS.includes(builder) && !isLeaverTable(builder) ? builder : 'destiny';
}

/**
 * Which loops move, and to whom. `rows` is every engine_loops row whose loop_id has a row on the
 * leaver's table, plus the leaver's rows that carry no loop_id. `to` names one destination for all.
 */
export function plan(rows: HandoverRow[], from: string, to: string | null = null): HandoverPlan {
  const moves: HandoverMove[] = [];
  const notMoved: HandoverSkip[] = [];
  const brief = (r: HandoverRow) => ({ id: String(r.id), builder: r.builder_id, status: r.status });
  const groups = new Map<string, HandoverRow[]>();
  // Read in row order, so the same rows give the same plan however they were handed over.
  const ordered = [...rows].sort((a, b) => Number(a.id) - Number(b.id) || String(a.id).localeCompare(String(b.id)));
  for (const r of ordered) {
    const key = (r.natural_id ?? '').trim();
    if (!key) {
      if (r.builder_id === from && OPEN_STATUSES.includes(r.status ?? '')) notMoved.push({ loop_id: null, reason: 'no_loop_id', message: `Row ${r.id} on ${from}'s table has no loop_id, so it cannot be named in a move. Give it one, or move it from the page.`, rows: [brief(r)] });
      continue;
    }
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const [loopId, held] of groups) {
    const mine = held.filter((r) => r.builder_id === from);
    if (!mine.length) continue;
    if (held.length > 1) {
      // Only raised when a copy is still open: two closed copies are history and nobody's to move.
      if (held.some((r) => OPEN_STATUSES.includes(r.status ?? ''))) {
        notMoved.push({ loop_id: loopId, reason: 'held_twice', message: `${loopId} is held ${held.length} times (${held.map((r) => `row ${r.id} on ${r.builder_id ?? 'no table'}`).join(', ')}): a copy was left behind by an earlier move. Remove the copy first; this will not pick one.`, rows: held.map(brief) });
      }
      continue;
    }
    const r = mine[0];
    if (!OPEN_STATUSES.includes(r.status ?? '')) continue;
    const lane = (r.lane ?? '').trim();
    const dest = to ?? heirTable(lane);
    if (dest === from || !TABLE_OWNERS.includes(dest) || isLeaverTable(dest)) {
      notMoved.push({ loop_id: loopId, reason: 'no_destination', message: `${loopId} has no active builder table to go to ("${dest}").`, rows: [brief(r)] });
      continue;
    }
    moves.push({ loop_id: loopId, row_id: String(r.id), lane: lane || '(none)', status: r.status as string, what: (r.what ?? '').slice(0, 160), to: dest });
  }
  moves.sort((a, b) => a.to.localeCompare(b.to) || a.lane.localeCompare(b.lane) || a.loop_id.localeCompare(b.loop_id));
  const byOwner: Record<string, number> = {};
  const byLane: Record<string, number> = {};
  for (const m of moves) {
    byOwner[m.to] = (byOwner[m.to] ?? 0) + 1;
    byLane[m.lane] = (byLane[m.lane] ?? 0) + 1;
  }
  return { moves, not_moved: notMoved, by_new_owner: byOwner, by_lane: byLane };
}

/** The dated line written on each moved loop. Names in words, never a Slack tag: a leaver is never notified. */
export function handoverLine(fromLabel: string, toLabel: string, byName: string, reason: string, now = new Date()): string {
  return `${now.toISOString().slice(0, 10)} (${byName}): handed from ${fromLabel}'s table (left BHA) to ${toLabel}'s. ${reason.trim().replace(/\s+/g, ' ').slice(0, 300)}`;
}
