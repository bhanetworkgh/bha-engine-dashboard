/**
 * Codex self-heal, K1 and K2 (16 Dec 2026, Destiny — LOOP-1797426292773-4BEE; SOP d4db78f8 "Self-Heal Pattern: Codex
 * Save Failed After AI Review"). A Codex write that failed AFTER the AI review, for a known infrastructure reason, is
 * replayed from the review output the caller preserved, with no human, and a person only sees what is ambiguous.
 *
 *   K1  HTTP 401 or 403, or "dashboard key missing / wrong".   Needs the read-only key probe to pass first.
 *   K2  a transient 5xx or a timeout, retry budget not spent.
 *   Anything else (400, 404, 409, 422, unclassified) does not match: no replay, escalate with the trace.
 *
 * The replay writes the Codex row only (the same `engineWrite.postRecord` the route uses). It never re-runs the AI
 * review, never approves, never touches pay, never closes the log. `classify`, `contentHash` and `decide` are pure;
 * `run` is the one function with effects. Numbers live in RULE and nowhere else.
 */
import { createHash } from 'node:crypto';
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import * as evidence from './evidence';
import * as slack from './slack';
import * as genieSlack from './genieSlack';

export const RULE = {
  /** SOP: retry budget 3 attempts. */
  max_attempts: 3,
  /** SOP: three probe passes, 60 s apart. The caller (n8n Wait nodes) spaces them; the server requires all three. */
  probe_passes: 3,
  probe_gap_s: 60,
  destiny: 'U0AEW3TBYH1',
  /** Where ambiguous cases go for the architect (Genie), with the trace. */
  escalation_channel: process.env.SELF_HEALING_CHANNEL || 'C0C3AGDQWDS',
} as const;

export type Class = 'K1' | 'K2';

export interface Failure { status?: number | null; message?: string | null }

/** K1 / K2 or null. A 400, 404, 409 or 422 never matches, whatever the message says. */
export function classify(f: Failure): Class | null {
  const s = typeof f.status === 'number' ? f.status : null;
  const m = String(f.message ?? '').toLowerCase();
  if (s === 400 || s === 404 || s === 409 || s === 422) return null;
  if (s === 401 || s === 403) return 'K1';
  if (s !== null && s >= 500 && s <= 599) return 'K2';
  if (s === null || s === 0) {
    if (/dashboard key (is )?(missing|wrong|not set)|x-dashboard-key|unauthori[sz]ed|forbidden/.test(m)) return 'K1';
    if (/timed? ?out|timeout|etimedout|econnreset|econnrefused|socket hang up|bad gateway|service unavailable|gateway time/.test(m)) return 'K2';
  }
  return null;
}

/** Stable hash of the fields a replay would write, key order and the replay's own bookkeeping left out. */
export function contentHash(fields: Record<string, unknown>): string {
  const skip = new Set(['Self Healed', 'Self Heal Run', 'Self Heal Attempts']);
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().filter((k) => !skip.has(k)).map((k) => [k, canon((v as Record<string, unknown>)[k])]))
      : v;
  return createHash('sha256').update(JSON.stringify(canon(fields))).digest('hex');
}

export interface DecideInput {
  klass: Class | null;
  attempts_used: number;
  /** K1 only: the three probe results. */
  probe: boolean[] | null;
  review_at: string | null;
  transcript_at: string | null;
  existing: { hash: string; pending: boolean } | null;
  payload_hash: string;
  log_pending: boolean;
}
export type Decision =
  | { action: 'replay'; reason: string }
  | { action: 'noop_success'; reason: string }
  | { action: 'stop'; reason: string; code: string };

