/**
 * The date engine for milestones (22 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797908384.025509,
 * LOOP-1796928375588-RXRS): it reads the P1 goals and proposes a reasonable target date for each. It writes nothing. A
 * person or Genie takes a proposal to create_milestone or update_milestone, where it stays proposed_ns until confirmed.
 *
 * The goals, each read from the record that already holds it:
 *   - the Production-Income Board: its question, its two gates and the open loops that block Pilot 1;
 *   - North Star's lane ranking (laneRanking.ts), whose "gates the launch" factor is that same board. There is no other
 *     structured North Star goal on record; its written answers are prose and are not read as dates.
 *
 * The rule, the same every time:
 *   - a loop with a Due Date still ahead keeps it;
 *   - a loop with no date, or a date that has passed, gets working days from today: 5 when In Progress, 10 when Open,
 *     and 5 more when its lane is not one of North Star's top 3;
 *   - a P1 safety fix with no date ahead gets one working day, whatever its status or lane (Jason, 22 Dec, on
 *     LOOP-1797954811443-7UW6): it is as soon as possible, not planned work. Marked p1_safety: true on the loop, or
 *     "P1 safety" in its What or in the name of its milestone;
 *   - a date a person confirmed on a milestone (proposed_ns false) and still ahead stands: no other date is derived;
 *   - a loop never lands before an open loop its Blocked By names: the working day after it at the earliest;
 *   - a gate or milestone lands one working day after the last open loop it waits on;
 *   - STAGE1_PASSED never lands sooner than a whole 28-day unattended window from today (Jason, 21 Nov, on TU4O). No
 *     record holds when a window started, so a rack part way through one can be earlier: its owner says so;
 *   - CHARGE_GATE_OPEN never lands before STAGE1_PASSED while that is open: buyers are charged after Stage 1.
 */
import * as board from './incomeBoard';
import * as laneRanking from './laneRanking';
import * as ms from './milestones';
import { query } from './pg';

export const RULE = { in_progress_days: 5, open_days: 10, off_top_lanes_days: 5, gate_buffer_days: 1, top_lanes: 3, p1_safety_days: 1, stage1_window_days: 28 } as const;
const LOOP_RE = /LOOP-\d{10,}-[A-Z0-9]{4}/g;

export interface LoopFacts { loop_id: string; status: string | null; due: string | null; lane: string | null; owner: string | null; what: string; blocked_by: string[]; safety?: boolean }
export interface Basis { loop_id: string; day: string; why: string }

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Pure: n working days (Monday to Friday) after a day. */
export function addWorkingDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  for (let left = n; left > 0; ) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left--;
  }
  return iso(d);
}

/** Pure: the earliest day a whole Stage 1 window started today could end, in calendar days. */
export function stage1Floor(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + RULE.stage1_window_days);
  return iso(d);
}

/** Pure: is this a P1 safety fix? Its own p1_safety answer wins; else "P1 safety" in its text or its milestone's name. */
export function isSafety(flag: unknown, ...texts: Array<string | null | undefined>): boolean {
  const f = String(flag ?? '').trim().toLowerCase();
  if (f === 'true' || f === 'false') return f === 'true';
  return texts.some((t) => /\bP1[ -]safety\b/i.test(t ?? ''));
}

const isOpen = (l: LoopFacts) => l.status !== 'Closed';

