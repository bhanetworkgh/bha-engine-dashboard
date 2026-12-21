/**
 * Reminders and nudges still waiting on a Closed loop: listed, and cleared, by one engine action
 * (21 Dec 2026, Destiny — LOOP-1797862307804-TIXM; Jason in C0ASMPYQLG3 1797862284.271399: "Genie must be able to list
 * and clear its own reminders/nudges on Closed loops with audit ids via a single engine action, not by asking humans
 * to cancel in Slack").
 *
 *   `list_closed_loop_followups`   (read, both connections, Genie's scope)  what would be cleared, and what is held.
 *   `clear_closed_loop_followups`  (write, Genie's scope)  dry_run by default; with dry_run false it clears each one
 *                                  and returns one engine_mcp_writes audit id per item.
 *
 * The class is the permission: an item is cleared only when it names at least one loop and EVERY loop it names is
 * Closed on its newest row. That is why an agent may run it for anyone who asks, and why nothing else is touched:
 * a nudge on an open loop, a reminder naming no loop, and a loop this database does not hold are never candidates.
 *
 * A reminder that reads as a standing or recurring ritual (a rotation, a "hard stop" on a date after the loop closed)
 * is NOT cleared: it is `held_for_review` with the reason, because closing the loop that did one rotation does not
 * cancel the next. A person cancels those with cancel_reminder.
 */
import { query } from '../pg';
import * as slack from '../slack';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const LOOP_RE = /LOOP-\d{9,}-[A-Z0-9]{4}/g;
const USER_RE = /^[UW][A-Z0-9]{6,}$/;
/** A reminder that reads as a ritual that outlives one loop. Held for a person, never cleared. */
export const STANDING_RE = /rotat|ritual|recurring|\bevery \d+ (days?|weeks?|months?)\b|\bstanding\b|hard-stop|\bannual|\bquarterly|\bmonthly|\bweekly/i;
const OPEN_NUDGE = ['pending', 'sent', 'acked'];

export const loopIdsIn = (text: string): string[] => [...new Set((text.match(LOOP_RE) ?? []).map((x) => x.toUpperCase()))];

export interface NudgeIn { nudge_id: string; recipient_slack_id: string; loop_ids: string[]; checklist: string; status: string; sent_at: string | null }
export interface ReminderIn { reminder_id: string; channel_id: string; text: string; post_at: string; slack_scheduled_id: string | null; requested_by: string | null }
export interface Plan {
  nudges: Array<NudgeIn & { closed_loops: string[] }>;
  reminders: Array<ReminderIn & { closed_loops: string[] }>;
  held_for_review: Array<{ kind: 'reminder'; id: string; loops: string[]; reason: string; post_at: string }>;
  not_candidates: { nudges_with_an_open_or_unknown_loop: number; reminders_with_an_open_or_unknown_loop: number; reminders_naming_no_loop: number };
}

/** Pure: which items are on Closed loops only. `status` maps a loop id to its newest status; a loop not in it is unknown. */
export function plan(nudges: NudgeIn[], reminders: ReminderIn[], status: ReadonlyMap<string, string>): Plan {
  const out: Plan = { nudges: [], reminders: [], held_for_review: [], not_candidates: { nudges_with_an_open_or_unknown_loop: 0, reminders_with_an_open_or_unknown_loop: 0, reminders_naming_no_loop: 0 } };
  const allClosed = (ids: string[]) => ids.length > 0 && ids.every((id) => status.get(id) === 'Closed');
  for (const n of nudges) {
    const ids = [...new Set((n.loop_ids ?? []).map((x) => x.toUpperCase()))];
    if (allClosed(ids)) out.nudges.push({ ...n, closed_loops: ids });
    else out.not_candidates.nudges_with_an_open_or_unknown_loop += 1;
  }
  for (const r of reminders) {
    const ids = loopIdsIn(r.text);
    if (!ids.length) { out.not_candidates.reminders_naming_no_loop += 1; continue; }
    if (!allClosed(ids)) { out.not_candidates.reminders_with_an_open_or_unknown_loop += 1; continue; }
    if (STANDING_RE.test(r.text)) {
      out.held_for_review.push({ kind: 'reminder', id: r.reminder_id, loops: ids, post_at: r.post_at, reason: 'The text reads as a standing or recurring ritual, so closing its loop does not end the need. A person decides: cancel_reminder.' });
      continue;
    }
    out.reminders.push({ ...r, closed_loops: ids });
  }
  return out;
}