/** SOP: when to replay, when it is already done, and the safety stops. */
export function decide(i: DecideInput): Decision {
  if (!i.klass) return { action: 'stop', code: 'class_outside_k1_k2', reason: 'The failure is not a K1 (401/403 or key missing) or K2 (transient 5xx or timeout) case, so nothing is replayed.' };
  if (!i.review_at) return { action: 'stop', code: 'review_missing', reason: 'No preserved AI review output with a timestamp, so there is nothing safe to replay.' };
  const r = Date.parse(i.review_at), t = i.transcript_at ? Date.parse(i.transcript_at) : NaN;
  if (Number.isNaN(r) || (!Number.isNaN(t) && r < t)) return { action: 'stop', code: 'review_older_than_transcript', reason: 'The review output is older than the transcript, so it was not made from this log.' };
  if (i.existing) {
    if (i.existing.hash === i.payload_hash) return { action: 'noop_success', reason: 'A Codex row for this Submission ID already holds exactly this content, so the write already landed.' };
    return { action: 'stop', code: 'row_exists_different', reason: 'A Codex row for this Submission ID exists with different content. Replaying would overwrite it.' };
  }
  if (!i.log_pending) return { action: 'stop', code: 'log_not_pending', reason: 'The log is no longer pending approval, so replay is not allowed.' };
  if (i.attempts_used >= RULE.max_attempts) return { action: 'stop', code: 'budget_spent', reason: `The retry budget of ${RULE.max_attempts} attempts is spent.` };
  if (i.klass === 'K1') {
    const p = i.probe ?? [];
    if (p.length < RULE.probe_passes || !p.slice(0, RULE.probe_passes).every((x) => x === true)) return { action: 'stop', code: 'probe_failing', reason: `The read-only key probe did not pass ${RULE.probe_passes} times in a row, so the key is still wrong.` };
  }
  return { action: 'replay', reason: `${i.klass} failure, review output preserved, no conflicting row, ${RULE.max_attempts - i.attempts_used} attempt(s) left.` };
}

export interface RunInput {
  submission_id: string;
  fields: Record<string, unknown>;
  failure: Failure;
  failed_run?: string | null;
  review_at?: string | null;
  transcript_at?: string | null;
  probe?: boolean[] | null;
  builder_user_id?: string | null;
  loop_id?: string | null;
  dry_run?: boolean;
}

export interface RunResult {
  ok: boolean;
  outcome: 'replayed' | 'noop_success' | 'stopped' | 'replay_failed' | 'dry_run';
  klass: Class | null;
  attempts: number;
  reason: string;
  code?: string;
  decision: Decision;
  row_id?: number | null;
  day_date?: string | null;
  evidence_id?: string | null;
  raise: boolean;
  message: string;
}

const sid = (x: string): string => x.trim();

async function attemptsUsed(submission: string): Promise<number> {
  const r = await query<{ n: string }>(`SELECT count(*)::text AS n FROM engine_events WHERE event_type = 'codex_self_heal_attempt' AND subject_id = $1`, [submission]);
  return Number(r.rows[0]?.n ?? 0);
}

async function existingRow(submission: string): Promise<{ id: number; fields: Record<string, unknown> }[]> {
  const r = await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id, fields FROM engine_codex_submissions WHERE natural_id = $1 ORDER BY id`, [submission]);
  return r.rows.map((x) => ({ id: Number(x.id), fields: x.fields }));
}

async function notify(klass: Class | null, r: { outcome: string; reason: string; submission: string; builder?: string | null; code?: string; trace?: unknown }): Promise<void> {
  const text = r.outcome === 'replayed' || r.outcome === 'noop_success'
    ? `Codex self-heal: the save for log ${r.submission} failed on a ${klass} infrastructure error and was replayed on its own. The row is in and the log is still pending Jason's approval. Nothing for you to do.`
    : `Codex self-heal stopped on log ${r.submission} (${r.code ?? r.outcome}): ${r.reason} A person needs to look.`;
  const to = new Set<string>([RULE.destiny]);
  if (r.builder && /^[UW][A-Z0-9]{6,}$/.test(r.builder) && (r.outcome === 'replayed' || r.outcome === 'noop_success')) to.add(r.builder);
  await Promise.all([...to].map((u) => slack.dm(u, text).catch(() => null)));
  if (r.outcome === 'stopped') await escalateToGenie(klass, r).catch(() => null);
}

/** Pure: the escalation text, with the trace the SOP asks the architect to receive. */
export function escalationText(klass: Class | null, r: { reason: string; submission: string; code?: string; trace?: unknown }): string {
  return [
    `*Codex self-heal needs the architect* — log \`${r.submission}\``,
    `Class: ${klass ?? 'outside K1/K2'} · stop: ${r.code ?? 'unknown'}`,
    r.reason,
    r.trace ? `Trace: \`${JSON.stringify(r.trace).slice(0, 1500)}\`` : '',
    'Nothing was replayed or changed beyond what the trace shows. The log stays pending. SOP d4db78f8.',
  ].filter(Boolean).join('\n');
}

