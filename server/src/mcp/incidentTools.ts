/**
 * Close ledger incidents over MCP (1 Oct 2026, Destiny).
 *
 *   close_incidents — write connection only. The Engine health page's own
 *                     close (health.closeIncidents, the same function the
 *                     button calls): each incident is closed in the BHARAG
 *                     ledger first, with its own lane key, as manually
 *                     resolved, and marked closed here only once the ledger
 *                     has accepted it. A refusal comes back per incident with
 *                     BHARAG's own reason.
 *
 * Built because three test incidents from the Monitoring Twin simulator could
 * only be closed by a person clicking the page. The page's guard is kept: the
 * caller must state how many it is closing (`confirm: "CLOSE <n>"`), and a
 * call without it, or with `dry_run`, changes nothing and says what would
 * happen. Every call is audited on engine_mcp_writes, refused and dry-run
 * ones included, like every other write tool.
 */
import { query } from '../pg';
import * as events from '../events';
import * as health from '../health';
import * as repairs from '../repairs';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const MAX = 50;

export const closeIncidentsTool: ToolDefinition = {
  name: 'close_incidents',
  description:
    'Close open incidents in the BHARAG incident ledger as manually resolved — the Engine health page\'s own close, through the same function. test: true also marks each one closed as a test (see mark_incidents_test). ids: the incident ids as the page lists them (e.g. INC-BAYS.AGENT-038), at most 50. reason: why they are being closed (required, kept on the audit line). confirm: exactly "CLOSE <n>" where n is the number of ids; without it, or with dry_run true, nothing is changed and the answer says what each id would do (already closed, not held, or would close; an incident this dashboard marked closed is checked in the ledger and closed there if still open). Each incident is closed in the ledger first with its own lane key, and marked closed on the dashboard only once the ledger accepts; a refusal comes back per id with BHARAG\'s reason. Returns {closed, failed, skipped, results, note}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      ids: { type: 'array', items: { type: 'string' }, description: 'Incident ids, e.g. ["INC-BAYS.AGENT-038"].' },
      reason: { type: 'string', description: 'Why these are being closed, e.g. "test noise from the Monitoring Twin simulator".' },
      confirm: { type: 'string', description: 'Exactly "CLOSE <n>", n the number of ids.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking, for the audit line.' },
      test: { type: 'boolean', description: 'true when these are tests, probes or noise rather than real faults: each one closed is also marked a test, with the reason, so the self-healing scorecard counts it apart instead of as a person\'s close.' },
      dry_run: { type: 'boolean' },
    },
    required: ['ids', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true, title: 'Close ledger incidents' },
  handler: async (args, deps) => {
    const ids = Array.isArray(args.ids) ? [...new Set(args.ids.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()))] : [];
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() || null : null;
    const confirmed = typeof args.confirm === 'string' && args.confirm.trim() === `CLOSE ${ids.length}`;
    const dry = args.dry_run === true || !confirmed;
    const audit = await auditOpen({ tool: 'close_incidents', args, access: deps.access, kind: 'incidents', requester, dry_run: dry });

    if (!ids.length || ids.length > MAX || reason.length < 3) {
      const message = !ids.length ? 'Send ids: the incident ids to close.' : ids.length > MAX ? `${ids.length} ids is more than the ${MAX} this closes at once.` : 'Send a reason (at least 3 characters).';
      await auditClose(audit, { outcome: 'refused', detail: message });
      return { ok: false, reason: 'bad_argument', message, audit_id: audit };
    }

    if (dry) {
      const held = await query<{ natural_id: string; lane_id: string | null; open_now: boolean | null; status: string | null; wf: string | null }>(
        `SELECT natural_id, lane_id, open_now, fields->>'resolution_status' AS status, fields->'payload'->>'workflow_or_scenario' AS wf
           FROM engine_incidents WHERE natural_id = ANY($1::text[])`,
        [ids],
      );
      const by = new Map(held.rows.map((r) => [r.natural_id, r]));
      const preview = ids.map((id) => {
        const r = by.get(id);
        if (!r) return { id, would: 'skip', why: 'not held on this dashboard' };
        if (r.status && r.status !== 'open' && r.status !== 'retrying') return { id, would: 'skip', why: `already closed (${r.status})` };
        // Marked closed on this dashboard only: the real close asks the ledger, so the preview does not claim it is done.
        if (r.open_now === false) return { id, would: 'check_ledger_then_close', lane: r.lane_id, why: 'closed here; the ledger is asked, and it is closed there only if it is still open', status: r.status, workflow: r.wf };
        return { id, would: 'close', lane: r.lane_id, status: r.status, workflow: r.wf };
      });
      const note = confirmed ? 'dry_run: nothing changed.' : `Nothing changed. To close, call again with confirm "CLOSE ${ids.length}".`;
      await auditClose(audit, { outcome: 'dry_run', detail: `${preview.filter((p) => p.would === 'close' || p.would === 'check_ledger_then_close').length} of ${ids.length} would close or be checked in the ledger`, after: preview });
      return { ok: true, dry_run: true, preview, note, audit_id: audit };
    }

    try {
      const actor = `mcp:${deps.access}${requester ? ` (${requester})` : ''} — ${reason}`;
      const r = await health.closeIncidents(ids, actor);
      if (args.test === true) {
        const closedIds = r.results.filter((x) => x.outcome === 'closed').map((x) => x.id);
        if (closedIds.length) await markTest(closedIds, reason, actor);
      }
      const outcome = r.failed ? (r.closed ? 'partial' : 'failed') : 'applied';
      await auditClose(audit, { outcome, detail: r.note.slice(0, 500), natural_id: ids.join(',').slice(0, 200), after: r.results });
      return { ok: r.failed === 0, ...r, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, audit_id: audit };
    }
  },
};

