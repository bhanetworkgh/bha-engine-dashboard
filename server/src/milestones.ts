/**
 * The Milestone model (12 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797033067.209039: "Proceed on RXRS against the current
 * doctrine", record LOOP-1796928375588-RXRS, doctrine audit 12967, SOP acce420c "Every P1 Gate and External Commitment Is
 * Recorded With a Date in the Engine").
 *
 * One table, `engine_milestones`, written through the one function here (create / update / link), with every change kept as
 * a line in `engine_milestone_history`. A milestone is never deleted: it is dropped, with a reason.
 *
 * Stored statuses are five: planned, at_risk, met, missed, dropped.
 *   planned   a date is set, no linked-loop proof, no slip signal.
 *   at_risk   a linked loop is blocked or stalled, or the owner judges the date unlikely. A reason is required.
 *   met       every linked loop is Closed and each has evidence on record with a proof_type. Refused otherwise.
 *   missed    the target passed without met proof. Set by a person, never by the system.
 *   dropped   the lane owner decides it no longer applies. A reason is required.
 * on_pace and overdue are DERIVED at read, never stored. proposed_ns is a separate boolean: a proposed date is never read
 * as a calendar fact. Slips (a changed target) go into date history, not into status. The gap list is a view.
 * New statuses (blocked, superseded, proposed) are added only on a recorded real case.
 *
 * 22 Dec 2026 (Jason, C0ASMPYQLG3 1797908384.025509): one owner, one date, one explicit proof condition. Every new
 * milestone states its proof_condition; one that has none cannot be changed (except to missed or dropped) until it is
 * written; a pilot gate takes one date, never a window. The default dates are in milestoneDates.ts and the refusal of
 * a P1 loop with no milestone is in buildRecordGates.ts.
 */
import { query, type Queryable } from './pg';
import { GATE_IDS } from './incomeBoard';

export const TYPES = ['pilot_gate', 'external_commitment', 'runway_deliverable'] as const;
export type MilestoneType = (typeof TYPES)[number];
export const STATUSES = ['planned', 'at_risk', 'met', 'missed', 'dropped'] as const;
export type MilestoneStatus = (typeof STATUSES)[number];
export const DESTINY = 'U0AEW3TBYH1';
export const JASON = 'U0A9V97949F';
export const ADMINS: readonly string[] = [DESTINY, JASON];
/** A linked loop with no dated update for this many days shows the milestone as at risk (the SG2N stall definition). */
export const STALL_DAYS = 7;
const MIN_REASON = 15;
/** The shortest proof condition: what has to be on record for the milestone to be met. */
export const MIN_PROOF = 20;

const SLACK_ID = /^U[A-Z0-9]{8,}$/;
const LOOP_ID = /^LOOP-\d+-[A-Z0-9]{4}$/;
const WATCH_ID = /^DW-\d+-[A-Z0-9]{4}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MS_ID = /^MS-\d+-[A-Z0-9]{4}$/;
export const isMilestoneId = (s: string): boolean => MS_ID.test(s);

export type Target = { kind: 'date'; date: string } | { kind: 'window'; from: string; to: string };

export type Milestone = {
  milestone_id: string;
  name: string;
  type: MilestoneType;
  gate_id: string | null;
  target_kind: 'date' | 'window';
  target_date: string | null;
  window_start: string | null;
  window_end: string | null;
  owner_slack_id: string;
  linked_loops: string[];
  linked_watches: string[];
  status: MilestoneStatus;
  status_reason: string | null;
  proposed_ns: boolean;
  proof_condition: string | null;
  /** Set only by an APPROVE_MILESTONE_PATH command (approvalCommands.ts); null reads as PROPOSAL. */
  approval_status?: string | null;
  created_by: string;
  created_at: string | Date;
  updated_at: string | Date;
  last_checked_at: string | Date | null;
};

type Refusal = { ok: false; reason: string; message: string };
type Db = { query: Queryable['query'] };

