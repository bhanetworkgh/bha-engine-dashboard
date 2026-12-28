/**
 * update_records: one change to a list of loops, preflighted, with a report per loop (30 Nov 2026, Destiny —
 * Jason in C0ASMPYQLG3 1795594306.198129, 25 and 27 Nov; SOP 29477df9 "SOP -- Genie Multi-Loop Writes").
 *
 * Jason asked for an SOP reference on four loops and got one, then two more, then "I'll get to the last one
 * later": partial writes with no clear cause. The SOP he set is:
 *   1. Preflight every target before any write: it exists, its lane and owner are valid, the requester may
 *      write it, its status can take the change. One failure stops the run and nothing is written.
 *   2. Write each target, recording its audit id or the error.
 *   3. One report covering every target. No silent deferral.
 *   4. A write that fails after a clean preflight marks the run partial and names the targets to retry.
 *
 * Logging the SOP did not change how an agent runs, so this is the tool that does it. Each target is checked and
 * written by update_record's own handler (the same guards, the same write path, the same audit line per loop), so
 * the two cannot differ about what a loop accepts. It is per-loop writes with a full report, not one transaction:
 * the audit id on each line is the proof of that loop's change. Each run is one `multi_loop_write` engine event.
 */
import * as engineEvents from '../engineEvents';
import * as protectedRecords from '../protectedRecords';
import * as sopRules from '../sopRules';
import * as approvals from '../approvals';
import { McpError } from './source';
import { WRITE_TOOLS, auditClose, auditOpen } from './writeTools';
import type { ToolDefinition, ToolDeps } from './tools';

export const MAX_TARGETS = 25;
const LOOP_ID = /^LOOP-\d{10,16}-[A-Z0-9]{4}$/;

export interface TargetResult {
  /** A close's downstream scan (closeDownstream.ts). */
  downstream?: string;
  natural_id: string;
  preflight: 'passed' | 'failed' | 'not_run';
  outcome: 'updated' | 'unchanged' | 'failed' | 'not_written';
  reason?: string;
  message?: string;
  audit_id?: number | null;
  preflight_audit_id?: number | null;
}

/** The targets as sent: trimmed, every one a LOOP- id, no repeats. Throws naming what is wrong. */
export function targetsOf(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  const ids = list.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
  if (!ids.length) throw new McpError('bad_argument', '"natural_ids" is required: the loops to change, as LOOP-… ids.');
  if (ids.length > MAX_TARGETS) throw new McpError('bad_argument', `At most ${MAX_TARGETS} loops a run; ${ids.length} were sent. Split the list.`);
  const bad = ids.filter((id) => !LOOP_ID.test(id));
  if (bad.length) throw new McpError('bad_argument', `Not loop ids: ${bad.join(', ')}. Send LOOP-<ms>-<4> ids.`);
  const seen = new Set<string>();
  const repeats = ids.filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
  if (repeats.length) throw new McpError('bad_argument', `Named more than once: ${[...new Set(repeats)].join(', ')}. Name each loop once.`);
  return ids;
}

/** A loop that is Closed takes no change unless the change itself sets its Status (a reopen). */
export function statusRefusal(fieldsAfter: Record<string, unknown> | null | undefined, change: Record<string, unknown> | null | undefined): string | null {
  const setsStatus = !!change && Object.prototype.hasOwnProperty.call(change, 'Status');
  const status = typeof fieldsAfter?.Status === 'string' ? fieldsAfter.Status : '';
  if (!setsStatus && /^closed$/i.test(status)) return 'The loop is Closed. Leave it out of the run, or set its Status in the same change to reopen it.';
  return null;
}

/** complete: every target written. partial: a write failed after a clean preflight. refused: a preflight failed, nothing written. */
export function runState(results: TargetResult[]): 'complete' | 'partial' | 'refused_preflight' | 'dry_run' {
  if (results.some((r) => r.preflight === 'failed')) return 'refused_preflight';
  if (results.every((r) => r.outcome === 'not_written')) return 'dry_run';
  return results.some((r) => r.outcome === 'failed') ? 'partial' : 'complete';
}

