/** The P1 safety bar shadow check, on request (24 Dec 2026, SOP 39b75a8f). Rules: server/src/safetyBarShadow.ts. */
import * as bar from '../safetyBarShadow';
import type { ToolDefinition } from './tools';

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

export const checkP1SafetyBar: ToolDefinition = {
  name: 'check_p1_safety_bar',
  description:
    'Check a loop against the P1 safety rule closure bar (SOP 6dca6a73): did its alert rule fire on the production farm, reach the alerts channel and clear as recovered, all from one firing. Use it when a person asks to check a closure against 6dca6a73. Shadow mode (SOP 39b75a8f): it never blocks, refuses, closes or reopens a loop. Only loops on the rule list (Codex record 660) are checked; any other loop comes back ignored. With loop_id it counts as a closure review: with the switch P1_SAFETY_BAR_SHADOW on, the result goes on the loop\'s decision_log and its owner gets at most one DM a day when it reads "configured, not proven"; with it on dry, only the audit line is written; off, nothing is checked. Results: "meets bar", "configured, not proven" with each missing part, or "not checked" when a source could not be read, which says nothing about the loop. Say the result as written, and never that the loop\'s other work is done. Tests that only read: alert_id says what one past alert proves (slack_unreadable: true shows what happens when Slack cannot be read), change_id says whether a past close would be taken up.',
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'LOOP-… in full.' },
      requester_user_id: { type: 'string', description: 'Slack id (U…) of the person who asked. Required with loop_id.' },
      alert_id: { type: 'string', description: 'Instead of loop_id: one vFarm alert\'s event id.' },
      slack_unreadable: { type: 'boolean', description: 'With alert_id: act as if Slack could not be read.' },
      change_id: { type: 'string', description: 'Instead of loop_id: the id of one loop change in the record history.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Check a loop against the P1 safety bar' },
  handler: async (args) => {
    const m = bar.mode();
    if (s(args.alert_id)) return { switch: m, ...(await bar.replay(s(args.alert_id).toLowerCase(), { slack_unreadable: args.slack_unreadable === true })) };
    if (s(args.change_id)) {
      if (!/^\d+$/.test(s(args.change_id))) return { ok: false, reason: 'bad_change_id', message: 'change_id is a number.' };
      return { switch: m, ...(await bar.wouldTake(s(args.change_id))) };
    }
    const id = s(args.loop_id).toUpperCase();
    const requester = s(args.requester_user_id).toUpperCase();
    if (!/^LOOP-\d{6,}-[A-Z0-9]{3,6}$/.test(id)) return { ok: false, reason: 'bad_loop_id', message: 'Send loop_id in full, LOOP-<number>-<letters>.' };
    if (!/^[UW][A-Z0-9]{6,}$/.test(requester)) return { ok: false, reason: 'requester_required', message: '"requester_user_id" must be the Slack id (U…) of the person asking. Nothing was checked.' };
    return { switch: m, ...(await bar.review(id, requester)) };
  },
};

export const SAFETY_BAR_WRITE_TOOLS: ToolDefinition[] = [checkP1SafetyBar];
