/**
 * Self-Improvement Twin v1 decision store (20 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797785861.572699, LOOP-1797795131792-7YOS).
 * One row in si_decisions (migration 251) for every accept, reject or modify a person gives a Self-Improvement proposal,
 * with their why. A reject or a modify without a why is refused: the why is what the Twin refines from. One proposal is
 * decided once (unique proposal_id); the same decision again returns the row held. Append-only except for one column,
 * record_build_outcome_id, set once when the answer is written back to the build gate (./buildOutcome.ts).
 * SIT-SELF-002's proposal hit-rate (accept + modify share of decided proposals, per UTC week) reads this table.
 *
 * 22 Dec 2026 (LOOP-1796547652988-N9UF, migration 256): a decision made before the store existed carries `decided_at`, when
 * the person decided, and `source_link`, their own message; the week it counts in is decided_at, else created_at. A row
 * without them was decided when it was written. si_proposals (append-only) holds each proposal put to a person; one with no
 * si_decisions row is `awaiting`: named on the read, never counted as decided and never given an answer nobody gave.
 */
import { randomUUID } from 'node:crypto';
import { query, type Queryable } from '../pg';

export const ACTIONS = ['accept', 'reject', 'modify'] as const;
export type SiAction = (typeof ACTIONS)[number];
export const MIN_WHY = 8;

export interface DecisionInput {
  proposal_id?: unknown;
  asker_slack_id?: unknown;
  thread_ts?: unknown;
  action?: unknown;
  why?: unknown;
  before_text?: unknown;
  after_text?: unknown;
}
export interface Decision {
  proposal_id: string;
  asker_slack_id: string;
  thread_ts: string | null;
  action: SiAction;
  why: string | null;
  before_text: string | null;
  after_text: string | null;
}
export type Checked = { ok: true; decision: Decision } | { ok: false; reason: string; message: string };

const s = (v: unknown, n: number): string => String(v ?? '').trim().slice(0, n);

/** Pure. The shape every writer goes through. */
export function check(i: DecisionInput): Checked {
  const proposal_id = s(i.proposal_id, 80);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{3,79}$/.test(proposal_id)) return { ok: false, reason: 'bad_proposal_id', message: 'proposal_id is required (4 to 80 letters, digits or . _ : -).' };
  const asker = s(i.asker_slack_id, 40);
  if (!/^U[A-Z0-9]{8,}$/.test(asker)) return { ok: false, reason: 'bad_asker', message: 'asker_slack_id is the Slack user id (U...) of the person deciding.' };
  const action = s(i.action, 10);
  if (!(ACTIONS as readonly string[]).includes(action)) return { ok: false, reason: 'bad_action', message: `action is one of ${ACTIONS.join(', ')}.` };
  const why = s(i.why, 2000) || null;
  if (action !== 'accept' && (!why || why.length < MIN_WHY)) return { ok: false, reason: 'why_required', message: `A ${action} needs its why (${MIN_WHY} characters or more).` };
  const before = s(i.before_text, 8000) || null;
  const after = s(i.after_text, 8000) || null;
  if (action === 'modify' && !after) return { ok: false, reason: 'after_text_required', message: 'A modify needs after_text: the proposal as the person changed it.' };
  if (action !== 'modify' && after) return { ok: false, reason: 'after_text_only_on_modify', message: 'after_text goes only with modify.' };
  return { ok: true, decision: { proposal_id, asker_slack_id: asker, thread_ts: s(i.thread_ts, 40) || null, action: action as SiAction, why, before_text: before, after_text: after } };
}

export interface DecisionRow extends Decision {
  decision_id: string;
  record_build_outcome_id: string | null;
  created_at: string;
  decided_at?: string | null;
  source_link?: string | null;
}
export type Recorded = { ok: true; written: boolean; duplicate: boolean; row: DecisionRow } | { ok: false; reason: string; message: string; row?: DecisionRow };

const COLS = 'decision_id, proposal_id, asker_slack_id, thread_ts, action, why, before_text, after_text, record_build_outcome_id, created_at, decided_at, source_link';

export async function get(proposal_id: string, db: Queryable = { query } as Queryable): Promise<DecisionRow | null> {
  const r = await db.query<DecisionRow>(`SELECT ${COLS} FROM si_decisions WHERE proposal_id = $1`, [proposal_id]);
  return r.rows[0] ?? null;
}

