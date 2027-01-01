/**
 * The Nudge store's person-only tools (11 Dec 2026, Destiny; SOP 38e146fc, LOOP-1796928392188-BD8Y).
 * Write connection only, in no agent's scope, refused on any agent token, Destiny or Jason, audited kind `nudges`.
 *   close_nudge      closes on a proof link, or Destiny or Jason with a reason of 8+ characters. A Slack reply is never proof.
 *   set_nudge_due    (not person-only) the need-by moved to what its loop or watch names. In Bays' and so Genie's scope, intent-checked.
 *   snooze_nudge     pauses the 24/72/168 cadence until a date (30 days at most), or clears the pause.
 *   run_nudge_sweep  one pass of the reminders and escalation. dry_run by default; not on any timer.
 *   record_nudge_outcome  (not person-only) what happened to a nudge, from the person's own message: acted with a debrief and proof,
 *                    or not_acted with a category and why. In Bays' and so Genie's scope, intent-checked.
 *   read_nudges      (read) the rows themselves, by id or by loop. In Bays' and so Genie's scope.
 *   read_nudge_outcomes   (read) used / not used by category, for refining the pattern.
 */
import * as nudges from '../nudges';
import * as sweepMod from '../nudgeSweep';
import * as nudgeRetry from '../nudgeRetry';
import * as p1NudgeFlow from '../p1NudgeFlow';
import * as intentCheck from '../intentCheck';
import { sendNudge } from './slackTools';
import { ADMIN_IDS } from '../writeGuards';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const ANN = (title: string, open: boolean) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: open, title });

type Gate = { requester: string } | { refusal: Record<string, unknown> };
function gate(args: Record<string, unknown>, deps: { agent?: string | null }, what: string): Gate {
  const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim().toUpperCase() : '';
  if (deps.agent) return { refusal: { ok: false, reason: 'agent_not_permitted', message: `${what} is a person's call, through the connector.` } };
  if (!ADMIN_IDS.includes(requester)) return { refusal: { ok: false, reason: 'not_permitted', message: `Only Destiny or Jason can ${what}.` } };
  return { requester };
}

export const closeNudge: ToolDefinition = {
  name: 'close_nudge',
  description: 'Close one tracked nudge (NUD-...) on proof: proof_link (an https link to where the work is shown), or no link and a reason of 8 characters or more. A Slack reply alone is never proof. Destiny or Jason as requester, not on an agent token. dry_run checks and writes nothing.',
  inputSchema: { type: 'object', properties: { nudge_id: { type: 'string' }, proof_link: { type: 'string' }, reason: { type: 'string' }, requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' } }, required: ['nudge_id', 'requester_user_id'], additionalProperties: false },
  annotations: ANN('Close a nudge on proof', false),
  handler: async (args, deps) => {
    const g = gate(args, deps, 'close a nudge');
    if ('refusal' in g) return g.refusal;
    const id = String(args.nudge_id ?? '').trim();
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'close_nudge', args, access: deps.access, kind: 'nudges', requester: g.requester, dry_run: dry });
    const proof = typeof args.proof_link === 'string' ? args.proof_link : null;
    const reason = typeof args.reason === 'string' ? args.reason : null;
    const chk = nudges.closeCheck(g.requester, proof, reason);
    if (!chk.ok || dry) {
      await auditClose(audit, { outcome: dry ? 'dry_run' : 'refused', detail: chk.ok ? 'would close' : chk.reason, natural_id: id });
      return chk.ok ? { ok: true, dry_run: true, would_close: id } : { ok: false, reason: 'proof_required', message: chk.reason, audit_id: audit };
    }
    const r = await nudges.closeNudge({ nudge_id: id, by: g.requester, proof, reason });
    await auditClose(audit, { outcome: r.ok ? 'updated' : 'refused', detail: r.ok ? `closed by ${g.requester}` : r.message, natural_id: id });
    return { ...r, audit_id: audit };
  },
};

