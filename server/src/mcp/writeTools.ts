/**
 * The MCP write tools (2026-09-24, Destiny).
 *
 * The dashboard is the record for every engine table now that Airtable is
 * retired, and Destiny (through Claude) and the Bays n8n Agent both need to
 * create, change and archive records directly. These five tools do it, and they
 * exist **only on the write connection** — `/mcp/<MCP_WRITE_TOKEN>`. The read
 * connection never registers them.
 *
 * Three rules, each held in exactly one place so they cannot drift:
 *
 *   **One write path.** A create is `engineWrite.postRecord` and an update is
 *   `engineWrite.patchRecord` — the functions `POST /api/engine/:kind` and
 *   `PATCH /api/engine/:kind/:id` call. The natural id, `created_time`, the
 *   status ledger, the `source` column and the `engine_writes` line all happen
 *   identically whichever door a write came through.
 *
 *   **One set of guards.** `writeGuards.ts`, ported from the Bays Tools Router.
 *   A refusal writes nothing and says what to send to proceed.
 *
 *   **Every call is audited**, refused and dry-run ones included, to
 *   `engine_mcp_writes` — the table the write gate made. The audit row is
 *   written **before** the change and completed after it, so a write whose
 *   audit cannot be recorded never happens.
 */
import * as p1Claim from '../p1Claim';
import * as p1Guards from '../p1Guards';
import { createHash } from 'node:crypto';
import { query } from '../pg';
import * as mirror from '../mirror';
import * as engineWrite from '../engineWrite';
import * as bharag from '../bharag';
import * as google from '../google';
import * as guards from '../writeGuards';
import * as sopRules from '../sopRules';
import * as engineEvents from '../engineEvents';
import * as approvals from '../approvals';
import * as protectedRecords from '../protectedRecords';
import * as genieApprovals from '../genieApprovals';
import * as buildGates from '../buildRecordGates';
import * as milestones from '../milestones';
import * as droppedByRuling from '../droppedByRuling';
import { McpError } from './source';
import { currentAgent } from './caller';
import type { ToolDefinition, ToolDeps } from './tools';

/* ------------------------------------------------------------- the audit */

interface AuditOpen {
  tool: string;
  args: Record<string, unknown>;
  access: 'read' | 'write' | 'page' | 'engine';
  kind: string | null;
  requester: string | null;
  dry_run: boolean;
}

export async function auditOpen(a: AuditOpen): Promise<number> {
  const digest = createHash('sha256').update(JSON.stringify({ tool: a.tool, args: a.args })).digest('hex');
  // The agent comes from the token the request came in on (caller.ts), never
  // from anything the caller says about itself (28 Sep, plan step 1.4).
  const agent = currentAgent();
  // A call a person approved carries who approved it and under which request
  // (2026-10-04, 8185), so the audit line names the human decision.
  const approved = approvals.currentApproval();
  const r = await query<{ id: string }>(
    `INSERT INTO engine_mcp_writes (tool, arguments, digest, access, kind, dry_run, requester_user_id, outcome, actor, target, agent)
     VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, 'pending', $8, $9, $10) RETURNING id`,
    [
      a.tool,
      JSON.stringify(a.args),
      digest,
      a.access,
      a.kind,
      a.dry_run,
      a.requester,
      `mcp:${a.access}${agent ? `:${agent}` : ''}${a.requester ? `:${a.requester}` : ''}${approved ? ` approved-by:${approved.approver} ${approved.approval_id}` : ''}`,
      a.kind,
      agent,
    ],
  );
  return Number(r.rows[0].id);
}

export async function auditClose(
  id: number,
  c: { outcome: string; detail?: string | null; record_id?: string | number | null; natural_id?: string | null; before?: unknown; after?: unknown; guard_result?: unknown },
): Promise<void> {
  await query(
    `UPDATE engine_mcp_writes SET outcome = $2, detail = $3, record_id = $4, natural_id = $5, before = $6::jsonb, after = $7::jsonb, guard_result = $8::jsonb,
            target = COALESCE(target, '') || CASE WHEN $4::text IS NULL THEN '' ELSE ' ' || $4::text END
      WHERE id = $1`,
    [
      id,
      c.outcome,
      c.detail ?? null,
      c.record_id === null || c.record_id === undefined ? null : String(c.record_id),
      c.natural_id ?? null,
      c.before === undefined ? null : JSON.stringify(c.before),
      c.after === undefined ? null : JSON.stringify(c.after),
      c.guard_result === undefined ? null : JSON.stringify(c.guard_result),
    ],
  );
}

/* ------------------------------------------------------------- helpers */

function s(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  return typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null;
}

function b(args: Record<string, unknown>, key: string): boolean {
  const v = args[key];
  return v === true || (typeof v === 'string' && v.trim().toLowerCase() === 'true');
}

function kindOf(args: Record<string, unknown>): guards.WritableKind {
  const k = s(args, 'kind');
  if (!k) throw new McpError('bad_argument', `"kind" is required. One of: ${guards.WRITABLE_KINDS.join(', ')}.`);
  const spec = guards.writable(k);
  if (!spec) throw new McpError('bad_argument', `"${k}" is not a kind the write tools can write. One of: ${guards.WRITABLE_KINDS.join(', ')}. list_writable_kinds says what each takes.`);
  return spec;
}

/** A row's own name for a person to read: the first of the fields the kinds title themselves with. */
function titleOf(row: mirror.LookupRow): string {
  const f = (row.fields ?? {}) as Record<string, unknown>;
  for (const k of ['What', 'Candidate', 'pattern_name', 'opportunity_title', 'Question', 'task', 'name', 'Session Description']) {
    const v = f[k];
    if (typeof v === 'string' && v.trim()) return v.trim().replace(/\s+/g, ' ').slice(0, 140);
  }
  return '';
}

/**
 * A change an agent wants to make to a protected record (protectedRecords.ts, 30 Nov 2026): every
 * check has passed, nothing is written, and an Approve / Deny card shows the change field by field.
 * Returns null when the record is not protected or no agent is asking.
 */
export async function holdProtected(
  tool: string,
  args: Record<string, unknown>,
  kind: string,
  row: mirror.LookupRow,
  change: Record<string, unknown>,
  verb: string,
  reason?: string | null,
): Promise<{ outcome: string; detail: string; answer: Record<string, unknown> } | null> {
  if (!approvals.needsApproval()) return null;
  const key = String(row.natural_id ?? row.id);
  const why = protectedRecords.protectedReason(kind, key, row.fields ?? {}, change);
  if (!why) return null;
  const diff = protectedRecords.diffLines(row.fields ?? {}, change);
  if (!diff.length && verb !== 'archive') return null;
  // Genie's own card was the approval (30 Nov 2026): one card, approved with a why. Used once, for this exact
  // call; anything else falls through to the engine's own card below.
  const gap = typeof args.genie_approval_id === 'string' ? args.genie_approval_id : '';
  if (gap) {
    const used = await genieApprovals.consumeForProtected(gap, tool, args);
    if (used.ok) return null;
    console.warn(`[protected] ${tool} on ${kind} ${key} named ${gap} but it was not used (${used.reason}); holding it with the engine's own card.`);
  }
  const owner = typeof row.builder_id === 'string' && row.builder_id ? row.builder_id : null;
  const summary = protectedRecords.heldSummary({ verb, kind, id: key, title: titleOf(row), owner, reason: why, diff, askReason: reason ?? null });
  const asked = approvals.pendingAnswer(await approvals.request({ tool, args, target: `${kind} ${key}`, summary, requires_why: true }));
  return { ...asked, answer: { ...asked.answer, protected: true, held_because: why } };
}

/** delete_record's kind: every writable kind, plus the delete-only ones. */
function deletableKindOf(args: Record<string, unknown>): guards.WritableKind {
  const k = s(args, 'kind');
  if (!k) throw new McpError('bad_argument', `"kind" is required. One of: ${guards.DELETABLE_KINDS.join(', ')}.`);
  const spec = guards.deletable(k);
  if (!spec) throw new McpError('bad_argument', `"${k}" is not a kind delete_record can delete. One of: ${guards.DELETABLE_KINDS.join(', ')}.`);
  return spec;
}

function fieldsOf(args: Record<string, unknown>): Record<string, unknown> {
  const f = args.fields;
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw new McpError('bad_argument', '"fields" is required and must be an object, keyed by the field names exactly as the table stores them (list_writable_kinds names them).');
  return f as Record<string, unknown>;
}

const ENTRY_HEAD = /^\s*(\d{4}-\d{2}-\d{2})\s*\(([^)]*)\)\s*:\s*/;
const SMALL_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'has', 'have', 'its', 'they', 'them', 'both', 'after', 'only', 'still', 'also']);

/**
 * The stored entry a new one says over again, or null (30 Dec 2026: two Slack posts of one status put two near-identical
 * entries on QA64). Only entries with the same date and author are compared. A repeat has the same numbers, the same
 * count of "not"/"no", and at least four of five of the shorter entry's words; a changed time, value or yes/no is new.
 * Exported for the test.
 */
