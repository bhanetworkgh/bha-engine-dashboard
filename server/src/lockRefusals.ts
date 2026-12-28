/**
 * Lock refusals, found by one name and by loop (RE-3 on LOOP-1798464092199-8CVV; Jason on
 * LOOP-1798309080887-OQEJ, 28 Dec 2026). A read over records already held: the Genie L0 refusals
 * (`genie_l0_blocked`) and the writes held because no model could check them (`intent_write_*`).
 * Nothing is written and no existing event changes its meaning.
 *
 * Rules held here:
 *   - A forced or test row is labelled test_forced and never counted as live.
 *   - What a record does not say is 'not_recorded', never guessed.
 *   - No Slack user id is returned, only a short hash, and no write arguments.
 */
import { createHash } from 'node:crypto';
import { query } from './pg';

export const SH1_LOOP = 'LOOP-1798309080887-OQEJ';
export const L0_LOOP = 'LOOP-1796999749131-8KZ0';
export const ALIAS = 'lock_refusal';

export type LockType = 'autonomy_l0' | 'intent_check_unavailable';

export const CODE_MAP: ReadonlyArray<{ lock_type: LockType; loops: string[]; repo: string; file: string; function: string; test: string }> = [
  { lock_type: 'autonomy_l0', loops: [L0_LOOP, SH1_LOOP], repo: 'bhanetworkgh/genie', file: 'src/mcp/autonomyGate.ts', function: 'verdictFor', test: 'the autonomy gate unit tests in genie' },
  { lock_type: 'intent_check_unavailable', loops: [SH1_LOOP], repo: 'bhanetworkgh/bha-engine-dashboard', file: 'server/src/intentCheck.ts and server/src/writeReplay.ts', function: 'gate, hold, sweep', test: 'npm run test:intent-provider-outage' },
];

const HELD_EVENTS = ['intent_write_held', 'intent_write_replayed', 'intent_write_refused', 'intent_write_stale', 'intent_write_expired', 'intent_write_failed'];

export interface EventRow { id: number; event_type: string; at: string; subject_id: string; actor: string | null; detail: Record<string, unknown> | null }
export interface HeldRow { retry_id: string; check_id: string | null; incident_id: string | null; status: string; agent: string; tool: string }

export interface Refusal {
  event_id: number; event_type: string; at: string; loop_ids: string[]; lock_type: LockType;
  origin: string; proof_type: string; agent: string; tool: string;
  reason_code: string; requester_ref: string | null; check_id: string | null; retry_id: string | null; incident_id: string | null; status: string | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const ref = (actor: string | null): string | null => (actor && /^U[A-Z0-9]{6,}$/.test(actor) ? createHash('sha256').update(actor).digest('hex').slice(0, 12) : null);

/** One stored event as one lock refusal. Pure. */
export function refusalOf(e: EventRow, held?: HeldRow): Refusal {
  const d = e.detail ?? {};
  const l0 = e.event_type === 'genie_l0_blocked';
  const lock: LockType = l0 ? 'autonomy_l0' : 'intent_check_unavailable';
  const forced = d.test === true || d.test_forced === true || d.proof_type === 'test_forced';
  // A held write is only written when a real call could not be checked. An L0 refusal does not say whether
  // somebody asked for the call on purpose to prove the lock, so that stays not_recorded.
  const origin = forced ? 'forced_test' : text(d.origin) ?? (l0 ? 'not_recorded' : 'natural');
  const proof = forced ? 'test_forced' : text(d.proof_type) ?? (l0 ? 'not_recorded' : 'live_natural');
  return {
    event_id: e.id, event_type: e.event_type, at: e.at,
    loop_ids: CODE_MAP.find((c) => c.lock_type === lock)!.loops,
    lock_type: lock, origin, proof_type: proof,
    agent: l0 ? 'genie' : text(d.agent) ?? held?.agent ?? 'not_recorded',
    tool: (l0 ? text(d.tool) : text(d.tool) ?? held?.tool) ?? 'not_recorded',
    reason_code: l0 ? 'autonomy_l0' : e.event_type === 'intent_write_held' ? 'intent_check_unavailable' : e.event_type.replace('intent_write_', 'held_write_'),
    requester_ref: l0 ? ref(e.actor) : null,
    check_id: held?.check_id ?? text(d.check_id), retry_id: l0 ? null : e.subject_id,
    incident_id: held?.incident_id ?? null, status: held?.status ?? null,
  };
}

/** Every lock refusal in the window, newest first, narrowed to one loop when named. */
export async function read(since: string, loopId: string | null): Promise<{ refusals: Refusal[]; live: number; intent_checks: unknown[] }> {
  const events = await query<EventRow>(
    `SELECT id::int AS id, event_type, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, subject_id, actor, detail
       FROM engine_events WHERE at > $1 AND event_type = ANY($2) ORDER BY at DESC, id DESC`,
    [since, ['genie_l0_blocked', ...HELD_EVENTS]],
  );
  const ids = [...new Set(events.rows.filter((e) => e.event_type !== 'genie_l0_blocked').map((e) => e.subject_id))];
  const held = ids.length
    ? (await query<HeldRow>(`SELECT retry_id, check_id, incident_id, status, agent, tool FROM engine_write_retries WHERE retry_id = ANY($1)`, [ids])).rows
    : [];
  const byId = new Map(held.map((h) => [h.retry_id, h]));
  const all = events.rows.map((e) => refusalOf(e, byId.get(e.subject_id)));
  const refusals = loopId ? all.filter((r) => r.loop_ids.includes(loopId)) : all;
  // Day by day, how often the check ran and what it said, so an outage is visible beside the refusals.
  const checks = await query(
    `SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*)::int AS checks,
            count(*) FILTER (WHERE verdict = 'match')::int AS match,
            count(*) FILTER (WHERE verdict = 'mismatch')::int AS mismatch,
            count(*) FILTER (WHERE verdict = 'unchecked')::int AS unchecked
       FROM engine_intent_checks WHERE at > $1 GROUP BY 1 ORDER BY 1 DESC LIMIT 14`,
    [since],
  );
  return { refusals, live: refusals.filter((r) => r.proof_type === 'live_natural').length, intent_checks: checks.rows };
}
