/** The loop-closure helper's two tools (23 Dec 2026, JQBA). Rules: server/src/loopClosure.ts. */
import * as lc from '../loopClosure';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const LOOP_RE = /^LOOP-\d{6,}-[A-Z0-9]{3,6}$/;
const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export const checkLoopClosure: ToolDefinition = {
  name: 'check_loop_closure',
  description:
    'Whether a loop is finished and can be closed, and if not, exactly what is missing. Use it for "can we close X", "is X ready to close" or "which loops can be closed". With loop_id it reads that loop; without, every open loop that carries both a pull request link and an evidence record. The criteria (Jason, 12 Dec 2026, on TLW9), all needed: every linked pull request merged (an invoice-only hardware loop with a passing invoice check needs none, SOP e1bebf8f) and passing the CI gate (SOP 081b6e04: CI green on its head, or on a later commit that contains it and is shown deployed; the missing proof is named), a current non-test EV record that states its proof type, a sign-off on the loop (a DECISION line by Jason or Destiny), no open watch it cites left unsettled, the existing close rules passing, and the proof covering everything the loop asked for. Returns ready, missing[], the proof list (evidence ids, pull requests, CI runs, sign-off) and the drafted close. A Closed loop is read against the same list. Say missing[] as written. Read only: it closes and posts nothing; propose_loop_close asks the owner.',
  inputSchema: { type: 'object', properties: { loop_id: { type: 'string', description: 'LOOP-… in full. Leave out to read every candidate.' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Check whether a loop can be closed' },
  handler: async (args) => {
    const id = s(args.loop_id).toUpperCase();
    if (!id) {
      const r = await lc.survey();
      return { ok: true, ...r, ready: r.ready.map((x) => ({ loop_id: x.loop_id, owner: x.owner, proof: x.proof })) };
    }
    if (!LOOP_RE.test(id)) return { ok: false, reason: 'bad_loop_id', message: 'loop_id is the full id, LOOP-<number>-<letters>.' };
    return lc.check(id);
  },
};

export const proposeLoopClose: ToolDefinition = {
  name: 'propose_loop_close',
  description:
    'Put a finished loop\'s close to its owner, with the proof list, in the loop\'s own Slack thread. It checks everything check_loop_closure checks and posts only when nothing is missing (not_ready names what is). It never closes: the owner, Jason or Destiny replies "close <last four>" there, and the dashboard checks again, closes it with that proof and says so in the thread within five minutes. "keep <last four> open" leaves it. The same proof is put to a person once (already_proposed gives the link). dry_run returns the exact post and posts nothing. Do not also close the loop yourself after proposing it.',
  inputSchema: {
    type: 'object',
    properties: { loop_id: { type: 'string', description: 'LOOP-… in full.' }, requester_user_id: { type: 'string', description: 'Slack id (U…) of the person who asked.' }, dry_run: { type: 'boolean' } },
    required: ['loop_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Propose closing a finished loop' },
  handler: async (args, deps) => {
    const id = s(args.loop_id).toUpperCase();
    const requester = s(args.requester_user_id).toUpperCase();
    if (!LOOP_RE.test(id)) return { ok: false, reason: 'bad_loop_id', message: 'loop_id is the full id, LOOP-<number>-<letters>. Nothing was posted.' };
    if (!/^[UW][A-Z0-9]{6,}$/.test(requester)) return { ok: false, reason: 'requester_required', message: '"requester_user_id" must be the Slack id (U…) of the person asking. Nothing was posted.' };
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'propose_loop_close', args, access: deps.access, kind: 'loops', requester, dry_run: dry });
    try {
      const r = await lc.propose(id, requester, { dry });
      await auditClose(audit, { outcome: dry && r.ok ? 'dry_run' : r.posted ? 'posted' : r.ok ? 'unchanged' : 'refused', detail: r.reason ? `${r.reason}: ${r.message.slice(0, 600)}` : r.link, natural_id: id });
      return { ...r, audit_id: audit };
    } catch (e) {
      await auditClose(audit, { outcome: 'failed', detail: e instanceof Error ? e.message : String(e), natural_id: id });
      throw e;
    }
  },
};

export const LOOP_CLOSURE_READ_TOOLS: ToolDefinition[] = [checkLoopClosure];
export const LOOP_CLOSURE_WRITE_TOOLS: ToolDefinition[] = [proposeLoopClose];
