/**
 * Run state: where an agent writes down what a long run has done, what is left and the next call, so a second pass
 * picks up where the first stopped instead of starting again (8 Dec 2026, Destiny; Jason's v1 refinement plan in
 * C0CMPB01EQN 1796687221.467579, after two SELF_IMPROVEMENT planning runs ended "partial answer only").
 *
 * One row per run in engine_agent_run_state (migration 234). A save with no run_id opens a run; a save with one
 * adds to it: done is added to (each id once), left replaces what was left, next_call replaces the last one, and
 * each pass is a line in history. A finished run takes no more saves. Nothing here acts on the engine: it is the
 * agent's own notes about a read-only run.
 */
import { query, type Queryable } from './pg';
import * as engineEvents from './engineEvents';

type Row = Record<string, unknown>;

export const STATUSES = ['open', 'finished', 'abandoned'] as const;
export const RULE = { max_items: 500, max_item_chars: 300, max_next_call: 2000, max_note: 2000, max_topic: 300 } as const;

export class RunStateError extends Error {
  constructor(public status: number, public reason: string, message: string) {
    super(message);
  }
}

/** A list of short ids or steps, cleaned. Pure. */
export function items(v: unknown): string[] | null {
  if (v === undefined || v === null) return null;
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]+/) : [];
  const out: string[] = [];
  for (const x of arr) {
    const t = typeof x === 'string' ? x.trim().slice(0, RULE.max_item_chars) : typeof x === 'number' ? String(x) : '';
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, RULE.max_items);
}

/** What the run holds after one save. Pure: done is added to, left replaced, a done item comes off left. */
export function merge(prev: { done: string[]; left: string[] }, add: { done: string[] | null; left: string[] | null }): { done: string[]; left: string[] } {
  const done = [...prev.done];
  for (const d of add.done ?? []) if (!done.includes(d)) done.push(d);
  const left = (add.left ?? prev.left).filter((x) => !done.includes(x));
  return { done: done.slice(0, RULE.max_items), left: left.slice(0, RULE.max_items) };
}

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

function newId(): string {
  const tail = Array.from({ length: 4 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 36)]).join('');
  return `RUN-${Date.now()}-${tail}`;
}

export async function get(run_id: string, db: Queryable = { query } as Queryable): Promise<Row | null> {
  const r = await db.query<Row>(`SELECT * FROM engine_agent_run_state WHERE run_id = $1`, [run_id]);
  return r.rows[0] ?? null;
}