/** One line per target, in the order sent, for the report and the engine event. */
export function reportLines(results: TargetResult[]): string[] {
  return results.map((r) => {
    if (r.preflight === 'failed') return `${r.natural_id}: preflight failed (${r.reason}): ${r.message}`;
    if (r.preflight === 'not_run') return `${r.natural_id}: not checked, nothing written`;
    if (r.outcome === 'not_written') return `${r.natural_id}: preflight passed${r.preflight_audit_id ? ` (audit ${r.preflight_audit_id})` : ''}, nothing written`;
    if (r.outcome === 'failed') return `${r.natural_id}: write failed (${r.reason}): ${r.message}`;
    return `${r.natural_id}: ${r.outcome}, audit ${r.audit_id}${r.downstream ? `. ${r.downstream}` : ''}`;
  });
}

const updateRecord = (): ToolDefinition => {
  const t = WRITE_TOOLS.find((x) => x.name === 'update_record');
  if (!t) throw new Error('update_record is not registered');
  return t;
};

export const updateRecordsTool: ToolDefinition = {
  name: 'update_records',
  description:
    'Apply ONE change to a list of loops, following SOP "Genie Multi-Loop Writes" (29477df9). Use this whenever a person asks for the same change on two or more loops, never update_record one loop at a time. Every loop is checked first (it exists and is held once, the change applies, the lane and owner are valid, requester_user_id may write it, and a Closed loop is not changed unless the change sets Status). If any loop fails the check, nothing is written and the answer names each failure. Otherwise every loop is written in turn by update_record\'s own handler, and one report comes back with each loop\'s audit id or its error. A failed write marks the run partial and names exactly which loops to retry. natural_ids: the LOOP- ids (at most 25). fields / append / replace work exactly as on update_record and apply to every loop. dry_run: run the checks and write nothing. Quote the per-loop lines in your reply.',
  inputSchema: {
    type: 'object',
    properties: {
      natural_ids: { type: 'array', items: { type: 'string' }, description: 'The loops to change, as LOOP-… ids. Each once, at most 25.' },
      fields: { type: 'object', description: 'Keys to set on every loop, as on update_record.' },
      append: {
        type: 'object',
        additionalProperties: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
        description: 'Entries to add below what a field holds on every loop, e.g. { "decision_log": "2026-11-30 (Jason): …" }.',
      },
      replace: {
        type: 'object',
        additionalProperties: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, with: { type: 'string' } }, required: ['find'] } },
        description: 'Exact cuts or swaps inside a text field, as on update_record. A find missing from any loop fails the preflight for that loop.',
      },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking. Required.' },
      decision_ref: { type: 'string', description: sopRules.DECISION_REF_HELP },
      reason: { type: 'string', description: 'Why, in a line, for the report and the engine event.' },
      dry_run: { type: 'boolean', description: 'Run the checks on every loop and write nothing.' },
    },
    required: ['natural_ids', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'One change to several loops, checked first' },
  handler: async (args, deps: ToolDeps) => {
    const ids = targetsOf(args.natural_ids);
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    if (!requester) throw new McpError('bad_argument', '"requester_user_id" is required: the Slack id of the person asking.');
    const change: Record<string, unknown> = {};
    for (const k of ['fields', 'append', 'replace'] as const) if (args[k] !== undefined) change[k] = args[k];
    if (!Object.keys(change).length) throw new McpError('bad_argument', 'Send fields, append or replace: the change to make on every loop.');
    // Beside the change, not part of it: update_record reads it for the SOP 8800e110 rule.
    if (args.decision_ref !== undefined) change.decision_ref = args.decision_ref;
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
    const dry = args.dry_run === true;
    const runId = `MLW-${Date.now()}`;
    const audit = await auditOpen({ tool: 'update_records', args, access: deps.access, kind: 'loops', requester, dry_run: dry });
    const tool = updateRecord();
    const base = { kind: 'loops', ...change, requester_user_id: requester };

    // 1. Preflight every target.
    const results: TargetResult[] = [];
    for (const id of ids) {
      try {
        const r = (await tool.handler({ ...base, natural_id: id, dry_run: true }, deps)) as Record<string, any>;
        if (!r || r.ok !== true) {
          results.push({ natural_id: id, preflight: 'failed', outcome: 'not_written', reason: String(r?.reason ?? 'refused'), message: String(r?.message ?? 'refused'), preflight_audit_id: r?.audit_id ?? null });
          continue;
        }
        const closed = statusRefusal(r.fields_after, r.would_merge);
        if (closed) {
          results.push({ natural_id: id, preflight: 'failed', outcome: 'not_written', reason: 'status_closed', message: closed, preflight_audit_id: r.audit_id ?? null });
          continue;
        }
        const prot = approvals.needsApproval() ? protectedRecords.protectedReason('loops', id, r.fields_after, r.would_merge) : null;
        if (prot) {
          results.push({ natural_id: id, preflight: 'failed', outcome: 'not_written', reason: 'protected', message: `${prot} An agent's change to it needs Destiny's or Jason's card: change it on its own with update_record.`, preflight_audit_id: r.audit_id ?? null });
          continue;
        }
        results.push({ natural_id: id, preflight: 'passed', outcome: 'not_written', preflight_audit_id: r.audit_id ?? null });
      } catch (e) {
        results.push({ natural_id: id, preflight: 'failed', outcome: 'not_written', reason: e instanceof McpError ? e.code : 'error', message: e instanceof Error ? e.message : String(e) });
      }
    }

    // 2. Write, only after a clean preflight.
    if (!dry && results.every((r) => r.preflight === 'passed')) {
      for (const r of results) {
        try {
          const w = (await tool.handler({ ...base, natural_id: r.natural_id }, deps)) as Record<string, any>;
          if (w && w.ok === true && w.saved === true) {
            r.outcome = w.changed ? 'updated' : 'unchanged';
            r.audit_id = w.audit_id ?? null;
            if (typeof w.downstream === 'string') r.downstream = w.downstream;
          } else {
            r.outcome = 'failed';
            r.reason = String(w?.reason ?? 'not_written');
            r.message = String(w?.message ?? 'the write did not land');
            r.audit_id = w?.audit_id ?? null;
          }
        } catch (e) {
          r.outcome = 'failed';
          r.reason = e instanceof McpError ? e.code : 'error';
          r.message = e instanceof Error ? e.message : String(e);
        }
      }
    }

    // 3. One report covering every target.
    const run = runState(results);
    const failed = results.filter((r) => r.outcome === 'failed').map((r) => r.natural_id);
    const lines = reportLines(results);
    const summary =
      run === 'complete' ? `All ${ids.length} loops written.`
      : run === 'partial' ? `Partial: ${ids.length - failed.length} of ${ids.length} written. Retry only ${failed.join(', ')}.`
      : run === 'refused_preflight' ? `Preflight failed on ${results.filter((r) => r.preflight === 'failed').length} of ${ids.length}. Nothing was written to any loop.`
      : `Dry run: all ${ids.length} loops pass the preflight. Nothing was written.`;
    let eventId: number | null = null;
    if (!dry) {
      try {
        const ev = await engineEvents.record({
          event_type: 'multi_loop_write',
          subject_id: runId,
          actor: requester,
          source_ref: `mcp:update_records audit ${audit}`,
          detail: { run, targets: ids.length, failed, reason: reason || null, lines, results },
          dedupe_key: runId,
        });
        eventId = ev.id;
      } catch (e) {
        console.warn(`[update_records] ${runId}: the run's event was not recorded: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    await auditClose(audit, {
      outcome: run === 'complete' ? 'updated' : run === 'partial' ? 'partial' : run === 'dry_run' ? 'dry_run' : 'refused',
      detail: `${runId} ${summary}`,
      guard_result: { run, lines },
    });
    return {
      ok: run === 'complete' || run === 'dry_run',
      run,
      run_id: runId,
      summary,
      report: lines,
      targets: results,
      ...(failed.length ? { retry: failed } : {}),
      event_id: eventId,
      audit_id: audit,
    };
  },
};

export const MULTI_LOOP_WRITE_TOOLS: ToolDefinition[] = [updateRecordsTool];
