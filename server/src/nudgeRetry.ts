/**
 * The nudge-lane retry (11 Dec 2026, Destiny; VR1E, Jason in #workflow-logs-kavin 1796998879.476329).
 *
 * A send_nudge that fails on a transient Slack error is saved as a retry record and replayed by a scheduled
 * sweep, bounded and traced. Nobody says "I will retry" without a saved record and its id.
 *
 * Rules held here:
 *   - Only send_nudge is ever replayed (ALLOWLIST). Nothing else is saved.
 *   - Only a transient Slack error is saved (TRANSIENT). A guard refusal, an intent-check refusal, an approval
 *     wait or any other failure is never saved and never replayed.
 *   - At most MAX_RETRIES replays per record, with backoff (BACKOFF_MIN). Then it is still_requires_human.
 *   - The intent check is run again on every replay (intentCheck.gate); a refusal ends the record.
 *   - The Pilot 1 guardrail of the nudge sweep holds here too: no automatic DM to Jegan or Kavin, none naming H9KF/L4WA.
 *   - One trace row per attempt: healed_on_its_own, still_requires_human or requeued, with the reason.
 */
import { randomUUID } from 'node:crypto';
import { query } from './pg';
import * as engineEvents from './engineEvents';
import { guardrailReason } from './nudgeSweep';

export const ALLOWLIST: readonly string[] = ['send_nudge'];
/** Slack errors that clear on their own. Anything else needs a person. */
export const TRANSIENT: readonly string[] = ['ratelimited', 'rate_limited', 'internal_error', 'service_unavailable', 'request_timeout', 'fatal_error', 'timeout', 'fetch_failed'];
export const MAX_RETRIES = 2;
/** Minutes to wait before replay 1 and replay 2. */
export const BACKOFF_MIN: readonly number[] = [2, 10];

type Args = Record<string, unknown>;
export interface SendResult { recipient?: string; user_id?: string; role?: string; ok?: boolean; error?: string }

export function isTransient(error: string | undefined | null): boolean {
  const e = String(error ?? '').toLowerCase().trim();
  return !!e && TRANSIENT.some((t) => e === t || e.startsWith(`${t}:`) || e.includes(`'${t}'`));
}

/**
 * What to save for a send_nudge answer, or null. Pure. Only failed DMs whose error is transient are kept;
 * a call with any other failure keeps just its transient ones, and an approval wait or guard refusal saves nothing.
 */
export function plan(tool: string, args: Args, answer: Record<string, unknown>): { args: Args; error: string } | null {
  if (!ALLOWLIST.includes(tool)) return null;
  if (answer.ok === true || answer.reason !== 'slack_refused') return null;
  const results = Array.isArray(answer.results) ? (answer.results as SendResult[]) : [];
  const failed = results.filter((r) => r.ok === false && r.user_id && isTransient(r.error));
  if (!failed.length) return null;
  const to = [...new Set(failed.filter((r) => r.role === 'recipient').map((r) => String(r.user_id)))];
  const cc = [...new Set(failed.filter((r) => r.role !== 'recipient').map((r) => String(r.user_id)))];
  const next: Args = { ...args, recipients: to.length ? to : cc };
  if (to.length && cc.length) next.cc = cc; else delete next.cc;
  return { args: next, error: [...new Set(failed.map((r) => String(r.error)))].join(', ') };
}

/** When replay number `attempt` (1-based) is due, from `from`. */
export function dueAt(attempt: number, from: Date): Date {
  return new Date(from.getTime() + (BACKOFF_MIN[Math.min(attempt, BACKOFF_MIN.length) - 1] ?? 10) * 60_000);
}

/** Save a retry record for a failed send_nudge. Never throws; returns its id or null. */
export async function capture(input: { tool: string; agent: string; args: Args; answer: Record<string, unknown>; auditId?: number | null }): Promise<string | null> {
  try {
    const p = plan(input.tool, input.args, input.answer);
    if (!p) return null;
    const id = `NR-${Date.now()}-${randomUUID().slice(0, 4).toUpperCase()}`;
    await query(
      `INSERT INTO engine_nudge_retries (retry_id, tool, agent, args, original_audit_id, error, status, attempts, next_attempt_at)
       VALUES ($1,$2,$3,$4,$5,$6,'queued',0,$7)`,
      [id, input.tool, input.agent, JSON.stringify(p.args), input.auditId ?? null, p.error, dueAt(1, new Date())],
    );
    await engineEvents.record({ event_type: 'nudge_retry_saved', at: new Date().toISOString(), subject_id: id, lane: 'GENIE', actor: input.agent, source_ref: null, detail: { error: p.error, recipients: p.args.recipients } }).catch(() => undefined);
    return id;
  } catch (e) {
    console.error('[nudge-retry] could not save a retry record', e);
    return null;
  }
}

export interface Replayer {
  /** Re-run the intent check; a refusal ends the record. */
  gate: (agent: string, args: Args) => Promise<{ refusal: Record<string, unknown> | null; args: Args }>;
  /** Make the send. */
  send: (agent: string, args: Args) => Promise<Record<string, unknown>>;
}

interface Row { retry_id: string; agent: string; args: Args; attempts: number; error: string }