/** Pure: a day as YYYY-MM-DD, or null. A real calendar day only. */
export function parseDay(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim().slice(0, 10) : v instanceof Date ? v.toISOString().slice(0, 10) : '';
  if (!DAY.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/** Pure: a date, or a window (from, to), read from the tool's arguments. */
export function parseTarget(a: { target_date?: unknown; window_start?: unknown; window_end?: unknown }): { ok: true; target: Target } | Refusal {
  const hasDate = a.target_date !== undefined && a.target_date !== null && a.target_date !== '';
  const hasWin = (a.window_start !== undefined && a.window_start !== null && a.window_start !== '') || (a.window_end !== undefined && a.window_end !== null && a.window_end !== '');
  if (hasDate && hasWin) return { ok: false, reason: 'bad_target', message: 'Send a target_date or a window (window_start and window_end), not both.' };
  if (hasDate) {
    const d = parseDay(a.target_date);
    return d ? { ok: true, target: { kind: 'date', date: d } } : { ok: false, reason: 'bad_target', message: `target_date must be a real day as YYYY-MM-DD; got "${String(a.target_date)}".` };
  }
  if (hasWin) {
    const f = parseDay(a.window_start);
    const t = parseDay(a.window_end);
    if (!f || !t) return { ok: false, reason: 'bad_target', message: 'A window needs both window_start and window_end as real days (YYYY-MM-DD).' };
    if (f > t) return { ok: false, reason: 'bad_target', message: `The window starts (${f}) after it ends (${t}).` };
    return { ok: true, target: { kind: 'window', from: f, to: t } };
  }
  return { ok: false, reason: 'target_required', message: 'A milestone needs a target: a target_date, or a window (window_start and window_end). A date is the point of it (SOP acce420c).' };
}

/** The last day a target allows. */
export const targetEnd = (m: { target_kind: string; target_date: string | Date | null; window_end: string | Date | null }): string | null =>
  parseDay(m.target_kind === 'window' ? m.window_end : m.target_date);

export type CreateInput = {
  name?: unknown; type?: unknown; gate_id?: unknown; owner?: unknown; target_date?: unknown; window_start?: unknown; window_end?: unknown;
  linked_loops?: unknown; linked_watches?: unknown; proposed_ns?: unknown; proof_condition?: unknown;
};
export type Checked = { name: string; type: MilestoneType; gate_id: string | null; owner: string; target: Target; loops: string[]; watches: string[]; proposed_ns: boolean; proof_condition: string };

const PROOF_MESSAGE = `A milestone states its proof_condition: what has to be on record for it to be met, in ${MIN_PROOF} characters or more.`;
const proofText = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');

const ids = (v: unknown): string[] | null => {
  if (v === undefined || v === null || v === '') return [];
  let a: unknown = v;
  if (typeof v === 'string') {
    try { a = v.trim().startsWith('[') ? JSON.parse(v) : v.split(/[\s,]+/); } catch { return null; }
  }
  if (!Array.isArray(a)) return null;
  return [...new Set(a.map((x) => String(x).trim()).filter(Boolean))];
};

/** Pure: a new milestone's arguments, checked. A pilot gate or external commitment cannot be created without a target and an owner. */
export function checkCreate(i: CreateInput): { ok: true; value: Checked } | Refusal {
  const name = typeof i.name === 'string' ? i.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 5) return { ok: false, reason: 'name_required', message: 'A milestone needs a name of 5 characters or more.' };
  const type = String(i.type ?? '').trim().toLowerCase();
  if (!(TYPES as readonly string[]).includes(type)) return { ok: false, reason: 'bad_type', message: `type is one of ${TYPES.join(', ')}.` };
  const owner = typeof i.owner === 'string' ? i.owner.trim().toUpperCase() : '';
  if (!SLACK_ID.test(owner)) return { ok: false, reason: 'owner_required', message: 'A milestone needs an owner: a Slack user id (U...).' };
  const t = parseTarget(i);
  if (!t.ok) return t;
  if (type === 'pilot_gate' && t.target.kind === 'window') return { ok: false, reason: 'one_date_required', message: 'A pilot gate has one target_date, not a window.' };
  const proof_condition = proofText(i.proof_condition);
  if (proof_condition.length < MIN_PROOF) return { ok: false, reason: 'proof_condition_required', message: PROOF_MESSAGE };
  const loops = ids(i.linked_loops);
  const watches = ids(i.linked_watches);
  if (!loops || !watches) return { ok: false, reason: 'bad_links', message: 'linked_loops and linked_watches are lists of LOOP- and DW- ids.' };
  const badL = loops.filter((x) => !LOOP_ID.test(x));
  const badW = watches.filter((x) => !WATCH_ID.test(x));
  if (badL.length || badW.length) return { ok: false, reason: 'bad_links', message: `Not loop or watch ids: ${[...badL, ...badW].join(', ')}.` };
  let gate_id: string | null = null;
  if (i.gate_id !== undefined && i.gate_id !== null && i.gate_id !== '') {
    gate_id = String(i.gate_id).trim().toUpperCase();
    if (!(GATE_IDS as readonly string[]).includes(gate_id)) return { ok: false, reason: 'bad_gate', message: `gate_id is one of the Income Board gates: ${GATE_IDS.join(', ')}.` };
  }
  return { ok: true, value: { name, type: type as MilestoneType, gate_id, owner, target: t.target, loops, watches, proposed_ns: i.proposed_ns === false ? false : true, proof_condition } };
}

/** Pure: who may change a milestone: Destiny, Jason, or its owner. */
export const mayChange = (requester: string, owner: string): boolean => ADMINS.includes(requester) || (!!owner && requester === owner);

/** What a status change to `next` needs. Pure. `proof` is the answer of proofCheck for met. */
export function checkStatus(
  cur: MilestoneStatus,
  next: MilestoneStatus,
  reason: string | null | undefined,
  proof: { ok: boolean; missing: string[] } | null,
): { ok: true } | Refusal {
  if (!(STATUSES as readonly string[]).includes(next)) return { ok: false, reason: 'bad_status', message: `status is one of ${STATUSES.join(', ')}.` };
  if (cur === next) return { ok: false, reason: 'no_change', message: `It is already ${next}.` };
  const why = (reason ?? '').trim();
  if ((next === 'at_risk' || next === 'dropped' || next === 'missed') && why.length < MIN_REASON) {
    return { ok: false, reason: 'reason_required', message: `${next} needs a reason of ${MIN_REASON} characters or more: what makes it so.` };
  }
  if (next === 'met') {
    if (!proof) return { ok: false, reason: 'proof_required', message: 'met is checked against the linked loops, and none were read.' };
    if (!proof.ok) return { ok: false, reason: 'proof_required', message: `met needs every linked loop Closed with evidence and a proof_type on record. Not yet: ${proof.missing.join('; ')}.` };
  }
  if (cur === 'dropped') return { ok: false, reason: 'dropped_is_final', message: 'A dropped milestone is kept as history and is not reopened; create a new one if it applies again.' };
  return { ok: true };
}

export type LoopRead = { loop_id: string; status: string | null; updated_at: string | Date | null; has_proof: boolean };

/** Pure: met needs every linked loop Closed, each with evidence that carries a proof_type. No linked loop is no proof. */
export function proofCheck(loops: string[], read: LoopRead[]): { ok: boolean; missing: string[] } {
  if (!loops.length) return { ok: false, missing: ['no linked loop to prove it'] };
  const by = new Map(read.map((l) => [l.loop_id, l]));
  const missing: string[] = [];
  for (const id of loops) {
    const l = by.get(id);
    if (!l) missing.push(`${id} not found`);
    else if ((l.status ?? '').toLowerCase() !== 'closed') missing.push(`${id} is ${l.status ?? 'not Closed'}`);
    else if (!l.has_proof) missing.push(`${id} is closed but has no evidence with a proof_type`);
  }
  return { ok: !missing.length, missing };
}

export type Derived = {
  position: 'on_pace' | 'overdue' | 'at_risk' | 'done' | 'ended';
  days_to_target: number | null;
  stalled_loops: string[];
  why: string;
};

const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Pure: on_pace and overdue, derived at read from the stored status, the target and the linked loops. Never stored.
 * A proposed_ns date is carried so a reader never takes it for a calendar fact.
 */
export function derive(m: Pick<Milestone, 'status' | 'target_kind' | 'target_date' | 'window_end' | 'status_reason'>, loops: LoopRead[], today: string): Derived {
  const end = targetEnd(m);
  const days = end ? daysBetween(today, end) : null;
  if (m.status === 'met') return { position: 'done', days_to_target: days, stalled_loops: [], why: 'met: every linked loop closed with proof.' };
  if (m.status === 'dropped' || m.status === 'missed') return { position: 'ended', days_to_target: days, stalled_loops: [], why: `${m.status}${m.status_reason ? `: ${m.status_reason}` : ''}` };
  const stalled = loops
    .filter((l) => (l.status ?? '').toLowerCase() !== 'closed')
    .filter((l) => {
      const u = parseDay(l.updated_at);
      return !u || daysBetween(u, today) >= STALL_DAYS;
    })
    .map((l) => l.loop_id);
  if (days !== null && days < 0) return { position: 'overdue', days_to_target: days, stalled_loops: stalled, why: `the target passed ${-days} day(s) ago without met proof; a person sets missed.` };
  if (m.status === 'at_risk') return { position: 'at_risk', days_to_target: days, stalled_loops: stalled, why: `at risk, set by a person: ${m.status_reason ?? 'no reason on record'}` };
  if (stalled.length) return { position: 'at_risk', days_to_target: days, stalled_loops: stalled, why: `${stalled.length} linked loop(s) with no dated update for ${STALL_DAYS}+ days.` };
  return { position: 'on_pace', days_to_target: days, stalled_loops: [], why: 'no linked loop is stalled and the target has not passed.' };
}

export type Gap = { kind: 'gate_without_milestone' | 'no_owner' | 'no_linked_loop' | 'no_proof_condition'; ref: string; message: string };

/** Pure: the gap list, a view. Every Income Board gate needs a live milestone; a pilot gate or external commitment needs an owner and a linked loop. */
export function gaps(rows: Pick<Milestone, 'milestone_id' | 'name' | 'type' | 'gate_id' | 'owner_slack_id' | 'linked_loops' | 'status' | 'proof_condition'>[], gateIds: readonly string[] = GATE_IDS): Gap[] {
  const live = rows.filter((r) => r.status !== 'dropped');
  const out: Gap[] = [];
  for (const g of gateIds) if (!live.some((r) => r.gate_id === g)) out.push({ kind: 'gate_without_milestone', ref: g, message: `${g} has no milestone. Create one with gate_id ${g}.` });
  for (const r of live) {
    if (!r.proof_condition && r.status !== 'met' && r.status !== 'missed') out.push({ kind: 'no_proof_condition', ref: r.milestone_id, message: `${r.milestone_id} (${r.name}) has no proof condition.` });
    if (r.type === 'runway_deliverable') continue;
    if (!r.owner_slack_id) out.push({ kind: 'no_owner', ref: r.milestone_id, message: `${r.milestone_id} (${r.name}) has no owner.` });
    if (!r.linked_loops.length) out.push({ kind: 'no_linked_loop', ref: r.milestone_id, message: `${r.milestone_id} (${r.name}) has no linked loop.` });
  }
  return out;
}

/* ------------------------------------------------------------------ store */

const COLS = `milestone_id, name, type, gate_id, target_kind, to_char(target_date,'YYYY-MM-DD') AS target_date, to_char(window_start,'YYYY-MM-DD') AS window_start,
  to_char(window_end,'YYYY-MM-DD') AS window_end, owner_slack_id, linked_loops, linked_watches, status, status_reason, proposed_ns, proof_condition, approval_status, created_by, created_at, updated_at, last_checked_at`;

const newId = (): string => `MS-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

async function history(q: Db['query'], id: string, by: string, change: string, from: unknown, to: unknown, reason: string | null, auditId: number | null): Promise<void> {
  await q(`INSERT INTO engine_milestone_history (milestone_id, changed_by, change, from_value, to_value, reason, audit_id) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)`, [id, by, change, JSON.stringify(from ?? null), JSON.stringify(to ?? null), reason, auditId]);
}

/** Reads the linked loops as the dashboard holds them: status, last dated update, and whether evidence with a proof_type is on record. */
export async function readLoops(loopIds: string[], q: Db['query'] = query): Promise<LoopRead[]> {
  if (!loopIds.length) return [];
  const r = await q<{ loop_id: string; status: string | null; updated_at: string | Date | null; has_proof: boolean }>(
    `SELECT l.natural_id AS loop_id, l.fields->>'Status' AS status, l.updated_at,
            EXISTS (SELECT 1 FROM engine_evidence e WHERE e.loop_id = l.natural_id AND e.proof_type IS NOT NULL) AS has_proof
       FROM (SELECT DISTINCT ON (natural_id) natural_id, fields, updated_at FROM engine_loops WHERE natural_id = ANY($1) ORDER BY natural_id, updated_at DESC NULLS LAST, id DESC) l`,
    [loopIds],
  );
  return r.rows;
}

async function heldIds(loops: string[], watches: string[], q: Db['query']): Promise<{ ok: true } | Refusal> {
  if (loops.length) {
    const have = new Set((await q<{ n: string }>(`SELECT DISTINCT natural_id AS n FROM engine_loops WHERE natural_id = ANY($1)`, [loops])).rows.map((r) => r.n));
    const gone = loops.filter((l) => !have.has(l));
    if (gone.length) return { ok: false, reason: 'loop_not_found', message: `No such loop on the dashboard: ${gone.join(', ')}. Nothing was written.` };
  }
  if (watches.length) {
    const have = new Set((await q<{ n: string }>(`SELECT watch_id AS n FROM engine_decision_watches WHERE watch_id = ANY($1)`, [watches])).rows.map((r) => r.n));
    const gone = watches.filter((w) => !have.has(w));
    if (gone.length) return { ok: false, reason: 'watch_not_found', message: `No such decision watch: ${gone.join(', ')}. Nothing was written.` };
  }
  return { ok: true };
}

export async function get(id: string, q: Db['query'] = query): Promise<Milestone | null> {
  const r = await q<Milestone>(`SELECT ${COLS} FROM engine_milestones WHERE milestone_id = $1`, [id.trim()]);
  return r.rows[0] ?? null;
}

export async function create(
  a: { checked: Checked; by: string; auditId: number | null },
  db: Db | null = null,
): Promise<{ ok: true; milestone: Milestone } | Refusal> {
  const q = db ? db.query.bind(db) : query;
  const c = a.checked;
  if (!mayChange(a.by, c.owner)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny, Jason or the milestone\'s own owner can create it.' };
  const same = await q<{ milestone_id: string; status: string }>(`SELECT milestone_id, status FROM engine_milestones WHERE lower(name) = lower($1) LIMIT 1`, [c.name]);
  if (same.rows[0]) return { ok: false, reason: 'possible_duplicate', message: `${same.rows[0].milestone_id} already carries this name (${same.rows[0].status}). Update it instead; a dropped one is not recreated.` };
  if (c.gate_id) {
    const g = await q<{ milestone_id: string }>(`SELECT milestone_id FROM engine_milestones WHERE gate_id = $1 AND status <> 'dropped' LIMIT 1`, [c.gate_id]);
    if (g.rows[0]) return { ok: false, reason: 'gate_taken', message: `${g.rows[0].milestone_id} already stands for ${c.gate_id}.` };
  }
  const held = await heldIds(c.loops, c.watches, q);
  if (!held.ok) return held;
  const id = newId();
  const t = c.target;
  await q(
    `INSERT INTO engine_milestones (milestone_id, name, type, gate_id, target_kind, target_date, window_start, window_end, owner_slack_id, linked_loops, linked_watches, status, proposed_ns, created_by, proof_condition)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'planned',$12,$13,$14)`,
    [id, c.name, c.type, c.gate_id, t.kind, t.kind === 'date' ? t.date : null, t.kind === 'window' ? t.from : null, t.kind === 'window' ? t.to : null, c.owner, c.loops, c.watches, c.proposed_ns, a.by, c.proof_condition],
  );
  await history(q, id, a.by, 'created', null, { name: c.name, type: c.type, target: t, owner: c.owner, loops: c.loops, proposed_ns: c.proposed_ns, proof_condition: c.proof_condition, status: 'planned' }, null, a.auditId);
  const m = await get(id, q);
  return m ? { ok: true, milestone: m } : { ok: false, reason: 'read_back_failed', message: `${id} was written but could not be read back.` };
}

export type UpdateInput = {
  milestone_id: string; by: string; auditId: number | null;
  status?: unknown; reason?: unknown; name?: unknown; owner?: unknown; proposed_ns?: unknown; proof_condition?: unknown;
  target_date?: unknown; window_start?: unknown; window_end?: unknown;
};

/** Changes a milestone. Every change is one history line; a changed target is a slip and keeps its reason. */
export async function update(a: UpdateInput, db: Db | null = null): Promise<{ ok: true; milestone: Milestone; changes: string[] } | Refusal> {
  const q = db ? db.query.bind(db) : query;
  const cur = await get(a.milestone_id, q);
  if (!cur) return { ok: false, reason: 'not_found', message: `No milestone ${a.milestone_id}.` };
  if (!mayChange(a.by, cur.owner_slack_id)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny, Jason or the milestone\'s owner can change it.' };
  if (cur.status === 'dropped') return { ok: false, reason: 'dropped_is_final', message: 'A dropped milestone is kept as history and is not changed.' };
  const reason = typeof a.reason === 'string' ? a.reason.trim() : '';
  const changes: string[] = [];
  const sets: string[] = [];
  const vals: unknown[] = [a.milestone_id];
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  const pending: Array<[string, unknown, unknown, string | null]> = [];

  const nextStatus = String(a.status ?? '').trim().toLowerCase();
  if (a.proof_condition !== undefined && a.proof_condition !== null && a.proof_condition !== '') {
    const p = proofText(a.proof_condition);
    if (p.length < MIN_PROOF) return { ok: false, reason: 'proof_condition_required', message: PROOF_MESSAGE };
    if (p !== cur.proof_condition) {
      set('proof_condition', p);
      pending.push(['proof_condition', cur.proof_condition, p, reason || null]);
      changes.push('proof condition');
    }
  } else if (!cur.proof_condition && nextStatus !== 'missed' && nextStatus !== 'dropped') {
    return { ok: false, reason: 'proof_condition_required', message: `${a.milestone_id} has no proof condition yet; send proof_condition with this change. ${PROOF_MESSAGE}` };
  }

  const hasTarget = ['target_date', 'window_start', 'window_end'].some((k) => (a as Record<string, unknown>)[k] !== undefined && (a as Record<string, unknown>)[k] !== null && (a as Record<string, unknown>)[k] !== '');
  if (hasTarget) {
    const t = parseTarget(a);
    if (!t.ok) return t;
    if (cur.type === 'pilot_gate' && t.target.kind === 'window') return { ok: false, reason: 'one_date_required', message: 'A pilot gate has one target_date, not a window.' };
    const before: Target = cur.target_kind === 'window' ? { kind: 'window', from: cur.window_start as string, to: cur.window_end as string } : { kind: 'date', date: cur.target_date as string };
    if (JSON.stringify(before) !== JSON.stringify(t.target)) {
      if (reason.length < MIN_REASON) return { ok: false, reason: 'reason_required', message: `A changed target is a slip and is kept in date history with its reason; send a reason of ${MIN_REASON} characters or more.` };
      set('target_kind', t.target.kind);
      set('target_date', t.target.kind === 'date' ? t.target.date : null);
      set('window_start', t.target.kind === 'window' ? t.target.from : null);
      set('window_end', t.target.kind === 'window' ? t.target.to : null);
      const was = targetEnd(cur);
      const now = t.target.kind === 'window' ? t.target.to : t.target.date;
      pending.push(['target', before, t.target, reason]);
      changes.push(`target ${was ?? '?'} -> ${now}${was && now > was ? ' (a slip)' : ''}`);
    }
  }
  if (a.status !== undefined && a.status !== null && a.status !== '') {
    const next = String(a.status).trim().toLowerCase() as MilestoneStatus;
    const proof = next === 'met' ? proofCheck(cur.linked_loops, await readLoops(cur.linked_loops, q)) : null;
    const ok = checkStatus(cur.status, next, reason, proof);
    if (!ok.ok) return ok;
    set('status', next);
    set('status_reason', next === 'planned' || next === 'met' ? null : reason);
    pending.push(['status', cur.status, next, reason || null]);
    changes.push(`status ${cur.status} -> ${next}`);
  }
  if (typeof a.name === 'string' && a.name.trim() && a.name.trim() !== cur.name) {
    if (a.name.trim().length < 5) return { ok: false, reason: 'name_required', message: 'A milestone needs a name of 5 characters or more.' };
    set('name', a.name.trim());
    pending.push(['name', cur.name, a.name.trim(), reason || null]);
    changes.push('name');
  }
  if (typeof a.owner === 'string' && a.owner.trim()) {
    const o = a.owner.trim().toUpperCase();
    if (!SLACK_ID.test(o)) return { ok: false, reason: 'owner_required', message: 'owner is a Slack user id (U...).' };
    if (o !== cur.owner_slack_id) {
      set('owner_slack_id', o);
      pending.push(['owner', cur.owner_slack_id, o, reason || null]);
      changes.push(`owner -> ${o}`);
    }
  }
  if (typeof a.proposed_ns === 'boolean' && a.proposed_ns !== cur.proposed_ns) {
    if (a.proposed_ns === false && !ADMINS.includes(a.by) && a.by !== cur.owner_slack_id) return { ok: false, reason: 'not_permitted', message: 'Only a person who can change the milestone confirms its date.' };
    set('proposed_ns', a.proposed_ns);
    pending.push(['proposed_ns', cur.proposed_ns, a.proposed_ns, reason || null]);
    changes.push(a.proposed_ns ? 'date marked proposed' : 'date confirmed by a person');
  }
  if (!sets.length) return { ok: false, reason: 'no_change', message: 'Nothing to change: send a status, a target, a name, an owner, a proof_condition or proposed_ns that differs from what is on record.' };
  sets.push(`last_checked_at = now()`, `updated_at = now()`);
  await q(`UPDATE engine_milestones SET ${sets.join(', ')} WHERE milestone_id = $1`, vals);
  for (const [change, from, to, why] of pending) await history(q, a.milestone_id, a.by, change, from, to, why, a.auditId);
  const m = await get(a.milestone_id, q);
  return m ? { ok: true, milestone: m, changes } : { ok: false, reason: 'read_back_failed', message: 'Written but not read back.' };
}

/** Adds or removes one loop or decision watch on a milestone. Each id is checked held; the change is a history line. */
export async function link(
  a: { milestone_id: string; id: string; action: 'add' | 'remove'; by: string; auditId: number | null; reason?: string | null },
  db: Db | null = null,
): Promise<{ ok: true; milestone: Milestone } | Refusal> {
  const q = db ? db.query.bind(db) : query;
  const cur = await get(a.milestone_id, q);
  if (!cur) return { ok: false, reason: 'not_found', message: `No milestone ${a.milestone_id}.` };
  if (!mayChange(a.by, cur.owner_slack_id)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny, Jason or the milestone\'s owner can link to it.' };
  if (cur.status === 'dropped') return { ok: false, reason: 'dropped_is_final', message: 'A dropped milestone is not changed.' };
  const id = a.id.trim();
  const isLoop = LOOP_ID.test(id);
  const isWatch = WATCH_ID.test(id);
  if (!isLoop && !isWatch) return { ok: false, reason: 'bad_links', message: `"${id}" is not a LOOP- or DW- id.` };
  const col = isLoop ? 'linked_loops' : 'linked_watches';
  const have = isLoop ? cur.linked_loops : cur.linked_watches;
  if (a.action === 'add') {
    if (have.includes(id)) return { ok: false, reason: 'no_change', message: `${id} is already linked.` };
    const held = await heldIds(isLoop ? [id] : [], isWatch ? [id] : [], q);
    if (!held.ok) return held;
    await q(`UPDATE engine_milestones SET ${col} = array_append(${col}, $2), updated_at = now() WHERE milestone_id = $1`, [a.milestone_id, id]);
  } else {
    if (!have.includes(id)) return { ok: false, reason: 'no_change', message: `${id} is not linked.` };
    if ((a.reason ?? '').trim().length < MIN_REASON) return { ok: false, reason: 'reason_required', message: `Taking a link off needs a reason of ${MIN_REASON} characters or more.` };
    await q(`UPDATE engine_milestones SET ${col} = array_remove(${col}, $2), updated_at = now() WHERE milestone_id = $1`, [a.milestone_id, id]);
  }
  await history(q, a.milestone_id, a.by, a.action === 'add' ? 'link_added' : 'link_removed', null, id, (a.reason ?? '').trim() || null, a.auditId);
  const m = await get(a.milestone_id, q);
  return m ? { ok: true, milestone: m } : { ok: false, reason: 'read_back_failed', message: 'Written but not read back.' };
}

/** Why a milestone cannot stand for a P1 loop, or null when it can. Pure. */
export function cannotStand(m: Pick<Milestone, 'milestone_id' | 'status' | 'owner_slack_id' | 'proof_condition' | 'target_kind' | 'target_date' | 'window_end'>): string | null {
  if (m.status === 'missed' || m.status === 'dropped') return `${m.milestone_id} is ${m.status}`;
  if (!m.owner_slack_id) return `${m.milestone_id} has no owner`;
  if (!targetEnd(m)) return `${m.milestone_id} has no date`;
  if (!m.proof_condition) return `${m.milestone_id} has no proof condition`;
  return null;
}

/** Every milestone a loop is linked to. */
export async function forLoop(loopId: string, q: Db['query'] = query): Promise<Milestone[]> {
  return (await q<Milestone>(`SELECT ${COLS} FROM engine_milestones WHERE $1 = ANY(linked_loops) ORDER BY created_at`, [loopId])).rows;
}

/**
 * Ties a P1 loop to the milestone it was opened or changed under. The write that names the milestone is what is
 * permitted, by the loop's own rule, so this does not ask for the milestone owner's yes. Already linked is fine.
 */
export async function attachLoop(a: { milestone_id: string; loop_id: string; by: string; auditId: number | null }, db: Db | null = null): Promise<{ ok: true; added: boolean } | Refusal> {
  const q = db ? db.query.bind(db) : query;
  const r = await q(`UPDATE engine_milestones SET linked_loops = array_append(linked_loops, $2), updated_at = now() WHERE milestone_id = $1 AND status NOT IN ('missed','dropped') AND NOT ($2 = ANY(linked_loops))`, [a.milestone_id, a.loop_id]);
  if (r.rowCount) {
    await history(q, a.milestone_id, a.by, 'link_added', null, a.loop_id, 'the P1 loop named this milestone', a.auditId);
    return { ok: true, added: true };
  }
  const cur = await get(a.milestone_id, q);
  if (cur?.linked_loops.includes(a.loop_id)) return { ok: true, added: false };
  return { ok: false, reason: 'milestone_not_live', message: `${a.milestone_id} is not a live milestone, so ${a.loop_id} was not linked to it.` };
}

export type Listed = Milestone & { derived: Derived; target: string; history?: unknown[] };

/** Lists milestones, pilot gates first then by the date they are due, each with its derived position; the gap list rides along. */
export async function list(
  f: { status?: string | null; type?: string | null; id?: string | null; include_ended?: boolean; with_history?: boolean } = {},
  q: Db['query'] = query,
  today: string = new Date().toISOString().slice(0, 10),
): Promise<{ ok: true; today: string; total: number; milestones: Listed[]; gaps: Gap[]; note: string }> {
  const all = (await q<Milestone>(`SELECT ${COLS} FROM engine_milestones ORDER BY created_at`)).rows;
  let rows = all;
  if (f.id) rows = rows.filter((r) => r.milestone_id === f.id);
  if (f.status) rows = rows.filter((r) => r.status === f.status);
  if (f.type) rows = rows.filter((r) => r.type === f.type);
  if (!f.include_ended && !f.id && !f.status) rows = rows.filter((r) => r.status !== 'dropped' && r.status !== 'met' && r.status !== 'missed');
  const loopIds = [...new Set(rows.flatMap((r) => r.linked_loops))];
  const read = await readLoops(loopIds, q);
  const by = new Map(read.map((l) => [l.loop_id, l]));
  const rank = (t: string) => (t === 'pilot_gate' ? 0 : t === 'external_commitment' ? 1 : 2);
  const out: Listed[] = rows
    .map((r) => ({
      ...r,
      target: r.target_kind === 'window' ? `${r.window_start} to ${r.window_end}` : `${r.target_date}`,
      derived: derive(r, r.linked_loops.map((id) => by.get(id) ?? { loop_id: id, status: null, updated_at: null, has_proof: false }), today),
    }))
    .sort((x, y) => rank(x.type) - rank(y.type) || (targetEnd(x) ?? '9').localeCompare(targetEnd(y) ?? '9'));
  if (f.with_history && f.id && out[0]) {
    const h = await q(`SELECT at, changed_by, change, from_value, to_value, reason, audit_id FROM engine_milestone_history WHERE milestone_id = $1 ORDER BY id`, [f.id]);
    out[0].history = h.rows;
  }
  return {
    ok: true,
    today,
    total: out.length,
    milestones: out,
    gaps: gaps(all),
    note: 'on_pace and overdue are derived now from the target and the linked loops, never stored. A milestone with proposed_ns true carries a proposed date, not a calendar fact.',
  };
}