export const setNudgeDue: ToolDefinition = {
  name: 'set_nudge_due',
  description: "Move an open nudge's stored need-by (NUD-...) to the date its loop or Decision Watch now holds, when the date moved after the nudge went out. due_date: a full timestamp with its zone. source_id: the LOOP- the nudge is about, or the DW- watch on it; that record must already name the day, so move the record first. requester_user_id: Destiny or Jason, whose ask it is. Nothing is sent to anyone. A later date restarts the reminders. A closed nudge is never re-dated. dry_run checks and writes nothing.",
  inputSchema: { type: 'object', properties: { nudge_id: { type: 'string' }, due_date: { type: 'string' }, source_id: { type: 'string' }, requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' } }, required: ['nudge_id', 'due_date', 'source_id', 'requester_user_id'], additionalProperties: false },
  annotations: ANN("Move a nudge's need-by to its record's date", false),
  handler: async (args, deps) => {
    const requester = String(args.requester_user_id ?? '').trim().toUpperCase();
    if (!ADMIN_IDS.includes(requester)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason can move a nudge need-by.' };
    const id = String(args.nudge_id ?? '').trim();
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'set_nudge_due', args, access: deps.access, kind: 'nudges', requester, dry_run: dry });
    const r = await nudges.setNudgeDue({ nudge_id: id, due_date: String(args.due_date ?? ''), source_id: String(args.source_id ?? ''), dry_run: dry });
    await auditClose(audit, { outcome: r.ok ? (dry ? 'dry_run' : 'updated') : 'refused', detail: r.ok ? `due ${r.before} -> ${r.after} from ${r.source_id}` : r.message, natural_id: id, ...(r.ok ? { before: { due_date: r.before, status: r.status_at_change }, after: { due_date: r.after, source_id: r.source_id } } : {}) });
    return { ...r, audit_id: audit };
  },
};

export const snoozeNudge: ToolDefinition = {
  name: 'snooze_nudge',
  description: 'Pause the reminder and escalation cadence of one tracked nudge until a date (until, YYYY-MM-DD or a timestamp with its zone, at most 30 days ahead), or end the pause with clear: true. Destiny or Jason as requester, not on an agent token.',
  inputSchema: { type: 'object', properties: { nudge_id: { type: 'string' }, until: { type: 'string' }, clear: { type: 'boolean' }, requester_user_id: { type: 'string' } }, required: ['nudge_id', 'requester_user_id'], additionalProperties: false },
  annotations: ANN('Snooze a nudge', false),
  handler: async (args, deps) => {
    const g = gate(args, deps, 'snooze a nudge');
    if ('refusal' in g) return g.refusal;
    const id = String(args.nudge_id ?? '').trim();
    const audit = await auditOpen({ tool: 'snooze_nudge', args, access: deps.access, kind: 'nudges', requester: g.requester, dry_run: false });
    const r = await nudges.snoozeNudge({ nudge_id: id, until: typeof args.until === 'string' ? args.until : null, clear: args.clear === true });
    await auditClose(audit, { outcome: r.ok ? 'updated' : 'refused', detail: r.ok ? `snoozed_until ${r.snoozed_until ?? 'cleared'}` : r.message, natural_id: id });
    return { ...r, audit_id: audit };
  },
};

export const runNudgeSweep: ToolDefinition = {
  name: 'run_nudge_sweep',
  description: 'Run the nudge reminder and escalation pass now. dry_run (the default) lists what it would send and what is held_by_guardrail (Jegan, Kavin and the Stage 1 gate loops H9KF and L4WA are never sent automatically) and sends and writes nothing; dry_run false sends reminder 1 at 24 hours after due, reminder 2 at 72, escalation at 168 as Bays. Nothing runs this on a timer. Destiny or Jason as requester, not on an agent token.',
  inputSchema: { type: 'object', properties: { requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' } }, required: ['requester_user_id'], additionalProperties: false },
  annotations: ANN('Run the nudge sweep', true),
  handler: async (args, deps) => {
    const g = gate(args, deps, 'run the nudge sweep');
    if ('refusal' in g) return g.refusal;
    const dry = args.dry_run !== false;
    const audit = await auditOpen({ tool: 'run_nudge_sweep', args, access: deps.access, kind: 'nudges', requester: g.requester, dry_run: dry });
    const r = await sweepMod.sweep({ dry_run: dry });
    await auditClose(audit, { outcome: dry ? 'dry_run' : 'updated', detail: JSON.stringify({ would_send: r.would_send.length, held: r.held_by_guardrail.length, sent: r.sent.length, failed: r.failed.length }).slice(0, 400) });
    return { ...r, audit_id: audit };
  },
};

export const readP1NudgeFlow: ToolDefinition = {
  name: 'read_p1_nudge_flow',
  description: 'Where the five-step P1 and waterfall pattern stands (Jason, 23 Dec 2026, SOP e8688a56): what the engine would do right now, or at a later moment with at (an ISO time), for every nudge it follows. opened: the need-by DMs it would send. offered: huddle offers for a need-by that passed with no movement from the owner. escalated: what would go to Jason because an offer was ignored. answered, held (with why) and the exact text of each post. It also gives the last passes. The timer does the real thing each weekday hour from 06:00 to 17:00 UTC; this reads and sends nothing.',
  inputSchema: { type: 'object', properties: { at: { type: 'string', description: 'Read the plan as it would stand at this time, e.g. 2026-12-24T12:30:00Z.' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Read the P1 nudge, huddle and escalation plan' },
  handler: async (args) => {
    const at = typeof args.at === 'string' && args.at.trim() ? new Date(args.at) : null;
    if (at && Number.isNaN(at.getTime())) return { ok: false, reason: 'bad_time', message: 'at is an ISO time, e.g. 2026-12-24T12:30:00Z.' };
    return { ok: true, switch: process.env.P1_NUDGE_FLOW || 'on', not_acting_now: p1NudgeFlow.idle(process.env.P1_NUDGE_FLOW || 'on', at ?? new Date()), rule: p1NudgeFlow.RULE, plan: await p1NudgeFlow.plan(at), last_passes: await p1NudgeFlow.lastPasses() };
  },
};

export const recordNudgeOutcome: ToolDefinition = {
  name: 'record_nudge_outcome',
  description: "Record what happened to one tracked nudge (NUD-...), from the person's own words: acted (needs proof, a link or an id, and debrief {done, next, open_concerns}) or not_acted (needs why, 15+ characters, and category: no_time, unclear_ask, blocked_by_other, disagree, already_done, wrong_person, other). source_link is the Slack link to their message saying it. requester_user_id is the person it reached, or Destiny or Jason. Never inferred from silence. An acted nudge moves to acked; it closes only on proof (close_nudge). dry_run checks and writes nothing.",
  inputSchema: {
    type: 'object',
    properties: {
      nudge_id: { type: 'string' },
      outcome: { type: 'string', enum: ['acted', 'not_acted'] },
      category: { type: 'string', enum: [...nudges.NOT_ACTED_CATEGORIES] },
      why: { type: 'string', description: 'not_acted: the reason, in the person\'s words.' },
      proof: { type: 'string', description: 'acted: a link or an id (EV-, INC-, LOOP-, DW-, CODEX-, PR #n, a commit).' },
      debrief: { type: 'object', properties: { done: { type: 'string' }, next: { type: 'string' }, open_concerns: { type: 'string' } }, additionalProperties: false },
      source_link: { type: 'string', description: "Slack link to the person's own message." },
      requester_user_id: { type: 'string', description: 'Slack id of the person it reached, or Destiny or Jason.' },
      dry_run: { type: 'boolean' },
      ask: { type: 'object', properties: { channel_id: { type: 'string' }, thread_ts: { type: 'string' }, message_ts: { type: 'string' } }, additionalProperties: false },
    },
    required: ['nudge_id', 'outcome', 'source_link', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Record what happened to a nudge' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim().toUpperCase() : '';
    const id = String(args.nudge_id ?? '').trim();
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'record_nudge_outcome', args, access: deps.access, kind: 'nudges', requester, dry_run: dry });
    const checked = nudges.checkOutcome({ outcome: args.outcome, category: args.category, why: args.why, proof: args.proof, debrief: args.debrief, source_link: args.source_link });
    if (!checked.ok) {
      await auditClose(audit, { outcome: 'refused', detail: checked.reason, natural_id: id });
      return { ok: false, reason: checked.reason, message: checked.message, written: false, audit_id: audit };
    }
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would record ${checked.outcome}`, natural_id: id });
      return { ok: true, dry_run: true, would_record: checked.outcome, nudge_id: id };
    }
    const r = await nudges.recordOutcome({ nudge_id: id, by: requester, checked });
    await auditClose(audit, { outcome: r.ok ? 'updated' : 'refused', detail: r.ok ? `${r.outcome} by ${requester}` : r.message, natural_id: id });
    return { ...r, written: r.ok, audit_id: audit };
  },
};

export const readNudgeRows: ToolDefinition = {
  name: 'read_nudges',
  description: 'Read tracked nudge rows (NUD-...): status (closed or still open), who it went to, what it asked (checklist), loops, need-by, and how it was closed. Name nudge_ids, or a loop_id for every nudge still open on that loop (include_closed: true for all). Use it to confirm a nudge was closed or replaced; find_records and record history do not cover nudges. Read only.',
  inputSchema: { type: 'object', properties: { nudge_ids: { type: 'string', description: 'One or more NUD- ids, separated by spaces or commas.' }, loop_id: { type: 'string' }, include_closed: { type: 'boolean' }, limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read nudges' },
  handler: async (args) => nudges.readNudges(args),
};

export const readNudgeOutcomes: ToolDefinition = {
  name: 'read_nudge_outcomes',
  description: 'How nudges are landing, for refining the nudge pattern: in the last days (30 by default, 365 at most), how many were acted on, not acted on (by category), and not answered yet, with the most recent reasons. Silence is counted as no_answer_yet, never as acted or not acted. Read only.',
  inputSchema: { type: 'object', properties: { days: { type: 'number' }, limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read nudge outcomes' },
  handler: async (args) => nudges.outcomeSummary({ days: typeof args.days === 'number' ? args.days : undefined, limit: typeof args.limit === 'number' ? args.limit : undefined }),
};

export const readNudgeRetries: ToolDefinition = {
  name: 'read_nudge_retries',
  description: 'The nudge lane\'s saved retry records (VR1E): each failed send_nudge saved on a transient Slack error, its status (queued, replaying, healed_on_its_own, still_requires_human), and one trace line per replay with its reason and intent-check verdict. Counts first. No record means nothing was saved: never say a nudge will be retried without a retry id from here.',
  inputSchema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read nudge retry records' },
  handler: async (args) => nudgeRetry.read(typeof args.limit === 'number' ? args.limit : 50),
};

/** The real replayer: the intent check again, then send_nudge's own handler, as the agent that asked. */
export function realReplayer(): nudgeRetry.Replayer {
  return {
    gate: (agent, args) => intentCheck.gate(agent, 'send_nudge', args),
    send: async (agent, args) =>
      (await sendNudge.handler(args, { dispatch: async () => ({ status: 404, body: null }), startedAt: new Date().toISOString(), access: 'write', agent })) as Record<string, unknown>,
  };
}

export const runNudgeRetries: ToolDefinition = {
  name: 'run_nudge_retries',
  description: 'Replay every due saved nudge retry now, the same sweep the timer runs each minute. Destiny or Jason only; refused on any agent token. Each replay re-runs the intent check and writes a trace line.',
  inputSchema: { type: 'object', properties: { requester_user_id: { type: 'string' } }, required: ['requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Run the nudge retry sweep' },
  handler: async (args, deps) => {
    const who = String(args.requester_user_id ?? '').toUpperCase();
    if (deps.agent) return { ok: false, reason: 'not_permitted', message: 'An agent cannot run the retry sweep; the timer does.' };
    if (!['U0AEW3TBYH1', 'U0A9V97949F'].includes(who)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason.' };
    const ran = await nudgeRetry.sweep(realReplayer());
    return { ok: true, replayed: ran.length, results: ran };
  },
};


/**
 * 12 Dec 2026 (Destiny; Jason in #workflow-logs-kavin 1797088175.724999: a lane is on only after one forced or natural run
 * is logged as an EV on VR1E). A person-only way to put ONE real retry record through the lane without waiting for Slack
 * to fail on its own: it saves a record exactly as a transient ratelimited send_nudge failure would (same table, same
 * sweep, same intent check on replay, same trace), addressed to the person asking. The proof type is test_forced, and the
 * record's error says so. It never sends anything itself: the sweep does, one to two minutes later.
 */
export const forceNudgeRetry: ToolDefinition = {
  name: 'force_nudge_retry',
  description: 'Put one forced (test_forced) retry record through the nudge retry lane: saves a record as a transient ratelimited send_nudge failure would, addressed to the requester only (Destiny or Jason), citing the real Slack message that asked for it (ask: {channel_id, message_ts}). Nothing is sent now; the timer sweep replays it in about 2 minutes under the intent check and writes the trace, or run run_nudge_retries after the wait. Read the outcome with read_nudge_retries. Destiny or Jason only; refused on any agent token.',
  inputSchema: { type: 'object', properties: { requester_user_id: { type: 'string' }, ask: { type: 'object', properties: { channel_id: { type: 'string' }, message_ts: { type: 'string' } }, required: ['channel_id', 'message_ts'], additionalProperties: false }, text: { type: 'string' }, thread_link: { type: 'string' } }, required: ['requester_user_id', 'ask'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Force one nudge retry (test_forced)' },
  handler: async (args, deps) => {
    const who = String(args.requester_user_id ?? '').toUpperCase();
    if (deps.agent) return { ok: false, reason: 'agent_not_permitted', message: 'A forced retry is a person\'s call, through the connector.' };
    if (!['U0AEW3TBYH1', 'U0A9V97949F'].includes(who)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason can force a retry.' };
    const ask = args.ask as { channel_id?: string; message_ts?: string } | undefined;
    if (!ask?.channel_id || !ask?.message_ts) return { ok: false, reason: 'ask_required', message: 'Name the Slack message that asked for this (ask.channel_id and ask.message_ts), so the intent check can read it on the replay.' };
    const audit = await auditOpen({ tool: 'force_nudge_retry', args, access: deps.access, kind: 'nudges', requester: who, dry_run: false });
    const text = typeof args.text === 'string' && args.text.trim()
      ? args.text.trim()
      : 'Forced retry check for the nudge lane (test_forced): this DM was saved as a ratelimited failure and replayed by the retry sweep. Nothing is needed from you.';
    const sendArgs: Record<string, unknown> = { recipients: [who], text, requester_user_id: who, ask: { channel_id: ask.channel_id, message_ts: ask.message_ts } };
    if (typeof args.thread_link === 'string' && args.thread_link.trim()) sendArgs.thread_link = args.thread_link.trim();
    const id = await nudgeRetry.capture({
      tool: 'send_nudge', agent: 'genie', args: sendArgs, auditId: audit ?? null,
      answer: { ok: false, reason: 'slack_refused', results: [{ recipient: who, user_id: who, role: 'recipient', ok: false, error: 'ratelimited' }] },
    });
    await auditClose(audit, { outcome: id ? 'updated' : 'refused', detail: id ? `forced retry ${id} saved (test_forced)` : 'no record saved', natural_id: id ?? undefined });
    return id
      ? { ok: true, retry_record: id, proof_type: 'test_forced', replays_in: 'about 2 minutes (the timer sweeps every minute)', next: 'read_nudge_retries for the trace', audit_id: audit }
      : { ok: false, reason: 'not_saved', message: 'The retry record could not be saved.', audit_id: audit };
  },
};

export const NUDGE_STORE_WRITE_TOOLS: ToolDefinition[] = [closeNudge, setNudgeDue, snoozeNudge, runNudgeSweep, recordNudgeOutcome, runNudgeRetries, forceNudgeRetry];
export const NUDGE_STORE_READ_TOOLS: ToolDefinition[] = [readNudgeRows, readNudgeOutcomes, readNudgeRetries, readP1NudgeFlow];