/**
 * Retry now over MCP (7 Oct 2026, Destiny — LOOP-1791322278282-DC07).
 *
 *   retry_incident — write connection only. The Retries tab's own Retry now
 *                    (health.retryNow, the function the button calls): the
 *                    same cap of three, the same refusal without an execution
 *                    id, the same POST to the healer webhook with the server's
 *                    key. It hands the retry to the healer; whether the run
 *                    recovered is written to retry_attempts by the healer.
 */
export const retryIncidentTool: ToolDefinition = {
  name: 'retry_incident',
  description:
    'Retry now for one incident — the Engine health Retries tab\'s own button, through the same function. incident_id: the id as the Retries tab lists it (e.g. INC-BAYS.AGENT-038). reason: why it is being retried (required, kept on the audit line). Refused, changing nothing, when no retry row is held for the incident, when the run already recovered (a retry would repeat work already done), or when the row carries no execution id. A row that has used all three automatic attempts is refused on the page but allowed here, because a reason is given. dry_run true calls nothing and answers what the row holds and whether a retry would be sent. On success the retry has been handed to the healer, not proven: the healer writes the result (Recovered or Exhausted) to retry_attempts, so read that row afterwards. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      incident_id: { type: 'string', description: 'The incident id, e.g. "INC-BAYS.AGENT-038".' },
      reason: { type: 'string', description: 'Why it is being retried.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking, for the audit line.' },
      dry_run: { type: 'boolean' },
    },
    required: ['incident_id', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Retry an incident now' },
  handler: async (args, deps) => {
    const id = typeof args.incident_id === 'string' ? args.incident_id.trim() : '';
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() || null : null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'retry_incident', args, access: deps.access, kind: 'incidents', requester, dry_run: dry });

    if (!id || reason.length < 3) {
      const message = !id ? 'Send incident_id.' : 'Send a reason (at least 3 characters).';
      await auditClose(audit, { outcome: 'refused', detail: message });
      return { ok: false, reason: 'bad_argument', message, audit_id: audit };
    }

    try {
      if (dry) {
        const held = (await health.retries()).find((r) => r.incident_id === id);
        const recovered = String(held?.status ?? '').toLowerCase() === 'recovered';
        const would = !held || recovered || !held.execution_id ? 'refuse' : 'retry';
        const why = !held ? 'no retry row is held for this incident' : recovered ? 'the run already recovered' : !held.execution_id ? 'the row carries no execution id' : (held.attempts ?? 0) >= 3 ? 'past the cap of three, allowed here because a reason is given' : null;
        const row = held ? { status: held.status, attempts: held.attempts ?? 0, execution_id: held.execution_id, workflow: held.workflow, failed_node: held.failed_node, lane: held.lane } : null;
        await auditClose(audit, { outcome: 'dry_run', detail: `would ${would}${why ? `: ${why}` : ''}`, natural_id: id, after: row });
        return { ok: true, dry_run: true, incident_id: id, would, why, row, note: 'dry_run: nothing was sent to the healer.', audit_id: audit };
      }
      const actor = `mcp:${deps.access}${requester ? ` (${requester})` : ''} — ${reason}`;
      const r = await health.retryNow(id, actor, { pastCap: true });
      await auditClose(audit, { outcome: r.ok ? 'applied' : 'refused', detail: r.message.slice(0, 500), natural_id: id, after: r });
      return { ...r, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, audit_id: audit };
    }
  },
};


