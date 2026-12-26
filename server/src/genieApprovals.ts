/**
 * Genie's direct tools wait on a person (17 Nov 2026, Destiny — Genie rebuild step 6.1). Genie reaches GitHub,
 * Render, n8n, Supabase, Twilio and ElevenLabs through their own MCP servers. Reading runs freely; a call that
 * changes something (a deploy, a published workflow, a merged change, a sent message) is not made. Genie stores
 * it here, posts an Approve / Deny card in the thread it was asked in, and makes the call only once Destiny or
 * Jason approves. Stripe is read only and never reaches this table.
 *
 * Held here, not in Genie, so a request outlives a Genie deploy and every outcome is on the dashboard:
 * - one row per request; the same call still pending is the same request (a unique index on its digest);
 * - only Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) decide, checked here and by the table's CHECK;
 * - the claim is one UPDATE … WHERE status = 'pending', so two clicks, or two Genie instances, cannot both win;
 * - a click by anyone else changes nothing and is kept in attempts;
 * - 24 hours with no answer is expired, and an expired request is never run;
 * - every step is one engine event (lane GENIE).
 *
 * The chat app approves in the chat (21 Nov 2026, Destiny: a builder working in the app should not wait on
 * Destiny or Jason in Slack, any more than Destiny waits on someone at Anthropic to approve his own change).
 * A request held from the app carries `surface: 'chat'`: no card is posted, and the person who asked decides
 * it themself, in the app. That holds only for a person with an active Builder Profile (or Destiny or Jason),
 * checked here when the request is stored and again when it is decided; Destiny and Jason can still decide
 * any request. A request from Slack is unchanged: only Destiny or Jason decide it. Who decided is on the row.
 */
import { createHash } from 'node:crypto';
import { namedId } from './recordArgs';
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as reuse from './reuseCheck';
import * as trust from './patternTrust';
import * as timers from './timers';
import * as slack from './slack';
import * as genieSlack from './genieSlack';
import * as quota from './quota';
import { isFormerBuilder } from './sources';
import * as builder from './genieBuilder';
import * as buildGate from './buildGate';
import * as sim from './simulateRun';
import { closeRationaleCheck } from './writeGuards';
import { governanceWhy } from './governanceWhy';
import * as approvalDoctrine from './approvalDoctrine';

export const APPROVERS = new Set(['U0AEW3TBYH1', 'U0A9V97949F']);
export const APPROVAL_EVENTS = ['genie_approval_popup_failed', 'genie_approval_popup_followup', 'genie_approval_card_reposted', 'genie_approval_reopened', 'genie_approval_requested', 'genie_approval_edited', 'genie_approval_decided', 'genie_approval_finished', 'genie_approval_expired', 'genie_build_planned', 'genie_build_built', 'genie_build_rated'];

/**
 * The build trail (19 Nov 2026, Genie rebuild 10.9): every Genie build is plan, decision, built, rating.
 * The plan is written when the call is held: the goal (the ask), the change (the call in words) and the reuse
 * check (10.10) on both. The decision is the click, with its choice: go ahead, extend a match, or use what
 * exists (which runs nothing). Built is what the call did. The rating is the asker's: useful, partly, or not
 * useful with a reason (wrong, outdated, misrouted); 48 hours with none is not_rated, never assumed useful.
 * The choices and ratings are the votes the pattern trust record keeps (10.11).
 */
export const RATINGS = ['useful', 'partly', 'not_useful'] as const;
export const CHOICES = ['go_ahead', 'extend', 'reuse'] as const;
export const RATE_WITHIN_HOURS = 48;

type Row = Record<string, unknown>;
const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const CHANNEL = /^[CGD][A-Z0-9]{6,}$/;
const SLACK_USER = /^[UW][A-Z0-9]{6,}$/;

/**
 * Who may decide a request. Pure. Destiny or Jason, always. For a request held from the chat app, also the
 * person who asked, while they are an active builder. Nobody decides another person's request.
 */
export function mayDecide(row: { surface?: unknown; requester?: unknown }, who: string, activeBuilder: boolean): boolean {
  if (APPROVERS.has(who)) return true;
  return row.surface === 'chat' && !!who && who === row.requester && activeBuilder;
}

/** An active builder has a Builder Profile and has not left BHA. Destiny and Jason always count. */
export async function isActiveBuilder(id: string): Promise<boolean> {
  if (APPROVERS.has(id)) return true;
  if (!SLACK_USER.test(id) || isFormerBuilder(id)) return false;
  const r = await query<Row>(`SELECT 1 FROM engine_builder_profiles WHERE natural_id = $1 LIMIT 1`, [id]);
  return r.rows.length > 0;
}
const NAME = /^[a-z0-9_-]{1,40}$/;

export class ApprovalError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function log(type: string, id: string, actor: string, detail: Row): Promise<void> {
  await engineEvents.record({ event_type: type, subject_id: id, lane: 'GENIE', actor, source_ref: 'genie-approvals', detail });
}

/**
 * One card for a protected record (30 Nov 2026, Destiny). When Genie asks to change a record no agent changes by
 * itself (protectedRecords.ts), Genie's own card is the only card: it says the record is protected, shows the
 * change, and Approve opens a pop-up for the why. The engine then lets that one call through, once, instead of
 * posting a second card of its own (consumeForProtected). The preview is set by mcp/tools.ts, which can run the
 * tool's dry run; null, or a preview that throws, means the card is an ordinary one and the engine holds the
 * call itself, as before.
 */
export type ProtectedPreview = { held_because: string; target: string; lines: string[] };
let previewHook: ((tool: string, args: Record<string, unknown>) => Promise<ProtectedPreview | null>) | null = null;
export function setProtectedPreview(fn: typeof previewHook): void {
  previewHook = fn;
}
export const MIN_WHY = 10;

/** JSON with its keys sorted, so a jsonb round trip compares equal. Pure. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Row).sort().filter((k) => (v as Row)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon((v as Row)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * The engine's half of the one-card flow. A protected-record call carrying `genie_approval_id` goes through
 * without a second card only when that request is Genie's, for this same tool and these same arguments,
 * approved by Destiny or Jason with a why, within the hour, and not used before. Used once: the claim is one
 * UPDATE. Anything else answers ok false and the engine holds the call itself.
 */
export async function consumeForProtected(id: string, tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; reason?: string; decided_by?: string; why?: string }> {
  const r = await query<Row>(
    `SELECT * FROM engine_genie_approvals WHERE id = $1 AND server = 'dashboard' AND tool = $2`,
    [id, tool],
  );
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'no such Genie request for this tool' };
  if (row.status !== 'approved') return { ok: false, reason: `the request is ${String(row.status)}, not approved` };
  if (!row.requires_why || String(row.decision_why ?? '').trim().length < MIN_WHY) return { ok: false, reason: 'the request was not approved with a why' };
  if (!APPROVERS.has(String(row.decided_by ?? ''))) return { ok: false, reason: 'not approved by Destiny or Jason' };
  if (row.consumed_at) return { ok: false, reason: 'this approval was already used' };
  if (Date.now() - new Date(String(row.decided_at)).getTime() > 60 * 60 * 1000) return { ok: false, reason: 'the approval is over an hour old' };
  // `ask` is where the request came from, not part of the change, and the intent check takes it off before the
  // tool runs (30 Nov 2026: GAP-1796023416236-5432 was refused for that alone), so neither side counts it.
  const rest = { ...args };
  delete rest.genie_approval_id;
  delete rest.ask;
  const approved = { ...((row.args as Row) ?? {}) };
  delete approved.ask;
  if (canon(rest) !== canon(approved)) return { ok: false, reason: 'the call is not the one that was approved' };
  const claimed = await query<Row>(`UPDATE engine_genie_approvals SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL RETURNING id`, [id]);
  if (!claimed.rows[0]) return { ok: false, reason: 'this approval was already used' };
  return { ok: true, decided_by: String(row.decided_by), why: String(row.decision_why) };
}

