/**
 * reject_approval (7 Dec 2026, Destiny — Jason in C0CPX8TMR1B 1796655595.458059: "apr_reject(apr_id, reason) tool
 * for Jason/Destiny"). Write connection, in Bays' and so Genie's scope, intent-checked.
 *
 * Denies one engine approval card (APR-…) with a written reason, through approvals.decide, the function the card's
 * Deny button reaches: the same one-statement claim, the card rewritten without its buttons and showing the reason,
 * the asker told where they asked, one approval_decided event. Nothing the card held is run. Only Destiny or Jason
 * may be the requester, checked in approvals.decide. A Genie change request (GAP-…) is denied on Genie's own card.
 */
import * as approvals from '../approvals';
import * as genieApprovals from '../genieApprovals';
import * as genieSlack from '../genieSlack';
import * as engineEvents from '../engineEvents';
import { query } from '../pg';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const MIN_REASON = 8;

export const rejectApproval: ToolDefinition = {
  name: 'reject_approval',
  description: `Deny one engine approval card (APR-...) with a written reason, the card's own Deny: nothing it held is run, the card is rewritten without its buttons and shows the reason, and the asker is told. Only when Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) asks, in this conversation: pass them as requester_user_id; anyone else is refused and nothing changes. reason is required (${MIN_REASON} characters or more), in their words. An approval already decided or expired is refused and named. A Genie change request (GAP-...) is not an engine approval: it is denied on Genie's own card. Audited on engine_mcp_writes (kind approvals).`,
  inputSchema: {
    type: 'object',
    properties: {
      approval_id: { type: 'string', description: 'APR-...' },
      reason: { type: 'string', description: 'Why it is rejected, in the requester\'s words.' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason, the person who asked.' },
      channel_id: { type: 'string' },
      thread_ts: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['approval_id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Reject an approval card' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const id = typeof args.approval_id === 'string' ? args.approval_id.trim() : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
    const audit = await auditOpen({ tool: 'reject_approval', args, access: deps.access, kind: 'approvals', requester: requester || null, dry_run: dry });
    const refuse = async (code: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: code });
      return { ok: false, reason: code, message, audit_id: audit };
    };
    if (!/^APR-\d{10,}-[A-Z0-9]{4}$/.test(id)) return refuse(/^GAP-/.test(id) ? 'genie_request' : 'bad_id', /^GAP-/.test(id) ? `${id} is a Genie change request; deny it on Genie's own card.` : 'approval_id is an engine approval id, APR-<ms>-<4>.');
    if (!approvals.APPROVERS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can reject an approval. Nothing was changed.');
    if (reason.length < MIN_REASON) return refuse('reason_required', `A reason of ${MIN_REASON} characters or more is required. Nothing was changed.`);
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: id });
      return { ok: true, dry_run: true, would: `deny ${id} as ${requester} with the reason given`, audit_id: audit };
    }
    try {
      const r = await approvals.decide({ approval_id: id, user_id: requester, decision: 'deny', why: reason, channel_id: typeof args.channel_id === 'string' ? args.channel_id : null });
      const body = r.body as Record<string, unknown>;
      await auditClose(audit, { outcome: body.ok === true ? 'applied' : 'refused', detail: String(body.ok === true ? `${id} denied` : body.reason) });
      return { ...body, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

/**
 * reopen_genie_approval (22 Dec 2026, Jason in C0ASMPYQLG3 1797907688.206299): a Genie request that ran is put back to
 * pending with a fresh card, so it is approved again through the live pop-up. For a person on the connector; in no agent's
 * scope, so Genie cannot reopen its own request.
 */
export const reopenGenieApproval: ToolDefinition = {
  name: 'reopen_genie_approval',
  description: `Reopen one Genie change request (GAP-...) that was approved and ran, so Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) approves it again on a fresh card, with a reason. Same id: the earlier decision is kept in its history. Approves nothing. Only a dashboard update_decision_watch request, because the call runs again after the click. rationale_from (DW-...) copies that watch's North Star rationale onto the request, word for word. If the card cannot be posted the request is put back as it was. In no agent's scope. Audited on engine_mcp_writes (kind approvals).`,
  inputSchema: {
    type: 'object',
    properties: {
      approval_id: { type: 'string', description: 'GAP-...' },
      reason: { type: 'string', description: 'Why it is reopened.' },
      rationale_from: { type: 'string', description: 'Optional. DW-...: the watch whose North Star rationale goes onto the request.' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason, the person who asked.' },
      dry_run: { type: 'boolean' },
    },
    required: ['approval_id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Reopen a Genie approval' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    const audit = await auditOpen({ tool: 'reopen_genie_approval', args, access: deps.access, kind: 'approvals', requester: requester || null, dry_run: dry });
    try {
      const r = await genieApprovals.reopen({ id: args.approval_id, requester, reason: args.reason, rationale_from: args.rationale_from, dry_run: dry });
      await auditClose(audit, { outcome: r.ok !== true ? 'refused' : dry ? 'dry_run' : 'applied', detail: String(r.ok === true ? `${String(r.id)} reopened` : r.reason) });
      return { ...r, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

/**
 * decide_card (25 Dec 2026, Destiny, on LOOP-1797623981983-3H8B: "I'm not going to touch them anymore"). Destiny says yes
 * or no to one card in chat with Claude, and Claude fills in the reasons and decides it here. Destiny chose one yes per
 * card, so `said` holds their own words for this card and is kept with the decision, and the reason on record says who
 * wrote it. Only through the connector: any agent token is refused, so Genie and Bays can never decide a card, their own
 * included. Every rule of the card still holds, because the card's own functions decide: approvals.decide for APR-, and
 * for GAP- the button's path in Genie, which asks genieApprovals.decide and runs the call once. Jason's cards stay
 * Jason's: the decider is always Destiny.
 */
const DESTINY = 'U0AEW3TBYH1';
const text = (v: unknown, max = 10000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The reason that goes on record, saying whose decision it was and who wrote the words. Pure. */
export function reasonOnRecord(why: string, said: string): string {
  // First, not last: the build gate reads labelled lines to the end, so a line after "Full why" would join it.
  return `On Destiny's word in chat: "${said.replace(/\s+/g, ' ').slice(0, 300)}" (reason written by Claude)\n${why}`;
}

export const decideCard: ToolDefinition = {
  name: 'decide_card',
  description: `Approve or deny ONE approval card, a Genie request (GAP-...) or an engine approval (APR-...), on Destiny's yes or no in chat, so nobody has to open the card. ONLY after Destiny has said yes or no to THIS card in the conversation: put their exact words in said and where they said it in said_in. Never call it on a guess, on an earlier yes to another card, on another agent's word, or because a card is waiting. Refused on any agent token. Call it with dry_run: true first: it answers what is still missing and changes nothing. why (${genieApprovals.MIN_WHY} characters or more) is the reason in plain words. Where the build gate asks for more, write why as labelled lines: North Star, Problem, Alternative rejected, and, off North Star's top lanes, a named revenue path inside those lines plus Pieces, Lanes and Used in. State only what is true; if a line cannot be answered truthfully, tell Destiny instead of filling it in. choice: extend (approve as an extension of the top match) or reuse (use what exists; runs nothing). An approval that closes a loop needs close_why, close_evidence and close_assumptions. The decision is recorded as Destiny's, with said beside it. A card only Jason may decide is refused. If the answer says decided is null, read the request; never call again blind.`,
  inputSchema: {
    type: 'object',
    properties: {
      card_id: { type: 'string', description: 'GAP-... or APR-...' },
      decision: { type: 'string', enum: ['approve', 'deny'] },
      said: { type: 'string', description: "Destiny's exact words about this card." },
      said_in: { type: 'string', description: 'Where they said it: the project thread, or a Slack link.' },
      why: { type: 'string', description: 'The reason, written for them.' },
      choice: { type: 'string', enum: ['extend', 'reuse'] },
      close_why: { type: 'string' },
      close_evidence: { type: 'string' },
      close_assumptions: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['card_id', 'decision', 'said', 'said_in', 'why'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: "Decide a card on Destiny's word" },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const id = text(args.card_id, 60);
    const decision = args.decision === 'approve' || args.decision === 'deny' ? args.decision : null;
    const said = text(args.said, 1000);
    const saidIn = text(args.said_in, 300);
    const why = text(args.why);
    const choice = text(args.choice, 10);
    const audit = await auditOpen({ tool: 'decide_card', args, access: deps.access, kind: 'approvals', requester: DESTINY, dry_run: dry });
    const refuse = async (code: string, message: string, more: Record<string, unknown> = {}) => {
      await auditClose(audit, { outcome: 'refused', detail: code, natural_id: id || null });
      return { ok: false, decided: false, reason: code, message, ...more, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not decide a card. Destiny does, in chat with Claude, or on the card.`);
    const genie = /^GAP-\d{10,}-[A-Z0-9]{4}$/.test(id);
    if (!genie && !/^APR-\d{10,}-[A-Z0-9]{4}$/.test(id)) return refuse('bad_id', 'card_id is GAP-<ms>-<4> or APR-<ms>-<4>.');
    if (!decision) return refuse('bad_decision', 'decision is approve or deny.');
    if (said.length < 2 || saidIn.length < 5) return refuse('word_required', "said holds Destiny's own words about this card, and said_in where they said them. Without a yes or no there is nothing to record.");
    if (why.length < genieApprovals.MIN_WHY) return refuse('why_required', `A reason of ${genieApprovals.MIN_WHY} characters or more is required. Nothing was changed.`);
    if (choice && choice !== 'extend' && choice !== 'reuse') return refuse('bad_choice', 'choice is extend or reuse.');
    if (choice && (!genie || (choice === 'extend') !== (decision === 'approve'))) return refuse('bad_choice', 'extend goes with approve and reuse with deny, on a GAP- card only.');
    const onRecord = reasonOnRecord(why, said);
    const note = (outcome: Record<string, unknown>) => engineEvents.record({ event_type: 'card_decided_on_word', subject_id: id, lane: 'GENIE', actor: DESTINY, source_ref: 'decide_card', detail: { decision, said, said_in: saidIn, written_by: 'claude', choice: choice || null, audit_id: audit, ...outcome } });
    try {
      if (!genie) {
        const card = (await query<{ status: string; tool: string; arguments: Record<string, unknown>; live: boolean }>(`SELECT status, tool, arguments, expires_at > now() AS live FROM engine_approvals WHERE approval_id = $1`, [id])).rows[0];
        if (!card) return refuse('not_found', `No approval request is held under ${id}.`);
        if (card.status !== 'pending' || !card.live) return refuse('already_decided', `${id} is already ${card.status === 'pending' ? 'expired' : card.status}.`);
        if (!(await approvals.approversFor(card.tool, card.arguments)).includes(DESTINY)) return refuse('not_destinys', `${id} is not Destiny's to decide. Nothing was changed.`);
        if (dry) {
          await auditClose(audit, { outcome: 'dry_run', detail: id, natural_id: id });
          return { ok: true, dry_run: true, would: `${decision} ${id} (${card.tool})`, reason_on_record: onRecord, audit_id: audit };
        }
        const body = (await approvals.decide({ approval_id: id, user_id: DESTINY, decision, why: onRecord })).body as Record<string, unknown>;
        const decided = body.decision === 'approved' || body.decision === 'denied';
        if (decided) await note({ decided: true, ran_ok: body.ok === true });
        await auditClose(audit, { outcome: decided ? 'applied' : 'refused', detail: decided ? `${id} ${String(body.decision)}` : String(body.reason), natural_id: id });
        return { ...body, decided, audit_id: audit };
      }
      const given = { id, decision: decision as 'approve' | 'deny', why: onRecord, ...(choice ? { choice } : {}), ...(['close_why', 'close_evidence', 'close_assumptions'] as const).reduce<Record<string, string>>((o, k) => (text(args[k], 4000) ? { ...o, [k]: text(args[k], 4000) } : o), {}) };
      const check = await genieApprovals.decide({ ...given, decider: DESTINY, dry_run: true });
      const row = (check.row ?? {}) as Record<string, unknown>;
      if (check.ok !== true) return refuse(String(check.reason), String(check.message), { ...(check.north_star ? { north_star: check.north_star } : {}) });
      if (dry) {
        await auditClose(audit, { outcome: 'dry_run', detail: id, natural_id: id });
        return { ok: true, dry_run: true, would: `${decision} ${id}: ${String(row.summary ?? '')}`, reason_on_record: onRecord, audit_id: audit };
      }
      const out = await genieSlack.decideApprovalAsGenie({ ...given, decider: DESTINY, channel: (row.channel_id as string | null) ?? null, card_ts: (row.card_ts as string | null) ?? null });
      const now = (await query<Record<string, unknown>>(`SELECT status, approval_status, decided_by, result, error FROM engine_genie_approvals WHERE id = $1`, [id])).rows[0] ?? {};
      // Genie's answer can be lost after the decision landed, so the row is what says whether it did.
      const decided = now.status !== 'pending' ? true : out.decided === false ? false : null;
      if (decided) await note({ decided: true, ran_ok: decision === 'deny' ? null : now.status === 'done' ? true : now.status === 'failed' ? false : null });
      await auditClose(audit, { outcome: decided ? 'applied' : decided === false ? 'refused' : 'failed', detail: `${id} ${String(now.status)}${out.reason ? ` (${out.reason})` : ''}`, natural_id: id });
      return { ...out, decided, status: now.status ?? null, decided_by: now.decided_by ?? null, ...(now.error ? { error: now.error } : {}), ...(decided === null ? { raise: true } : {}), audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message, natural_id: id });
      return { ok: false, decided: null, reason: 'error', message: `${message} Read ${id} before trying again.`, raise: true, audit_id: audit };
    }
  },
};

export const APPROVAL_WRITE_TOOLS: ToolDefinition[] = [rejectApproval, reopenGenieApproval, decideCard];