/**
 *   act_on_prepared_fix — write connection only (2026-10-08, Destiny, for
 *                    LOOP-1790805930203-SNI2). The Repairs tab's own Apply and
 *                    Discard (repairs.actOnPrepared, the function the buttons
 *                    call): the same refusals, the same POST to the repair
 *                    bridge with the server's key, the row stamped with what
 *                    the bridge says happened. Apply publishes a fix to a
 *                    protected workflow or agent, so a reason is required.
 */
export const actOnPreparedFixTool: ToolDefinition = {
  name: 'act_on_prepared_fix',
  description:
    'Apply or Discard a fix the repair bridge prepared but did not publish — the Engine health Repairs tab\'s own two buttons, through the same function. repair_id: the id as the Repairs tab lists it (e.g. REP-cnOz6iomtnWVXjso-29967). action: "apply" publishes exactly the tested draft through the bridge, which then watches real runs and puts the old version back if one fails the same way; "discard" throws the draft away. reason: why (required, kept on the audit line). Refused, changing nothing, when no such repair is held, when it has no prepared fix, when the fix is no longer pending, or when the bridge refuses (the live version or the draft moved since the test). dry_run true calls nothing and answers what the row holds and whether the action would be sent. On apply, success means the bridge published; whether the fix held is posted back later by the bridge and shows as prepared_state held, reverted or unproven. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      repair_id: { type: 'string', description: 'The repair id, e.g. "REP-cnOz6iomtnWVXjso-29967".' },
      action: { type: 'string', enum: ['apply', 'discard'] },
      reason: { type: 'string', description: 'Why it is being applied or discarded.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking, for the audit line.' },
      dry_run: { type: 'boolean' },
    },
    required: ['repair_id', 'action', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: 'Apply or discard a prepared fix' },
  handler: async (args, deps) => {
    const id = typeof args.repair_id === 'string' ? args.repair_id.trim() : '';
    const action = args.action === 'apply' || args.action === 'discard' ? args.action : null;
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() || null : null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'act_on_prepared_fix', args, access: deps.access, kind: 'repairs', requester, dry_run: dry });

    if (!id || !action || reason.length < 3) {
      const message = !id ? 'Send repair_id.' : !action ? 'Send action: "apply" or "discard".' : 'Send a reason (at least 3 characters).';
      await auditClose(audit, { outcome: 'refused', detail: message });
      return { ok: false, reason: 'bad_argument', message, audit_id: audit };
    }

    try {
      if (dry) {
        const held = (await repairs.list()).repairs.find((r) => r.repair_id === id) ?? null;
        const why = !held ? 'no repair is held with this id' : !held.prepared_fix ? 'the repair has no prepared fix' : held.prepared_state !== 'pending' ? `the prepared fix is already ${held.prepared_state}` : null;
        const row = held ? { workflow_name: held.workflow_name, failed_node: held.failed_node, prepared_state: held.prepared_state, prepared_fix: held.prepared_fix } : null;
        await auditClose(audit, { outcome: 'dry_run', detail: `would ${why ? 'refuse: ' + why : action}`, natural_id: id, after: row });
        return { ok: true, dry_run: true, repair_id: id, would: why ? 'refuse' : action, why, row, note: 'dry_run: nothing was sent to the bridge.', audit_id: audit };
      }
      const actor = `mcp:${deps.access}${requester ? ` (${requester})` : ''} — ${reason}`;
      const r = await repairs.actOnPrepared(id, action, actor);
      const after = { ok: r.ok, message: r.message, prepared_state: r.repair?.prepared_state ?? null, prepared_fix: r.repair?.prepared_fix ?? null };
      await auditClose(audit, { outcome: r.ok ? 'applied' : 'refused', detail: r.message.slice(0, 500), natural_id: id, after });
      return { ok: r.ok, repair_id: id, action, message: r.message, prepared_state: after.prepared_state, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, audit_id: audit };
    }
  },
};