/** Pure: the day one open loop can reasonably be done, and why that day. */
export function loopDay(id: string, loops: Map<string, LoopFacts>, topLanes: readonly string[], today: string, seen: readonly string[] = []): Basis {
  const l = loops.get(id);
  let day: string;
  let why: string;
  if (l?.due && l.due >= today) {
    day = l.due;
    why = 'its own Due Date';
  } else if (l?.safety) {
    day = addWorkingDays(today, RULE.p1_safety_days);
    why = `a P1 safety fix: ${RULE.p1_safety_days} working day, as soon as possible`;
  } else {
    const top = !!l?.lane && topLanes.includes(l.lane);
    const n = (l?.status === 'In Progress' ? RULE.in_progress_days : RULE.open_days) + (top ? 0 : RULE.off_top_lanes_days);
    day = addWorkingDays(today, n);
    why = `${l?.due ? `its Due Date ${l.due} has passed` : 'no Due Date'}: ${n} working days, ${l?.status ?? 'not held'}, lane ${l?.lane ?? 'none'}${top ? ' (North Star top 3)' : ''}`;
  }
  for (const b of l?.blocked_by ?? []) {
    const blocker = loops.get(b);
    if (b === id || seen.includes(b) || !blocker || !isOpen(blocker)) continue;
    const after = addWorkingDays(loopDay(b, loops, topLanes, today, [...seen, id]).day, 1);
    if (after > day) {
      day = after;
      why = `the working day after ${b}, which blocks it`;
    }
  }
  return { loop_id: id, day, why };
}

/** Pure: the date for a goal that waits on several loops. No open loop is no date: there is nothing to work it out from. */
export function goalDay(ids: string[], loops: Map<string, LoopFacts>, topLanes: readonly string[], today: string, notBefore: string | null = null, notBeforeWhy = 'held to the STAGE1_PASSED date: it cannot come first'): { proposed_date: string | null; basis: Basis[]; why: string } {
  const open = ids.filter((id) => { const l = loops.get(id); return !l || isOpen(l); });
  const basis = open.map((id) => loopDay(id, loops, topLanes, today)).sort((a, b) => b.day.localeCompare(a.day));
  if (!basis.length) return { proposed_date: null, basis, why: ids.length ? 'every linked loop is Closed: check the proof condition rather than set a date' : 'no loop is linked, so there is nothing to work a date out from' };
  const own = addWorkingDays(basis[0].day, RULE.gate_buffer_days);
  if (notBefore && notBefore > own) return { proposed_date: notBefore, basis, why: notBeforeWhy };
  return { proposed_date: own, basis, why: `one working day after ${basis[0].loop_id}, the last open loop it waits on` };
}

async function readFacts(ids: string[], live: ms.Listed[]): Promise<Map<string, LoopFacts>> {
  const out = new Map<string, LoopFacts>();
  let want = [...new Set(ids)];
  // The loops asked for, then the ones that block them, a few steps out.
  for (let step = 0; step < 4 && want.length; step++) {
    const r = await query<{ natural_id: string; fields: Record<string, unknown> }>(
      `SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id = ANY($1) ORDER BY natural_id, updated_at DESC NULLS LAST, id DESC`,
      [want],
    );
    for (const { natural_id, fields: f } of r.rows) {
      const text = (k: string) => (typeof f[k] === 'string' && f[k] ? String(f[k]) : null);
      out.set(natural_id, {
        loop_id: natural_id, status: text('Status'), due: ms.parseDay(f['Due Date']), lane: text('lane_tag'), owner: text('Assignee Slack User ID'),
        what: (text('What') ?? '').split('\n')[0].slice(0, 160), blocked_by: [...new Set((text('Blocked By') ?? '').match(LOOP_RE) ?? [])],
        safety: isSafety(f.p1_safety, text('What'), ...live.filter((m) => m.linked_loops.includes(natural_id)).map((m) => m.name)),
      });
    }
    want = [...new Set([...out.values()].flatMap((l) => l.blocked_by))].filter((id) => !out.has(id));
  }
  return out;
}

/** What each gate waits on when its milestone does not say: the same loops the board reads for it. */
const GATE_LOOPS: Record<string, readonly string[]> = { STAGE1_PASSED: [board.STAGE1_ANCHOR, ...board.STAGE1_LOOPS], CHARGE_GATE_OPEN: [] };

