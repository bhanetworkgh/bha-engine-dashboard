/**
 * promote_proof_pack (11 Dec 2026, Destiny; SOP 8800e110 section 9). Write connection, in Bays' and so Genie's scope,
 * intent-checked. Checks a P1 proof pack against the Evidence Promotion bar and, only when it is met, tags the Codex
 * log engine-accepted. dry_run (the default) says what blocks and who owns each blocker. It changes no pay and no loop.
 */
import * as proofPromotion from '../proofPromotion';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const promoteProofPack: ToolDefinition = {
  name: 'promote_proof_pack',
  description: `Check a P1-critical proof pack against SOP 8800e110 section 9 (Evidence Promotion) and, when the bar is met and dry_run is false, tag its Codex log engine-accepted, write the canonical Summary (acceptance time, scope, proof types, evidence, documented gaps with owners) and add a 'documented gap, non-blocking' note to each gap loop, each read back. The server reads every EV (held, not a test), CI for each head (green by read_ci_status), and each PR; you list any contradiction between records (an empty list means you found none) and each documented gap with its owner and loop. Any blocker means nothing is written and the answer says who owns it. Defaults to dry_run. Changes no pay and no loop.`,
  inputSchema: {
    type: 'object',
    properties: {
      submission_id: { type: 'string', description: 'The Codex log, for example U0BNQGG020Y_1797006740517.' },
      scope: { type: 'string', description: 'One line: what the pack proves and no more (for example "0.4.7 drain grace 60 s only"). Required. It goes onto the Summary.' },
      evs: { type: 'array', items: { type: 'string' } },
      ci: { type: 'array', items: { type: 'object', properties: { repo: { type: 'string' }, sha: { type: 'string' } }, required: ['repo', 'sha'] } },
      prs: { type: 'array', items: { type: 'object', properties: { repo: { type: 'string' }, number: { type: 'integer' } }, required: ['repo', 'number'] } },
      loops: { type: 'array', items: { type: 'string' } },
      proof_types: { type: 'array', items: { type: 'object', properties: { part: { type: 'string' }, type: { type: 'string', enum: ['live_natural', 'test_forced'] } }, required: ['part', 'type'] } },
      contradictions: { type: 'array', items: { type: 'string' }, description: 'Every place two records disagree and the log does not explain it. Empty only if you found none.' },
      gaps: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, owner: { type: 'string' }, loop_id: { type: 'string' } }, required: ['text', 'owner', 'loop_id'] } },
      requester_user_id: { type: 'string', description: 'The person who asked.' },
      dry_run: { type: 'boolean', description: 'Default true.' },
    },
    required: ['submission_id', 'scope', 'evs', 'ci', 'loops', 'proof_types', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Promote a proof pack' },
  handler: async (args, deps) => {
    const dry = args.dry_run !== false;
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    const audit = await auditOpen({ tool: 'promote_proof_pack', args, access: deps.access, kind: 'codex', requester: requester || null, dry_run: dry });
    if (!/^U[A-Z0-9]{8,}$/.test(requester)) {
      await auditClose(audit, { outcome: 'refused', detail: 'requester_required' });
      return { ok: false, reason: 'requester_required', message: 'requester_user_id must be the Slack id of the person who asked.', audit_id: audit };
    }
    try {
      const out = await proofPromotion.promote(args as unknown as proofPromotion.PackInput, requester, { dry_run: dry });
      await auditClose(audit, { outcome: out.promoted === true ? 'applied' : dry ? 'dry_run' : 'refused', detail: String(out.promoted === true ? 'engine-accepted' : out.reason ?? (out.promotable === false ? 'blocked' : 'dry run')).slice(0, 200) });
      return { ...out, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

export const PROOF_PROMOTION_WRITE_TOOLS: ToolDefinition[] = [promoteProofPack];