/** Whether Genie should hold this dashboard call on its own card: a protected record (30 Nov 2026). */
export async function protectedCheck(b: Row): Promise<Row> {
  if (str(b.server, 40) !== 'dashboard' || !previewHook) return { ok: true, protected: false };
  if ((b.args as Row | undefined)?.dry_run === true) return { ok: true, protected: false, reason: 'a dry run writes nothing' };
  const p = await previewHook(str(b.tool, 120), (b.args && typeof b.args === 'object' ? b.args : {}) as Row);
  return { ok: true, protected: !!p, ...(p ? { held_because: p.held_because, target: p.target } : {}) };
}

/** The same server, tool and arguments are the same request. Pure. */
export function digestOf(server: string, tool: string, args: unknown): string {
  return createHash('sha256').update(JSON.stringify([server, tool, args ?? {}])).digest('hex');
}

/**
 * A change that only adds a note to a record is not a build (11 Dec 2026, Destiny; Jason could not approve Genie's
 * note on XJ5X, GAP-1796929926816-SMR5): `update_record` with `append` and nothing else written. It skips the
 * start-a-build gate, so no WHY, revenue path or reusable-asset plan is asked for. Before this, a note on a loop off
 * North Star's top lanes needed an asset plan the reason pop-up has no box for, so every submit was refused and the
 * pop-up reopened empty. Pure.
 */
/** Decision-watch bookkeeping: opening, updating, snoozing or reopening a watch, or setting what it waits on. Not a build. */
export const WATCH_BOOKKEEPING_TOOLS = new Set(['update_decision_watch', 'open_decision_watch', 'snooze_decision_watch', 'reopen_decision_watch', 'set_watch_upstream']);
export function isNoteOnly(server: string, tool: string, args: unknown): boolean {
  // 20 Dec 2026 (Destiny; Jason in C0ASMPYQLG3 1797785861.572699, GAP-1797795420388-JSRN): changing who owns a watch or its
  // next step is bookkeeping too, not a build. The gate asked it for a revenue path and a reusable-asset plan the reason
  // pop-up has no box for, so every submit was refused and the pop-up reopened empty, and the approval never landed.
  if (server === 'dashboard' && WATCH_BOOKKEEPING_TOOLS.has(tool)) return true;
  if (server !== 'dashboard' || tool !== 'update_record') return false;
  const a = (args && typeof args === 'object' ? args : {}) as Row;
  const append = a.append;
  if (!append || typeof append !== 'object' || Array.isArray(append) || !Object.keys(append as Row).length) return false;
  const has = (v: unknown) => !!v && typeof v === 'object' && Object.keys(v as Row).length > 0;
  return !has(a.fields) && !has(a.replace);
}

/** Stores a held call. A repeat of one still pending answers that request, so no second card is posted. */
export async function request(b: Row): Promise<Row> {
  const server = str(b.server, 40);
  const tool = str(b.tool, 120);
  const surface = str(b.surface, 10) === 'chat' ? 'chat' : 'slack';
  const requester = str(b.requester, 40);
  if (!NAME.test(server)) throw new ApprovalError(422, 'server is required: the MCP server id.');
  if (!tool) throw new ApprovalError(422, 'tool is required.');
  let channel = str(b.channel_id, 40);
  if (surface === 'chat') {
    // No card and no channel: the request waits in the app, on the person who asked.
    if (!SLACK_USER.test(requester)) throw new ApprovalError(422, 'requester is required for a request from the chat app: the Slack id of the person who asked.');
    if (!(await isActiveBuilder(requester))) {
      return { ok: false, reason: 'not_permitted', message: 'Only a person with an active Builder Profile can ask Genie for a change from the chat app. Nothing was held.' };
    }
    channel = 'chat';
  } else if (!CHANNEL.test(channel)) throw new ApprovalError(422, 'channel_id is required: where the approval card is posted.');
  const summary = str(b.summary, 1500) || `${server}: ${tool}`;
  // The same normalising the call itself gets, so the approved call and the one made match.
  const args = b.args && typeof b.args === 'object' ? namedId(tool, b.args as Row) : {};
  if (b.args && typeof b.args === 'object') b = { ...b, args };
  // In the app the same call asked by two people is two requests: each decides their own.
  const digest = surface === 'chat' ? createHash('sha256').update(JSON.stringify([server, tool, args ?? {}, 'chat', requester])).digest('hex') : digestOf(server, tool, args);
  const held = await query<Row>(`SELECT id, card_ts, plan FROM engine_genie_approvals WHERE digest = $1 AND status = 'pending' AND expires_at > now()`, [digest]);
  // 5 Dec 2026: the plan rides on a repeat too, so a card that was never posted (the first ask timed out after the
  // row was stored, GAP-1796498320584-KKBX) can still be posted whole on the repeat.
  if (held.rows[0]) return { ok: true, id: held.rows[0].id, repeat: true, card_ts: held.rows[0].card_ts, plan: held.rows[0].plan ?? null };
  // A dry run writes nothing, so it is never held for a card (30 Nov 2026: one was approved and reported "saved").
  if (server === 'dashboard' && (b.args as Row | undefined)?.dry_run === true) throw new ApprovalError(422, 'A dry run writes nothing and is not held for approval: run it directly.');
  // Genie's approval id never makes a different request: it is added to the call only after the click.
  if ((b.args as Row | undefined)?.genie_approval_id !== undefined) throw new ApprovalError(422, 'genie_approval_id is added by Genie after an approval, never asked for.');
  const id = `GAP-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const goal = str(b.goal, 3000);
  const thread = surface === 'chat' ? str(b.conversation_id, 80) || null : str(b.thread_ts, 40) || null;
  // The start-a-build gate (2 Dec 2026, Phase 1): every Genie change starts there, so the reuse check runs first,
  // every match is stored with its score, and the builder's choice is logged on the gate when the card is decided.
  // A gate that cannot be written falls back to the plain check, named on the plan, never to no check.
  let gate: Row | null = null;
  let check: reuse.Verdict;
  const noteOnly = isNoteOnly(server, tool, args);
  if (noteOnly) {
    check = await reuse.check({ text: `${goal}\n${summary}`, source_ref: id, thread: thread ? `${channel}:${thread}` : null });
  } else try {
    // One ask is one gate (3 Dec 2026): every card for the same ask in the same thread shares the first card's gate.
    const ask_key = goal && thread ? `${surface}:${channel}:${thread}:${createHash('sha256').update(goal).digest('hex').slice(0, 24)}` : null;
    // The debrief's route is the change the card holds (item 7, 6 Dec 2026); the outside sources are what Genie read
    // for this ask, as Genie sends them (none sent is recorded as not said, never as none read).
    const target = str((args as Row).workflowId ?? (args as Row).workflow_id ?? (args as Row).id, 80);
    const route = `${server}.${tool}${target ? ` on ${target}` : ''}`;
    gate = await buildGate.start({ surface: surface === 'chat' ? 'genie_chat' : 'genie_slack', requester: requester || 'genie', text: `${goal}\n${summary}`, source_ref: id, thread: thread ? `${channel}:${thread}` : null, ask_key, route, outside_sources: b.outside_sources });
    const g = gate as { reuse: { ran: boolean; reason: string | null; summary: string; steps: string[] }; matches: reuse.Match[] };
    check = { ok: true, ran: g.reuse.ran, reason: g.reuse.reason ?? undefined, matches: g.matches, steps: g.reuse.steps, choices: ['reuse', 'extend', 'go_ahead'], summary: g.reuse.summary };
  } catch (e) {
    console.error(`[genie-approvals] ${id} start-a-build gate not written, plain reuse check used: ${e instanceof Error ? e.message : String(e)}`);
    check = await reuse.check({ text: `${goal}\n${summary}`, source_ref: id, thread: thread ? `${channel}:${thread}` : null });
  }
  let guarded: ProtectedPreview | null = null;
  if (server === 'dashboard' && previewHook) {
    try {
      guarded = await previewHook(tool, args as Row);
    } catch (e) {
      console.error(`[genie-approvals] ${id} protected preview failed, so the engine holds it itself: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // 19 Dec 2026: a Pilot 1, governance or VFARM_HARDWARE change is held for a why on any server, not only a protected record.
  const govHold = guarded ? null : (noteOnly ? null : governanceWhy({ goal, summary, args, tool, gate: gate as Row | null, build_lanes: ((gate as Row | null)?.north_star as { build_lanes?: Array<{ lane?: string }> } | null | undefined)?.build_lanes ?? null }));
  const heldBecause = guarded?.held_because ?? govHold?.held_because ?? null;
  const plan = {
    goal: goal || null, change: summary, reuse: { ran: check.ran, reason: check.reason ?? null, summary: check.summary, matches: check.matches }, patterns_used: [] as string[],
    ...(gate ? { gate: { gate_id: gate.gate_id, in_scope: gate.in_scope, scope_why: gate.scope_why, top_score: gate.top_score, strong: gate.strong }, north_star: gate.north_star ?? null } : { gate: null }),
    ...(guarded ? { protected: guarded } : {}),
    ...(govHold ? { governance_why: govHold } : {}),
  };
  await query(
    `INSERT INTO engine_genie_approvals (id, server, tool, args, summary, channel_id, thread_ts, requester, request_id, digest, plan, surface, requires_why, held_because)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14)`,
    [id, server, tool, JSON.stringify(args), summary, channel, thread, requester || null, str(b.request_id, 80) || null, digest, JSON.stringify(plan), surface, !!guarded || !!govHold, heldBecause],
  );
  await log('genie_approval_requested', id, requester || 'genie', { server, tool, summary, channel_id: channel, thread_ts: thread, surface });
  await log('genie_build_planned', id, str(b.requester, 40) || 'genie', { goal: goal || null, change: summary, reuse_ran: check.ran, matches: check.matches.map((m) => m.id) });
  return { ok: true, id, repeat: false, plan, surface, requires_why: !!guarded || !!govHold, ...(heldBecause ? { held_because: heldBecause } : {}), ...(guarded ? { protected: guarded } : {}) };
}