export function repeatsEntry(existing: unknown, entry: string): string | null {
  const head = ENTRY_HEAD.exec(entry);
  if (!head || !Array.isArray(existing)) return null;
  const read = (text: string) => {
    const body = text.toLowerCase().replace(/\b20\d\d\b/g, ' ');
    return {
      numbers: [...new Set(body.match(/\d+(?:[.:]\d+)*/g) ?? [])].sort().join(' '),
      negations: (body.match(/\b(?:not|no|never)\b|n't\b/g) ?? []).length,
      words: new Set((body.match(/[a-z]{3,}/g) ?? []).filter((w) => !SMALL_WORDS.has(w))),
    };
  };
  const next = read(entry.slice(head[0].length));
  if (next.numbers.split(' ').length < 2) return null;
  for (const old of existing) {
    if (typeof old !== 'string') continue;
    const h = ENTRY_HEAD.exec(old);
    if (!h || h[1] !== head[1] || h[2] !== head[2]) continue;
    const prev = read(old.slice(h[0].length));
    if (prev.numbers !== next.numbers || prev.negations !== next.negations) continue;
    const shared = [...next.words].filter((w) => prev.words.has(w)).length;
    if (shared >= 0.8 * Math.min(next.words.size, prev.words.size)) return old;
  }
  return null;
}

/**
 * The appendable log (23 Nov 2026, Jason in C0ASMPYQLG3 1795434107.741089: "do not overwrite the existing notes;
 * use a field like decision_log"). update_record's `append` adds dated entries to a field and never replaces what
 * it holds: no field yet becomes a list of the new entries; a list gets them added at the end; a single text value
 * becomes the first item of a list, then the new ones follow. Anything else (a number, an object) is refused rather
 * than guessed at. The entry is stored exactly as sent. Exported for the test.
 */
export function appendTo(existing: unknown, entries: string[]): { ok: true; value: string[] } | { ok: false; message: string } {
  if (existing === undefined || existing === null || existing === '') return { ok: true, value: [...entries] };
  if (Array.isArray(existing)) return { ok: true, value: [...existing.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))), ...entries] };
  if (typeof existing === 'string') return { ok: true, value: [existing, ...entries] };
  return { ok: false, message: `it holds a ${typeof existing}, not text or a list, so nothing can be added to it` };
}

function appendOf(args: Record<string, unknown>): Record<string, string[]> | null {
  let a = args.append;
  // A client that knows only "object" may send it as JSON text (23 Nov 2026: Claude's connector did); read it.
  if (typeof a === 'string' && a.trim().startsWith('{')) {
    try {
      a = JSON.parse(a);
    } catch {
      throw new McpError('bad_argument', '"append" is text that is not valid JSON: send an object, { "<field>": "<entry>" }.');
    }
  }
  if (a === undefined || a === null) return null;
  if (typeof a !== 'object' || Array.isArray(a)) throw new McpError('bad_argument', '"append" must be an object: { "<field>": "<entry>" } or { "<field>": ["<entry>", …] }.');
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(a as Record<string, unknown>)) {
    const list = (Array.isArray(v) ? v : [v]).map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
    if (!list.length) throw new McpError('bad_argument', `"append.${k}" has no text to add.`);
    out[k] = list;
  }
  if (!Object.keys(out).length) throw new McpError('bad_argument', '"append" names no field.');
  return out;
}

/**
 * Exact cuts and swaps in a long text field (26 Nov 2026, Destiny — HSJ6: asked to remove a few lines from a
 * 5,763-character research field, Genie resent the whole field rewritten from memory three times, rewording it each
 * time). update_record's `replace` is applied here, on the server, to the field as it stands: each `find` is exact
 * text and every place it appears is changed; `with` is what replaces it (empty or left out removes it). A find
 * that does not appear refuses the whole call, so nothing is half-applied. Exported for the test.
 */
export type TextEdit = { find: string; with: string };
export function replaceIn(existing: unknown, edits: TextEdit[]): { ok: true; value: string; counts: number[] } | { ok: false; message: string } {
  if (typeof existing !== 'string') return { ok: false, message: 'it does not hold text' };
  let value = existing;
  const counts: number[] = [];
  for (const [i, e] of edits.entries()) {
    const n = value.split(e.find).length - 1;
    if (n === 0) return { ok: false, message: `edit ${i + 1}: the text to find is not in the field as it stands now (${JSON.stringify(e.find.slice(0, 120))})` };
    value = value.split(e.find).join(e.with);
    counts.push(n);
  }
  return { ok: true, value, counts };
}

function replaceOf(args: Record<string, unknown>): Record<string, TextEdit[]> | null {
  let a = args.replace;
  if (typeof a === 'string' && a.trim().startsWith('{')) {
    try {
      a = JSON.parse(a);
    } catch {
      throw new McpError('bad_argument', '"replace" is text that is not valid JSON: send an object, { "<field>": [{ "find": "…", "with": "" }] }.');
    }
  }
  if (a === undefined || a === null) return null;
  if (typeof a !== 'object' || Array.isArray(a)) throw new McpError('bad_argument', '"replace" must be an object: { "<field>": [{ "find": "…", "with": "" }] }.');
  const out: Record<string, TextEdit[]> = {};
  for (const [k, v] of Object.entries(a as Record<string, unknown>)) {
    const list = (Array.isArray(v) ? v : [v]).map((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      if (typeof o.find !== 'string' || o.find === '') throw new McpError('bad_argument', `"replace.${k}": every edit needs "find", the exact text to change.`);
      if (o.with !== undefined && o.with !== null && typeof o.with !== 'string') throw new McpError('bad_argument', `"replace.${k}": "with" must be text, or left out to remove.`);
      return { find: o.find, with: typeof o.with === 'string' ? o.with : '' };
    });
    if (!list.length) throw new McpError('bad_argument', `"replace.${k}" has no edits.`);
    out[k] = list;
  }
  if (!Object.keys(out).length) throw new McpError('bad_argument', '"replace" names no field.');
  return out;
}

/** The one row an `id` or `natural_id` names, or a refusal naming the problem. */
async function target(kind: mirror.MirrorKind, args: Record<string, unknown>, ctx: engineWrite.WriteCtx): Promise<mirror.LookupRow> {
  const id = s(args, 'id');
  const natural = s(args, 'natural_id');
  if (!id && !natural) throw new McpError('bad_argument', 'Name the row with "id" (the row id the lookup returns) or "natural_id" (its own key — loop_id, pattern_id, CAND-…).');
  let rowId = id;
  if (!rowId) {
    try {
      rowId = await engineWrite.resolveRow(kind, natural!, ctx);
    } catch (e) {
      throw new McpError(e instanceof mirror.MirrorError && e.status === 409 ? 'ambiguous' : 'not_found', e instanceof Error ? e.message : String(e));
    }
  }
  if (!/^\d+$/.test(rowId)) throw new McpError('bad_argument', `"id": "${rowId}" is not a row id. It is this table's own number, as the lookup returns it; use natural_id for the row's own key.`);
  const row = await mirror.readRow(kind, rowId);
  if (!row) throw new McpError('not_found', `${kind} holds no row ${rowId}.`);
  // Both given and they disagree: never pick one. On 26 Dec a note meant for OX1F went to the loop holding the id.
  if (id && natural && String(row.natural_id ?? '') !== natural) {
    throw new McpError('id_mismatch', `"id": "${id}" is ${row.natural_id ?? 'a row with no natural id'}, not ${natural}. Nothing was written. Send natural_id alone.`);
  }
  return row;
}

function ctxFor(tool: string, deps: ToolDeps): engineWrite.WriteCtx {
  if (deps.access === 'page') return { endpoint: `page:${tool}`, method: 'PAGE', key_label: 'session cookie', t0: Date.now(), note: `via the page (${tool})` };
  return { endpoint: `mcp:${tool}`, method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', t0: Date.now(), note: `via MCP ${tool}` };
}

function refused(r: guards.Refusal, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ok: false, written: false, reason: r.reason, message: r.message, ...(r.detail ? { detail: r.detail } : {}), checks: r.checks, ...extra };
}

/* ------------------------------------------------------------ BHARAG */

function line(label: string, v: unknown): string {
  const t = v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return t.trim() ? `${label}: ${t.trim()}` : '';
}

/**
 * The document a created row becomes in BHARAG, in the shape the n8n ingest
 * nodes send, so a record reads the same in BHARAG whichever producer made it.
 */