async function trace(r: Row, attempt: number, outcome: string, reason: string, verdict: string | null, detail?: unknown): Promise<void> {
  await query(`INSERT INTO engine_nudge_retry_attempts (retry_id, attempt, outcome, reason, intent_check_verdict, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [r.retry_id, attempt, outcome, reason, verdict, detail === undefined ? null : JSON.stringify(detail)]);
}

async function close(r: Row, status: 'healed_on_its_own' | 'still_requires_human', reason: string): Promise<void> {
  await query(`UPDATE engine_nudge_retries SET status = $2, reason = $3, closed_at = now(), next_attempt_at = NULL WHERE retry_id = $1`, [r.retry_id, status, reason]);
  await engineEvents.record({ event_type: `nudge_retry_${status}`, at: new Date().toISOString(), subject_id: r.retry_id, lane: 'GENIE', actor: 'nudge-retry', source_ref: null, detail: { reason, attempts: r.attempts } }).catch(() => undefined);
}

/** One sweep: replay every due record once. Returns what each did. */
export async function sweep(rep: Replayer, now = new Date()): Promise<Array<{ retry_id: string; outcome: string; reason: string }>> {
  const claimed = await query<Row>(
    `UPDATE engine_nudge_retries SET status = 'replaying', attempts = attempts + 1
      WHERE retry_id IN (SELECT retry_id FROM engine_nudge_retries WHERE status = 'queued' AND next_attempt_at <= $1 ORDER BY next_attempt_at LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING retry_id, agent, args, attempts, error`,
    [now],
  );
  const out: Array<{ retry_id: string; outcome: string; reason: string }> = [];
  for (const r of claimed.rows) {
    const done = async (outcome: 'healed_on_its_own' | 'still_requires_human', reason: string, verdict: string | null, detail?: unknown) => {
      await trace(r, r.attempts, outcome, reason, verdict, detail);
      await close(r, outcome, reason);
      out.push({ retry_id: r.retry_id, outcome, reason });
    };
    try {
      const held = guardrailReason({ recipient_slack_id: String((r.args.recipients as string[] | undefined)?.[0] ?? ''), escalation_target: '', loop_ids: Array.isArray(r.args.loop_ids) ? (r.args.loop_ids as string[]) : [] });
      if (held) { await done('still_requires_human', `held by the Pilot 1 guardrail: ${held}`, null); continue; }
      const g = await rep.gate(r.agent, r.args);
      if (g.refusal) { await done('still_requires_human', `intent check refused the replay: ${String(g.refusal.reason)}`, String(g.refusal.reason), g.refusal); continue; }
      const answer = await rep.send(r.agent, g.args);
      if (answer.ok === true) { await done('healed_on_its_own', 'the replay was delivered', 'match', { audit_id: answer.audit_id }); continue; }
      const next = plan('send_nudge', r.args, answer);
      if (next && r.attempts < MAX_RETRIES) {
        await trace(r, r.attempts, 'requeued', `still transient: ${next.error}`, 'match', { audit_id: answer.audit_id });
        await query(`UPDATE engine_nudge_retries SET status = 'queued', args = $2, error = $3, next_attempt_at = $4 WHERE retry_id = $1`, [r.retry_id, JSON.stringify(next.args), next.error, dueAt(r.attempts + 1, now)]);
        out.push({ retry_id: r.retry_id, outcome: 'requeued', reason: next.error });
        continue;
      }
      await done('still_requires_human', next ? `still failing after ${r.attempts} replays: ${next.error}` : `the replay failed on a non-transient error: ${String(answer.message ?? answer.reason ?? 'unknown')}`, 'match', { audit_id: answer.audit_id });
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      await trace(r, r.attempts, 'still_requires_human', `the sweep itself failed: ${m}`, null).catch(() => undefined);
      await close(r, 'still_requires_human', `the sweep itself failed: ${m}`).catch(() => undefined);
      out.push({ retry_id: r.retry_id, outcome: 'still_requires_human', reason: m });
    }
  }
  return out;
}

/** Records with their traces, newest first, and the two counts the lane is judged by. */
export async function read(limit = 50): Promise<Record<string, unknown>> {
  const rows = await query<Record<string, unknown>>(
    `SELECT r.retry_id, r.agent, r.status, r.attempts, r.error, r.reason, r.incident_id, r.created_at, r.closed_at, r.next_attempt_at,
            COALESCE((SELECT json_agg(json_build_object('attempt', a.attempt, 'at', a.at, 'outcome', a.outcome, 'reason', a.reason, 'intent_check', a.intent_check_verdict) ORDER BY a.id) FROM engine_nudge_retry_attempts a WHERE a.retry_id = r.retry_id), '[]'::json) AS trace
       FROM engine_nudge_retries r ORDER BY r.created_at DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 200)]);
  const c = await query<{ status: string; n: string }>(`SELECT status, count(*)::text n FROM engine_nudge_retries GROUP BY status`);
  const counts: Record<string, number> = { queued: 0, replaying: 0, healed_on_its_own: 0, still_requires_human: 0 };
  for (const r of c.rows) counts[r.status] = Number(r.n);
  return { counts, records: rows.rows, rule: { allowlist: ALLOWLIST, transient: TRANSIENT, max_retries: MAX_RETRIES, backoff_minutes: BACKOFF_MIN } };
}
