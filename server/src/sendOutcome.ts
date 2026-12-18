/**
 * Machine-readable outcome for the send tools (send_nudge, post_file), 18 Dec 2026.
 *
 * Every answer a send tool gives, including every refusal before Slack is called, carries one `send_result`
 * block with the same keys, so a reader (an agent, a sweep, a person reading the log) never has to parse prose
 * to know whether a message went out and why it did not. A key this server did not get is `null` with
 * `reason_missing` naming it; it is never guessed.
 *
 *   send_result  'sent' | 'refused' | 'awaiting_approval' | 'failed' | 'unknown'
 *   cause_type   'intent_check' | 'nudge_guard' | 'approval' | 'slack_refused' | 'guard' | null
 *   source       which step decided: 'intent_check' | 'nudge_guard' | 'approval' | 'slack' | 'tool' | null
 *   ic_id        the intent check's id (IC-…) when the intent check refused, else null
 *   incident_id  the incident the repeated intent miss opened, else null
 *   raw_reason   the `reason` the step returned, verbatim
 *   sent_count / failed_count  as the tool counted them, null when not counted
 *
 * Pure. No database, no Slack.
 */

export type SendResult = 'sent' | 'refused' | 'awaiting_approval' | 'failed' | 'unknown';
export type CauseType = 'intent_check' | 'nudge_guard' | 'approval' | 'slack_refused' | 'guard' | null;

export interface SendBlock {
  send_result: SendResult;
  cause_type: CauseType;
  source: string | null;
  ic_id: string | null;
  incident_id: string | null;
  raw_reason: string | null;
  sent_count: number | null;
  failed_count: number | null;
  reason_missing?: string[];
}

const INTENT_REASONS = new Set(['intent_mismatch', 'intent_mismatch_repeated', 'intent_already_done']);
const NUDGE_GUARD_REASONS = new Set(['link_not_in_thread', 'duplicate_nudge', 'nudge_guard_refused']);

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Build the block from any answer a send tool or a refusal produced. Pure. */
export function sendBlock(answer: Record<string, unknown>, origin: 'intent_check' | 'nudge_guard' | 'tool'): SendBlock {
  const reason = str(answer.reason);
  const missing: string[] = [];
  const ic_id = str(answer.check_id) ?? null;
  const incident_id = str(answer.incident_id) ?? null;
  // A refusal before the send (intent check, nudge guard) sent nothing by definition: count it as 0, not as missing.
  const beforeSend = origin === 'intent_check' || origin === 'nudge_guard' || (reason !== null && (INTENT_REASONS.has(reason) || NUDGE_GUARD_REASONS.has(reason)));
  const sent = num(answer.sent_count) ?? (beforeSend ? 0 : null);
  const failed = num(answer.failed_count) ?? (beforeSend ? 0 : null);
  if (sent === null) missing.push('sent_count');
  if (failed === null) missing.push('failed_count');
  if (reason === null && answer.ok !== true) missing.push('reason');

  let send_result: SendResult;
  let cause_type: CauseType;
  let source: string | null;

  if (origin === 'intent_check' || (reason && INTENT_REASONS.has(reason))) {
    send_result = 'refused';
    cause_type = 'intent_check';
    source = 'intent_check';
  } else if (origin === 'nudge_guard' || (reason && NUDGE_GUARD_REASONS.has(reason))) {
    send_result = 'refused';
    cause_type = 'nudge_guard';
    source = 'nudge_guard';
  } else if (reason === 'awaiting_approval') {
    send_result = 'awaiting_approval';
    cause_type = 'approval';
    source = 'approval';
  } else if (reason === 'slack_refused') {
    send_result = 'failed';
    cause_type = 'slack_refused';
    source = 'slack';
  } else if (answer.ok === true && (sent ?? 0) > 0 && (failed ?? 0) === 0) {
    send_result = 'sent';
    cause_type = null;
    source = 'slack';
  } else if (answer.ok === false) {
    send_result = 'refused';
    cause_type = 'guard';
    source = 'tool';
  } else if (sent !== null && sent > 0) {
    send_result = 'failed';
    cause_type = 'slack_refused';
    source = 'slack';
  } else {
    send_result = 'unknown';
    cause_type = null;
    source = null;
    missing.push('ok');
  }

  return {
    send_result,
    cause_type,
    source,
    ic_id,
    incident_id,
    raw_reason: reason,
    sent_count: sent,
    failed_count: failed,
    ...(missing.length ? { reason_missing: [...new Set(missing)] } : {}),
  };
}

/** Attach the block to an answer without changing any field it already had. Pure. */
export function withSendBlock(answer: Record<string, unknown>, origin: 'intent_check' | 'nudge_guard' | 'tool'): Record<string, unknown> {
  return { ...answer, send_result_block: sendBlock(answer, origin) };
}
