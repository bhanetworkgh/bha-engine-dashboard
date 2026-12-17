/**
 * `rewrite_approved_card` (11 Nov 2026, Destiny): an approved log's review card rewritten to say whose log it
 * was, the session, when, and who approved it (../reviewCard.ts markApproved, the function Submit Actions calls
 * at the Approve click). For cards approved before that went in. Write connection, no agent's scope, refused on
 * any agent token, Destiny or Jason. Audited on engine_mcp_writes, kind codex.
 */
import * as reviewCard from '../reviewCard';
import * as engineWrite from '../engineWrite';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const ADMINS = new Set(['U0AEW3TBYH1', 'U0A9V97949F']);
const str = (a: Record<string, unknown>, k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');

export const rewriteApprovedCard: ToolDefinition = {
  name: 'rewrite_approved_card',
  description: "Rewrite an approved log's review card in Jason's review channel so it says whose log it was: builder and approver tagged, the session title and link, the session date, when it was approved, and its Submission or Codex ID. The same card Approve now draws. For cards approved before 11 Nov 2026's fix. The card is found from the log's Review Card Channel and TS. approver_user_id is who approved it (the pay note's decided_by). dry_run builds it and sends nothing. HELD HERE: Destiny or Jason; refused on any agent token. Audited.",
  inputSchema: {
    type: 'object',
    properties: {
      submission_id: { type: 'string' },
      approver_user_id: { type: 'string' },
      approved_at: { type: 'string', description: 'ISO time; defaults to the row\'s Jason Reviewed At.' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['submission_id', 'approver_user_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: "Rewrite an approved log's review card" },
  handler: async (args, deps) => {
    const requester = str(args, 'requester_user_id');
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'rewrite_approved_card', args, access: deps.access, kind: 'codex', requester: requester || null, dry_run: dry });
    const refuse = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}`, guard_result: { reason } });
      return { ok: false, reason, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not rewrite a review card.`);
    if (!ADMINS.has(requester)) return refuse('not_permitted', 'Only Destiny or Jason may rewrite a review card.');
    try {
      const r = await reviewCard.markApproved({ submission_id: args.submission_id, approver_user_id: args.approver_user_id, approved_at: args.approved_at, dry_run: dry });
      await auditClose(audit, { outcome: dry ? 'dry_run' : 'updated', detail: `${r.submission_id}: ${dry ? 'would rewrite' : 'rewrote'} its card as approved`, natural_id: String(r.submission_id) });
      return { ...r, audit_id: audit };
    } catch (e) {
      if (e instanceof reviewCard.CardError) return refuse(e.reason, e.message);
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};

/** `complete_parked_log` (20 Nov 2026, Destiny): a parked log's missing answers filled straight in, no second review (../reviewCard.ts completeParked). */
export const completeParkedLog: ToolDefinition = {
  name: 'complete_parked_log',
  description: "Complete a log the completeness check parked, with no second review: the missing answers go onto the Codex row and the Layer 0 row (Status completed, which stops the reminders and deletes the 'In review, incomplete' notice), and Jason's review card loses its 'Codex incomplete' banner, shows what was supplied, and its Approve no longer needs an early reason. answers maps each missing field (as the Layer 0 row names it, e.g. proof_type) to its answer. Only for a log still Pending. dry_run reads the card and says what would change. HELD HERE: Destiny or Jason; refused on any agent token. Audited.",
  inputSchema: {
    type: 'object',
    properties: {
      submission_id: { type: 'string' },
      answers: { type: 'object', description: 'Missing field -> answer, e.g. { "proof_type": "..." }.' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['submission_id', 'answers', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Complete a parked log without a second review' },
  handler: async (args, deps) => {
    const requester = str(args, 'requester_user_id');
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'complete_parked_log', args, access: deps.access, kind: 'codex', requester: requester || null, dry_run: dry });
    const refuse = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}`, guard_result: { reason } });
      return { ok: false, reason, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not complete a parked log.`);
    if (!ADMINS.has(requester)) return refuse('not_permitted', 'Only Destiny or Jason may complete a parked log.');
    try {
      const ctx: engineWrite.WriteCtx = { endpoint: 'mcp:complete_parked_log', method: 'PATCH', key_label: 'MCP_WRITE_TOKEN', t0: Date.now(), note: 'completed by hand, no second review' };
      const r = await reviewCard.completeParked(args, (kind, id, fields) => engineWrite.patchRecord(kind, id, fields, ctx));
      await auditClose(audit, { outcome: dry ? 'dry_run' : r.ok ? 'updated' : 'error', detail: `${r.submission_id}: ${dry ? 'would complete' : 'completed'} with no second review${r.ok === false ? `; ${r.message}` : ''}`, natural_id: String(r.submission_id) });
      return { ...r, audit_id: audit };
    } catch (e) {
      if (e instanceof reviewCard.CardError) return refuse(e.reason, e.message);
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};


/**
 * `refresh_review_card` (26 Nov 2026, Destiny): a Pending log's review card rewritten from its Codex row, the pay
 * part and the held pay it releases (../reviewCard.ts refreshPay, the same function /api/engine/review-card/refresh-pay
 * runs), and, when `verdict` is given, the verdict line corrected with a completeness note under the reason.
 */
export const refreshReviewCard: ToolDefinition = {
  name: 'refresh_review_card',
  description: "Rewrite a Pending log's review card in place from its Codex row: the Suggested pay part, the held pay on earlier logs it releases, and the buttons' pop-up suggestion. With verdict, the verdict line is replaced and verdict_note is shown under the reviewer's reason as a Completeness note (the reason itself is kept). why is the line saying why it was rewritten. dry_run builds it and sends nothing. HELD HERE: Destiny or Jason; refused on any agent token. Audited.",
  inputSchema: {
    type: 'object',
    properties: {
      submission_id: { type: 'string' },
      why: { type: 'string' },
      verdict: { type: 'string' },
      verdict_note: { type: 'string' },
      not_extra: { type: 'boolean', description: 'The card was drawn as an extra log of the day but the log is the day\'s own: the extra-log header and banner come off and the review\'s verdict, reason, red flags, improvement prompt and action required go back on, with verdict_note as a correction note.' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['submission_id', 'requester_user_id', 'why'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: "Rewrite a Pending log's review card" },
  handler: async (args, deps) => {
    const requester = str(args, 'requester_user_id');
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'refresh_review_card', args, access: deps.access, kind: 'codex', requester: requester || null, dry_run: dry });
    const refuse = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}`, guard_result: { reason } });
      return { ok: false, reason, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not rewrite a review card.`);
    if (!ADMINS.has(requester)) return refuse('not_permitted', 'Only Destiny or Jason may rewrite a review card.');
    try {
      const r = await reviewCard.refreshPay({ submission_id: args.submission_id, why: args.why, verdict: args.verdict, verdict_note: args.verdict_note, not_extra: args.not_extra === true || args.not_extra === 'true', dry_run: dry });
      await auditClose(audit, { outcome: dry ? 'dry_run' : 'updated', detail: `${r.submission_id}: ${dry ? 'would rewrite' : 'rewrote'} its review card${args.verdict ? ` (verdict ${String(args.verdict)})` : ''}`, natural_id: String(r.submission_id) });
      return { ...r, audit_id: audit };
    } catch (e) {
      if (e instanceof reviewCard.CardError) return refuse(e.reason, e.message);
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};

export const REVIEW_CARD_WRITE_TOOLS: ToolDefinition[] = [rewriteApprovedCard, completeParkedLog, refreshReviewCard];
