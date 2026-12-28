/**
 * What a closed loop moves downstream (28 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1798469357.664969, after the 6I43
 * close: "add what changed downstream", SOP 9aba6207). Next-step signalling only: it changes no closure bar, moves no
 * gate and closes nothing else.
 *
 * Every write through engineWrite.patchRecord that turns a loop Closed reads what waits on it: open milestones that
 * link it, the Stage 1 gate and the Production-Income Board, open loops whose Blocked By names it, open child loops and
 * Decision Watches set to wait on it. The one line is appended to the loop's decision_log in the same write and
 * returned as `downstream`. A source that cannot be read is named in the line, and never refuses the close.
 */
import { query } from './pg';
import * as milestones from './milestones';
import * as incomeBoard from './incomeBoard';
import { STAGE1_LOOPS } from './stage1Run';

export const NONE = 'No downstream gates depend on this loop; no next actions from this closure.';
export const ELIGIBLE = 'The following gates are now eligible to move:';
/** The milestone board is a loop of its own (NO0T). */
export const MILESTONE_BOARD_LOOP = 'LOOP-1798462877846-NO0T';

export interface Dependent {
  what: string;
  next: string;
  owner: string | null;
  /** Other open work still holding it: it is named, but not as eligible to move. */
  waits_also: string[];
}
export interface Scan { dependents: Dependent[]; open_children: Dependent[]; unread: string[] }

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const LOOP_ID = /LOOP-\d+-[A-Z0-9]{4}/g;

/**
 * Another record's words, quoted onto this loop's log, never carry its proof: a PR or evidence id left in them would be
 * read later as this loop's own (loopClosure.refsOf, ciGate). Pure.
 */