/** SOP: a safety stop is escalated to the architect with the trace. Never able to fail the stop itself. */
async function escalateToGenie(klass: Class | null, r: { reason: string; submission: string; code?: string; trace?: unknown }): Promise<void> {
  const text = escalationText(klass, r);
  const res = await genieSlack.postAsGenie(RULE.escalation_channel, text, [{ type: 'section', text: { type: 'mrkdwn', text } }], undefined, { guarded: true });
  await engineEvents.record({
    event_type: res.ok ? 'codex_self_heal_escalated' : 'codex_self_heal_escalation_failed', subject_id: r.submission, lane: 'BAYS', actor: 'codex-self-heal',
    detail: { code: r.code ?? null, klass, channel: RULE.escalation_channel, ...(res.ok ? { ts: res.ts } : { error: res.error }) },
    dedupe_key: `codex_self_heal_escalated:${r.submission}:${r.code ?? 'x'}:${Date.now()}`,
  }).catch(() => null);
}

export async function run(input: RunInput): Promise<RunResult> {
  const submission = sid(input.submission_id);
  const klass = classify(input.failure);
  const payloadHash = contentHash(input.fields);
  const used = await attemptsUsed(submission);
  const rows = await existingRow(submission);
  const sameDay = rows.length ? rows[0] : null;
  let decision: Decision;
  if (rows.length > 1) decision = { action: 'stop', code: 'row_exists_different', reason: `${rows.length} Codex rows already carry this Submission ID, so the state is ambiguous.` };
  else {
    const pending = sameDay ? !['Approved', 'Input Added', 'Rejected'].includes(String(sameDay.fields['Jason Status'] ?? '')) : true;
    decision = decide({
      klass, attempts_used: used, probe: input.probe ?? null, review_at: input.review_at ?? null, transcript_at: input.transcript_at ?? null,
      existing: sameDay ? { hash: contentHash(sameDay.fields), pending } : null,
      payload_hash: payloadHash,
      log_pending: !sameDay || pending,
    });
  }
  const trace = { submission_id: submission, klass, failure: input.failure, failed_run: input.failed_run ?? null, attempts_used: used, decision, payload_hash: payloadHash };

  if (input.dry_run) return { ok: true, outcome: 'dry_run', klass, attempts: used, reason: decision.reason, code: decision.action === 'stop' ? decision.code : undefined, decision, raise: false, message: `Dry run: ${decision.action}. ${decision.reason}` };

  if (decision.action === 'stop') {
    await engineEvents.record({ event_type: 'codex_self_heal_stopped', subject_id: submission, lane: 'BAYS', actor: 'codex-self-heal', source_ref: input.failed_run ?? null, detail: { ...trace, code: decision.code }, dedupe_key: `codex_self_heal_stopped:${submission}:${decision.code}:${used}` });
    await notify(klass, { outcome: 'stopped', reason: decision.reason, submission, code: decision.code, trace });
    return { ok: false, outcome: 'stopped', klass, attempts: used, reason: decision.reason, code: decision.code, decision, raise: true, message: `Not replayed (${decision.code}): ${decision.reason} Escalated with the trace.` };
  }

  let rowId: number | null = null;
  let dayDate: string | null = null;
  let outcome: RunResult['outcome'] = 'noop_success';
  if (decision.action === 'replay') {
    await engineEvents.record({ event_type: 'codex_self_heal_attempt', subject_id: submission, lane: 'BAYS', actor: 'codex-self-heal', source_ref: input.failed_run ?? null, detail: { ...trace, attempt: used + 1 }, dedupe_key: `codex_self_heal_attempt:${submission}:${used + 1}` });
    try {
      const fields = { ...input.fields, 'Self Healed': true, 'Self Heal Attempts': used + 1 };
      const w = await engineWrite.postRecord('codex', { fields, builder_id: input.builder_user_id ?? (typeof (input.fields as any)?.['Builder User ID'] === 'string' ? (input.fields as any)['Builder User ID'] : null) }, { endpoint: '/api/engine/codex-self-heal', method: 'POST', key_label: 'DASHBOARD_INBOUND_KEY', note: `self-heal ${klass} attempt ${used + 1}` });
      rowId = w.id; outcome = 'replayed';
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await engineEvents.record({ event_type: 'codex_self_heal_stopped', subject_id: submission, lane: 'BAYS', actor: 'codex-self-heal', detail: { ...trace, code: 'replay_failed', error: msg.slice(0, 400), attempt: used + 1 }, dedupe_key: `codex_self_heal_stopped:${submission}:replay_failed:${used + 1}` });
      const left = RULE.max_attempts - (used + 1);
      if (left <= 0) await notify(klass, { outcome: 'stopped', reason: `The replay failed ${RULE.max_attempts} times; last error: ${msg.slice(0, 200)}`, submission, code: 'budget_spent', trace });
      return { ok: false, outcome: 'replay_failed', klass, attempts: used + 1, reason: msg.slice(0, 400), code: 'replay_failed', decision, raise: left <= 0, message: `Replay attempt ${used + 1} failed: ${msg.slice(0, 200)}. ${left > 0 ? `${left} attempt(s) left; call again after the backoff.` : 'Budget spent; escalated.'}` };
    }
  }

  // Read back: exactly one row, with a Day Date.
  const after = await existingRow(submission);
  dayDate = after.length === 1 && typeof after[0].fields['Day Date'] === 'string' ? String(after[0].fields['Day Date']) : null;
  rowId = after.length === 1 ? after[0].id : rowId;
  if (after.length !== 1) {
    const reason = `Read-back found ${after.length} rows for ${submission}; expected exactly one.`;
    await engineEvents.record({ event_type: 'codex_self_heal_stopped', subject_id: submission, lane: 'BAYS', actor: 'codex-self-heal', detail: { ...trace, code: 'readback_failed', rows: after.length }, dedupe_key: `codex_self_heal_stopped:${submission}:readback:${used}` });
    await notify(klass, { outcome: 'stopped', reason, submission, code: 'readback_failed', trace });
    return { ok: false, outcome: 'stopped', klass, attempts: used + 1, reason, code: 'readback_failed', decision, row_id: rowId, raise: true, message: reason };
  }

  const probeLine = klass === 'K1' ? `probe passes: ${JSON.stringify(input.probe ?? [])}` : 'no probe needed for K2';
  const ev = await evidence.save({
    name: `codex-self-heal-${submission.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 80),
    title: `Codex self-heal ${klass}: ${submission}`,
    proves: `A ${klass} Codex save failure for ${submission} healed itself (self_healed: true).`,
    text: [
      `self_healed: true`, `class: ${klass}`, `submission_id: ${submission}`, `outcome: ${outcome}`,
      `original failure: ${JSON.stringify(input.failure)} (run ${input.failed_run ?? 'not given'})`,
      `retry count: ${outcome === 'replayed' ? used + 1 : used}`, probeLine,
      `codex row id: ${rowId}`, `day date: ${dayDate ?? 'not set'}`, `content hash: ${payloadHash}`,
      `replay wrote the Codex row only; the log stays pending approval; no pay, approval or close was touched.`,
    ].join('\n'),
    loop_id: input.loop_id ?? 'LOOP-1797426292773-4BEE', gate: null,
    author_id: RULE.destiny, requester_user_id: RULE.destiny, proof_type: 'live_natural',
  }, { via: 'codex-self-heal' }).catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
  const evId = 'record' in ev && ev.record ? (ev.record as { evidence_id?: string }).evidence_id ?? null : null;
  await engineEvents.record({ event_type: 'codex_self_healed', subject_id: submission, lane: 'BAYS', actor: 'codex-self-heal', source_ref: input.failed_run ?? null, detail: { ...trace, self_healed: true, outcome, row_id: rowId, day_date: dayDate, evidence_id: evId, retries: outcome === 'replayed' ? used + 1 : used, probe: input.probe ?? null }, dedupe_key: `codex_self_healed:${submission}:${used}` });
  await notify(klass, { outcome, reason: decision.reason, submission, builder: input.builder_user_id });
  return { ok: true, outcome, klass, attempts: outcome === 'replayed' ? used + 1 : used, reason: decision.reason, decision, row_id: rowId, day_date: dayDate, evidence_id: evId, raise: !evId, message: outcome === 'noop_success' ? 'Already in: no write needed.' : `Replayed and read back: one row (${rowId}), Day Date ${dayDate ?? 'not set'}.` };
}
