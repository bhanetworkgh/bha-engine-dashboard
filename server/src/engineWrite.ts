/**
 * The engine's write path, as functions (2026-09-24, Destiny).
 *
 * `POST /api/engine/:kind`, `PATCH /api/engine/:kind/:id` and
 * `PATCH /api/engine/:kind/by-natural/:natural_id` did their work inline in
 * index.ts. The MCP write tools need exactly the same work — the same
 * `mirror.upsert` / `mirror.patchFields`, the same status dating through
 * `store.recordEngineWrite`, the same line on `engine_writes` — so it lives
 * here and **both call it**. A second copy of a write path is a second thing
 * that drifts, and the drift would be invisible until a row written one way
 * read differently from a row written the other.
 *
 * What differs between callers is only how they are named on the log: the
 * endpoint, the method and which credential let them in. That is `WriteCtx`.
 */
import * as reuseCheck from './reuseCheck';
import * as buildGate from './buildGate';
import * as buildRecordGates from './buildRecordGates';
import * as droppedByRuling from './droppedByRuling';
import * as layer0Notice from './layer0Notice';
import * as codeReview from './codeReview';
import * as paySuggest from './paySuggest';
import * as builderTrail from './builderTrail';
import * as confidenceScore from './confidenceScore';
import * as closeDownstream from './closeDownstream';
import * as decisionClose from './decisionClose';
import * as engineEvents from './engineEvents';
import * as loopCloseGuard from './loopCloseGuard';
import * as proofHeld from './proofHeld';
import { infraGate } from './infraGate';
import { query } from './pg';
import { paidConfirmGap } from './writeGuards';
import * as mirror from './mirror';
import * as store from './store';
import { guardRejected } from './codexReject';
import * as approvalCommands from './approvalCommands';
import { guardVoided, retireOnSubmission, retireOnApproval } from './layer0Void';

function naturalOf(kind: 'loops' | 'commercial', body: mirror.MirrorInput): string | null {
  const f = body.fields as Record<string, unknown>;
  const v = f[kind === 'loops' ? 'loop_id' : 'card_id'];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** A change to an approval field is refused (use_approval_command); a whole-record write keeps the held value. */
async function keepApproval(kind: 'loops' | 'commercial', by: { rowId?: string; naturalId?: string | null }, incoming: Record<string, unknown>, whole: boolean): Promise<Record<string, unknown>> {
  if (!whole && !(approvalCommands.ARCH_FIELD in incoming)) return incoming;
  const table = kind === 'loops' ? 'engine_loops' : 'engine_commercial_cards';
  const held = by.rowId
    ? (await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM ${table} WHERE id = $1`, [by.rowId])).rows[0]?.fields ?? null
    : by.naturalId
      ? (await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM ${table} WHERE natural_id = $1 ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`, [by.naturalId])).rows[0]?.fields ?? null
      : null;
  const v = approvalCommands.guardFields(held, incoming, whole);
  if (!v.ok) throw new mirror.MirrorError(`${v.reason}: ${v.message}`, 409);
  return v.fields;
}