export const quote = (v: unknown, max: number): string =>
  str(v).replace(/https?:\/\/\S+/g, '(link)').replace(/\b(?:EV|INC|CODEX)-[A-Za-z0-9.-]*[A-Za-z0-9]|\bPRs?\s*#?\d+|#\d{2,}/gi, '(ref)').slice(0, max);

/** Whether free text names a loop, by its id or its last four characters as a word. Pure. */
export function mentions(text: string, loopId: string): boolean {
  const tail = loopId.split('-').pop() ?? '';
  return !!text && (text.includes(loopId) || (tail.length === 4 && new RegExp(`(?<![A-Za-z0-9-])${tail}(?![A-Za-z0-9-])`).test(text)));
}

/** The line for the log and the reply. Pure. */
export function describe(s: Scan): string {
  const say = (d: Dependent) => `${d.what}: ${d.next} (${d.owner ?? 'owner not set'})${d.waits_also.length ? `, also waits on ${d.waits_also.join(', ')}` : ''}`;
  const free = s.dependents.filter((d) => !d.waits_also.length);
  const held = s.dependents.filter((d) => d.waits_also.length);
  const parts: string[] = [];
  if (free.length) parts.push(`${ELIGIBLE} ${free.map(say).join('; ')}.`);
  if (held.length) parts.push(`Depends on this loop but still waits on other work: ${held.map(say).join('; ')}.`);
  if (!s.dependents.length) parts.push(s.unread.length ? 'No dependent gate was found in what could be read.' : NONE);
  if (s.open_children.length) parts.push(`Child loops still open: ${s.open_children.map(say).join('; ')}.`);
  if (s.unread.length) parts.push(`Not read: ${s.unread.join('; ')}.`);
  return parts.join(' ');
}

export interface LoopRow { loop_id: string; fields: Record<string, unknown> }

async function openLoops(): Promise<LoopRow[]> {
  const r = await query<{ natural_id: string; fields: Record<string, unknown> }>(
    `SELECT natural_id, fields FROM (
       SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id IS NOT NULL ORDER BY natural_id, updated_at DESC NULLS LAST, id DESC) x
     WHERE fields->>'Status' IN ('Open', 'In Progress')`,
  );
  return r.rows.map((x) => ({ loop_id: x.natural_id, fields: x.fields ?? {} }));
}

const NAMES: Record<string, string> = { U0A9V97949F: 'Jason', U0AEW3TBYH1: 'Destiny', U0AF011R821: 'Jegan', U0AC6RFNP3P: 'Ahad', U0BNQGG020Y: 'Kavin' };
const who = (id: unknown): string | null => (str(id) ? NAMES[str(id)] ?? str(id) : null);
const ownerOfLoop = (f: Record<string, unknown>): string | null => who(f.working_builder) ?? who(f['Assignee Slack User ID']);
const nextOf = (f: Record<string, unknown>, fallback: string): string => quote(f['Next Action'], 160) || fallback;

export interface Sources {
  openLoops: () => Promise<LoopRow[]>;
  milestones: (loopId: string) => Promise<Array<{ milestone_id: string; name: string; status: string; owner_slack_id: string | null; linked_loops: string[]; proof_condition: string | null }>>;
  board: () => Promise<Array<{ record_id: string; impact: string | null }>>;
  watches: (loopId: string) => Promise<Array<{ watch_id: string; owner: string | null }>>;
}

const live: Sources = {
  openLoops,
  milestones: (id) => milestones.forLoop(id),
  board: () => incomeBoard.items(),
  watches: async (id) => (await query<{ watch_id: string; owner: string | null }>(
    `SELECT watch_id, owner_user_id AS owner FROM engine_decision_watches WHERE waits_on = $1 AND status IN ('watching', 'escalating')`, [id])).rows,
};

export async function scan(loopId: string, src: Sources = live): Promise<Scan> {
  const out: Scan = { dependents: [], open_children: [], unread: [] };
  const read = async <T>(name: string, fn: () => Promise<T[]>): Promise<T[] | null> => {
    try { return await fn(); } catch (e) { out.unread.push(`${name} (${e instanceof Error ? e.message.slice(0, 80) : 'read failed'})`); return null; }
  };
  const [loops, ms, board, watches] = await Promise.all([
    read('open loops', src.openLoops),
    read('milestones', () => src.milestones(loopId)),
    read('Production-Income Board', src.board),
    read('decision watches', () => src.watches(loopId)),
  ]);
  const open = new Map((loops ?? []).filter((l) => l.loop_id !== loopId).map((l) => [l.loop_id, l.fields]));

  for (const m of ms ?? []) {
    if (m.status !== 'planned' && m.status !== 'at_risk') continue;
    const still = m.linked_loops.filter((l) => open.has(l));
    out.dependents.push({ what: `milestone ${m.milestone_id} ${quote(m.name, 80)}`, next: `mark it met on proof: ${quote(m.proof_condition, 160) || 'no proof condition set'}`, owner: who(m.owner_slack_id), waits_also: loops ? still : ['loops that could not be read'] });
  }
  if ((STAGE1_LOOPS as readonly string[]).includes(loopId)) {
    out.dependents.push({ what: 'gate STAGE1_PASSED', next: 'it moves only on a real Stage 1 record passing 4 of 4', owner: null, waits_also: [] });
  }
  if ((board ?? []).some((b) => b.record_id === loopId && b.impact === 'BLOCKS_PILOT_1')) {
    const rest = (board ?? []).filter((b) => b.impact === 'BLOCKS_PILOT_1' && open.has(b.record_id)).length;
    out.dependents.push({ what: 'Production-Income Board (this loop blocked Pilot 1)', next: 'the item now reads done', owner: 'Destiny', waits_also: rest ? [`${rest} other open Pilot 1 loop item${rest === 1 ? '' : 's'}`] : [] });
  }
  for (const [id, f] of open) {
    const by = str(f['Blocked By']);
    if (id === MILESTONE_BOARD_LOOP && mentions(`${str(f.What)} ${str(f['Done Definition'])}`, loopId) && !mentions(by, loopId)) {
      out.dependents.push({ what: 'milestone board NO0T', next: 'update its row for this loop', owner: ownerOfLoop(f), waits_also: [] });
    }
    if (mentions(by, loopId)) {
      const others = (by.match(LOOP_ID) ?? []).filter((l) => l !== loopId && open.has(l));
      out.dependents.push({ what: id, next: nextOf(f, 'clear its Blocked By and carry on'), owner: ownerOfLoop(f), waits_also: others });
    } else if (str(f.Parent).toUpperCase() === loopId.toUpperCase()) {
      out.open_children.push({ what: id, next: nextOf(f, quote(f.What, 120) || 'open'), owner: ownerOfLoop(f), waits_also: [] });
    }
  }
  for (const w of watches ?? []) out.dependents.push({ what: `decision watch ${w.watch_id}`, next: 'its wait on this loop is over; answer it', owner: who(w.owner), waits_also: [] });
  return out;
}

/** The decision_log with the scan's line at the end, and the line itself. */
export async function onClose(loopId: string, log: unknown, today: string, src: Sources = live): Promise<{ summary: string; decision_log: unknown[] }> {
  const summary = describe(await scan(loopId, src));
  const before = Array.isArray(log) ? log : str(log) ? [log] : [];
  return { summary, decision_log: [...before, `${today} (engine, downstream scan at close): ${summary}`] };
}