/**
 * Edit before approve (D5, 5 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796385562.991359). A proposal's words are
 * the string values in its arguments; Destiny or Jason may change them, and only them, before approving. Ids,
 * keys, times and switches are never offered: they say what the call acts on, and changing those is a new ask.
 */
export const EDIT_MAX = 20_000;
const NOT_EDITABLE = /(^|_)(id|ids|ts|key|uuid|kind|confirm|requester_user_id|natural_id|channel|thread|url|link|token|secret|dry_run|method|operation|action|mode|type|state|status|owner|repo|branch|ref|sha|path|base|head|email|to|cc|recipients|recipient|server|tool|agent)$/i;
/** camelCase names too: serviceId, workflowId, threadTs, apiKey. */
const NOT_EDITABLE_CAMEL = /[a-z0-9](Id|Ids|Ts|Key|Uuid|Url|Link|Token|Secret|Channel|Thread)$/;
type Path = Array<string | number>;

/** The editable text fields of a call's arguments, depth 3, in order. Pure. */
export function editableFields(args: unknown, limit = 12): Array<{ path: Path; value: string }> {
  const out: Array<{ path: Path; value: string }> = [];
  const walk = (v: unknown, path: Path, depth: number) => {
    if (out.length >= limit) return;
    if (typeof v === 'string') {
      const last = path[path.length - 1];
      const key = typeof last === 'number' ? String(path[path.length - 2] ?? '') : String(last ?? '');
      if (!v.trim() || NOT_EDITABLE.test(key) || NOT_EDITABLE_CAMEL.test(key) || path.includes('ask') || path.includes('genie_approval_id')) return;
      out.push({ path, value: v });
      return;
    }
    if (depth >= 3 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i], depth + 1));
    else for (const k of Object.keys(v as Row)) walk((v as Row)[k], [...path, k], depth + 1);
  };
  walk(args, [], 0);
  return out;
}

/**
 * Apply edits to a call's arguments. Pure. Each edit names an existing editable text field (its path) and its
 * new text; anything else refuses the whole set. Unchanged values are skipped. Returns the new arguments and what
 * changed.
 */
export function applyEdits(args: unknown, edits: unknown): { ok: true; args: Row; changed: Array<{ path: Path; before: string; after: string }> } | { ok: false; message: string } {
  if (!Array.isArray(edits) || !edits.length) return { ok: false, message: 'edits is a list of {path, value}.' };
  const allowed = new Map(editableFields(args, 1000).map((f) => [JSON.stringify(f.path), f.value]));
  const next = JSON.parse(JSON.stringify(args ?? {})) as Row;
  const changed: Array<{ path: Path; before: string; after: string }> = [];
  for (const e of edits as Row[]) {
    const path = e && Array.isArray(e.path) ? (e.path as Path) : null;
    if (!path || !path.length) return { ok: false, message: 'Each edit names its field as a path, e.g. ["fields","What"].' };
    const key = JSON.stringify(path);
    if (!allowed.has(key)) return { ok: false, message: `${path.join('.')} is not a text field this proposal can have edited.` };
    if (typeof e.value !== 'string') return { ok: false, message: `${path.join('.')}: the new text must be text.` };
    const value = e.value.replace(/\r\n/g, '\n');
    if (!value.trim()) return { ok: false, message: `${path.join('.')} cannot be emptied; deny the proposal instead.` };
    if (value.length > EDIT_MAX) return { ok: false, message: `${path.join('.')} is over ${EDIT_MAX} characters.` };
    const before = allowed.get(key) as string;
    if (value === before) continue;
    let o: Row = next;
    for (const k of path.slice(0, -1)) o = o[k as string] as Row;
    o[path[path.length - 1] as string] = value;
    changed.push({ path, before, after: value });
  }
  return { ok: true, args: next, changed };
}

