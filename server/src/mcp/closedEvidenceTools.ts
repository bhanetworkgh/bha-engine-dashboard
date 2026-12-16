/**
 * read_closed_evidence (16 Dec 2026, Destiny — LOOP-1797426903240-THKU, the HYQL class).
 *
 * Read only, both connections, in Genie's scope. It answers two questions Genie could not
 * reach before: (1) which Closed loops do not carry the evidence a close needs, and whether
 * the engine can link it deterministically; (2) why a close was refused, by audit id
 * (engine_mcp_writes), so a refused close is explained from the record and not from memory.
 */
import * as mirror from '../mirror';
import * as closedEvidence from '../closedEvidence';
import type { ToolDefinition } from './tools';

export const readClosedEvidence: ToolDefinition = {
  name: 'read_closed_evidence',
  description:
    'Closed loops that lack the evidence a close needs (Close Why, Close Evidence that resolves, Close Assumptions, a held non-test EV record, and a proof type for a watched builder), and why a close was refused. Without arguments: every such Closed loop from the last 14 days, each with its gaps and `link`, the one EV record the engine can link deterministically (null when it cannot decide), plus the newest refused closes. With loop_id: that loop only. With audit_id: the refusal recorded on that engine_mcp_writes row, with its reason in full. The engine sweeps this every 30 minutes: a deterministic match is linked onto Close Evidence, anything else is raised as an incident for a person. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'One loop, e.g. LOOP-1796137546802-HYQL.' },
      audit_id: { type: 'number', description: 'An engine_mcp_writes id, as an update_record or archive_record refusal reports it.' },
      days: { type: 'number', description: 'Window in days (default 14, at most 90).' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Closed loops without evidence, and close refusals' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const loopId = typeof args.loop_id === 'string' && args.loop_id.trim() ? args.loop_id.trim() : undefined;
    const auditId = Number(args.audit_id) > 0 ? Number(args.audit_id) : undefined;
    const days = Math.max(1, Math.min(90, Number(args.days) || closedEvidence.RULE.window_days));
    const out: Record<string, unknown> = {};
    if (auditId) {
      const r = await closedEvidence.refusals({ auditId });
      out.refusals = r;
      if (!r.length) out.note = `Audit ${auditId} is not a refused update_record, update_records or archive_record call.`;
    } else {
      const f = await closedEvidence.findings(days, loopId);
      out.window_days = days;
      out.closed_without_evidence = f.map((x) => ({ loop_id: x.loop_id, title: x.title, gaps: x.gaps, link: x.link }));
      out.count = f.length;
      out.refusals = await closedEvidence.refusals({ loopId, days: Math.min(days, 14), limit: 10 });
    }
    await mirror.logWrite({ endpoint: 'mcp:read_closed_evidence', kind: 'closed_evidence', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: JSON.stringify(args).slice(0, 300), ms: Date.now() - t0 });
    return out;
  },
};

export const CLOSED_EVIDENCE_READ_TOOLS: ToolDefinition[] = [readClosedEvidence];