/** Writes one row. The same decision again is the row held; a different one on a decided proposal is refused. */
export async function record(input: DecisionInput, db: Queryable = { query } as Queryable): Promise<Recorded> {
  const c = check(input);
  if (!c.ok) return c;
  const d = c.decision;
  const held = await get(d.proposal_id, db);
  const same = (h: DecisionRow) => h.action === d.action && (h.why ?? null) === d.why && h.asker_slack_id === d.asker_slack_id;
  if (held) return same(held) ? { ok: true, written: false, duplicate: true, row: held } : { ok: false, reason: 'already_decided', message: `${d.proposal_id} was already decided (${held.action}) by ${held.asker_slack_id}; a decision is never overwritten.`, row: held };
  const ins = await db.query<DecisionRow>(
    `INSERT INTO si_decisions (decision_id, proposal_id, asker_slack_id, thread_ts, action, why, before_text, after_text)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (proposal_id) DO NOTHING RETURNING ${COLS}`,
    [randomUUID(), d.proposal_id, d.asker_slack_id, d.thread_ts, d.action, d.why, d.before_text, d.after_text],
  );
  if (ins.rows[0]) return { ok: true, written: true, duplicate: false, row: ins.rows[0] };
  const raced = await get(d.proposal_id, db); // two writers at once: the loser reads the winner's row
  if (raced) return same(raced) ? { ok: true, written: false, duplicate: true, row: raced } : { ok: false, reason: 'already_decided', message: `${d.proposal_id} was decided a moment ago (${raced.action}).`, row: raced };
  return { ok: false, reason: 'not_written', message: 'The decision could not be written and no row exists; nothing was recorded.' };
}

export async function setOutcomeId(decision_id: string, outcome_id: string, db: Queryable = { query } as Queryable): Promise<void> {
  await db.query(`UPDATE si_decisions SET record_build_outcome_id = $2 WHERE decision_id = $1 AND record_build_outcome_id IS NULL`, [decision_id, outcome_id]);
}

export async function list(o: { proposal_id?: string | null; action?: string | null; limit?: number } = {}, db: Queryable = { query } as Queryable) {
  const where: string[] = [];
  const p: unknown[] = [];
  if (o.proposal_id) { p.push(o.proposal_id); where.push(`proposal_id = $${p.length}`); }
  if (o.action) { p.push(o.action); where.push(`action = $${p.length}`); }
  p.push(Math.min(Math.max(Math.floor(o.limit || 20), 1), 100));
  const r = await db.query<DecisionRow>(`SELECT ${COLS} FROM si_decisions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY COALESCE(decided_at, created_at) DESC, proposal_id LIMIT $${p.length}`, p);
  return { ok: true, returned: r.rows.length, decisions: r.rows };
}

export interface WeekRate { week: string; decided: number; accepted: number; modified: number; rejected: number; hit_rate: number | null; changed_rate: number | null }

/**
 * Pure. Hit-rate = (accept + modify) / decided; changed rate = modify / (accept + modify), the share of accepted proposals
 * the person edited. Per UTC week starting Monday, by when it was decided; null where there is nothing to divide by.
 */
export function hitRate(rows: Array<{ action: string; created_at: string | Date; decided_at?: string | Date | null }>): { weeks: WeekRate[]; overall: WeekRate } {
  const mondayOf = (t: string | Date) => {
    const d = new Date(t);
    const day = (d.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
  };
  const make = (week: string): WeekRate => ({ week, decided: 0, accepted: 0, modified: 0, rejected: 0, hit_rate: null, changed_rate: null });
  const by = new Map<string, WeekRate>();
  const overall = make('all');
  for (const r of rows) {
    const w = mondayOf(r.decided_at ?? r.created_at);
    const slot = by.get(w) ?? make(w);
    by.set(w, slot);
    for (const t of [slot, overall]) {
      t.decided += 1;
      if (r.action === 'accept') t.accepted += 1;
      else if (r.action === 'modify') t.modified += 1;
      else if (r.action === 'reject') t.rejected += 1;
    }
  }
  const fin = (t: WeekRate) => ({ ...t, hit_rate: t.decided ? Math.round(((t.accepted + t.modified) / t.decided) * 1000) / 1000 : null, changed_rate: t.accepted + t.modified ? Math.round((t.modified / (t.accepted + t.modified)) * 1000) / 1000 : null });
  return { weeks: [...by.values()].sort((a, b) => a.week.localeCompare(b.week)).map(fin), overall: fin(overall) };
}

export interface Awaiting { proposal_id: string; target_record_id: string | null; lane: string | null; decider_slack_id: string | null; proposed_at: string; source_link: string | null; note: string | null }

/** Remembers a proposal once it has been put to a person, so one nobody answers is named. Again is a no-op. */
export async function propose(p: { proposal_id: string; decider_slack_id: string; source_link?: string | null }, db: Queryable = { query } as Queryable): Promise<void> {
  await db.query(`INSERT INTO si_proposals (proposal_id, decider_slack_id, source_link) VALUES ($1,$2,$3) ON CONFLICT (proposal_id) DO NOTHING`, [p.proposal_id, p.decider_slack_id, p.source_link ?? null]);
}

export async function readHitRate(db: Queryable = { query } as Queryable) {
  const r = await db.query<{ action: string; created_at: string; decided_at: string | null }>(`SELECT action, created_at, decided_at FROM si_decisions`);
  const w = await db.query<Awaiting>(
    `SELECT p.proposal_id, p.target_record_id, p.lane, p.decider_slack_id, p.proposed_at, p.source_link, p.note FROM si_proposals p
      WHERE NOT EXISTS (SELECT 1 FROM si_decisions d WHERE d.proposal_id = p.proposal_id) ORDER BY p.proposed_at, p.proposal_id`);
  return { ok: true, ...hitRate(r.rows), awaiting: w.rows };
}