/** Destiny or Jason edit a pending proposal's text. Nothing runs here; Approve runs what is stored. */
export async function edit(b: Row): Promise<Row> {
  const id = str(b.id, 60);
  const who = str(b.editor, 40);
  const r = await query<Row>(`SELECT * FROM engine_genie_approvals WHERE id = $1`, [id]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No approval ${id}.` };
  if (!APPROVERS.has(who)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason can edit a Genie proposal.' };
  if (row.status !== 'pending') return { ok: false, reason: 'already_decided', message: `This was already ${String(row.status)}, so it can no longer be edited.` };
  if (new Date(String(row.expires_at)).getTime() <= Date.now()) return { ok: false, reason: 'expired', message: 'This request has expired. Ask Genie again.' };
  const a = applyEdits(row.args, b.edits);
  if (!a.ok) return { ok: false, reason: 'bad_edit', message: a.message };
  if (!a.changed.length) return { ok: true, unchanged: true, edited: [], row };
  const at = new Date().toISOString();
  let plan = (row.plan as Row | null) ?? {};
  if (row.server === 'dashboard' && row.requires_why && previewHook) {
    try {
      const p = await previewHook(String(row.tool), a.args);
      if (p) plan = { ...plan, protected: p };
    } catch (e) {
      console.error(`[genie-approvals] ${id} protected preview after edit failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const entries = a.changed.map((c) => ({ ...c, by: who, at }));
  const u = await query<Row>(
    `UPDATE engine_genie_approvals SET args_original = COALESCE(args_original, args), args = $2::jsonb, edits = edits || $3::jsonb, plan = $4::jsonb
      WHERE id = $1 AND status = 'pending' RETURNING *`,
    [id, JSON.stringify(a.args), JSON.stringify(entries), JSON.stringify(plan)],
  );
  if (!u.rows[0]) return { ok: false, reason: 'already_decided', message: 'Someone decided this a moment ago, so the edit was not kept.' };
  await log('genie_approval_edited', id, who, { server: row.server, tool: row.tool, fields: a.changed.map((c) => c.path.join('.')), changes: a.changed.map((c) => ({ field: c.path.join('.'), before: c.before.slice(0, 2000), after: c.after.slice(0, 2000) })) });
  return { ok: true, edited: a.changed.map((c) => c.path.join('.')), row: u.rows[0] };
}

/**
 * An edited call Destiny or Jason approved is the intent (the intent check reads the thread, and an approver's
 * edit is not in it). Returns the request id only for Genie's own approved request for this tool with these exact
 * arguments, edited and approved by Destiny or Jason within the hour. Read only.
 */
export async function approvedEditedCall(tool: string, args: Row): Promise<string | null> {
  const r = await query<Row>(
    `SELECT id, args FROM engine_genie_approvals WHERE server = 'dashboard' AND tool = $1 AND status = 'approved'
        AND decided_by = ANY($2) AND decided_at > now() - interval '1 hour' AND jsonb_array_length(edits) > 0`,
    [tool, [...APPROVERS]],
  );
  const rest = { ...args };
  delete rest.ask;
  delete rest.genie_approval_id;
  for (const row of r.rows) {
    const approved = { ...((row.args as Row) ?? {}) };
    delete approved.ask;
    if (canon(rest) === canon(approved)) return String(row.id);
  }
  return null;
}

export async function setCard(b: Row): Promise<Row> {
  await query(`UPDATE engine_genie_approvals SET card_ts = $2 WHERE id = $1`, [str(b.id, 60), str(b.card_ts, 40) || null]);
  return { ok: true };
}

/**
 * What a card's choice is on the start-a-build gate. Pure, exported for the test. reuse is use_existing on the
 * strongest match; extend is extend on the strongest match; go_ahead (or no choice) is new. The reason is the
 * approver's written why, when they gave one.
 */
export function gateChoiceFor(plan: Row, askedChoice: string, who: string, why: string): { choice: buildGate.Choice; target: string | null; reason: string | null } {
  const ms = ((((plan.reuse as Row | undefined)?.matches as reuse.Match[] | undefined) ?? []).slice()).sort((a, b) => b.score - a.score);
  const top = ms[0]?.id ?? null;
  void who;
  if (askedChoice === 'reuse') return { choice: 'use_existing', target: top, reason: why || null };
  if (askedChoice === 'extend') return { choice: 'extend', target: top, reason: why || null };
  return { choice: 'new', target: null, reason: why || null };
}

/**
 * OERU on Genie's Approve card (12 Dec 2026, LOOP-1796991238287-OERU; Jason in C0ASMPYQLG3 1797016737.494369): an
 * approved call that closes a loop (update_record or update_records with Status Closed, or archive_record on loops)
 * must carry why, evidence and assumptions, the same rule the write tools enforce (writeGuards.closeRationaleCheck).
 * What the call already carries is used; what the approver typed in the pop-up fills the rest. Pure.
 */
export function closesLoop(server: unknown, tool: unknown, args: unknown): boolean {
  if (server !== 'dashboard' || !args || typeof args !== 'object') return false;
  const a = args as Row;
  if (a.kind !== 'loops' && a.kind !== 'loop') return false;
  if (tool === 'archive_record') return true;
  if (tool !== 'update_record' && tool !== 'update_records') return false;
  const f = a.fields as Row | undefined;
  return !!f && typeof f === 'object' && String(f.Status ?? '').trim().toLowerCase() === 'closed';
}

export function withCloseRationale(tool: string, args: Row, given: { why?: string; evidence?: string; assumptions?: string }): { ok: true; args: Row; added: string[] } | { ok: false; message: string } {
  const f = (args.fields as Row | undefined) ?? {};
  const have = (k: 'why' | 'evidence' | 'assumptions', field: string) => str(args[k], 4000) || str(f[field], 4000) || (k === 'why' && tool === 'archive_record' ? str(args.reason, 4000) : '');
  const eff = {
    why: have('why', 'Close Why') || str(given.why, 4000),
    evidence: have('evidence', 'Close Evidence') || str(given.evidence, 4000),
    assumptions: have('assumptions', 'Close Assumptions') || str(given.assumptions, 4000),
  };
  const gap = closeRationaleCheck({ Status: 'Open' }, { Status: 'Closed', 'Close Why': eff.why, 'Close Evidence': eff.evidence, 'Close Assumptions': eff.assumptions });
  if (gap) return { ok: false, message: gap };
  const out: Row = { ...args };
  const added: string[] = [];
  for (const k of ['why', 'evidence', 'assumptions'] as const) {
    if (!have(k, k === 'why' ? 'Close Why' : k === 'evidence' ? 'Close Evidence' : 'Close Assumptions')) { out[k] = eff[k]; added.push(k); }
  }
  return { ok: true, args: out, added };
}

/**
 * Approve or deny. Only an approver changes anything; the claim is one statement. Approved hands back the stored
 * call (server, tool, args) for Genie to make; Genie reports the result with finish().
 */
export async function decide(b: Row): Promise<Row> {
  const id = str(b.id, 60);
  const who = str(b.decider, 40);
  const decision = str(b.decision, 10);
  if (decision !== 'approve' && decision !== 'deny') throw new ApprovalError(422, 'decision is approve or deny.');
  const askedChoice = str(b.choice, 10);
  if (askedChoice && !(CHOICES as readonly string[]).includes(askedChoice)) throw new ApprovalError(422, 'choice is go_ahead, extend or reuse.');
  const r = await query<Row>(`SELECT * FROM engine_genie_approvals WHERE id = $1`, [id]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No approval ${id}.` };
  if (!mayDecide(row, who, row.surface === 'chat' && who === row.requester ? await isActiveBuilder(who) : false)) {
    await query(`UPDATE engine_genie_approvals SET attempts = attempts || $2::jsonb WHERE id = $1`, [id, JSON.stringify([{ by: who, at: new Date().toISOString(), decision }])]);
    const message = row.surface === 'chat'
      ? 'Only the person who asked for this (while they are an active builder), Destiny or Jason can approve or deny it.'
      : 'Only Destiny or Jason can approve or deny this.';
    return { ok: false, reason: 'not_permitted', message, row };
  }
  if (row.status !== 'pending') return { ok: false, reason: 'already_decided', message: `This was already ${String(row.status)}.`, row };
  if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
    await query(`UPDATE engine_genie_approvals SET status = 'expired' WHERE id = $1 AND status = 'pending'`, [id]);
    await log('genie_approval_expired', id, 'genie', { server: row.server, tool: row.tool });
    return { ok: false, reason: 'expired', message: 'This request is over 24 hours old and has expired. Ask Genie again.', row };
  }
  // Use what exists is a deny with its own choice: nothing runs, and the match it points at gets the credit.
  const status = decision === 'approve' && askedChoice !== 'reuse' ? 'approved' : 'denied';
  // A protected record is approved only with a why (30 Nov 2026): Genie opens the pop-up on this answer.
  // 9 Dec 2026: three 3,000-character parts, a Full why line and labels (Genie's pop-up).
  const why = str(b.why, 10000);
  if (row.requires_why && status === 'approved' && why.length < MIN_WHY) {
    return { ok: false, reason: 'why_required', message: `${row.held_because ? String(row.held_because).replace(/\.$/, '') : 'This is a protected record'}, so approving needs a reason of ${MIN_WHY} characters or more. Nothing was changed.`, row };
  }
  // OERU (12 Dec 2026): a close carries its why, evidence and assumptions; the approver supplies what the call lacks.
  let closeArgs: Row | null = null;
  let closeAdded: string[] = [];
  if (status === 'approved' && closesLoop(row.server, row.tool, row.args)) {
    const c = withCloseRationale(String(row.tool), (row.args as Row) ?? {}, { why: str(b.close_why, 4000), evidence: str(b.close_evidence, 4000), assumptions: str(b.close_assumptions, 4000) });
    if (!c.ok) return { ok: false, reason: 'close_rationale_required', message: `This approval closes a loop, so it needs its reason on the record (OERU, SOP 8800e110). ${c.message.replace(/ Nothing was written\.$/, '')} Nothing was approved.`, row };
    if (c.added.length) { closeArgs = c.args; closeAdded = c.added; }
  }
  const plan = (row.plan as Row | null) ?? {};
  const matched = (((plan.reuse as Row | undefined)?.matches as reuse.Match[] | undefined) ?? []).filter((m) => m.kind === 'pattern').map((m) => m.id);
  const choice = askedChoice || (status === 'approved' && matched.length ? 'go_ahead' : null);
  // The start-a-build gate's rule (2 Dec 2026, Phase 1): on a match at 70% or more a new build is refused unless it
  // extends a match with a reason or Destiny or Jason exempt it in writing. Checked before anything is claimed.
  const gateId = typeof (plan.gate as Row | null | undefined)?.gate_id === 'string' ? String((plan.gate as Row).gate_id) : '';
  // The WHY (Jason's three parts) and the exploration flag come from Genie's reason pop-up.
  const exploration = b.exploration === true;
  const upside = str(b.upside, 3000) || null;
  let gatePlan = gateId && !isNoteOnly(String(row.server), String(row.tool), row.args) && (status === 'approved' || askedChoice === 'reuse') ? { ...gateChoiceFor(plan, askedChoice, who, why), exploration, upside } : null;
  if (gatePlan) {
    let v: Row;
    try {
      v = await buildGate.choose({ gate_id: gateId, ...gatePlan, by: who, dry_run: true });
    } catch (e) {
      // A gate already chosen on or gone is named in the log and leaves the card's own rules in charge.
      console.error(`[genie-approvals] ${id} gate ${gateId}: ${e instanceof Error ? e.message : String(e)}`);
      v = { ok: true };
      gatePlan = null;
    }
    if (v.ok !== true) {
      // A refused WHY or upside opens the pop-up again, with the gate's own words and North Star's counter-proposal.
      const needsWhy = v.reason === 'why_required' || v.reason === 'upside_required' || v.reason === 'revenue_path_required' || v.reason === 'asset_plan_required' || (!why && (v.reason === 'reason_required' || (v.reason === 'strong_match' && APPROVERS.has(who))));
      return { ok: false, reason: needsWhy ? 'why_required' : String(v.reason), message: String(v.message), gate: gateId, choice: askedChoice || 'go_ahead', structured_why: v.reason === 'why_required' || v.reason === 'upside_required' || v.reason === 'revenue_path_required' || v.reason === 'asset_plan_required', why_message: String(v.message), north_star: (plan.north_star as Row | null | undefined)?.proposal ?? null, row };
    }
  }
  const patternsUsed = choice === 'extend' ? matched : [];
  // Parameters set on the card (5 Dec 2026, LOOP-1796320122196-7J09): only for simulate_conversation, only on an
  // approve. Checked here and stored with the decision, so the calls Genie makes are exactly the ones approved.
  let simPlan: sim.SimPlan | null = null;
  if (b.params != null && status === 'approved') {
    if (!sim.isSimulate(row)) return { ok: false, reason: 'params_not_allowed', message: 'Only a simulate_conversation request takes parameters on its card.', row };
    try {
      simPlan = sim.planFor((row.args as Row | null) ?? {}, (b.params as Row) ?? {});
    } catch (e) {
      if (e instanceof sim.SimParamsError) return { ok: false, reason: e.reason, message: `${e.message} Nothing was approved.`, row };
      throw e;
    }
  }
  // Every check above has passed and nothing has been claimed: a dry run stops here (25 Dec 2026, decide_card).
  if (b.dry_run === true) return { ok: true, dry_run: true, decision: status, choice, row };
  const claimed = await query<Row>(
    `UPDATE engine_genie_approvals SET status = $2, decided_by = $3, decided_at = now(), choice = $4,
            plan = jsonb_set(COALESCE(plan, '{}'::jsonb), '{patterns_used}', $5::jsonb), decision_why = $6, run_params = $7::jsonb,
            args = COALESCE($8::jsonb, args), approval_status = $2
      WHERE id = $1 AND status = 'pending' RETURNING *`,
    [id, status, who, choice, JSON.stringify(patternsUsed), why || null, simPlan ? JSON.stringify(simPlan) : null, closeArgs ? JSON.stringify(closeArgs) : null],
  );
  if (!claimed.rows[0]) return { ok: false, reason: 'already_decided', message: 'Someone decided this a moment ago.' };
  let gateAnswer: Row | null = null;
  if (gatePlan) {
    try {
      gateAnswer = await buildGate.choose({ gate_id: gateId, ...gatePlan, by: who });
    } catch (e) {
      console.error(`[genie-approvals] ${id} gate ${gateId}: choice not logged: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await log('genie_approval_decided', id, who, { decision: status, choice, server: row.server, tool: row.tool, summary: row.summary, edited: Array.isArray(row.edits) && (row.edits as unknown[]).length > 0, surface: row.surface ?? 'slack', self_approved: row.surface === 'chat' && who === row.requester, ...(simPlan ? { sim_params: simPlan.params, sim_runs: simPlan.runs.length } : {}), ...(closeAdded.length ? { close_rationale_from_approver: closeAdded } : {}), ...(row.requires_why ? { protected: true, held_because: row.held_because, why: why || null } : {}) });
  // The contract's own event name, tied to the request id (22 Dec 2026, Jason in C0ASMPYQLG3 1797907688.206299). Not in
  // APPROVAL_EVENTS: the Controls tab already shows this decision once, as genie_approval_decided.
  await log('approval_decided', id, who, { decision: status, approval_status: status, decided_by: who, tool: row.tool, server: row.server, why: why || null, rationale_source: row.rationale_source ?? null, reapplied: Array.isArray(row.decisions) && (row.decisions as unknown[]).length > 0 });
  const thread = row.thread_ts ? `${String(row.channel_id)}:${String(row.thread_ts)}` : null;
  // With a gate, the gate's choice is the trust vote; without one (a request from before 2 Dec 2026), the old votes.
  if (!gateAnswer) for (const p of matched) {
    if (choice === 'reuse' || choice === 'extend') await trust.vote({ pattern_id: p, kind: 'up', reason: choice, voter: who, thread, source_ref: id });
    else if (choice === 'go_ahead') await trust.vote({ pattern_id: p, kind: 'down', reason: 'overridden', voter: who, thread, source_ref: id });
  }
  return { ok: true, decision: status, choice, row: claimed.rows[0], ...(gateAnswer ? { gate: gateAnswer } : {}) };
}

/** One request's server, tool, arguments and status (7J09: the simulate pop-up opens with what was asked). A read. */
export async function get(b: Row): Promise<Row> {
  const id = str(b.id, 60);
  const r = await query<Row>(`SELECT id, server, tool, args, status, run_params, requires_why FROM engine_genie_approvals WHERE id = $1`, [id]);
  if (!r.rows[0]) return { ok: false, reason: 'not_found', message: `No approval ${id}.` };
  return { ok: true, row: r.rows[0], ...(sim.isSimulate(r.rows[0]) ? { sim_defaults: sim.defaultsFor((r.rows[0].args as Row | null) ?? {}) } : {}) };
}

/**
 * A pop-up that did not open is never silent (19 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797654893.956489, GAP-1797654609920-HPD6:
 * three clicks, `expired_trigger_id` each time, only a warn log and a private note, so the card sat pending for hours).
 * Genie reports the failure here: one `genie_approval_popup_failed` event, and one line in the engine alerts channel naming the
 * request, the pop-up and Slack's own error, once per request and pop-up kind per hour. Nothing is approved or changed.
 */
export const POPUP_KINDS = ['reason', 'close', 'edit', 'parameters'];
export async function popupFailed(b: Row): Promise<Row> {
  const id = str(b.id, 60);
  const kind = POPUP_KINDS.includes(String(b.kind)) ? String(b.kind) : 'reason';
  const error = str(b.error, 300) || 'no reason given';
  const r = await query<Row>(`SELECT id, status, tool, channel_id, thread_ts FROM engine_genie_approvals WHERE id = $1`, [id]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No approval ${id}.` };
  const dedupe = `genie_popup_failed:${id}:${kind}:${new Date().toISOString().slice(0, 13)}`;
  const rec = await engineEvents.record({ event_type: 'genie_approval_popup_failed', subject_id: id, lane: 'GENIE', actor: 'genie', source_ref: 'genie-approvals', dedupe_key: dedupe, detail: { kind, error, status: row.status, tool: row.tool, clicked_by: str(b.user, 40) || null } });
  const first = (rec as { recorded?: boolean } | null)?.recorded !== false;
  let alerted = false;
  if (first) {
    const channel = quota.channelId();
    if (channel && slack.slackConfigured()) {
      const text = `A Genie approval box did not open. Request ${id} (${String(row.tool)}) is still ${String(row.status)}; nothing was approved. The ${kind} box failed with: ${error}. ${error.includes('expired_trigger_id') ? 'Slack gives a click about 3 seconds to open the box and this one took longer. Click the button again.' : 'Click the button again; if it fails twice, ask for a fresh card.'}`;
      const sent = await slack.botCall('chat.postMessage', { channel, text, unfurl_links: false, unfurl_media: false }).catch(() => null);
      alerted = sent?.ok === true;
    }
  }
  return { ok: true, id, kind, recorded: first, alerted };
}

/** After this long with no decision, a request whose box failed is followed up in its thread. */
export const POPUP_FOLLOWUP_MINUTES = 15;

/** The thread line for a request whose box failed and nobody has decided since. Pure: exported for the test. */
export function popupFollowupText(row: { id: string; tool: string }): string {
  return `Still waiting: ${row.id} (${row.tool}) has not been decided, and its approval box failed to open earlier, so nothing was approved. Click Approve on the card above again: the box now opens straight away. If the card is gone or will not respond, ask Genie for a fresh one.`;
}

/**
 * P0L0 (19 Dec 2026): a request whose pop-up failed and is still pending ${POPUP_FOLLOWUP_MINUTES} minutes later is
 * followed up once in its own thread, as Genie. Claimed by an event keyed on the request before the post and
 * deleted-by-never-writing on failure: the claim is written only after the post lands, a failed post is raised in the
 * engine alerts channel and tried again on the next pass. Never approves, never changes the request.
 */
export async function followUpFailedPopups(): Promise<Row> {
  const r = await query<Row>(
    `SELECT a.id, a.server, a.tool, a.args, a.plan, a.requester, a.channel_id, a.thread_ts, a.card_ts
       FROM engine_genie_approvals a
      WHERE a.status = 'pending' AND a.expires_at > now() AND a.surface = 'slack'
        AND EXISTS (SELECT 1 FROM engine_events e WHERE e.subject_id = a.id AND e.event_type = 'genie_approval_popup_failed' AND e.at <= now() - ($1 || ' minutes')::interval)
        AND NOT EXISTS (SELECT 1 FROM engine_events f WHERE f.subject_id = a.id AND f.event_type = 'genie_approval_popup_followup')
      LIMIT 10`,
    [String(POPUP_FOLLOWUP_MINUTES)],
  );
  const posted: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  for (const row of r.rows) {
    const id = String(row.id);
    const thread = String(row.thread_ts ?? row.card_ts ?? '') || undefined;
    // A fresh card first: the old one's box already failed once, and a card a person can click straight away is the fix.
    // Genie's repost route may not be live yet or may be refused; then the thread reminder below still goes out.
    const fresh = await genieSlack.repostApprovalCard({ id, server: String(row.server), tool: String(row.tool), args: row.args, requester: (row.requester as string | null) ?? null, plan: row.plan, channel: String(row.channel_id), ...(thread ? { thread_ts: thread } : {}), old_ts: (row.card_ts as string | null) ?? null });
    if (fresh.ok) {
      await query(`UPDATE engine_genie_approvals SET card_ts = $2 WHERE id = $1`, [id, fresh.ts]);
      await engineEvents.record({ event_type: 'genie_approval_card_reposted', subject_id: id, lane: 'GENIE', actor: 'genie', source_ref: 'genie-approvals', dedupe_key: `genie_card_reposted:${id}`, detail: { channel_id: row.channel_id, thread_ts: thread ?? null, old_ts: row.card_ts ?? null, new_ts: fresh.ts, old_rewritten: fresh.old_rewritten } });
      await engineEvents.record({ event_type: 'genie_approval_popup_followup', subject_id: id, lane: 'GENIE', actor: 'genie', source_ref: 'genie-approvals', dedupe_key: `genie_popup_followup:${id}`, detail: { channel_id: row.channel_id, thread_ts: thread ?? null, ts: fresh.ts, reposted: true } });
      posted.push(id);
      continue;
    }
    console.error(`[genie-approvals] ${id} fresh card not reposted (${fresh.error}); falling back to the thread reminder`);
    const text = popupFollowupText({ id, tool: String(row.tool) });
    const sent = await genieSlack.postAsGenie(String(row.channel_id), text, [], undefined, { ...(thread ? { thread_ts: thread } : {}) });
    if (sent.ok) {
      await engineEvents.record({ event_type: 'genie_approval_popup_followup', subject_id: id, lane: 'GENIE', actor: 'genie', source_ref: 'genie-approvals', dedupe_key: `genie_popup_followup:${id}`, detail: { channel_id: row.channel_id, thread_ts: thread ?? null, ts: sent.ts } });
      posted.push(id);
    } else {
      failed.push({ id, error: sent.error });
      console.error(`[genie-approvals] ${id} popup follow-up not posted: ${sent.error}`);
      const channel = quota.channelId();
      if (channel && slack.slackConfigured()) {
        await slack.botCall('chat.postMessage', { channel, text: `A Genie approval box failed to open and the follow-up in its thread could not be posted. Request ${id} is still pending. ${sent.error}`, unfurl_links: false, unfurl_media: false }).catch(() => null);
      }
    }
  }
  return { ok: true, posted, failed };
}

/** What happened once an approved call was made. A call never claimed approved is refused. */
export async function finish(b: Row): Promise<Row> {
  const id = str(b.id, 60);
  const ok = b.ok === true;
  const built = { ok, what: ok ? str(b.result, 600) || 'done, with no output' : null, error: ok ? null : str(b.error, 600) || 'no reason given', at: new Date().toISOString() };
  const r = await query<Row>(
    `UPDATE engine_genie_approvals SET status = $2, result = $3, error = $4, finished_at = now(), built = $5::jsonb WHERE id = $1 AND status = 'approved' RETURNING *`,
    [id, ok ? 'done' : 'failed', str(b.result, 4000) || null, ok ? null : str(b.error, 2000) || 'no reason given', JSON.stringify(built)],
  );
  if (!r.rows[0]) return { ok: false, reason: 'not_approved', message: `${id} is not waiting on a result.` };
  await log('genie_approval_finished', id, 'genie', { ok, server: r.rows[0].server, tool: r.rows[0].tool, error: ok ? null : str(b.error, 500) });
  // Spec 8f363082 (Jason, 24 Dec 2026): the why goes on the loop it belongs to, after the call ran, so the call's own write cannot drop it.
  const g = r.rows[0];
  const kept = g.requires_why && g.decision_why ? await approvalDoctrine.file({ approval_id: id, tool: String(g.tool), target: null, args: (g.args as Row) ?? {}, why: String(g.decision_why), by: String(g.decided_by), ok }, `${String(g.summary ?? '')}\n${String((g.plan as Row | null)?.goal ?? '')}`) : null;
  await log('genie_build_built', id, 'genie', { ok, server: r.rows[0].server, tool: r.rows[0].tool });
  // The Genie Builder record keeps itself current (22 Nov 2026): the change goes onto its build now. Never able to
  // fail the finish: the change has already happened, and the boot backfill picks up anything missed.
  let build_id: string | null = null;
  try {
    build_id = await builder.linkAction(r.rows[0] as unknown as builder.ApprovalAction);
    const gid = String(((r.rows[0].plan as Row | null)?.gate as Row | null | undefined)?.gate_id ?? '');
    if (build_id && gid) await query(`UPDATE engine_build_gates SET interaction_id = coalesce(interaction_id, $2), updated_at = now() WHERE gate_id = $1`, [gid, build_id]);
  } catch (e) {
    console.error(`[genie-approvals] ${id} could not be added to its build record: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { ok: true, rate_by: r.rows[0].requester ?? null, build_id, ...(kept ? { why_filed_on: kept.filed_on, ...(kept.problem ? { why_problem: kept.problem } : {}) } : {}) };
}

/**
 * Reopen a request that already ran, so it is approved again through the live card and pop-up (22 Dec 2026, Jason in
 * C0ASMPYQLG3 1797907688.206299, GAP-1797795420388-JSRN). Destiny or Jason only. Same request, same id: the earlier decision
 * moves into `decisions`, the request goes back to pending for 24 hours, a reason is required, and Genie posts a fresh card.
 * Approves nothing. The approved call runs again after the click, so only a dashboard update_decision_watch is reopened: run
 * twice with the same values, it changes nothing the second time. `rationale_from` copies that watch's North Star
 * rationale (ns_refs) onto the request, word for word. A card that cannot be posted puts the request back as it was.
 */
export const REOPENABLE = new Set(['dashboard:update_decision_watch']);

export async function reopen(b: Row): Promise<Row> {
  const id = str(b.id, 60);
  const who = str(b.requester, 40);
  const reason = str(b.reason, 2000);
  const from = str(b.rationale_from, 60);
  const dry = b.dry_run === true;
  if (!APPROVERS.has(who)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason can reopen an approval. Nothing was changed.' };
  if (reason.length < MIN_WHY) return { ok: false, reason: 'reason_required', message: `Say why it is reopened, in ${MIN_WHY} characters or more. Nothing was changed.` };
  const r = await query<Row>(`SELECT * FROM engine_genie_approvals WHERE id = $1`, [id]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No approval ${id}. Nothing was changed.` };
  if (row.surface !== 'slack') return { ok: false, reason: 'not_slack', message: 'Only a request with a Slack card can be reopened. Nothing was changed.' };
  if (!REOPENABLE.has(`${String(row.server)}:${String(row.tool)}`)) return { ok: false, reason: 'not_reopenable', message: `${String(row.tool)} would run a second time, so it is not reopened. Ask Genie for a new request. Nothing was changed.` };
  if (row.status !== 'done') return { ok: false, reason: 'not_done', message: `${id} is ${String(row.status)}; only a request that was approved and ran can be reopened. Nothing was changed.` };
  let rationale: string | null = null;
  if (from) {
    const w = await query<Row>(`SELECT ns_refs FROM engine_decision_watches WHERE watch_id = $1`, [from]);
    if (!w.rows[0]) return { ok: false, reason: 'rationale_not_found', message: `No watch has the id "${from}". Nothing was changed.` };
    rationale = String(w.rows[0].ns_refs ?? '').trim() || null;
    if (!rationale) return { ok: false, reason: 'rationale_empty', message: `${from} holds no North Star rationale to copy. Nothing was changed.` };
  }
  if (dry) return { ok: true, dry_run: true, id, would: 'reopen the request, ask for a reason on approval and post a fresh card', rationale, rationale_source: from || null };
  const earlier = { status: row.status, approval_status: row.approval_status, decided_by: row.decided_by, decided_at: row.decided_at, finished_at: row.finished_at, choice: row.choice, decision_why: row.decision_why, result: row.result, built: row.built, card_ts: row.card_ts, reopened_by: who, reopened_at: new Date().toISOString(), reopen_reason: reason };
  const claimed = await query<Row>(
    `UPDATE engine_genie_approvals SET status = 'pending', approval_status = NULL, decided_by = NULL, decided_at = NULL, finished_at = NULL, choice = NULL,
            decision_why = NULL, consumed_at = NULL, result = NULL, error = NULL, built = NULL, requires_why = true,
            held_because = $2, decisions = decisions || $3::jsonb, expires_at = now() + interval '24 hours',
            rationale = COALESCE($4, rationale), rationale_source = COALESCE($5, rationale_source)
      WHERE id = $1 AND status = 'done' RETURNING id`,
    [id, 'This approval was reopened to be recorded again', JSON.stringify([earlier]), rationale, rationale ? from : null],
  );
  if (!claimed.rows[0]) return { ok: false, reason: 'not_done', message: 'Someone changed this a moment ago. Nothing was changed.' };
  const thread = String(row.thread_ts ?? row.card_ts ?? '') || undefined;
  const fresh = await genieSlack.repostApprovalCard({ id, server: String(row.server), tool: String(row.tool), args: row.args, requester: (row.requester as string | null) ?? null, plan: row.plan, channel: String(row.channel_id), ...(thread ? { thread_ts: thread } : {}), old_ts: (row.card_ts as string | null) ?? null });
  if (!fresh.ok) {
    await query(
      `UPDATE engine_genie_approvals a SET status = $2, approval_status = $3, decided_by = $4, decided_at = $5, finished_at = $6, choice = $7, decision_why = $8,
              consumed_at = $9, result = $10, error = $11, built = $12::jsonb, requires_why = $13, held_because = $14, decisions = $15::jsonb, expires_at = $16,
              rationale = $17, rationale_source = $18
        WHERE id = $1 AND status = 'pending'`,
      [id, row.status, row.approval_status, row.decided_by, row.decided_at, row.finished_at, row.choice, row.decision_why, row.consumed_at, row.result, row.error, row.built == null ? null : JSON.stringify(row.built), row.requires_why, row.held_because, JSON.stringify(row.decisions ?? []), row.expires_at, row.rationale, row.rationale_source],
    );
    console.error(`[genie-approvals] ${id} not reopened, card not posted: ${fresh.error}`);
    return { ok: false, reason: 'card_not_posted', message: `The fresh card could not be posted, so ${id} was put back as it was. ${fresh.error}`, raise: true };
  }
  await query(`UPDATE engine_genie_approvals SET card_ts = $2 WHERE id = $1`, [id, fresh.ts]);
  await log('genie_approval_reopened', id, who, { reason, earlier_decided_by: row.decided_by, earlier_decided_at: row.decided_at, rationale_source: rationale ? from : null, card_ts: fresh.ts });
  return { ok: true, id, status: 'pending', card: { channel_id: row.channel_id, card_ts: fresh.ts }, rationale_source: rationale ? from : null, message: `${id} is waiting for Destiny or Jason to press Approve on its fresh card and give a reason. Nothing is approved yet.` };
}

/** Where the rating message sits, so Genie can rewrite it once rated. */
export async function setRateCard(b: Row): Promise<Row> {
  await query(`UPDATE engine_genie_approvals SET rate_ts = $2 WHERE id = $1`, [str(b.id, 60), str(b.rate_ts, 40) || null]);
  return { ok: true };
}

/**
 * The asker's rating (10.9). Only the asker, Destiny or Jason; once; only on a build that ran. A rating is the
 * vote on every pattern the build used (an extend): useful is an up, not useful is a down with its reason.
 */
export async function rate(b: Row): Promise<Row> {
  const id = str(b.id, 60);
  const who = str(b.rater, 40);
  const rating = str(b.rating, 12);
  if (!(RATINGS as readonly string[]).includes(rating)) throw new ApprovalError(422, 'rating is useful, partly or not_useful.');
  const reason = rating === 'not_useful' ? (['wrong', 'outdated', 'misrouted'].includes(str(b.reason, 12)) ? str(b.reason, 12) : 'not_useful') : null;
  const r = await query<Row>(`SELECT * FROM engine_genie_approvals WHERE id = $1`, [id]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No build ${id}.` };
  if (who !== row.requester && !APPROVERS.has(who)) return { ok: false, reason: 'not_permitted', message: 'Only the person who asked, Destiny or Jason can rate this build.' };
  if (row.status !== 'done' && row.status !== 'failed') return { ok: false, reason: 'not_built', message: 'Only a build that ran can be rated.' };
  const claimed = await query<Row>(
    `UPDATE engine_genie_approvals SET rating = $2, rating_reason = $3, rated_by = $4, rated_at = now() WHERE id = $1 AND rating IS NULL RETURNING id`,
    [id, rating, reason, who],
  );
  if (!claimed.rows[0]) return { ok: false, reason: 'already_rated', message: `Already rated ${String(row.rating)}.` };
  await log('genie_build_rated', id, who, { rating, reason });
  // The rating is the used / not used answer on the gate (2 Dec 2026, Phase 1 item 4).
  const gid = String(((row.plan as Row | null)?.gate as Row | null | undefined)?.gate_id ?? '');
  if (gid) {
    try {
      const g = await buildGate.get(gid);
      if (g && !g.outcome && (g.status === 'accepted' || g.status === 'reused')) {
        await buildGate.outcome({ gate_id: gid, used: rating !== 'not_useful', reason: rating === 'not_useful' ? `Rated not useful on the build card (${reason ?? 'not_useful'}).` : `Rated ${rating} on the build card.`, by: who });
      }
    } catch (e) {
      console.error(`[genie-approvals] ${id} gate ${gid}: outcome not logged: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const used = (((row.plan as Row | null)?.patterns_used as string[] | undefined) ?? []);
  const thread = row.thread_ts ? `${String(row.channel_id)}:${String(row.thread_ts)}` : null;
  for (const p of used) {
    if (rating === 'useful') await trust.vote({ pattern_id: p, kind: 'up', reason: 'rated_useful', voter: who, thread, source_ref: `${id}:rating` });
    if (rating === 'not_useful') await trust.vote({ pattern_id: p, kind: 'down', reason: reason ?? 'not_useful', voter: who, thread, source_ref: `${id}:rating` });
  }
  return { ok: true, id, rating, reason, channel_id: row.channel_id, rate_ts: row.rate_ts };
}

/** Requests past 24 hours with no answer. Genie rewrites their cards. */
export async function expire(): Promise<Row> {
  const r = await query<Row>(`UPDATE engine_genie_approvals SET status = 'expired' WHERE status = 'pending' AND expires_at <= now() RETURNING id, server, tool, channel_id, card_ts, summary`);
  for (const row of r.rows) await log('genie_approval_expired', String(row.id), 'genie', { server: row.server, tool: row.tool });
  const unrated = await query<Row>(
    `UPDATE engine_genie_approvals SET rating = 'not_rated', rated_at = now()
      WHERE status IN ('done','failed') AND rating IS NULL AND finished_at <= now() - ($1 || ' hours')::interval
      RETURNING id, channel_id, rate_ts`,
    [String(RATE_WITHIN_HOURS)],
  );
  for (const row of unrated.rows) await log('genie_build_rated', String(row.id), 'genie', { rating: 'not_rated' });
  return { ok: true, expired: r.rows, not_rated: unrated.rows };
}

export async function list(): Promise<Row[]> {
  const r = await query<Row>(`SELECT id, server, tool, summary, channel_id, thread_ts, requester, status, approval_status, decided_by, decided_at, result, error, created_at, finished_at,
            plan, choice, built, rating, rating_reason, rated_by, rated_at, surface
      FROM engine_genie_approvals ORDER BY created_at DESC LIMIT 100`);
  return r.rows;
}

/** Expiry and the 48-hour not_rated mark, every 15 minutes (19 Nov 2026: nothing called expire() on a timer before). */
let timer: NodeJS.Timeout | null = null;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    timers.beat('genie approvals sweep');
    followUpFailedPopups().catch((err) => console.error(`[genie-approvals] popup follow-up failed: ${err instanceof Error ? err.message : String(err)}`));
    expire()
      .then((r) => {
        const e = (r.expired as unknown[]).length, n = (r.not_rated as unknown[]).length;
        if (e || n) console.log(`[genie-approvals] ${e} request(s) expired, ${n} build(s) marked not rated`);
      })
      .catch((err) => console.error(`[genie-approvals] sweep failed: ${err instanceof Error ? err.message : String(err)}`));
  };
  setTimeout(tick, 60_000).unref();
  timer = timers.every(tick, 15 * 60_000);
  timer.unref();
}

/* -------------------------------------------- reviewing a build from the chat app (22 Nov 2026) */

export const BUILD_DECISIONS = ['accepted', 'modified', 'rejected'] as const;

/** How a build review reads as the per-change rating. Pure: exported for the test. */
export function ratingFromReview(decision: string, stars: number): { rating: (typeof RATINGS)[number]; reason: string | null } {
  if (decision === 'rejected' || stars <= 1) return { rating: 'not_useful', reason: 'wrong' };
  if (decision === 'accepted' && stars >= 4) return { rating: 'useful', reason: null };
  return { rating: 'partly', reason: null };
}

/**
 * The builds asked for in one conversation, for the chat app's Rate this build card: each with what it did and whether
 * it is reviewed. Only the person who asked, Destiny or Jason see a build's details.
 */
export async function buildsForThread(b: Row): Promise<Row> {
  const thread = str(b.thread_ref, 120);
  const who = str(b.requester, 40);
  if (!thread) throw new ApprovalError(422, 'thread_ref is required.');
  const rows = (await builder.forThread(thread)).filter((x) => APPROVERS.has(who) || x.requester_id === who);
  return {
    ok: true,
    builds: rows.map((x) => ({
      interaction_id: x.interaction_id,
      plan_summary: x.plan_summary,
      build_ref: x.build_ref,
      stage_reached: x.stage_reached,
      finished_at: x.finished_at,
      actions: Array.isArray(x.actions) ? (x.actions as Row[]).map((a) => ({ at: a.at, change: a.change, ok: a.ok })) : [],
      live: (x.backend_debrief as Row | null)?.published === true,
      reviewed: x.builder_decision !== null && x.usefulness_rating !== null,
      builder_decision: x.builder_decision,
      usefulness_rating: x.usefulness_rating,
      review_note: x.review_note,
      production: x.production_marked_at !== null,
      production_blockers: x.production_blockers,
    })),
  };
}

/**
 * The person's review of a build: accepted, modified or rejected, 1 to 5, a note, and whether it is in production. Only
 * the person who asked, Destiny or Jason. Written as the record's review stage (and production stage, which the
 * record still refuses unless its rule holds); every change of that build not yet rated takes its rating from it.
 */
export async function reviewBuild(b: Row): Promise<Row> {
  const id = str(b.interaction_id, 200);
  const who = str(b.rater, 40);
  const decision = str(b.decision, 12);
  const stars = Number(b.rating);
  const note = str(b.note, 4000) || null;
  if (!(BUILD_DECISIONS as readonly string[]).includes(decision)) throw new ApprovalError(422, 'decision is accepted, modified or rejected.');
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new ApprovalError(422, 'rating is a whole number from 1 to 5.');
  const held = await builder.read({ interaction_id: id, limit: 1 });
  const row = held.interactions[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No build ${id}.` };
  if (who !== row.requester_id && !APPROVERS.has(who)) return { ok: false, reason: 'not_permitted', message: 'Only the person who asked for this build, Destiny or Jason can review it.' };
  if (!row.finished_at) return { ok: false, reason: 'not_finished', message: 'This build has not finished yet, so it cannot be reviewed.' };
  const base = { interaction_id: id, rail_id: row.rail_id, proof_type: row.proof_type };
  const messages: Row[] = [{ ...base, stage: 'review', rater_id: who, builder_decision: decision, usefulness_rating: stars, ...(note ? { review_note: note } : {}) }];
  if (b.production === true && decision !== 'rejected' && !row.production_marked_at) messages.push({ ...base, stage: 'production', marked_by: who });
  await builder.store({ messages });
  const mapped = ratingFromReview(decision, stars);
  const open = await query<Row>(`SELECT id FROM engine_genie_approvals WHERE build_id = $1 AND status IN ('done','failed') AND (rating IS NULL OR rating = 'not_rated')`, [id]);
  for (const a of open.rows) {
    await query(`UPDATE engine_genie_approvals SET rating = $2, rating_reason = $3, rated_by = $4, rated_at = now() WHERE id = $1`, [a.id, mapped.rating, mapped.reason, who]);
    await log('genie_build_rated', String(a.id), who, { rating: mapped.rating, reason: mapped.reason, from_review: id });
  }
  return { ok: true, interaction_id: id, decision, rating: stars, production: messages.length > 1, changes_rated: open.rows.length };
}