/** The submission a whole-record codex write names, for the rejected-log guard. */
function submissionOf(fields: unknown): string | null {
  const v = fields && typeof fields === 'object' ? (fields as Record<string, unknown>)['Submission ID'] : null;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export interface WriteCtx {
  /** What the log calls the caller: a route path, or `mcp:<tool>`. */
  endpoint: string;
  method: string;
  /** Which credential let it in — a label, never the value. */
  key_label: string;
  /** When the request started, for `ms` on the log. */
  t0?: number;
  /** Appended to the log detail, e.g. "via MCP create_record". */
  note?: string;
}

export interface PostResult {
  ok: true;
  id: number;
  kind: mirror.MirrorKind;
  airtable_record_id: string | null;
  natural_id: string | null;
  outcome: 'inserted' | 'updated' | 'unchanged';
  matched_on: mirror.MirrorResult['matched_on'];
  /** OERU: the write closed a loop without its why, evidence and assumptions (warn mode). */
  warning?: string;
}

function ms(ctx: WriteCtx): number | undefined {
  return ctx.t0 === undefined ? undefined : Date.now() - ctx.t0;
}

function detail(ctx: WriteCtx, text: string): string {
  return ctx.note ? `${text} (${ctx.note})` : text;
}

/** Q7 (28 Dec 2026): a codex write that marks a log paid must name Jason or Destiny. See writeGuards.paidConfirmGap. */
export async function guardPaid(by: { rowId?: string; submissionId?: string | null }, incoming: Record<string, unknown> | null): Promise<void> {
  if (!incoming || !('Paid' in incoming || 'Paid By Slack ID' in incoming)) return;
  const r = by.rowId
    ? await query<{ fields: Record<string, unknown> }>('SELECT fields FROM engine_codex_submissions WHERE id = $1', [by.rowId])
    : by.submissionId
      ? await query<{ fields: Record<string, unknown> }>('SELECT fields FROM engine_codex_submissions WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1', [by.submissionId])
      : { rows: [] as Array<{ fields: Record<string, unknown> }> };
  const gap = paidConfirmGap(r.rows[0]?.fields ?? null, incoming);
  if (gap) throw new mirror.MirrorError(gap, 403);
}

/**
 * A whole record in: the upsert, the status dating, the log line. A refusal is
 * logged and rethrown as the `MirrorError` it was, so the caller answers with
 * the status it carries.
 */
/**
 * The reuse check on a submitted log (Genie rebuild 10.10). Run once, on the write that first carries the log's
 * description or summary, and stored as `Reuse Check` (a new field name, JSON): ran, the summary line and the top
 * matches. A report, a log already carrying one, or a log already decided is left as it is. It never changes pay
 * and never fails the write: a check that throws is stored as not run, with the reason.
 */
export async function reuseOnSubmission(fields: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (fields['Reuse Check'] || String(fields['Log Kind'] ?? '') === 'Report') return fields;
  const status = String(fields['Jason Status'] ?? '');
  if (status && status !== 'Pending') return fields;
  const text = [fields['Session Description'], fields['Summary']].filter((v) => typeof v === 'string' && v.trim()).join('\n');
  if (!text) return fields;
  const sid = String(fields['Submission ID'] ?? '');
  // Codex submit passes the same start-a-build gate as Genie and Claude Code (2 Dec 2026, Phase 1): logged, with every
  // match and its score and whether the log is in Jason's mandatory scope. A gate that cannot be written falls back
  // to the plain check; the log is never refused over it.
  const builder = String(fields['Builder User ID'] ?? '').trim();
  let v: reuseCheck.Verdict;
  let gate: Record<string, unknown> | null = null;
  try {
    gate = builder ? await buildGate.start({ surface: 'codex', requester: builder, text, source_ref: sid || 'log', exclude_submission_id: sid }) : null;
  } catch (e) {
    console.error(`[reuse-check] ${sid}: gate not written, plain check used: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (gate) {
    const g = gate as { reuse: { ran: boolean; reason: string | null; summary: string; steps: string[] }; matches: reuseCheck.Match[] };
    v = { ok: true, ran: g.reuse.ran, reason: g.reuse.reason ?? undefined, matches: g.matches, steps: g.reuse.steps, choices: ['reuse', 'extend', 'go_ahead'], summary: g.reuse.summary };
  } else v = await reuseCheck.check({ text, source_ref: sid || 'log', exclude_submission_id: sid });
  const stored = { ran: v.ran, reason: v.reason ?? null, summary: v.summary, matches: v.matches.map((m) => ({ kind: m.kind, id: m.id, title: m.title, score: m.score, how: m.how })), at: new Date().toISOString(), ...(gate ? { gate_id: gate.gate_id, in_scope: gate.in_scope } : {}) };
  return { ...fields, 'Reuse Check': JSON.stringify(stored) };
}

/**
 * VFARM_CONFIDENCE_SCORING_V0 on every commercial write (28 Nov 2026, confidenceScore.ts):
 * the card's score is worked out from the row as it will be after the write and stored on
 * it, and a write that would start a pilot is refused unless the card passes the pilot gate.
 * A card already in a pilot state is not re-gated by an unrelated edit.
 */
async function withConfidence(fields: Record<string, unknown>, current: Record<string, unknown> | null): Promise<Record<string, unknown>> {
  const merged = { ...(current ?? {}), ...fields };
  const action = confidenceScore.gatedAction(fields);
  const already = current ? confidenceScore.gatedAction({ lane_state: current.lane_state, pilot_state: current.pilot_state }) : null;
  if (action && !already) {
    const g = confidenceScore.gate(merged, action);
    if (!g.allowed) throw new mirror.MirrorError(`confidence_gate: this card cannot start a pilot under ${confidenceScore.RULE.version}: ${g.missing.join('; ')}`, 422);
  }
  const c = confidenceScore.score(merged);
  return { ...fields, [confidenceScore.FIELD]: c, [confidenceScore.BAND_FIELD]: c.band };
}

async function currentCard(by: { rowId?: string; cardId?: string }): Promise<Record<string, unknown> | null> {
  const r = by.rowId
    ? await query<{ fields: Record<string, unknown> }>('SELECT fields FROM engine_commercial_cards WHERE id = $1', [by.rowId])
    : by.cardId
      ? await query<{ fields: Record<string, unknown> }>('SELECT fields FROM engine_commercial_cards WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1', [by.cardId])
      : { rows: [] as Array<{ fields: Record<string, unknown> }> };
  return r.rows[0]?.fields ?? null;
}

export async function postRecord(kind: mirror.MirrorKind, body: mirror.MirrorInput, ctx: WriteCtx): Promise<PostResult> {
  try {
    // A rejected Codex log is closed to the engine (2026-10-15, codexReject.ts).
    if (kind === 'codex') await guardRejected({ submissionId: submissionOf(body.fields) }, (body.fields as Record<string, unknown> | null) ?? null);
    if (kind === 'codex') await guardPaid({ submissionId: submissionOf(body.fields) }, (body.fields as Record<string, unknown> | null) ?? null);
    // Approval fields move only by a governed command (30 Dec 2026, approvalCommands.ts).
    if ((kind === 'loops' || kind === 'commercial') && body.fields && typeof body.fields === 'object') body = { ...body, fields: await keepApproval(kind, { naturalId: naturalOf(kind, body) }, body.fields as Record<string, unknown>, true) };
    // A voided parked log is closed to the engine too (2026-10-25, layer0Void.ts).
    if (kind === 'layer0') await guardVoided({ submissionId: submissionOf(body.fields) }, (body.fields as Record<string, unknown> | null) ?? null);
    // The Builder trail (30 Nov 2026, SOP 0e0128ce, builderTrail.ts): a serious build from 1 Dec 2026 with no
    // Genie Builder record is flagged on Jason's card. Before the pay suggestion, so the card carries the flag.
    if (kind === 'codex' && body.fields && typeof body.fields === 'object') body = { ...body, fields: await builderTrail.onSubmission(body.fields as Record<string, unknown>) };
    // LogStream (9 Nov 2026): a Codex write carrying the review's work parts gets its suggested pay note.
    if (kind === 'codex' && body.fields && typeof body.fields === 'object') body = { ...body, fields: await paySuggest.annotate(body.fields as Record<string, unknown>) };
    // The code review at submission (14 Nov 2026, codeReview.ts): its answer becomes the Codex entry's code check fields.
    if (kind === 'codex' && body.fields && typeof body.fields === 'object') body = { ...body, fields: codeReview.annotate(body.fields as Record<string, unknown>) };
    // The reuse check at submission (19 Nov 2026, Genie rebuild 10.10): a flag for Jason's card, never a pay hold.
    if (kind === 'codex' && body.fields && typeof body.fields === 'object') body = { ...body, fields: await reuseOnSubmission(body.fields as Record<string, unknown>) };
    if (kind === 'commercial' && body.fields && typeof body.fields === 'object') {
      const f = body.fields as Record<string, unknown>;
      body = { ...body, fields: await withConfidence(f, await currentCard({ cardId: typeof f.card_id === 'string' ? f.card_id : undefined })) };
    }
    // EDVU on the log door (5 Dec 2026): a new log loop that reads as build work is tagged, never refused.
    let edvuFlagged = '';
    let droppedKey = '';
    let droppedLoop = '';
    if (kind === 'loops' && !ctx.endpoint.startsWith('mcp:') && body.fields && typeof body.fields === 'object') {
      const f = body.fields as Record<string, unknown>;
      const loopId = typeof f.loop_id === 'string' ? f.loop_id : '';
      const held = loopId ? (await query(`SELECT 1 FROM engine_loops WHERE natural_id = $1 LIMIT 1`, [loopId])).rows.length > 0 : false;
      const dropped = held ? null : droppedByRuling.tagFromLog(f);
      if (dropped) { body = { ...body, fields: dropped }; droppedKey = String(dropped.dropped_by_ruling); droppedLoop = loopId; }
      const flagged = held || dropped ? null : buildRecordGates.flagFromLog(f);
      if (flagged) { body = { ...body, fields: flagged }; edvuFlagged = loopId; }
    }
    let closeWarning: string | undefined;
    if (kind === 'loops' && body.fields && typeof body.fields === 'object' && 'Status' in (body.fields as Record<string, unknown>)) {
      const f = body.fields as Record<string, unknown>;
      const loopId = typeof f.loop_id === 'string' ? f.loop_id : '';
      const heldRow = loopId ? (await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [loopId])).rows[0] : undefined;
      closeWarning = await closeGate(ctx, heldRow?.fields ?? null, f, loopId || 'new loop');
      const infra = await infraGate(ctx.endpoint, heldRow?.fields ?? null, f, loopId || 'new loop');
      if (infra.fields !== f) body = { ...body, fields: infra.fields };
      closeWarning = [closeWarning, infra.warning].filter(Boolean).join(' ') || undefined;
    }
    const result = await mirror.upsert(kind, body, 'engine');
    if (edvuFlagged && result.inserted) void buildRecordGates.flaggedEvent(edvuFlagged, body.fields as Record<string, unknown>);
    if (droppedKey && result.inserted) void droppedByRuling.flaggedEvent(droppedLoop, droppedKey);
    if (kind === 'layer0' && layer0Notice.becameComplete(body.fields as Record<string, unknown>, result.changed)) void layer0Notice.deleteOnComplete(String(result.id)).catch(() => undefined);
    // A log that went through retires any parked copy of the same recording (2026-10-25).
    // Not awaited and never able to fail this write: its outcome is on engine_writes.
    if (kind === 'codex') void retireOnSubmission((body.fields as Record<string, unknown> | null) ?? null);
    // An approved log closes its own parked copy (27 Nov 2026): never awaited, never able to fail this write.
    if (kind === 'codex') void retireOnApproval({ submissionId: submissionOf(body.fields) }, (body.fields as Record<string, unknown> | null) ?? null);
    // One read-only record post in #bha-code-reviews per code review (never awaited, never able to fail this write).
    if (kind === 'codex') void codeReview.afterCodexWrite((body.fields as Record<string, unknown> | null) ?? null);
    // The row is stored; this dates the status it left the record in. It is
    // the only place a status change is timestamped, so it happens on the
    // write rather than being noticed later, and it never fails the write.
    await store.recordEngineWrite(kind, result.id);
    const outcome = result.inserted ? 'inserted' : result.changed ? 'updated' : 'unchanged';
    await mirror.logWrite({
      endpoint: ctx.endpoint,
      kind,
      method: ctx.method,
      key_label: ctx.key_label,
      airtable_record_id: result.airtable_record_id,
      natural_id: result.natural_id,
      outcome,
      detail: detail(ctx, `matched on ${result.matched_on}`),
      ms: ms(ctx),
    });
    return {
      ok: true,
      id: result.id,
      kind: result.kind,
      airtable_record_id: result.airtable_record_id,
      natural_id: result.natural_id,
      outcome,
      matched_on: result.matched_on,
      ...(closeWarning ? { warning: closeWarning } : {}),
    };
  } catch (e) {
    await logRefusal(kind, ctx, e);
    throw e;
  }
}

/**
 * The row id a natural id names — exactly one, or a refusal (404 none, 409
 * more than one) that is logged before it is thrown.
 */
export async function resolveRow(kind: mirror.MirrorKind, naturalKey: string, ctx: WriteCtx): Promise<string> {
  try {
    return String(await mirror.resolveNatural(kind, naturalKey));
  } catch (e) {
    await logRefusal(kind, ctx, e, naturalKey);
    throw e;
  }
}

/**
 * Part of one record: the merge into `fields`, the status dating, the log line.
 * `rowId` is this table's own bigint id; resolve a natural id first with
 * `resolveRow`.
 */
export async function patchRecord(
  kind: mirror.MirrorKind,
  rowId: string,
  fields: Record<string, unknown>,
  ctx: WriteCtx,
  naturalKey: string | null = null,
): Promise<mirror.PatchResult & { ok: true; decisions?: ReturnType<typeof decisionClose.summary>; warning?: string; downstream?: string }> {
  try {
    if (kind === 'codex') await guardRejected({ rowId }, fields);
    if (kind === 'codex') await guardPaid({ rowId }, fields);
    if (kind === 'layer0') await guardVoided({ rowId }, fields);
    if (kind === 'loops' || kind === 'commercial') fields = await keepApproval(kind, { rowId }, fields, false);
    if (kind === 'codex' && ('Work Parts' in fields || 'Log Class' in fields)) {
      // The suggestion is worked out from the row as it will be after the merge.
      const cur = (await query<{ fields: Record<string, unknown> }>('SELECT fields FROM engine_codex_submissions WHERE id = $1', [rowId])).rows[0]?.fields ?? {};
      const merged = await paySuggest.annotate({ ...cur, ...fields });
      fields = { ...fields, 'Pay Suggestion': merged['Pay Suggestion'] };
    }
    if (kind === 'commercial' && !(confidenceScore.FIELD in fields)) fields = await withConfidence(fields, await currentCard({ rowId }));
    let closeWarning: string | undefined;
    let downstream: string | undefined;
    if (kind === 'loops' && 'Status' in fields) {
      const cur = await mirror.readRow('loops', rowId);
      const before = (cur?.fields ?? null) as Record<string, unknown> | null;
      closeWarning = await closeGate(ctx, before, fields, String(cur?.natural_id ?? rowId));
      const infra = await infraGate(ctx.endpoint, before, fields, String(cur?.natural_id ?? rowId));
      fields = infra.fields;
      closeWarning = [closeWarning, infra.warning].filter(Boolean).join(' ') || undefined;
      // What the close moves downstream goes on the log in the same write (closeDownstream.ts).
      if (fields.Status === 'Closed' && before && before.Status !== 'Closed') {
        const d = await closeDownstream.onClose(String(cur?.natural_id ?? rowId), fields.decision_log ?? before.decision_log, new Date().toISOString().slice(0, 10));
        fields = { ...fields, decision_log: d.decision_log };
        downstream = d.summary;
      }
    }
    const r = await mirror.patchFields(kind, rowId, fields, 'engine');
    // Same as a POST: the row is stored, and this dates the status it was
    // left in. A patch that sets Status is exactly such a change.
    await store.recordEngineWrite(kind, r.id);
    // A parked log just completed: its review notice goes (layer0Notice.ts). Never awaited, never able to fail this.
    if (kind === 'layer0' && layer0Notice.becameComplete(fields, r.changed)) void layer0Notice.deleteOnComplete(String(r.id)).catch(() => undefined);
    // An approved log closes its own parked copy (27 Nov 2026): never awaited, never able to fail this write.
    if (kind === 'codex') void retireOnApproval({ rowId: r.id ? String(r.id) : rowId }, fields);
    await mirror.logWrite({
      endpoint: ctx.endpoint,
      kind,
      method: ctx.method,
      key_label: ctx.key_label,
      airtable_record_id: r.airtable_record_id,
      natural_id: r.natural_id,
      outcome: r.changed ? 'updated' : 'unchanged',
      detail: detail(ctx, `merged ${Object.keys(fields).join(', ')} into row ${r.id}${naturalKey === null ? '' : ` (by-natural ${naturalKey})`}`),
      ms: ms(ctx),
    });
    const decisions = kind === 'loops' ? await closeOnDecisions(String(r.id ?? rowId), fields, ctx) : null;
    const moved = downstream ?? (decisions && 'downstream' in decisions ? decisions.downstream : undefined);
    return { ok: true, ...r, ...(moved ? { downstream: moved } : {}), ...(decisions ? { decisions } : {}), ...(closeWarning ? { warning: closeWarning } : {}) };
  } catch (e) {
    await logRefusal(kind, ctx, e);
    throw e;
  }
}

/**
 * After a loop write that touches its decisions, the loop closes itself once every decision in `Decisions Needed` is
 * on record (decisionClose.ts; 12 Dec 2026, Jason on APA3). The close is a write of its own through this same path, so
 * it is dated, logged and announced like any other; one `loop_closed_on_decisions` event. A loop with no Decisions
 * Needed answers null and is never touched. A close that fails is reported in the answer and never fails the write
 * that triggered it.
 */
async function closeOnDecisions(rowId: string, fields: Record<string, unknown>, ctx: WriteCtx): Promise<(ReturnType<typeof decisionClose.summary> & { downstream?: string }) | null> {
  // Only a write that adds a decision or changes the list can close a loop: a reopened loop is not closed again by an
  // unrelated edit.
  if (!decisionClose.triggers(fields)) return null;
  const row = await mirror.readRow('loops', rowId);
  const f = (row?.fields ?? {}) as Record<string, unknown>;
  if (!row || !decisionClose.neededOf(f).length) return null;
  const state = decisionClose.stateOf(f, new Date().toISOString().slice(0, 10));
  const out = decisionClose.summary(state);
  if (!state.ready || !state.close) return out;
  try {
    const closed = await patchRecord('loops', rowId, state.close, { ...ctx, note: `${ctx.note ? `${ctx.note}; ` : ''}closed on decisions` });
    await engineEvents.record({
      event_type: 'loop_closed_on_decisions',
      subject_id: String(row.natural_id ?? rowId),
      lane: String(f.lane_tag ?? '') || null,
      actor: 'engine',
      detail: { decided: out.decided, evidence: state.close['Close Evidence'], via: ctx.endpoint },
      dedupe_key: `closed_on_decisions:${row.natural_id ?? rowId}`,
    }).catch(() => undefined);
    return { ...out, ...(closed.downstream ? { downstream: closed.downstream } : {}) };
  } catch (e) {
    return { ...out, closed: false, blocked: `the close write was refused: ${e instanceof Error ? e.message : String(e)}` };
  }
}


/**
 * OERU on the engine door: a write that closes a loop is checked against the one close rule. In warn mode (the
 * default) it lands and leaves one event; in refuse mode it is a 422 and nothing is written.
 */
async function closeGate(ctx: WriteCtx, before: Record<string, unknown> | null, fields: Record<string, unknown>, id: string): Promise<string | undefined> {
  // PUD6: an id of the right shape that names nothing is refused on every door that writes through here.
  const unheld = await proofHeld.heldGap(before ?? {}, fields);
  if (unheld) throw new mirror.MirrorError(`proof_required: ${unheld}`, 422);
  const d = loopCloseGuard.decide(ctx.endpoint, before, fields);
  if (d.action === 'none' || !d.gap) return undefined;
  if (d.action === 'refuse') throw new mirror.MirrorError(`${d.gap.includes('"proof_id"') ? 'proof_required' : 'close_rationale_missing'}: ${d.gap}`, 422);
  await engineEvents.record({
    event_type: 'loop_close_without_rationale',
    subject_id: id,
    lane: String((before ?? {}).lane_tag ?? '') || null,
    actor: 'engine',
    detail: { via: ctx.endpoint, key: ctx.key_label, gap: d.gap },
    dedupe_key: `close_without_rationale:${id}:${new Date().toISOString().slice(0, 13)}`,
  }).catch(() => undefined);
  return `This write closed the loop without its why, evidence and assumptions. It was allowed because the n8n door is in warn mode; set OERU_N8N_CLOSE_GUARD=refuse to refuse it. ${d.gap}`;
}

async function logRefusal(kind: string, ctx: WriteCtx, e: unknown, naturalKey?: string): Promise<void> {
  const message = e instanceof Error ? e.message : String(e);
  const status = e instanceof mirror.MirrorError ? e.status : 500;
  await mirror.logWrite({
    endpoint: ctx.endpoint,
    kind,
    method: ctx.method,
    key_label: ctx.key_label,
    ...(naturalKey ? { natural_id: naturalKey } : {}),
    outcome: status >= 500 ? 'error' : 'rejected',
    detail: detail(ctx, message),
    ms: ms(ctx),
  });
}