/** Marks incidents as tests on this dashboard's copy. The ledger's blob is never touched. */
async function markTest(ids: string[], reason: string, by: string): Promise<string[]> {
  const r = await query<{ natural_id: string }>(
    `UPDATE engine_incidents SET test_reason = $2, test_marked_by = $3, test_marked_at = now() WHERE natural_id = ANY($1::text[]) RETURNING natural_id`,
    [ids, reason, by],
  );
  return r.rows.map((x) => x.natural_id);
}

/**
 * Mark incidents as tests (19 Oct 2026, Destiny — D2.5).
 *
 *   mark_incidents_test — write connection only, no agent's scope. Sets (or, with
 *                         test false, clears) the test mark on incidents this
 *                         dashboard holds, open or closed, with a reason. The
 *                         self-healing scorecard counts a marked incident apart
 *                         from real faults. Nothing is sent to the ledger and the
 *                         incident's own record is unchanged.
 */
export const markIncidentsTestTool: ToolDefinition = {
  name: 'mark_incidents_test',
  description:
    'Mark incidents as tests, probes or noise rather than real faults, or clear that mark. ids: incident ids as Engine health lists them, at most 50. reason: why (required, at least 3 characters, kept on the incident and the audit line). test: true to mark (the default), false to clear. confirm: exactly "MARK <n>" (or "CLEAR <n>") where n is the number of ids; without it, or with dry_run, nothing changes and the answer previews each id. Changes only this dashboard\'s test mark: nothing is sent to the BHARAG ledger and the incident is not closed or reopened. The self-healing scorecard counts a marked incident apart from real faults. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      ids: { type: 'array', items: { type: 'string' } },
      reason: { type: 'string' },
      test: { type: 'boolean', description: 'true marks (default), false clears.' },
      confirm: { type: 'string', description: 'Exactly "MARK <n>", or "CLEAR <n>" when test is false.' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['ids', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Mark incidents as tests' },
  handler: async (args, deps) => {
    const ids = Array.isArray(args.ids) ? [...new Set(args.ids.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()))] : [];
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() || null : null;
    const mark = args.test !== false;
    const word = mark ? 'MARK' : 'CLEAR';
    const confirmed = typeof args.confirm === 'string' && args.confirm.trim() === `${word} ${ids.length}`;
    const dry = args.dry_run === true || !confirmed;
    const audit = await auditOpen({ tool: 'mark_incidents_test', args, access: deps.access, kind: 'incidents', requester, dry_run: dry });
    if (!ids.length || ids.length > MAX || reason.length < 3) {
      const message = !ids.length ? 'Send ids: the incident ids to mark.' : ids.length > MAX ? `${ids.length} ids is more than the ${MAX} this marks at once.` : 'Send a reason (at least 3 characters).';
      await auditClose(audit, { outcome: 'refused', detail: message });
      return { ok: false, reason: 'bad_argument', message, audit_id: audit };
    }
    const held = await query<{ natural_id: string; open_now: boolean | null; test_reason: string | null; wf: string | null; resolved_by: string | null }>(
      `SELECT natural_id, open_now, test_reason, fields->'payload'->>'workflow_or_scenario' AS wf, resolved_by FROM engine_incidents WHERE natural_id = ANY($1::text[])`,
      [ids],
    );
    const by = new Map(held.rows.map((r) => [r.natural_id, r]));
    const preview = ids.map((id) => {
      const r = by.get(id);
      if (!r) return { id, would: 'skip', why: 'not held on this dashboard' };
      if (mark && r.test_reason) return { id, would: 'skip', why: `already marked a test: ${r.test_reason}` };
      if (!mark && !r.test_reason) return { id, would: 'skip', why: 'not marked a test' };
      return { id, would: mark ? 'mark' : 'clear', workflow: r.wf, open: r.open_now !== false, closed_by: r.resolved_by };
    });
    const act = preview.filter((p) => p.would === 'mark' || p.would === 'clear').map((p) => p.id);
    if (dry) {
      const note = confirmed ? 'dry_run: nothing changed.' : `Nothing changed. To ${mark ? 'mark' : 'clear'}, call again with confirm "${word} ${ids.length}".`;
      await auditClose(audit, { outcome: 'dry_run', detail: `${act.length} of ${ids.length} would ${mark ? 'be marked' : 'be cleared'}`, after: preview });
      return { ok: true, dry_run: true, preview, note, audit_id: audit };
    }
    const actor = `mcp:${deps.access}${requester ? ` (${requester})` : ''}`;
    let done: string[] = [];
    if (act.length) {
      if (mark) done = await markTest(act, reason, actor);
      else {
        const r = await query<{ natural_id: string }>(`UPDATE engine_incidents SET test_reason = NULL, test_marked_by = $2, test_marked_at = now() WHERE natural_id = ANY($1::text[]) RETURNING natural_id`, [act, `${actor} cleared: ${reason}`]);
        done = r.rows.map((x) => x.natural_id);
      }
      events.changed('incidents');
    }
    await auditClose(audit, { outcome: 'applied', detail: `${done.length} ${mark ? 'marked' : 'cleared'}: ${reason}`.slice(0, 500), natural_id: done.join(',').slice(0, 200), after: preview });
    return { ok: true, [mark ? 'marked' : 'cleared']: done, skipped: preview.filter((p) => p.would === 'skip'), audit_id: audit };
  },
};

/**
 * correct_repair_proof — write connection only, no agent's scope (20 Oct 2026, Destiny —
 * INC-BAYS.CODEX-035). repairs.correctProof: replaces what a repair names as its proof, appends
 * the dated correction to its change summary, keeps the old proof. Never changes the outcome.
 */
export const correctRepairProofTool: ToolDefinition = {
  name: 'correct_repair_proof',
  description:
    'Correct what a repair record names as its proof, when the run it cited did not really prove the fix (for example a later run that never reached the changed step). repair_id: as the Repairs tab lists it. verified_by: the real evidence, each {execution_id?, evidence} (may be empty when nothing proves it yet). reason: the correction a reader sees, at least 10 characters. Appends a dated "Proof corrected" line to the change summary and keeps the old proof in payload.proof_corrections. Never changes the outcome. dry_run returns the row as held and writes nothing. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      repair_id: { type: 'string' },
      verified_by: { type: 'array', items: { type: 'object', properties: { execution_id: { type: 'string' }, evidence: { type: 'string' } }, required: ['evidence'] } },
      reason: { type: 'string' },
      proof_type: { type: 'string', enum: ['test_forced', 'live_natural'], description: 'How the new proof was proven: test_forced (a run we started) or live_natural (a real run that happened on its own). Left out, it stays not stated.' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['repair_id', 'verified_by', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Correct a repair record’s proof' },
  handler: async (args, deps) => {
    const id = typeof args.repair_id === 'string' ? args.repair_id.trim() : '';
    const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() || null : null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'correct_repair_proof', args, access: deps.access, kind: 'repairs', requester, dry_run: dry });
    try {
      if (dry) {
        const held = await query<{ outcome: string; vb: unknown }>(`SELECT outcome, payload->'verified_by' AS vb FROM engine_repairs WHERE repair_id = $1`, [id]);
        const row = held.rows[0] ?? null;
        await auditClose(audit, { outcome: 'dry_run', detail: row ? 'would correct' : 'no such repair', natural_id: id, after: row });
        return { ok: Boolean(row), dry_run: true, repair_id: id, held: row, audit_id: audit };
      }
      const by = `mcp:${deps.access}${requester ? ` (${requester})` : ''}`;
      const r = await repairs.correctProof({ repair_id: id, verified_by: Array.isArray(args.verified_by) ? (args.verified_by as never) : [], reason, by, proof_type: typeof args.proof_type === 'string' ? args.proof_type : null });
      await auditClose(audit, { outcome: 'applied', detail: reason.slice(0, 500), natural_id: id, before: { verified_by: r.previous_verified_by }, after: { verified_by: r.verified_by } });
      return { ok: true, ...r, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const refused = e instanceof repairs.RepairError;
      await auditClose(audit, { outcome: refused ? 'refused' : 'failed', detail: message });
      return { ok: false, reason: refused ? 'refused' : 'error', message, audit_id: audit };
    }
  },
};

export const INCIDENT_WRITE_TOOLS: ToolDefinition[] = [closeIncidentsTool, retryIncidentTool, actOnPreparedFixTool, markIncidentsTestTool, correctRepairProofTool];