export async function save(b: { run_id?: string | null; agent: string; lane?: string | null; topic?: string | null; done?: unknown; left?: unknown; next_call?: string | null; note?: string | null; status?: string | null; by?: string | null; dry_run?: boolean }, db: Queryable = { query } as Queryable): Promise<Row> {
  const agent = str(b.agent, 40);
  if (!agent) throw new RunStateError(422, 'agent_required', 'agent is required.');
  const status = str(b.status, 20) || 'open';
  if (!(STATUSES as readonly string[]).includes(status)) throw new RunStateError(422, 'bad_status', `status is one of ${STATUSES.join(', ')}.`);
  const done = items(b.done);
  const left = items(b.left);
  const next_call = str(b.next_call, RULE.max_next_call) || null;
  const note = str(b.note, RULE.max_note) || null;
  const lane = str(b.lane, 40).toUpperCase() || null;
  const run_id = str(b.run_id, 40);
  if (status === 'open' && !next_call && !(left && left.length)) throw new RunStateError(422, 'next_call_required', 'An open run names what is left or the next call, so a second pass can pick it up.');
  if (!run_id) {
    const topic = str(b.topic, RULE.max_topic);
    if (!topic) throw new RunStateError(422, 'topic_required', 'A new run needs topic: what the run is answering, in a line.');
    const id = newId();
    const m = merge({ done: [], left: [] }, { done, left });
    const row = { run_id: id, agent, lane, topic, status, done: m.done, left_items: m.left, next_call, note, passes: 1 };
    if (b.dry_run) return { ok: true, dry_run: true, ...row, run_id: null, would_be: id };
    await db.query(
      `INSERT INTO engine_agent_run_state (run_id, agent, lane, topic, status, done, left_items, next_call, note, history, created_by)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10::jsonb,$11)`,
      [id, agent, lane, topic, status, JSON.stringify(m.done), JSON.stringify(m.left), next_call, note, JSON.stringify([{ at: new Date().toISOString(), pass: 1, done: m.done.length, left: m.left.length, next_call, status }]), str(b.by, 40) || null],
    );
    await engineEvents.record({ event_type: 'agent_run_state_saved', subject_id: id, lane: lane ?? 'UNASSIGNED', actor: agent, source_ref: id, detail: { pass: 1, status, done: m.done.length, left: m.left.length } }).catch(() => undefined);
    return { ok: true, ...row, created: true };
  }
  const prev = await get(run_id, db);
  if (!prev) throw new RunStateError(404, 'not_found', `No run ${run_id}.`);
  if (prev.agent !== agent) throw new RunStateError(403, 'not_your_run', `${run_id} belongs to ${String(prev.agent)}; an agent saves only its own runs.`);
  if (prev.status !== 'open') throw new RunStateError(409, 'run_closed', `${run_id} is ${String(prev.status)}; open a new run.`);
  const m = merge({ done: list(prev.done), left: list(prev.left_items) }, { done, left });
  const passes = Number(prev.passes ?? 1) + 1;
  const after = { run_id, agent, lane: prev.lane, topic: prev.topic, status, done: m.done, left_items: m.left, next_call: status === 'open' ? next_call ?? (prev.next_call as string | null) : next_call, note: note ?? (prev.note as string | null), passes };
  if (b.dry_run) return { ok: true, dry_run: true, ...after };
  await db.query(
    `UPDATE engine_agent_run_state SET status = $2, done = $3::jsonb, left_items = $4::jsonb, next_call = $5, note = $6, passes = $7,
            history = history || $8::jsonb, updated_at = now() WHERE run_id = $1 AND status = 'open'`,
    [run_id, status, JSON.stringify(m.done), JSON.stringify(m.left), after.next_call, after.note, passes, JSON.stringify([{ at: new Date().toISOString(), pass: passes, done: m.done.length, left: m.left.length, next_call: after.next_call, status }])],
  );
  await engineEvents.record({ event_type: 'agent_run_state_saved', subject_id: run_id, lane: String(prev.lane ?? 'UNASSIGNED'), actor: agent, source_ref: run_id, detail: { pass: passes, status, done: m.done.length, left: m.left.length } }).catch(() => undefined);
  return { ok: true, ...after, created: false };
}

/** One run whole, or an agent's runs (open first, newest first). */
export async function read(o: { run_id?: string | null; agent?: string | null; lane?: string | null; open_only?: boolean; limit?: number }, db: Queryable = { query } as Queryable): Promise<Row> {
  if (o.run_id) {
    const r = await get(o.run_id, db);
    return r ? { ok: true, run: r } : { ok: false, reason: 'not_found', message: `No run ${o.run_id}.` };
  }
  const where: string[] = [];
  const params: unknown[] = [];
  if (o.agent) { params.push(o.agent); where.push(`agent = $${params.length}`); }
  if (o.lane) { params.push(o.lane.toUpperCase()); where.push(`lane = $${params.length}`); }
  if (o.open_only) where.push(`status = 'open'`);
  params.push(Math.max(1, Math.min(50, o.limit ?? 10)));
  const r = await db.query<Row>(
    `SELECT run_id, agent, lane, topic, status, passes, jsonb_array_length(done) AS done_count, jsonb_array_length(left_items) AS left_count, left_items, next_call, note, created_at, updated_at
       FROM engine_agent_run_state${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY (status = 'open') DESC, updated_at DESC LIMIT $${params.length}`,
    params,
  );
  return { ok: true, runs: r.rows, returned: r.rows.length };
}