async function read(): Promise<Plan> {
  const n = await query<{ nudge_id: string; recipient_slack_id: string; loop_ids: string[]; checklist: string; status: string; sent_at: string | null }>(
    `SELECT nudge_id, recipient_slack_id, loop_ids, checklist, status, to_char(sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS sent_at
       FROM engine_nudges WHERE status = ANY($1) ORDER BY created_at`,
    [OPEN_NUDGE],
  );
  const r = await query<ReminderIn>(
    `SELECT reminder_id, channel_id, text, slack_scheduled_id, requested_by,
            to_char(post_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS post_at
       FROM engine_scheduled_posts WHERE status <> 'cancelled' AND post_at > now() ORDER BY post_at`,
  );
  const ids = new Set<string>();
  for (const x of n.rows) for (const id of x.loop_ids ?? []) ids.add(id.toUpperCase());
  for (const x of r.rows) for (const id of loopIdsIn(x.text)) ids.add(id);
  const st = new Map<string, string>();
  if (ids.size) {
    const s = await query<{ natural_id: string; status: string | null }>(
      `SELECT DISTINCT ON (natural_id) natural_id, fields->>'Status' AS status
         FROM engine_loops WHERE natural_id = ANY($1) ORDER BY natural_id, updated_at DESC, id DESC`,
      [[...ids]],
    );
    for (const x of s.rows) if (x.status) st.set(x.natural_id.toUpperCase(), x.status);
  }
  return plan(n.rows, r.rows, st);
}

const summary = (p: Plan) => ({
  nudges: p.nudges.map((x) => ({ nudge_id: x.nudge_id, status: x.status, recipient: x.recipient_slack_id, loops: x.closed_loops, checklist: x.checklist })),
  reminders: p.reminders.map((x) => ({ reminder_id: x.reminder_id, post_at: x.post_at, loops: x.closed_loops, text: x.text.slice(0, 160) })),
  held_for_review: p.held_for_review,
  not_candidates: p.not_candidates,
  counts: { nudges: p.nudges.length, reminders: p.reminders.length, held_for_review: p.held_for_review.length },
});

export const listClosedLoopFollowups: ToolDefinition = {
  name: 'list_closed_loop_followups',
  description:
    'List the tracked nudges (NUD-…, still pending, sent or acked) and the scheduled reminders (REM-…, still waiting) whose every named loop is Closed on its newest row. These are the ones clear_closed_loop_followups clears. A reminder that reads as a standing or recurring ritual (a rotation, a hard stop) is listed under held_for_review and is never cleared by it. Read only. An empty list says so; a loop this database does not hold is never a candidate.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'List nudges and reminders waiting on Closed loops' },
  handler: async () => ({ ok: true, ...summary(await read()) }),
};