export async function propose(a: { loop_ids?: string[] } = {}, now = new Date()): Promise<Record<string, unknown>> {
  const today = iso(now);
  const [b, ranking, listed] = await Promise.all([board.read(now), laneRanking.ranking('work', now), ms.list()]);
  const topLanes = ranking.lanes.slice(0, RULE.top_lanes).map((l) => l.lane_id);
  const live = listed.milestones;
  const asked = [...new Set((a.loop_ids ?? []).map((x) => x.trim()).filter(Boolean))];
  const blocking = b.blocking.filter((x) => x.kind === 'loop').map((x) => x.id);
  const keyLoops = [...new Set([...blocking, ...asked])];
  const gateMs = (id: string) => live.find((m) => m.gate_id === id) ?? null;
  const loopsOf = (id: string) => [...new Set([...(gateMs(id)?.linked_loops ?? []), ...(GATE_LOOPS[id] ?? [])])];
  const facts = await readFacts([...keyLoops, ...board.GATE_IDS.flatMap(loopsOf)], live);

  const brief = (m: ms.Listed | null) => m && { milestone_id: m.milestone_id, owner: m.owner_slack_id, target: m.target, position: m.derived.position, proposed_ns: m.proposed_ns, proof_condition: m.proof_condition };
  /** A date a person confirmed, and still ahead: it stands. */
  const confirmed = (m: ms.Listed | null) => {
    const day = m && !m.proposed_ns ? ms.targetEnd(m) : null;
    return m && day && day >= today ? { proposed_date: day, why: `confirmed by a person on ${m.milestone_id}: it stands, not derived again` } : null;
  };
  let stage1: string | null = null;
  const gates = board.GATE_IDS.map((id) => {
    const g = b.gates.find((x) => x.id === id);
    const m = gateMs(id);
    if (g && !g.open) return { gate_id: id, open: false, milestone: brief(m), proposed_date: null, basis: [], why: 'the gate is true on the records' };
    const set = confirmed(m);
    if (set) {
      if (id === 'STAGE1_PASSED') stage1 = set.proposed_date;
      return { gate_id: id, open: true, milestone: brief(m), current_date: g?.target_date ?? null, basis: [], ...set };
    }
    const p = id === 'STAGE1_PASSED'
      ? goalDay(loopsOf(id), facts, topLanes, today, stage1Floor(today), `Stage 1 is a ${RULE.stage1_window_days}-day unattended window and none is recorded as started: a whole one from today. If one is already running, its owner gives the earlier date`)
      : goalDay(loopsOf(id), facts, topLanes, today, stage1);
    if (id === 'STAGE1_PASSED') stage1 = p.proposed_date;
    return { gate_id: id, open: true, milestone: brief(m), current_date: g?.target_date ?? null, ...p };
  });
  const loops = keyLoops.map((id) => {
    const f = facts.get(id);
    if (!f) return { loop_id: id, held: false, proposed_date: null, why: 'no loop with this id is held' };
    const m = live.find((x) => x.linked_loops.includes(id)) ?? null;
    const base = { loop_id: id, held: true, what: f.what, owner: f.owner, status: f.status, due: f.due, milestone: brief(m) };
    if (!isOpen(f)) return { ...base, proposed_date: null, why: 'the loop is Closed' };
    const set = confirmed(m);
    if (set) return { ...base, p1_safety: !!f.safety, ...set };
    const d = loopDay(id, facts, topLanes, today);
    return { ...base, p1_safety: !!f.safety, proposed_date: d.day, why: d.why };
  });
  return {
    ok: true,
    today,
    goals_read: {
      income_board: { question: b.question, ready: b.ready, gates: b.gates.map((g) => ({ id: g.id, status: g.status })), blocking_loops: blocking },
      north_star: { source: "North Star's lane ranking", top_lanes: ranking.lanes.slice(0, RULE.top_lanes).map((l) => ({ lane: l.lane_id, rank: l.rank, score: l.score })) },
      read_errors: b.read_errors,
    },
    gates,
    loops,
    without_milestone: loops.filter((l) => 'milestone' in l && !l.milestone && l.status !== 'Closed').map((l) => l.loop_id),
    p1_safety_default: { proposed_date: addWorkingDays(today, RULE.p1_safety_days), why: `the date for a P1 safety fix not logged yet: ${RULE.p1_safety_days} working day` },
    rule: RULE,
    note: 'Every proposed_date is a proposal worked out from the records now, not a calendar fact. Nothing was written: create_milestone or update_milestone sets it, and it stays proposed until a person confirms.',
  };
}