function documentFor(kind: string, f: Record<string, unknown>, drafter: string): bharag.IngestDocument | null {
  const v = (k: string) => (f[k] === undefined || f[k] === null ? '' : String(f[k]));
  if (kind === 'patterns') {
    // LBP - Normalise Pattern Fields' docTitle and docContent.
    return {
      title: `Build Pattern -- ${v('pattern_name')} -- ${drafter}`,
      content: [
        `BHA Build Pattern: ${v('pattern_name')}`,
        `Pattern ID: ${v('pattern_id')}`,
        `Drafted by: ${drafter} (via the dashboard MCP)`,
        `System: ${v('bha_system')} | Reusability: ${v('reusability')}`,
        `Problem: ${v('problem')}`,
        `Solution: ${v('solution')}`,
        `Context: ${v('context')}`,
        line('Learnings / Gotchas', f.learnings_gotchas),
        line('Readiness Gates', f.readiness_gates),
        line('Implementation Checklist', f.implementation_checklist),
        line('Integration Points', f.integration_points),
        line('Test Coverage', f.test_coverage),
        line('Routing Logic', f.routing_logic),
        line('Anti-Pattern', f.anti_pattern),
        line('Naming Note', f.naming_note),
        line('Next Use Case', f.next_use_case),
        line('Roadmap Context', f.roadmap_context),
        line('Research / Production Impact', f.research_production_impact),
        `Commercial Impact: ${v('commercial_impact')}`,
        `Source: ${drafter} via the dashboard MCP -- ${v('created_at')}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      source_type: 'manual',
      content_type: 'doc',
      project_tags: ['build-pattern', 'log-engine'],
      metadata: { pattern_id: v('pattern_id') },
    };
  }
  if (kind === 'commercial') {
    const skip = new Set(['card_id', 'opportunity_title']);
    return {
      title: `Commercial Opportunity — ${v('opportunity_title')} — ${drafter}`,
      content: [`Commercial Opportunity: ${v('opportunity_title')}`, `Card ID: ${v('card_id')}`, ...Object.keys(f).filter((k) => !skip.has(k)).map((k) => line(k, f[k]))].filter(Boolean).join('\n\n'),
      source_type: 'manual',
      content_type: 'doc',
      project_tags: ['commercial-opportunity', 'log-engine'],
      metadata: { card_id: v('card_id') },
    };
  }
  if (kind === 'codex') {
    // Submit Actions' Assemble RAG Payload: the generated codex is the document.
    const builder = v('Builder Name') || 'unknown';
    const ts = v('Timestamp') || new Date().toISOString();
    const body = v('Orchestrator Layer2 Review') || v('Summary');
    if (!body.trim()) return null;
    return {
      title: `BHA Codex — ${builder} — ${ts}`,
      content: ['CODEX', `Codex Entry ID: ${v('Codex Entry ID') || 'Not generated'}`, `Timestamp: ${ts}`, `Builder: ${builder}`, 'Source: Bays', 'Flag: Internal/Private Log', '', body].join('\n'),
      source_type: v('Submission Source').toLowerCase() === 'loom' ? 'loom' : 'otter',
      content_type: 'narration',
      project_tags: v('Pillar Tags')
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
      metadata: { codex_entry_id: v('Codex Entry ID') || null, builder_name: builder, session_timestamp: ts, submission_source: v('Submission Source') || 'otter', codex_doc_url: null },
    };
  }
  return null;
}

/**
 * Where a build pattern's Google Doc goes: the folder n8n's
 * `LBP - Create Pattern Doc` wrote into, verbatim (2026-09-24).
 */
/* ------------------------------------------- a pattern's BHARAG copy */

/**
 * The fields a pattern's BHARAG document is written from (documentFor). An edit
 * to any of them makes the copy in BHARAG stale; an edit to only a bookkeeping
 * field (doc_id, doc_link, the BHARAG id itself) does not.
 */
const PATTERN_TEXT_FIELDS = new Set([
  'pattern_name', 'pattern_id', 'bha_system', 'reusability', 'problem', 'solution', 'context', 'learnings_gotchas',
  'readiness_gates', 'implementation_checklist', 'integration_points', 'test_coverage', 'routing_logic', 'anti_pattern',
  'naming_note', 'next_use_case', 'roadmap_context', 'research_production_impact', 'commercial_impact',
]);

export function touchesPatternText(fields: Record<string, unknown>): boolean {
  return Object.keys(fields).some((k) => PATTERN_TEXT_FIELDS.has(k));
}

export interface ReingestResult {
  ok: boolean;
  /** The new BHARAG document, where one was made. */
  new_id: string | null;
  /** The copy it replaces, and whether it was removed. */
  old_id: string | null;
  old_found_by: 'row' | 'search' | null;
  old_removed: boolean | null;
  detail: string;
}

/** The BHARAG copy of a pattern made before ids were kept: found by its own metadata.pattern_id. */
async function findPatternCopy(patternId: string): Promise<string | null> {
  for (let page = 0; page < 40; page++) {
    const r = await bharag.listDocuments('build_patterns', 100, page * 100);
    const hit = r.documents.find((d) => String((d.metadata ?? {}).pattern_id ?? '') === patternId);
    if (hit) return hit.id;
    if (!r.hasMore) return null;
  }
  return null;
}

/**
 * Sends one pattern to BHARAG again and removes the copy it replaces (2026-10-15,
 * Destiny — D2). Ingest first, delete the old copy only once the new one is in:
 * the worst case is two copies for a moment, never none. The old copy is the id
 * kept on the row, else the document in the workspace whose metadata names this
 * pattern_id (patterns made before ids were kept). The new id is saved on the
 * row as `bharag_doc_id`. Never throws: every outcome is in the answer.
 */
export async function reingestPattern(rowId: string | number, source: string, deps: ToolDeps): Promise<ReingestResult> {
  const row = await mirror.readRow('patterns', Number(rowId));
  if (!row) return { ok: false, new_id: null, old_id: null, old_found_by: null, old_removed: null, detail: `No pattern row ${rowId} is held.` };
  const f = row.fields as Record<string, unknown>;
  const patternId = typeof f.pattern_id === 'string' ? f.pattern_id : null;
  const drafter = typeof f.drafted_by === 'string' && f.drafted_by.trim() ? f.drafted_by.trim() : 'Bays';
  const doc = documentFor('patterns', f, drafter);
  if (!doc) return { ok: false, new_id: null, old_id: null, old_found_by: null, old_removed: null, detail: 'The pattern has no text to send.' };

  let oldId: string | null = typeof f.bharag_doc_id === 'string' && f.bharag_doc_id ? f.bharag_doc_id : null;
  let foundBy: ReingestResult['old_found_by'] = oldId ? 'row' : null;
  let searchNote = '';
  if (!oldId && patternId) {
    try {
      oldId = await findPatternCopy(patternId);
      foundBy = oldId ? 'search' : null;
      if (!oldId) searchNote = ' No earlier copy naming this pattern_id was found in the workspace.';
    } catch (e) {
      searchNote = ` The workspace could not be searched for the earlier copy (${e instanceof Error ? e.message : String(e)}), so it was not removed.`;
    }
  }

  const r = await bharag.ingest('build_patterns', doc, { kind: 'record', source });
  if (!r.ok) return { ok: false, new_id: null, old_id: oldId, old_found_by: foundBy, old_removed: false, detail: `The edit is saved, but BHARAG was not updated: ${r.detail}. The old copy is still the one agents read.` };
  const newId = r.id ?? null;

  let removed: boolean | null = null;
  let removeNote = '';
  if (oldId && newId && oldId !== newId) {
    const d = await bharag.deleteDocument(bharag.ingestKeyVar('build_patterns'), oldId);
    removed = d.ok || d.status === 404;
    if (!removed) removeNote = ` The old copy ${oldId} could not be removed (${d.detail}), so BHARAG holds both until it is.`;
  } else if (oldId && !newId) {
    removeNote = ` BHARAG did not hand back the new copy's id, so the old copy ${oldId} was left in place rather than risk removing the only one.`;
  }

  if (newId) {
    try {
      await engineWrite.patchRecord('patterns', String(row.id), { bharag_doc_id: newId, bharag_ingested_at: new Date().toISOString() }, ctxFor('reingest_pattern', deps));
    } catch (e) {
      removeNote += ` The new id was not saved on the row (${e instanceof Error ? e.message : String(e)}).`;
    }
  }
  const ok = Boolean(newId) && removed !== false;
  return {
    ok,
    new_id: newId,
    old_id: oldId,
    old_found_by: foundBy,
    old_removed: removed,
    detail: `${r.detail}.${oldId && removed ? ` Replaced ${oldId}.` : ''}${searchNote}${removeNote}`.trim(),
  };
}

const reingestPatternTool: ToolDefinition = {
  name: 'reingest_pattern',
  description:
    "Send one build pattern's current text to BHARAG again and remove the copy it replaces, for a pattern edited before edits re-ingested themselves (15 Oct 2026). update_record already does this on its own whenever a pattern's text changes. id or natural_id (BP-…). The new copy goes in first and the old one is removed only once it is in, so BHARAG is never left without one. The old copy is the bharag_doc_id on the row, else the document whose metadata names this pattern_id. dry_run: say which copy would be replaced. Returns {ok, new_id, old_id, old_removed, detail}. Audited on engine_mcp_writes.",
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The row id.' },
      natural_id: { type: 'string', description: 'The pattern_id, BP-….' },
      dry_run: { type: 'boolean' },
      requester_user_id: { type: 'string' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Send a pattern to BHARAG again' },
  handler: async (args, deps) => {
    const ctx = ctxFor('reingest_pattern', deps);
    const dry = b(args, 'dry_run');
    const audit = await auditOpen({ tool: 'reingest_pattern', args, access: deps.access, kind: 'patterns', requester: s(args, 'requester_user_id'), dry_run: dry });
    let row: mirror.LookupRow;
    try {
      row = await target('patterns', args, ctx);
    } catch (e) {
      await auditClose(audit, { outcome: 'refused', detail: e instanceof Error ? e.message : String(e), natural_id: s(args, 'natural_id') });
      throw e;
    }
    if (dry) {
      const f = row.fields as Record<string, unknown>;
      const held = typeof f.bharag_doc_id === 'string' ? f.bharag_doc_id : null;
      let found: string | null = held;
      if (!found && typeof f.pattern_id === 'string') found = await findPatternCopy(f.pattern_id).catch(() => null);
      await auditClose(audit, { outcome: 'dry_run', record_id: row.id, natural_id: row.natural_id });
      return { ok: true, dry_run: true, id: row.id, natural_id: row.natural_id, would_replace: found, found_by: held ? 'row' : found ? 'search' : null, audit_id: audit };
    }
    const r = await reingestPattern(row.id, 'mcp:reingest_pattern', deps);
    await auditClose(audit, { outcome: r.ok ? 'applied' : 'applied_with_errors', detail: r.detail, record_id: row.id, natural_id: row.natural_id, after: r });
    return { ...r, id: row.id, natural_id: row.natural_id, audit_id: audit };
  },
};

/**
 * ingest_codex_record (10 Nov 2026, Destiny): send one Codex row that create_record could not ingest into
 * Bays' Codex workspace. create_record ingests only on create, and a row created with no Summary or
 * Orchestrator Layer2 Review sends nothing (Codex 464, the Tomatoes-first seed run, which Jason's paid-test
 * gate needs "complete and ingested"). The row is read as it is now; its BHARAG id is kept on the row as
 * `BHARAG Doc ID` with `BHARAG Ingested At` (new field names), and a row already carrying one is refused, so a
 * second call is never a second copy. Destiny or Jason, never an agent.
 */
const ADMINS = new Set(['U0AEW3TBYH1', 'U0A9V97949F']);
const ingestCodexRecordTool: ToolDefinition = {
  name: 'ingest_codex_record',
  description:
    'Send one Codex row to BHARAG (Bays\' Codex workspace) when create_record could not, because the row had no Summary or Orchestrator Layer2 Review when it was made. id or natural_id (the Submission ID). The row is read as it stands; it must now carry a Summary or a Layer 2 review. The BHARAG id is written back on the row as "BHARAG Doc ID" with "BHARAG Ingested At", and a row that already has one is refused (already_ingested). requester_user_id must be Destiny or Jason; refused on any agent token. dry_run: the title and length that would be sent. Audited on engine_mcp_writes (kind codex).',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The row id.' },
      natural_id: { type: 'string', description: 'The Submission ID.' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Send a Codex row to BHARAG' },
  handler: async (args, deps) => {
    const ctx = ctxFor('ingest_codex_record', deps);
    const dry = b(args, 'dry_run');
    const requester = s(args, 'requester_user_id');
    const audit = await auditOpen({ tool: 'ingest_codex_record', args, access: deps.access, kind: 'codex', requester, dry_run: dry });
    const refuse = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}` });
      return { ok: false, reason, message, audit_id: audit };
    };
    if (currentAgent()) return refuse('agent_not_permitted', 'An agent may not send a Codex row to BHARAG by hand: Destiny or Jason does, through the connector.');
    if (!requester || !ADMINS.has(requester)) return refuse('not_permitted', 'Only Destiny or Jason may send a Codex row to BHARAG by hand.');
    let row: mirror.LookupRow;
    try {
      row = await target('codex', args, ctx);
    } catch (e) {
      return refuse('not_found', e instanceof Error ? e.message : String(e));
    }
    const f = (row.fields ?? {}) as Record<string, unknown>;
    if (typeof f['BHARAG Doc ID'] === 'string' && f['BHARAG Doc ID']) return refuse('already_ingested', `Row ${row.id} is already in BHARAG as ${String(f['BHARAG Doc ID'])}.`);
    const doc = documentFor('codex', f, 'Bays');
    if (!doc) return refuse('nothing_to_ingest', `Row ${row.id} has no Summary or Orchestrator Layer2 Review. Add a Summary with update_record first.`);
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', record_id: row.id, natural_id: row.natural_id });
      return { ok: true, dry_run: true, id: row.id, natural_id: row.natural_id, would_send: { title: doc.title, content_chars: doc.content.length, workspace_key: bharag.ingestKeyVar('codex') }, audit_id: audit };
    }
    const r = await bharag.ingest('codex', doc, { kind: 'record', source: 'mcp:ingest_codex_record' });
    if (!r.ok || !r.id) {
      await auditClose(audit, { outcome: 'failed', detail: r.detail, record_id: row.id, natural_id: row.natural_id });
      return { ok: false, reason: 'bharag_refused', message: r.detail, id: row.id, audit_id: audit };
    }
    let saved = true;
    let note = '';
    try {
      await engineWrite.patchRecord('codex', String(row.id), { 'BHARAG Doc ID': r.id, 'BHARAG Ingested At': new Date().toISOString() }, ctx);
    } catch (e) {
      saved = false;
      note = ` Its BHARAG id was not saved on the row: ${e instanceof Error ? e.message : String(e)}`;
    }
    await auditClose(audit, { outcome: saved ? 'applied' : 'applied_with_errors', detail: `${r.detail}${note}`, record_id: row.id, natural_id: row.natural_id, after: { bharag_doc_id: r.id } });
    return { ok: true, id: row.id, natural_id: row.natural_id, bharag_doc_id: r.id, id_saved_on_row: saved, detail: `${r.detail}${note}`, audit_id: audit };
  },
};

export const PATTERN_DOC_FOLDER = '1o_EkaqsC9C1opq1to5mAmt63eUPFn55b';

/* -------------------------------------------------------------- the tools */

const WRITE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

/** why / evidence / assumptions sent as arguments become the loop's "Close Why", "Close Evidence" and "Close Assumptions" (OERU). */
function rationaleFields(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const why = s(args, 'why');
  const evidence = s(args, 'evidence');
  const assumptions = s(args, 'assumptions');
  if (why) out['Close Why'] = why;
  if (evidence) out['Close Evidence'] = evidence;
  if (assumptions) out['Close Assumptions'] = assumptions;
  return out;
}

const OVERRULE_HELP =
  'Loops only, the shared connector only. Destiny’s or Jason’s own instruction to close despite a failed proof rule (proof type, or the document or media check), in their words, with requester_user_id set to them. Never write it yourself and never use it without that instruction. It is written on the loop as an overrule, not a pass.';

const RATIONALE_ARGS = {
  why: { type: 'string', description: 'When closing a loop: what was decided and why (20 characters or more). Kept on the loop as "Close Why".' },
  evidence: { type: 'string', description: 'When closing a loop: the references someone can open (EV, INC, LOOP, DW or CODEX id, audit, execution or run number, PR, commit or link). Kept as "Close Evidence".' },
  assumptions: { type: 'string', description: 'When closing a loop: what the close rests on and was not re-read, or "none". Kept as "Close Assumptions".' },
};

const GUARD_ARGS = {
  dry_run: { type: 'boolean', description: 'Run every guard and return exactly what would be written, without writing.' },
  requester_user_id: { type: 'string', description: 'Slack id of the person asking. Required to change, archive or delete a loop (the Tools Router’s permission rule).' },
  genie_approval_id: { type: 'string', description: 'Set by Genie only, after Destiny or Jason approved this exact call on its card with a reason. Never set it yourself.' },
};

const listWritableKinds: ToolDefinition = {
  name: 'list_writable_kinds',
  description:
    'Every kind the write tools can write: its table, its natural id field and how an id is minted, the fields required on create, the allowed values of every fixed-vocabulary field (and the values the table actually holds, read live), whether it can be archived or hard-deleted, which BHARAG workspace a create is ingested into and whether that key is set, and every guard that applies. Columns and row counts are read from the database, the rules from the server’s own kind registry — nothing here is written by hand. Call this first.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'What can be written, and under which rules' },
  handler: async () => {
    const kinds = [];
    for (const spec of Object.values(guards.WRITABLE)) {
      const m = mirror.KINDS[spec.kind];
      const cols = [...(await mirror.columnsOf(spec.kind))].sort();
      const count = await query<{ n: string }>(`SELECT count(*)::text AS n FROM ${m.table}`);
      const held: Record<string, Record<string, number>> = {};
      for (const field of Object.keys(spec.selects)) {
        const r = await query<{ v: string | null; n: string }>(`SELECT fields->>$1 AS v, count(*)::text AS n FROM ${m.table} GROUP BY 1 ORDER BY 2 DESC LIMIT 20`, [field]);
        held[field] = Object.fromEntries(r.rows.map((x) => [x.v ?? '(empty)', Number(x.n)]));
      }
      kinds.push({
        kind: spec.kind,
        table: m.table,
        label: m.label,
        rows: Number(count.rows[0]?.n ?? 0),
        columns: cols,
        natural_id: m.naturalField ? `fields["${m.naturalField}"]` : '"natural_id" in the call, beside fields',
        id_minted: spec.id_minted,
        required_on_create: spec.required,
        allowed_values: spec.selects,
        values_held: held,
        archive: spec.archive ? `sets ${spec.archive.field} = ${spec.archive.value}; the row stays` : 'none — this kind has no archived state a page understands; update its status or delete it',
        hard_delete: spec.deletable ? 'allowed, with confirm "DELETE <natural_id>"' : 'refused for this kind',
        bharag_ingest_on_create: spec.ingest ? { workspace: spec.ingest, key_variable: bharag.ingestKeyVar(spec.ingest), configured: bharag.ingestConfigured(spec.ingest) } : null,
        extra_arguments: spec.envelope ?? null,
        guards: spec.guards,
      });
    }
    return {
      kinds,
      note: 'Every write goes through the same server function as POST/PATCH /api/engine/:kind and is logged to engine_mcp_writes, refused and dry-run calls included. Kinds not listed here (incidents, pay, the twins’ ledgers, registry tables) are not writable over MCP.',
    };
  },
};

/** Links a P1 loop to the milestone its write named (RXRS), after the save; a link that fails is said, never hidden. */
async function linkMilestone(milestoneId: string | null, loopId: string, requester: string | null, audit: number | null): Promise<Record<string, unknown>> {
  if (!milestoneId) return {};
  try {
    const r = await milestones.attachLoop({ milestone_id: milestoneId, loop_id: loopId, by: requester ?? 'unknown', auditId: audit });
    if (r.ok) return { milestone: { milestone_id: milestoneId, linked: true } };
    return { milestone: { milestone_id: milestoneId, linked: false, message: `The loop is saved but NOT linked: ${r.message} Link it with link_milestone.` } };
  } catch (e) {
    return { milestone: { milestone_id: milestoneId, linked: false, message: `The loop is saved but NOT linked to ${milestoneId}: ${e instanceof Error ? e.message : String(e)}. Link it with link_milestone.` } };
  }
}

const createRecord: ToolDefinition = {
  name: 'create_record',
  description:
    'Create one record. Runs every guard for the kind first — for loops the lane set, lane-owner rule and duplicate gate — and writes nothing if one refuses, returning ok:false with the reason (possible_duplicate, missing_required, invalid_value, already_exists) and what to send to proceed. A P1 loop (its text names P1 or Pilot 1, or p1: true) is refused p1_loop_needs_milestone unless milestone_id (in fields) names a live milestone with one owner, one date and a proof condition; it is then linked to it. A loop is assigned to its lane owner: an assignee who is not the lane owner is recorded as working_builder and the owner becomes the assignee (Jason, 2 Dec 2026); pass confirmed_assignee only when Jason or Destiny explicitly override that. Never overwrites: a natural id already held is refused. On success returns the stored row, its id and natural_id. For codex, patterns and commercial the new record is also ingested into its BHARAG workspace, reported separately as ingested_to_bharag. A pattern also gets its Google Doc (title "Build Pattern -- <pattern_name> -- <drafted_by>", the same text BHARAG receives, in the build patterns Drive folder), reported as doc_created and doc_id — a Doc that fails never undoes the record. The Doc’s id and link are then kept on the pattern row as doc_id and doc_link (doc_link_saved), so find_records can hand the link back later.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: guards.WRITABLE_KINDS },
      fields: { type: 'object', description: 'Field names exactly as the table stores them, e.g. { "What": "…", "Raised By": "Destiny Arupi", "lane_tag": "BAYS", "Assignee Slack User ID": "U0AEW3TBYH1" } for a loop.' },
      natural_id: { type: 'string', description: 'Only for a kind whose id is not a field (pattern_candidates: CAND-<ms>-<4>). Minted when absent.' },
      builder_id: { type: 'string', description: 'Codex only: whose log it is.' },
      confirmed_new: { type: 'boolean', description: 'The person has confirmed this is not one of the possible duplicates returned.' },
      confirmed_assignee: { type: 'boolean', description: 'Keep the named assignee even though they do not own the lane, only on an explicit override by Jason or Destiny. Without it the lane owner is the assignee and the named builder becomes working_builder.' },
      drafted_by: { type: 'string', description: 'Patterns and commercial: who drafted it, for the document title ("Build Pattern -- <pattern_name> -- <drafted_by>"). Default "Bays".' },
      ...GUARD_ARGS,
    },
    required: ['kind', 'fields'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Create a record, behind the Tools Router guards' },
  handler: async (args, deps) => {
    const spec = kindOf(args);
    const fields = fieldsOf(args);
    const dry = b(args, 'dry_run');
    const requester = s(args, 'requester_user_id');
    const audit = await auditOpen({ tool: 'create_record', args, access: deps.access, kind: spec.kind, requester, dry_run: dry });

    let attachTo: string | null = null;
    const plan = await guards.planCreate(spec.kind, fields, {
      natural_id: s(args, 'natural_id'),
      builder_id: s(args, 'builder_id'),
      confirmed_new: b(args, 'confirmed_new'),
      confirmed_assignee: b(args, 'confirmed_assignee'),
      requester_user_id: requester,
      registerPath: deps.internal === 'register_path',
    });
    if (!plan.ok) {
      await auditClose(audit, { outcome: 'refused', detail: `${plan.reason}: ${plan.message}`, guard_result: plan });
      return refused(plan, { audit_id: audit });
    }
    if (spec.kind === 'loops' && deps.internal !== 'register_path') {
      const dropped = droppedByRuling.judgeCreate(((plan.input.fields ?? {}) as Record<string, unknown>), requester ?? '');
      if (!dropped.ok) {
        await auditClose(audit, { outcome: 'refused', detail: `${dropped.reason}: ${dropped.message}`, guard_result: dropped });
        return { ok: false, written: false, reason: dropped.reason, message: dropped.message, dropped: dropped.dropped, ruling: dropped.ruling, checks: plan.checks, audit_id: audit };
      }
    }
    if (deps.internal !== 'register_path' && (spec.kind === 'loops' || spec.kind === 'commercial')) {
      const planFields = (plan.input.fields ?? {}) as Record<string, unknown>;
      const gate = await buildGates.onCreate(spec.kind, planFields, requester ?? '', { dry_run: dry });
      if (!gate.ok) {
        await auditClose(audit, { outcome: 'refused', detail: `${gate.reason}: ${gate.message}`, guard_result: gate });
        return { ok: false, written: false, reason: gate.reason, message: gate.message, gate: gate.gate, ...(gate.missing ? { missing: gate.missing } : {}), checks: plan.checks, audit_id: audit };
      }
      plan.input.fields = gate.fields;
      plan.checks.push(...gate.checks);
      attachTo = gate.attach ?? null;
    }
    const drafter = s(args, 'drafted_by') ?? 'Bays';
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', natural_id: plan.natural_id, after: plan.input, guard_result: plan.checks });
      const wouldDoc =
        spec.kind === 'patterns'
          ? { would_create_doc: { folder_id: PATTERN_DOC_FOLDER, title: `Build Pattern -- ${String((plan.input.fields as Record<string, unknown> | undefined)?.pattern_name ?? '')} -- ${drafter}`, google_configured: google.googleConfigured() } }
          : {};
      return { ok: true, dry_run: true, written: false, kind: spec.kind, natural_id: plan.natural_id, would_write: plan.input, ...wouldDoc, checks: plan.checks, audit_id: audit };
    }

    let written: engineWrite.PostResult;
    try {
      written = await engineWrite.postRecord(spec.kind, plan.input, ctxFor('create_record', deps));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'rejected', detail: message, natural_id: plan.natural_id, guard_result: plan.checks });
      return { ok: false, written: false, reason: 'rejected_by_store', message, checks: plan.checks, audit_id: audit };
    }
    let row = await mirror.readRow(spec.kind, written.id);
    const milestone = await linkMilestone(attachTo, String(written.natural_id ?? ''), requester, audit);

    let ingest: { attempted: boolean; ok: boolean; detail: string } | null = null;
    if (spec.ingest && row) {
      const doc = documentFor(spec.kind, row.fields, drafter);
      if (!doc) ingest = { attempted: false, ok: false, detail: 'The row carries no text to ingest (no Orchestrator Layer2 Review or Summary), so nothing was sent.' };
      else {
        const r = await bharag.ingest(spec.ingest, doc, { kind: 'record', source: `mcp:create_record:${spec.kind}` });
        ingest = { attempted: true, ok: r.ok, detail: r.detail };
        // A pattern keeps the id of its BHARAG copy (2026-10-15), so an edit can replace it.
        if (r.ok && r.id && spec.kind === 'patterns') {
          try {
            await engineWrite.patchRecord('patterns', String(written.id), { bharag_doc_id: r.id, bharag_ingested_at: new Date().toISOString() }, ctxFor('create_record', deps));
            row = (await mirror.readRow('patterns', written.id)) ?? row;
          } catch (e) {
            ingest.detail += ` (its BHARAG id was not saved on the row: ${e instanceof Error ? e.message : String(e)})`;
          }
        }
      }
    }

    // The pattern's Google Doc: after the save, and never able to undo it.
    let gdoc: { doc_created: boolean; doc_id: string | null; doc_link?: string; doc_error?: string } | null = null;
    if (spec.kind === 'patterns' && row) {
      const doc = documentFor('patterns', row.fields, drafter)!;
      if (!google.googleConfigured()) gdoc = { doc_created: false, doc_id: null, doc_error: google.notConfiguredMessage() };
      else {
        try {
          const d = await google.createDoc(PATTERN_DOC_FOLDER, doc.title, doc.content);
          gdoc = d.content_written
            ? { doc_created: true, doc_id: d.doc_id, doc_link: d.link }
            : { doc_created: false, doc_id: d.doc_id, doc_link: d.link, doc_error: `The Doc was created but its text was not written: ${d.error}` };
        } catch (e) {
          gdoc = { doc_created: false, doc_id: null, doc_error: e instanceof Error ? e.message : String(e) };
        }
      }
    }

    /*
     * The Doc's id and link go onto the pattern row (2026-10-06, Destiny). Until
     * then they were in this answer and the audit line and nowhere a reader of
     * the pattern could find them: on 6 Oct Bays could not announce a pattern
     * with its Doc because the row did not carry the link. Two new field names
     * in the blob, never a rename. Written even where the Doc's text did not
     * land, so an empty Doc is findable. A patch that fails never undoes the
     * record or the Doc, and is said.
     */
    let docLinkSaved: boolean | null = null;
    let docLinkError: string | null = null;
    if (gdoc?.doc_id && row) {
      try {
        await engineWrite.patchRecord('patterns', String(written.id), { doc_id: gdoc.doc_id, doc_link: gdoc.doc_link ?? google.docLink(gdoc.doc_id) }, ctxFor('create_record', deps));
        row = (await mirror.readRow('patterns', written.id)) ?? row;
        docLinkSaved = true;
      } catch (e) {
        docLinkSaved = false;
        docLinkError = e instanceof Error ? e.message : String(e);
      }
    }

    const notes = [
      ingest && !ingest.ok ? 'It is NOT in BHARAG yet — see bharag.detail.' : null,
      gdoc && !gdoc.doc_created ? 'Its Google Doc was NOT made — see doc_error.' : null,
      docLinkSaved === false ? `Its Google Doc was made but the link was NOT saved on the pattern row — ${docLinkError}. The link is ${gdoc?.doc_link ?? gdoc?.doc_id}.` : null,
    ].filter(Boolean);
    await auditClose(audit, {
      outcome: written.outcome,
      detail:
        [
          ingest ? `bharag: ${ingest.ok ? 'ingested' : 'not ingested'} — ${ingest.detail}` : null,
          gdoc ? `doc: ${gdoc.doc_created ? `created ${gdoc.doc_id}` : `not created — ${gdoc.doc_error}`}` : null,
          docLinkSaved === null ? null : `doc link: ${docLinkSaved ? 'saved on the row' : `not saved on the row — ${docLinkError}`}`,
        ]
          .filter(Boolean)
          .join(' | ') || null,
      record_id: written.id,
      natural_id: written.natural_id,
      after: row,
      guard_result: plan.checks,
    });
    return {
      ok: true,
      saved: true,
      ...(ingest ? { ingested_to_bharag: ingest.ok, bharag: ingest } : {}),
      ...(gdoc ?? {}),
      ...(docLinkSaved === null ? {} : { doc_link_saved: docLinkSaved, ...(docLinkError ? { doc_link_error: docLinkError } : {}) }),
      kind: spec.kind,
      id: written.id,
      natural_id: written.natural_id,
      outcome: written.outcome,
      row,
      ...milestone,
      checks: plan.checks,
      audit_id: audit,
      ...(notes.length ? { note: `The record is saved. ${notes.join(' ')} This is not full success.` } : {}),
    };
  },
};


/**
 * One engine event per ruling of a compiled SOP rule (NV64), allowed or refused, carrying the rule name, its SOP ids,
 * the loop, the fields it ruled on, the audit id and the decision named. This is the record the first enforcement EV
 * is read from. Never able to undo or fail the write.
 */
/** A refused P1 re-scope is a real run through that guard, which is what closes its watch (p1Guards.ts). */
async function p1ClaimHit(reason: string, loopId: unknown, audit: unknown): Promise<void> {
  if (reason === p1Claim.CODE) await p1Guards.hit('p1_claim_change', 'loop_write', 'blocked', `${String(loopId ?? '')}:audit ${String(audit)}`);
}

async function recordSopRule(outcome: 'allowed' | 'refused', v: sopRules.RuleVerdict | undefined, row: { id: unknown; natural_id?: unknown }, requester: string | null | undefined, agent: string | null, audit: unknown): Promise<void> {
  if (!v || !v.applies) return;
  await engineEvents
    .record({
      event_type: outcome === 'allowed' ? 'sop_rule_allowed' : 'sop_rule_refused',
      subject_id: String(row.natural_id ?? row.id),
      lane: 'GENIE',
      actor: agent || requester || 'unknown',
      source_ref: `mcp:update_record audit ${String(audit)}`,
      detail: { rule: v.rule, sop_ids: v.sop_ids, changed: v.changed, decision_ref: v.decision_ref, outcome, audit_id: audit, requester: requester ?? null, agent },
    })
    .catch((e) => console.error(`[sopRules] could not record the ruling: ${e instanceof Error ? e.message : e}`));
}

const updateRecord: ToolDefinition = {
  name: 'update_record',
  description:
    'Change part of one record: only the fields sent change, and a field sent as null is removed. To add a note or decision without touching what a field holds, use append (e.g. { "decision_log": "2026-11-24 (Jason): …" }), never fields. To remove or change a few passages inside a long text field, use replace with the exact text, never resend the whole field. A call without dry_run writes; use dry_run only to preview. Name the row by id or natural_id. The same merge PATCH /api/engine/:kind/:id does. Loops need requester_user_id and follow the Tools Router’s permission rule (an admin, the assignee, or an unassigned loop); a lane must be one of the locked set. A pattern candidate cannot be set to Registered here (refused as use_register_path): register_pattern_candidate is the only way, because it also saves, announces and hands off the pattern. Returns the row before and after. CLOSING A LOOP (Status to Closed) needs its reason on the record in the same call: why (what was decided and why), evidence (an EV, INC, LOOP, DW or CODEX id, an audit, execution or run number, a PR, a commit or a link) and assumptions (what the close rests on and was not re-read, or \"none\"). Without them it is refused close_rationale_missing and nothing is written. A loop that carries a Proof Type also needs fields.proof_id: one EV-, CODEX- or FA- id, or a link to the media; an id in evidence alone does not count (refused proof_required). DECISIONS CLOSE A LOOP (12 Dec 2026, Jason on APA3): a loop may list the decisions it waits on in "Decisions Needed" (a list of short names). A decision is a decision_log entry by Jason or Destiny ("YYYY-MM-DD (Jason): DECISION <name>: <the decision>", or "(Genie, per Jason)"); once every name is decided the engine closes the loop itself in the same call, with the why, evidence and assumptions from the decisions, and the answer carries decisions {needed, decided, missing, closed, blocked}. Report that answer; never ask Jason to write the close.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: guards.WRITABLE_KINDS },
      id: { type: 'string', description: 'The row id the lookup returns.' },
      natural_id: { type: 'string', description: 'The row’s own key (loop_id, pattern_id, CAND-…, Job ID, …).' },
      fields: { type: 'object', description: 'Only the keys to change, e.g. { "Status": "In Progress" }.' },
      append: {
        type: 'object',
        additionalProperties: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
        description:
          'Add to a log without replacing it, e.g. { "decision_log": "2026-11-24 (Jason): Decision – …" }. A field not there yet becomes a list of the new entries; a list gets them added at the end; text already there becomes the first item. Nothing already in the field is lost. Use this, not fields, to add a note or a decision to a record.',
      },
      replace: {
        type: 'object',
        additionalProperties: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, with: { type: 'string' } }, required: ['find'] } },
        description:
          'Exact cuts or swaps inside a long text field, applied by the server to the field as it stands: { "research_gleanings": [{ "find": "exact text", "with": "" }] }. Every place the find appears changes; "with" left out or empty removes it. A find that is not in the field refuses the whole call. Use this, never fields, to remove or change a few passages in a long field: the rest of the field stays exactly as it is.',
      },
      decision_ref: { type: 'string', description: sopRules.DECISION_REF_HELP },
      overrule: { type: 'string', description: OVERRULE_HELP },
      ...RATIONALE_ARGS,
      ...GUARD_ARGS,
    },
    required: ['kind'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Change part of a record' },
  handler: async (args, deps) => {
    const spec = kindOf(args);
    const append = appendOf(args);
    const replace = replaceOf(args);
    const fields = (append || replace) && args.fields === undefined ? {} : { ...fieldsOf(args) };
    Object.assign(fields, rationaleFields(args));
    if (spec.kind === 'loops') sopRules.liftDecisionRef(args, fields);
    if (append) {
      const both = Object.keys(append).filter((k) => k in fields);
      if (both.length) throw new McpError('bad_argument', `${both.join(', ')} is in both "fields" and "append": send a field one way or the other.`);
    }
    if (replace) {
      const both = Object.keys(replace).filter((k) => k in fields || (append && k in append));
      if (both.length) throw new McpError('bad_argument', `${both.join(', ')} is in "replace" and in "fields" or "append": send a field one way.`);
    }
    const dry = b(args, 'dry_run');
    const requester = s(args, 'requester_user_id');
    const ctx = ctxFor('update_record', deps);
    const audit = await auditOpen({ tool: 'update_record', args, access: deps.access, kind: spec.kind, requester, dry_run: dry });
    let row: mirror.LookupRow;
    try {
      row = await target(spec.kind, args, ctx);
    } catch (e) {
      await auditClose(audit, { outcome: 'refused', detail: e instanceof Error ? e.message : String(e), natural_id: s(args, 'natural_id') });
      throw e;
    }
    const appended: string[] = [];
    if (append) {
      for (const [k, entries] of Object.entries(append)) {
        // An agent does not write what is already there; a person may.
        const held = deps.agent ? entries.map((entry) => repeatsEntry(row.fields?.[k], entry)).find((x) => x !== null) : undefined;
        if (held) {
          const message = `"${k}" already holds this: ${held.slice(0, 200)} Nothing was written, and nothing needs to be. Say it is already recorded; if something in it is new, append only that.`;
          await auditClose(audit, { outcome: 'refused', detail: `already_recorded: ${message}`, record_id: row.id, natural_id: row.natural_id, before: row });
          return { ok: false, written: false, reason: 'already_recorded', message, id: row.id, natural_id: row.natural_id, audit_id: audit };
        }
        const r = appendTo(row.fields?.[k], entries);
        if (!r.ok) {
          const message = `"${k}" cannot be appended to: ${r.message}. Nothing was written.`;
          await auditClose(audit, { outcome: 'refused', detail: `not_appendable: ${message}`, record_id: row.id, natural_id: row.natural_id, before: row });
          return { ok: false, written: false, reason: 'not_appendable', message, id: row.id, natural_id: row.natural_id, audit_id: audit };
        }
        fields[k] = r.value;
        appended.push(k);
      }
    }
    const replaced: Record<string, number[]> = {};
    let attachTo: string | null = null;
    if (replace) {
      for (const [k, edits] of Object.entries(replace)) {
        const r = replaceIn(row.fields?.[k], edits);
        if (!r.ok) {
          const message = `"${k}" was not changed: ${r.message}. Nothing was written; read the field again and send the exact text.`;
          await auditClose(audit, { outcome: 'refused', detail: `replace_not_found: ${message}`, record_id: row.id, natural_id: row.natural_id, before: row });
          return { ok: false, written: false, reason: 'replace_not_found', message, id: row.id, natural_id: row.natural_id, audit_id: audit };
        }
        fields[k] = r.value;
        replaced[k] = r.counts;
      }
    }
    const replacedOut = Object.keys(replaced).length ? { replaced } : {};
    const plan = await guards.planUpdate(spec.kind, row, fields, requester, { registerPath: deps.internal === 'register_path', agent: deps.agent ?? null, overrule: s(args, 'overrule') ?? undefined });
    if (!plan.ok) {
      await auditClose(audit, { outcome: 'refused', detail: `${plan.reason}: ${plan.message}`, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: plan });
      if (!dry) await p1ClaimHit(plan.reason, row.natural_id, audit);
      if (!dry) await recordSopRule('refused', plan.detail?.sop_rule as sopRules.RuleVerdict | undefined, row, requester, deps.agent ?? null, audit);
      return refused(plan, { id: row.id, natural_id: row.natural_id, audit_id: audit });
    }
    if (deps.internal !== 'register_path') {
      const gate = await buildGates.onUpdate(spec.kind, (row.fields ?? {}) as Record<string, unknown>, plan.fields as Record<string, unknown>, String(row.natural_id ?? ''), requester ?? '', { dry_run: dry });
      if (!gate.ok) {
        await auditClose(audit, { outcome: 'refused', detail: `${gate.reason}: ${gate.message}`, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: gate });
        return { ok: false, written: false, reason: gate.reason, message: gate.message, gate: gate.gate, id: row.id, natural_id: row.natural_id, audit_id: audit };
      }
      plan.checks.push(...gate.checks);
      attachTo = gate.attach;
    }
    if (dry) {
      const preview = { ...row.fields };
      for (const [k, v] of Object.entries(plan.fields)) {
        if (v === null) delete preview[k];
        else preview[k] = v;
      }
      await auditClose(audit, { outcome: 'dry_run', record_id: row.id, natural_id: row.natural_id, before: row, after: { ...row, fields: preview }, guard_result: plan.checks });
      return {
        ok: true,
        dry_run: true,
        written: false,
        id: row.id,
        natural_id: row.natural_id,
        would_merge: plan.fields,
        fields_after: preview,
        ...(appended.length ? { appended } : {}),
        ...replacedOut,
        untouched: 'Only the fields in would_merge change; every other field on the record stays exactly as it is.',
        checks: plan.checks,
        message: 'Dry run: nothing was written. Send the same call without dry_run to write it.',
        audit_id: audit,
      };
    }
    const held = await holdProtected('update_record', args, spec.kind, row, plan.fields, 'change');
    if (held) {
      await auditClose(audit, { outcome: held.outcome, detail: held.detail, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: plan.checks });
      return { ...held.answer, written: false, kind: spec.kind, id: row.id, natural_id: row.natural_id, would_merge: plan.fields, checks: plan.checks, audit_id: audit };
    }
    try {
      const r = await engineWrite.patchRecord(spec.kind, String(row.id), plan.fields, ctx, s(args, 'natural_id'));
      // A pattern whose text changed is sent to BHARAG again (2026-10-15): after the save,
      // never able to undo it, and reported apart from it.
      const reingest = spec.kind === 'patterns' && r.changed && touchesPatternText(plan.fields) ? await reingestPattern(row.id, `mcp:update_record`, deps) : null;
      const after = await mirror.readRow(spec.kind, row.id);
      const milestone = await linkMilestone(attachTo, String(row.natural_id ?? ''), requester, audit);
      if (r.changed) await recordSopRule('allowed', plan.sop_rule, row, requester, deps.agent ?? null, audit);
      await auditClose(audit, {
        outcome: r.changed ? 'updated' : 'unchanged',
        detail: reingest ? `bharag: ${reingest.detail}` : null,
        record_id: row.id,
        natural_id: row.natural_id,
        before: row,
        after,
        guard_result: plan.checks,
      });
      return {
        ok: true,
        saved: true,
        changed: r.changed,
        kind: spec.kind,
        id: row.id,
        natural_id: row.natural_id,
        before: row.fields,
        row: after,
        ...(appended.length ? { appended } : {}),
        ...replacedOut,
        ...milestone,
        checks: plan.checks,
        ...(reingest ? { reingested_to_bharag: reingest.ok, bharag: reingest } : {}),
        ...(r.decisions ? { decisions: r.decisions } : {}),
        ...(r.downstream ? { downstream: r.downstream } : {}),
        audit_id: audit,
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'rejected', detail: message, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: plan.checks });
      return { ok: false, written: false, reason: 'rejected_by_store', message, checks: plan.checks, audit_id: audit };
    }
  },
};

const archiveRecord: ToolDefinition = {
  name: 'archive_record',
  description:
    'Soft-delete one record: set the closed state the page already understands and keep the row. For loops that is Status = Closed, behind the same permission rule as an update. A kind with no archived state a page understands is refused rather than given one — list_writable_kinds says which. The reason is recorded on the audit line. On a loop, send evidence and assumptions beside the reason: the reason is the why (20 characters or more), the evidence must name something another person can open (an EV, INC, LOOP, DW or CODEX id, an audit, execution or run number, a PR, a commit or a link), and assumptions says what the close was not re-read against, or \"none\". Without them it is refused close_rationale_missing.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: guards.WRITABLE_KINDS },
      id: { type: 'string' },
      natural_id: { type: 'string' },
      reason: { type: 'string', description: 'Why it is being archived. Required.' },
      bar_outcome: { type: 'string', enum: ['met', 'changed'], description: 'A loop that records a Closure Bar: met (bar met as written) or changed (send bar_change).' },
      bar_change: { type: 'string', description: 'With bar_outcome changed: the new bar and why.' },
      overrule: { type: 'string', description: OVERRULE_HELP },
      ...RATIONALE_ARGS,
      ...GUARD_ARGS,
    },
    required: ['kind', 'reason'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true, title: 'Archive a record (the row stays)' },
  handler: async (args, deps) => {
    const spec = kindOf(args);
    const reason = s(args, 'reason');
    if (!reason) throw new McpError('bad_argument', '"reason" is required: why this record is being archived. It is kept on the audit line.');
    const dry = b(args, 'dry_run');
    const requester = s(args, 'requester_user_id');
    const ctx = ctxFor('archive_record', deps);
    const audit = await auditOpen({ tool: 'archive_record', args, access: deps.access, kind: spec.kind, requester, dry_run: dry });
    if (!spec.archive) {
      const r: guards.Refusal = { ok: false, reason: 'not_writable', message: `${spec.kind} has no archived state a page understands, so there is nothing to set. Change its status with update_record, or remove it with delete_record.`, checks: [] };
      await auditClose(audit, { outcome: 'refused', detail: r.message });
      return refused(r, { audit_id: audit });
    }
    let row: mirror.LookupRow;
    try {
      row = await target(spec.kind, args, ctx);
    } catch (e) {
      await auditClose(audit, { outcome: 'refused', detail: e instanceof Error ? e.message : String(e), natural_id: s(args, 'natural_id') });
      throw e;
    }
    const archiveFields: Record<string, unknown> = { [spec.archive.field]: spec.archive.value };
    if (s(args, 'bar_outcome')) archiveFields['Closure Bar Outcome'] = s(args, 'bar_outcome');
    if (s(args, 'bar_change')) archiveFields['Closure Bar Change'] = s(args, 'bar_change');
    if (spec.kind === 'loops') {
      archiveFields['Close Why'] = s(args, 'why') || reason;
      Object.assign(archiveFields, rationaleFields({ evidence: args.evidence, assumptions: args.assumptions }));
    }
    const plan = await guards.planUpdate(spec.kind, row, archiveFields, requester, { agent: deps.agent ?? null, closeText: reason, overrule: s(args, 'overrule') ?? undefined });
    if (!plan.ok) {
      if (args.dry_run !== true) await p1ClaimHit(plan.reason, row.natural_id, audit);
      await auditClose(audit, { outcome: 'refused', detail: `${plan.reason}: ${plan.message}`, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: plan });
      return refused(plan, { id: row.id, natural_id: row.natural_id, audit_id: audit });
    }
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: reason, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: plan.checks });
      return { ok: true, dry_run: true, written: false, id: row.id, natural_id: row.natural_id, would_set: plan.fields, checks: plan.checks, audit_id: audit };
    }
    const held = await holdProtected('archive_record', args, spec.kind, row, plan.fields, 'archive', reason);
    if (held) {
      await auditClose(audit, { outcome: held.outcome, detail: held.detail, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: plan.checks });
      return { ...held.answer, written: false, kind: spec.kind, id: row.id, natural_id: row.natural_id, would_set: plan.fields, audit_id: audit };
    }
    const r = await engineWrite.patchRecord(spec.kind, String(row.id), plan.fields, { ...ctx, note: `via MCP archive_record: ${reason}` });
    const after = await mirror.readRow(spec.kind, row.id);
    await auditClose(audit, { outcome: r.changed ? 'archived' : 'unchanged', detail: reason, record_id: row.id, natural_id: row.natural_id, before: row, after, guard_result: plan.checks });
    return { ok: true, saved: true, archived: true, changed: r.changed, kind: spec.kind, id: row.id, natural_id: row.natural_id, row: after, ...(r.downstream ? { downstream: r.downstream } : {}), audit_id: audit };
  },
};

const deleteRecord: ToolDefinition = {
  name: 'delete_record',
  description:
    'Hard-delete one record. Refused unless "confirm" is exactly "DELETE <natural_id>" (or "DELETE <id>" for a row with no natural id), and refused outright for kinds that cannot be deleted (codex; pay and ledger kinds are not writable at all). rt-asks, ns-asks and bays-asks are delete-only: removable here (a test row), never created or edited over MCP. The whole row is kept in record_deletions before it goes. Prefer archive_record where the kind has an archived state. Called by an agent, this does not delete: once every check passes a person is asked in Slack and the answer is ok:false, reason awaiting_approval, with the card link. Only Destiny or Jason can approve; the result is posted on the card. That answer is not a failure — say it is waiting and do not call again.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: guards.DELETABLE_KINDS },
      id: { type: 'string' },
      natural_id: { type: 'string' },
      confirm: { type: 'string', description: 'Exactly "DELETE <natural_id>".' },
      reason: { type: 'string', description: 'Why. Required; kept on the deletion log and the audit line.' },
      channel_id: { type: 'string', description: 'The Slack channel the ask came from (channel_id in the [Slack context] block). The approval card is posted there; leave it out when the ask did not come from Slack.' },
      thread_ts: { type: 'string', description: 'The Slack thread the ask came from, so the approval card lands in that thread.' },
      ...GUARD_ARGS,
    },
    required: ['kind', 'confirm', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: 'Hard-delete a record (confirmed by its id)' },
  handler: async (args, deps) => {
    const spec = deletableKindOf(args);
    const reason = s(args, 'reason');
    if (!reason) throw new McpError('bad_argument', '"reason" is required: why this record is being deleted. It is kept with the row in record_deletions.');
    const dry = b(args, 'dry_run');
    const requester = s(args, 'requester_user_id');
    const ctx = ctxFor('delete_record', deps);
    const audit = await auditOpen({ tool: 'delete_record', args, access: deps.access, kind: spec.kind, requester, dry_run: dry });
    // 2026-10-11, Destiny: one narrow way through for codex. A submission that never finished
    // processing (no Codex Entry ID, no Processed At, not reviewed) is not a log anybody can
    // review or pay; two such duplicates sat Pending for five days and Jason's review nudge
    // counted them. Anything that was processed keeps the page's typed-id delete as its only way out.
    let unprocessedCodex = false;
    if (!spec.deletable && spec.kind === 'codex') {
      const probe = await target(spec.kind, args, ctx).catch(() => null);
      const f = (probe?.fields ?? {}) as Record<string, unknown>;
      const has = (k: string) => String(f[k] ?? '').trim().length > 0;
      const reviewed = ['approved', 'input added'].includes(String(f['Jason Status'] ?? '').trim().toLowerCase());
      unprocessedCodex = Boolean(probe) && !has('Codex Entry ID') && !has('Processed At') && !has('Jason Reviewed At') && !reviewed;
    }
    if (!spec.deletable && !unprocessedCodex) {
      const r: guards.Refusal = { ok: false, reason: 'not_writable', message: `${spec.kind} cannot be hard-deleted over MCP. A Codex entry is removed only from the Codex page, confirmed by typing its id back, where the whole flow is.`, checks: [] };
      await auditClose(audit, { outcome: 'refused', detail: r.message });
      return refused(r, { audit_id: audit });
    }
    let row: mirror.LookupRow;
    try {
      row = await target(spec.kind, args, ctx);
    } catch (e) {
      await auditClose(audit, { outcome: 'refused', detail: e instanceof Error ? e.message : String(e), natural_id: s(args, 'natural_id') });
      throw e;
    }
    const expected = `DELETE ${row.natural_id ?? row.id}`;
    const checks: guards.Check[] = [];
    if (s(args, 'confirm') !== expected) {
      checks.push({ guard: 'confirm', result: 'fail' });
      const r: guards.Refusal = { ok: false, reason: 'bad_request', message: `"confirm" must be exactly "${expected}". Nothing was deleted.`, checks };
      await auditClose(audit, { outcome: 'refused', detail: r.message, record_id: row.id, natural_id: row.natural_id, before: row });
      return refused(r, { audit_id: audit });
    }
    checks.push({ guard: 'confirm', result: 'pass' });
    if (spec.kind === 'loops') {
      const denied = guards.loopPermission(row, requester, checks);
      if (denied) {
        await auditClose(audit, { outcome: 'refused', detail: denied.message, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: denied });
        return refused(denied, { audit_id: audit });
      }
    }
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: reason, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: checks });
      return { ok: true, dry_run: true, written: false, would_delete: row, checks, audit_id: audit };
    }
    if (approvals.needsApproval()) {
      // Every check above has passed; an agent still does not delete on its own (2026-10-04, 8185).
      const label = String(row.natural_id ?? row.id);
      const title = titleOf(row);
      const asked = approvals.pendingAnswer(
        await approvals.request({ tool: 'delete_record', args, target: `${spec.kind} ${label}`, summary: `permanently delete the ${spec.kind} record ${label}${title ? ` ("${title}")` : ''}. Reason given: ${reason}`, requires_why: protectedRecords.protectedReason(spec.kind, label, row.fields ?? {}, null) !== null }),
      );
      await auditClose(audit, { outcome: asked.outcome, detail: asked.detail, record_id: row.id, natural_id: row.natural_id, before: row, guard_result: checks });
      return { ...asked.answer, written: false, kind: spec.kind, id: row.id, natural_id: row.natural_id, checks, audit_id: audit };
    }
    const approved = approvals.currentApproval();
    const gone = await mirror.deleteRow(spec.kind, row.id, reason, `mcp:${deps.access}${requester ? `:${requester}` : ''}${approved ? ` approved-by:${approved.approver} ${approved.approval_id}` : ''}`);
    await mirror.logWrite({ endpoint: ctx.endpoint, kind: spec.kind, method: ctx.method, key_label: ctx.key_label, airtable_record_id: row.airtable_record_id, natural_id: row.natural_id, outcome: 'deleted', detail: `row ${row.id} deleted via MCP: ${reason}` });
    await auditClose(audit, { outcome: gone ? 'deleted' : 'not_found', detail: reason, record_id: row.id, natural_id: row.natural_id, before: row, after: null, guard_result: checks });
    return { ok: Boolean(gone), deleted: Boolean(gone), kind: spec.kind, id: row.id, natural_id: row.natural_id, kept_in: 'record_deletions', audit_id: audit };
  },
};

export const WRITE_TOOLS: ToolDefinition[] = [listWritableKinds, createRecord, updateRecord, archiveRecord, deleteRecord, reingestPatternTool, ingestCodexRecordTool];