export const clearClosedLoopFollowups: ToolDefinition = {
  name: 'clear_closed_loop_followups',
  description:
    'Clear the nudges and reminders waiting only on Closed loops, in one action, each with its own audit id (engine_mcp_writes). dry_run defaults to TRUE: it lists what would be cleared and changes nothing; pass dry_run: false to clear. A nudge is closed (closed_by "engine: closed loop", proof "loop <id> is Closed"); a reminder is taken back out of Slack (chat.deleteScheduledMessage) and marked cancelled. An item naming any open or unknown loop is never touched, and a standing or recurring reminder is held for a person. requester_user_id is the Slack id of the person who asked; it is recorded, not a permission. Optional only: [nudge_id or reminder_id, …] to clear just those candidates. Returns cleared[{kind, id, audit_id}], failed[{kind, id, error, audit_id}] and held_for_review.',
  inputSchema: {
    type: 'object',
    properties: {
      requester_user_id: { type: 'string', description: 'Slack id (U…) of the person who asked.' },
      dry_run: { type: 'boolean', description: 'Default true. false clears.' },
      only: { type: 'array', items: { type: 'string' }, description: 'Optional NUD-… and REM-… ids to clear; every other candidate is left.' },
    },
    required: ['requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Clear nudges and reminders on Closed loops' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim().toUpperCase() : '';
    if (!USER_RE.test(requester)) return { ok: false, reason: 'requester_required', message: '"requester_user_id" must be the Slack id (U…) of the person asking. Nothing was changed.' };
    const dry = args.dry_run !== false;
    const only = Array.isArray(args.only) ? new Set(args.only.map((x) => String(x).trim())) : null;
    const p = await read();
    const nudges = p.nudges.filter((x) => !only || only.has(x.nudge_id));
    const reminders = p.reminders.filter((x) => !only || only.has(x.reminder_id));
    if (dry) {
      const audit = await auditOpen({ tool: 'clear_closed_loop_followups', args, access: deps.access, kind: 'followups', requester, dry_run: true });
      await auditClose(audit, { outcome: 'dry_run', detail: `would clear ${nudges.length} nudge(s), ${reminders.length} reminder(s); held ${p.held_for_review.length}` });
      return { ok: true, dry_run: true, ...summary({ ...p, nudges, reminders }), audit_id: audit, next: 'Call again with dry_run: false to clear these.' };
    }
    const cleared: Array<{ kind: string; id: string; loops: string[]; audit_id: number }> = [];
    const failed: Array<{ kind: string; id: string; error: string; audit_id: number }> = [];
    const item = async (kind: 'nudge' | 'reminder', id: string, loops: string[], run: () => Promise<string | null>) => {
      const audit = await auditOpen({ tool: 'clear_closed_loop_followups', args: { ...args, item: id }, access: deps.access, kind: 'followups', requester, dry_run: false });
      try {
        const err = await run();
        if (err) { await auditClose(audit, { outcome: 'failed', detail: err, natural_id: id }); failed.push({ kind, id, error: err, audit_id: audit }); return; }
        await auditClose(audit, { outcome: 'updated', detail: `${kind} ${id} cleared: ${loops.join(', ')} Closed; asked by ${requester}`, natural_id: id });
        cleared.push({ kind, id, loops, audit_id: audit });
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        await auditClose(audit, { outcome: 'failed', detail: m, natural_id: id });
        failed.push({ kind, id, error: m, audit_id: audit });
      }
    };
    for (const n of nudges) {
      await item('nudge', n.nudge_id, n.closed_loops, async () => {
        const r = await query(
          `UPDATE engine_nudges SET status = 'closed', closed_at = now(), closed_by = $2, close_proof = $3 WHERE nudge_id = $1 AND status = ANY($4)`,
          [n.nudge_id, 'engine: closed loop', `${n.closed_loops.map((l) => `${l} is Closed`).join('; ')}; cleared by clear_closed_loop_followups for ${requester}`, OPEN_NUDGE],
        );
        return r.rowCount ? null : 'no longer an open nudge';
      });
    }
    for (const x of reminders) {
      await item('reminder', x.reminder_id, x.closed_loops, async () => {
        if (!slack.slackConfigured()) return `${slack.SLACK_TOKEN_VAR} is not set, so Slack cannot be asked to drop it`;
        const d = await slack.botCall('chat.deleteScheduledMessage', { channel: x.channel_id, scheduled_message_id: x.slack_scheduled_id ?? '' });
        if (!d.ok) return `Slack would not cancel it: ${d.error}. The reminder is unchanged.`;
        await query(`UPDATE engine_scheduled_posts SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2 WHERE reminder_id = $1`, [x.reminder_id, requester]);
        return null;
      });
    }
    return {
      ok: failed.length === 0,
      raise: failed.length > 0,
      cleared,
      failed,
      held_for_review: p.held_for_review,
      counts: { cleared: cleared.length, failed: failed.length, held_for_review: p.held_for_review.length },
    };
  },
};

export const CLOSED_LOOP_READ_TOOLS: ToolDefinition[] = [listClosedLoopFollowups];
export const CLOSED_LOOP_WRITE_TOOLS: ToolDefinition[] = [clearClosedLoopFollowups];
