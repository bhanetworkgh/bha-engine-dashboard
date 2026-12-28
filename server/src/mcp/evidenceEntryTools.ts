/**
 * log_loop_evidence (28 Dec 2026, Jason; RE-2 on 8CVV). Genie's one way to write on a loop it stewards and does not
 * own: the rules are genieEvidence.ts. Write connection, in Genie's scope only.
 */
import * as genieEvidence from '../genieEvidence';
import * as engineWrite from '../engineWrite';
import * as engineEvents from '../engineEvents';
import * as mirror from '../mirror';
import { isActiveBuilder } from '../genieApprovals';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const logLoopEvidence: ToolDefinition = {
  name: 'log_loop_evidence',
  description: `When a builder posts evidence in Slack and tags you to log it on a loop, use this, not update_record: it works on a loop you do not own, when the loop's "Genie Role" is steward or checker. It appends the evidence link, your readback and your CLOSE/DEFER view to the loop's decision_log and its Evidence Links, and can change nothing else (no owner, date or status). message_link is the builder's own message (with ?thread_ts= when it is a reply); it must tag you, ask for the logging and carry the link or file itself. Open the evidence and read it before writing "shows" and "does_not_show": say what you saw, and name what the loop still needs that this does not show. kind sets what it can carry (a CAD model or drawing is design only). verdict is a recommendation (DEFER or CLOSE_RECOMMENDED) and never closes. A refusal says which rule; report it as it is. Read the answer back before saying it is logged.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'LOOP-...' },
      message_link: { type: 'string', description: "The Slack link of the builder's message that posted the evidence and asked for it to be logged." },
      kind: { type: 'string', enum: Object.keys(genieEvidence.PROOF_BY_KIND) },
      evidence_url: { type: 'string', description: 'The link, exactly as that message carries it.' },
      evidence_file_id: { type: 'string', description: 'Or the id of a file attached to that message.' },
      shows: { type: 'string', description: 'What the evidence shows.' },
      does_not_show: { type: 'string', description: 'What it does not show that the loop still needs.' },
      verdict: { type: 'string', enum: [...genieEvidence.VERDICTS] },
      verdict_reason: { type: 'string' },
      missing: { type: 'array', items: { type: 'string' } },
      channel_id: { type: 'string' },
      thread_ts: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['loop_id', 'message_link', 'kind', 'shows', 'does_not_show'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: "Log a builder's evidence on a stewarded loop" },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const loopId = s(args.loop_id);
    const audit = await auditOpen({ tool: 'log_loop_evidence', args, access: deps.access, kind: 'loops', requester: null, dry_run: dry });
    const refused = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}` });
      return { ok: false, written: false, reason, message, audit_id: audit };
    };
    const held = await mirror.lookup('loops', { filters: [{ op: 'f', name: 'natural_id', value: loopId }], limit: 2, order: 'created_desc' });
    if (!held.rows.length) return refused('not_found', `No loop ${loopId} is held. Nothing was written.`);
    if (held.rows.length > 1) return refused('held_twice', `${loopId} is held on more than one row, so it is not picked between. Nothing was written.`);
    const row = held.rows[0];
    const planned = await genieEvidence.plan(
      { natural_id: loopId, fields: (row.fields ?? {}) as Record<string, unknown> },
      {
        message_link: s(args.message_link), kind: s(args.kind), evidence_url: s(args.evidence_url), evidence_file_id: s(args.evidence_file_id),
        shows: s(args.shows), does_not_show: s(args.does_not_show), verdict: s(args.verdict), verdict_reason: s(args.verdict_reason),
        missing: Array.isArray(args.missing) ? args.missing.map(String) : null,
      },
      { isBuilder: isActiveBuilder },
    );
    if (!planned.ok) return refused(planned.reason, planned.message);
    if (planned.already_logged) {
      await auditClose(audit, { outcome: 'applied', detail: 'already logged', record_id: row.id, natural_id: loopId });
      return { ok: true, written: false, already_logged: true, loop_id: loopId, message: 'This evidence from this message is already on the loop. Nothing was added.', audit_id: audit };
    }
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', record_id: row.id, natural_id: loopId });
      return { ok: true, written: false, dry_run: true, loop_id: loopId, would_append: planned.entries, audit_id: audit };
    }
    try {
      await engineWrite.patchRecord('loops', String(row.id), planned.patch, { endpoint: 'mcp:log_loop_evidence', method: 'MCP', key_label: 'MCP_WRITE_TOKEN', t0: Date.now(), note: 'via MCP log_loop_evidence' }, loopId);
      const after = ((await mirror.readRow('loops', row.id))?.fields ?? {}) as Record<string, unknown>;
      const log = Array.isArray(after.decision_log) ? after.decision_log.map(String) : [];
      const readBack = planned.entries.every((e) => log.includes(e));
      await engineEvents.record({ event_type: 'genie_evidence_logged', subject_id: loopId, lane: s(after.lane_tag), actor: deps.agent ?? 'claude connector', source_ref: s(args.message_link), detail: { posted_by: planned.author, entries: planned.entries.length, audit_id: audit } });
      await auditClose(audit, { outcome: readBack ? 'applied' : 'failed', detail: `${planned.entries.length} evidence entries${readBack ? ', read back' : ', NOT read back'}`, record_id: row.id, natural_id: loopId });
      return { ok: readBack, written: true, read_back: readBack, loop_id: loopId, appended: planned.entries, audit_id: audit, ...(readBack ? {} : { raise: true }) };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message, record_id: row.id, natural_id: loopId });
      return { ok: false, written: false, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

export const EVIDENCE_ENTRY_WRITE_TOOLS: ToolDefinition[] = [logLoopEvidence];
