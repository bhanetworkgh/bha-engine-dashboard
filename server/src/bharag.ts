/**
 * The BHARAG incident ledger, read only (2026-09-17, on Destiny's instruction).
 *
 * This is the **second external read path** this server has, after Airtable,
 * and it is here for the same reason that one is: the browser never talks to
 * BHARAG, so the server is the only thing that can. It adds no dependency past
 * Node itself — `fetch`, the same way `airtable.ts` works.
 *
 * **Each lane needs its own credential.** That is not an oversight in the
 * ledger's design and it cannot be collapsed into one call: the three error
 * handlers each hold their own BHARAG key, and a key for one lane is refused
 * for another. So this reads three times, with three keys, and reports on each
 * separately — which is also what makes "this lane was not read" expressible
 * rather than looking like "this lane has no incidents".
 *
 * **One write, from 2026-09-22 (Destiny): a person closing an incident.** The
 * handlers create incidents and `BHA — Self Healer Reports` closes the ones it
 * healed, with `POST /incidents/{id}/status` and `resolution_status:
 * 'self_healed'`. Nothing closed the ones a person fixed by hand, so 37 stayed
 * open for days after the fix. `closeIncident` uses the same route with the
 * ledger's own state for that case, `manually_resolved` — read off BHARAG's
 * `core/incidents/lifecycle.ts`, where `open -> manually_resolved` and
 * `retrying -> manually_resolved` are legal and a terminal state has no way
 * back. BHARAG's `/close` route is the one meant for a person, but it demands
 * a control-plane session and refuses a workspace key; this server only holds
 * the three lane keys, so `/status` is the route it can use.
 *
 * **The ledger decides who resolved it, not this dashboard** (2026-09-22,
 * after a live refusal). The person who clicked is recorded here, in
 * `record_writes`; the ledger stores the lane — it answered "bays",
 * "north_star" and "research_twin" when the 37 were closed. Nothing on the
 * page promises that the login sent is what BHARAG keeps.
 */

/** The ledger's REST base. One host, configured once. */
import { guard, type GuardKind } from './dataGovernance';

export const BHARAG_URL = (process.env.BHARAG_API_URL || 'https://rag.bhanetwork.org/api/v1').replace(/\/+$/, '');

/**
 * One environment variable per lane, each named for its lane, on the same rule
 * section 4 sets for the Airtable base ids: a variable is named for the thing
 * it addresses, so the next one to arrive cannot be mistaken for one of these.
 *
 * **No defaults.** A guessed key is a 401, which reads on the page like the
 * ledger refusing the lane rather than like this server being unconfigured.
 * Missing is missing, and the page says which.
 */
export const LANE_KEY_VARS: Record<string, string> = {
  bays: 'BHARAG_BAYS_INCIDENTS',
  north_star: 'BHARAG_NS_INCIDENTS',
  research_twin: 'BHARAG_RT_INCIDENTS',
  genie: 'BHARAG_GENIE_INCIDENTS',
  vfarm: 'BHARAG_VFARM_INCIDENTS',
};

/**
 * What a lane's incidents are asked for by. Every lane is its own `source`,
 * except vFarm: vFarm's incidents are written by several sources
 * (`vfarm.alerts`, `vfarm.host_disk`, `vfarm-controller`, `vfarm-ops`, `cst` …)
 * and none of them is `vfarm`, so a `source=vfarm` read answers nothing. What
 * every INC-VFARM incident shares is its engine (30 Nov 2026, 79 of 79).
 */
const LANE_FILTER: Record<string, Record<string, string>> = {
  vfarm: { engine: 'VFARM' },
};

export function laneFilter(lane: string): Record<string, string> {
  return LANE_FILTER[lane] ?? { source: lane };
}

/**
 * Lanes this server reads and never writes. vFarm closes its own incidents and
 * its key is read only, so opening, moving or closing one from here would only
 * ever be refused by the ledger — it is refused here instead, before the call.
 */
const READ_ONLY_LANES = new Set(['vfarm']);

export function isReadOnlyLane(lane: string): boolean {
  return READ_ONLY_LANES.has(lane);
}

function writeKeyFor(lane: string, what: string): string {
  if (isReadOnlyLane(lane)) {
    throw new BharagError(`The ${lane} lane is read only on this dashboard; its incidents are ${what} by ${lane} itself.`, 403);
  }
  const key = keyFor(lane);
  if (!key) throw new BharagError(`${LANE_KEY_VARS[lane] ?? `a key for ${lane}`} is not set on this server, so this lane's incidents cannot be ${what} from here.`, 503);
  return key;
}

function keyFor(lane: string): string | null {
  const v = LANE_KEY_VARS[lane];
  return v ? (process.env[v]?.trim() || null) : null;
}

export function laneConfigured(lane: string): boolean {
  return Boolean(keyFor(lane));
}

/** Which lanes this server can read at all, for the boot line and the page. */
export function configuredLanes(): string[] {
  return Object.keys(LANE_KEY_VARS).filter(laneConfigured);
}

export class BharagError extends Error {
  constructor(
    message: string,
    public status: number,
    /** BHARAG's own error code and details, where it sent them. */
    public code: string | null = null,
    public details: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'BharagError';
  }
}

/**
 * Twenty seconds. This runs on a button a person is waiting behind, three times
 * in sequence, so the whole pass is bounded by the resync's own budget rather
 * than by this alone.
 */
const TIMEOUT_MS = 20_000;

/** One incident as the ledger returns it. Read whole; nothing is renamed. */
export interface LedgerIncident {
  entity_id?: string;
  type?: string;
  subsystem?: string;
  source?: string;
  severity?: string;
  summary?: string;
  resolution_status?: string;
  payload?: Record<string, unknown>;
  [k: string]: unknown;
}

async function call<T>(path: string, key: string, body?: unknown, method?: 'DELETE' | 'PATCH' | 'POST', headers: Record<string, string> = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${BHARAG_URL}${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { 'x-api-key': key, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    text = await res.text();
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    throw new BharagError(timedOut ? `BHARAG did not answer within ${Math.round(TIMEOUT_MS / 1000)} seconds.` : 'Could not reach BHARAG.', 0);
  } finally {
    clearTimeout(timer);
  }
  let json: unknown = null;
  try {
    json = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    throw new BharagError(`BHARAG answered ${res.status} with a body that was not JSON.`, res.status);
  }
  if (!res.ok) {
    const raw = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
    // BHARAG nests its error as `{ error: { message, code } }`; older answers were flat.
    const err = (raw.error && typeof raw.error === 'object' ? raw.error : raw) as { error?: unknown; message?: unknown; detail?: unknown; code?: unknown; details?: unknown };
    const msg =
      (typeof err.message === 'string' && err.message) ||
      (typeof err.detail === 'string' && err.detail) ||
      (typeof err.error === 'string' && err.error) ||
      `BHARAG answered ${res.status}.`;
    throw new BharagError(
      typeof err.code === 'string' ? `${msg} (${err.code})` : msg,
      res.status,
      typeof err.code === 'string' ? err.code : null,
      err.details && typeof err.details === 'object' ? (err.details as Record<string, unknown>) : null,
    );
  }
  return json as T;
}

/**
 * Every open incident for one lane.
 *
 * The ledger has answered with a bare array and with `{ items: [...] }` at
 * different times, so both are read rather than one being assumed — and
 * anything else is an error naming what came back, not an empty lane. That
 * distinction is the whole point of this page: a shape this code does not
 * understand must never render as "nothing is wrong".
 */
export async function openIncidents(lane: string): Promise<LedgerIncident[]> {
  const key = keyFor(lane);
  if (!key) throw new BharagError(`${LANE_KEY_VARS[lane] ?? `a key for ${lane}`} is not set on this server, so this lane's incidents were never asked for.`, 503);
  const q = new URLSearchParams({ status: 'open', ...laneFilter(lane) });
  const body = await call<unknown>(`/incidents?${q.toString()}`, key);
  if (Array.isArray(body)) return body as LedgerIncident[];
  if (body && typeof body === 'object') {
    for (const k of ['items', 'incidents', 'results', 'data']) {
      const v = (body as Record<string, unknown>)[k];
      if (Array.isArray(v)) return v as LedgerIncident[];
    }
  }
  throw new BharagError('BHARAG answered with a shape this server does not recognise — neither a list of incidents nor an object carrying one.', 0);
}

/**
 * Close one incident as fixed by a person: `POST /incidents/{id}/status` with
 * the lane's own key and **exactly** `{ resolution_status, payload_patch }`.
 *
 * Nothing else goes at the top level (2026-09-22). The first live close through
 * n8n that also sent a top-level `resolved_by` was refused:
 * `400 LEDGER_PAYLOAD_SCHEMA_MISMATCH "/ must NOT have additional properties"`.
 * The incidents schema is `additionalProperties: false`, and `payload_patch`
 * carries only keys that schema defines — `resolved_at` and `resolved_by`.
 * On a terminal transition the ledger overwrites both with its own clock and
 * its own principal, so the values sent here are a courtesy, not a record:
 * `resolved_by` comes back as the lane. Returns the ledger's own copy of the
 * incident; throws with BHARAG's code on a refusal.
 */
export async function closeIncident(lane: string, entityId: string, resolvedBy: string, at: string, state: LedgerTerminal = 'manually_resolved'): Promise<LedgerIncident> {
  const key = writeKeyFor(lane, 'closed');
  return call<LedgerIncident>(`/incidents/${encodeURIComponent(entityId)}/status`, key, {
    resolution_status: state,
    payload_patch: { resolved_at: at, resolved_by: resolvedBy },
  });
}

/**
 * One incident as the ledger holds it now (11 Dec 2026, Destiny — PCM7). A read with the lane's own key, so a close
 * can ask the ledger rather than trust this dashboard's copy, which marks an incident closed the moment a read no
 * longer lists it as open (`health.resync`) and never asks the ledger whether it really closed.
 */
export async function getIncident(lane: string, entityId: string): Promise<LedgerIncident> {
  const key = keyFor(lane);
  if (!key) throw new BharagError(`${LANE_KEY_VARS[lane] ?? `a key for ${lane}`} is not set on this server, so this lane's incidents cannot be read from here.`, 503);
  return call<LedgerIncident>(`/incidents/${encodeURIComponent(entityId)}`, key);
}

/**
 * Open one incident in the ledger (2026-10-03, Destiny — the Monitoring Twin's
 * incidents, UN9D). The same call the three error handlers' `Open Incident`
 * node makes: `POST /incidents` with the lane's key and exactly
 * `{ type, subsystem, source, severity, summary, payload }`. The ledger mints
 * the id and refuses a caller-supplied one; `payload` is `additionalProperties:
 * false`, so it carries only the keys the handlers send (see the caller).
 * Returns the ledger's id, read from `incident.id` or `incident.entity_id`;
 * throws with BHARAG's code on a refusal, including `INCIDENT_ALREADY_OPEN`.
 */
export async function openIncident(
  lane: string,
  body: { type: 'INC'; subsystem: string; source: string; severity: string; summary: string; payload: Record<string, unknown> },
): Promise<{ id: string; raw: unknown }> {
  const key = writeKeyFor(lane, 'opened');
  const res = await call<Record<string, unknown>>(`/incidents`, key, body);
  const inc = (res && typeof res === 'object' && res.incident && typeof res.incident === 'object' ? res.incident : res) as Record<string, unknown>;
  const id = (typeof inc.id === 'string' && inc.id) || (typeof inc.entity_id === 'string' && inc.entity_id) || null;
  if (!id) throw new BharagError('BHARAG accepted the incident but its answer carried no id, so it cannot be closed from here later.', 0);
  return { id, raw: res };
}

/** The ledger's terminal states, from BHARAG's `core/incidents/lifecycle.ts`. */
export type LedgerTerminal = 'manually_resolved' | 'self_healed' | 'wont_fix';

/**
 * Moves an incident `open -> retrying`, the step the ledger requires before
 * `self_healed` and the one `BHA — Self Healer Reports` takes, with the same
 * body it sends: `{ resolution_status: 'retrying' }` and nothing else.
 */
export async function markRetrying(lane: string, entityId: string): Promise<LedgerIncident> {
  const key = writeKeyFor(lane, 'moved');
  return call<LedgerIncident>(`/incidents/${encodeURIComponent(entityId)}/status`, key, { resolution_status: 'retrying' });
}

/**
 * Every **live** incident for one lane: `open` and `retrying` both.
 *
 * An incident the error handler matched as a repeat has already moved to
 * `retrying` — it is still live, just not `open` — which is why Self Healer
 * Reports reads both. The `retrying` read is allowed to fail on its own (an
 * older ledger may not filter on it); the `open` read is not.
 */
export async function liveIncidents(lane: string, strict = false): Promise<LedgerIncident[]> {
  const open = await openIncidents(lane);
  const key = keyFor(lane)!;
  let retrying: LedgerIncident[] = [];
  try {
    const q = new URLSearchParams({ status: 'retrying', ...laneFilter(lane) });
    const body = await call<unknown>(`/incidents?${q.toString()}`, key);
    const list = Array.isArray(body)
      ? body
      : body && typeof body === 'object'
        ? (['items', 'incidents', 'results', 'data'].map((k) => (body as Record<string, unknown>)[k]).find(Array.isArray) as unknown[] | undefined) ?? []
        : [];
    retrying = (list as LedgerIncident[]).filter((i) => i.resolution_status === 'retrying');
  } catch (e) {
    // The Engine health resync passes strict (2026-10-03): there an unread
    // `retrying` list would mark every retrying incident closed.
    if (strict) throw e;
    retrying = [];
  }
  const seen = new Set(open.map((i) => i.entity_id));
  return [...open, ...retrying.filter((i) => !seen.has(i.entity_id))];
}

/* ------------------------------------------------------------- the healer */

/**
 * The self-healing webhook, in n8n.
 *
 * **A manual retry is the same mechanism as an automatic one.** It posts to the
 * same webhook the 5-minute schedule posts to, which calls n8n's own retry
 * endpoint with `loadWorkflow: true` — resuming from the failed node rather
 * than replaying the run — and records the attempt in the same table against
 * the same cap. The only thing that differs is `triggered_by`, which is why the
 * button must not be drawn or described as a different thing.
 */
export const HEAL_URL = (process.env.ENGINE_HEAL_URL || 'https://bayshorizonnetwork.app.n8n.cloud/webhook/engine-heal').trim();
export const HEAL_VAR = 'ENGINE_HEAL_URL';

export function healConfigured(): boolean {
  return Boolean(HEAL_URL);
}

export interface HealRequest {
  incident_id: string;
  execution_id: string;
  lane: string;
  workflow: string;
  failed_node: string;
  error_class: string;
  attempts_before?: number;
  error_message?: string;
  /**
   * Set by the recovery watcher only (2026-09-23). With it the healer retries
   * from the failed step up to three times, writes the outcome to
   * `retry_attempts` under the incident id, closes the ledger incident as
   * `self_healed` on success, posts nothing per run, and never hands a failed
   * recovery to Claude Code.
   */
  recovery?: boolean;
}

/**
 * Asks the healer to retry one incident.
 *
 * Sixty seconds, because the healer calls n8n and waits for the retried run to
 * be created. It answers with whatever it answers; this reports that back
 * rather than interpreting it, because **a retry that ran is not a retry that
 * worked** — the outcome is decided by the retried execution and recorded in
 * `retry_attempts`, which reaches this dashboard on the next resync.
 */
/** The key the healer's webhook checks: the same inbound key n8n sends this server. */
function healKey(): string {
  return (process.env.DASHBOARD_INBOUND_KEY || '').trim();
}

export async function heal(body: HealRequest): Promise<{ status: number; body: string }> {
  if (!HEAL_URL) throw new BharagError(`${HEAL_VAR} is not set on this server, so there is nothing to ask for a retry.`, 503);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(HEAL_URL, {
      method: 'POST',
      // 6 Oct 2026: the healer's webhook checks x-dashboard-key, like the recovery
      // watcher's two webhooks. It was open to anyone holding the URL until then.
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(healKey() ? { 'x-dashboard-key': healKey() } : {}) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { status: res.status, body: (await res.text()).slice(0, 500) };
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    throw new BharagError(timedOut ? 'The healer did not answer within a minute. It may still have started the retry; the next resync will say.' : 'Could not reach the healer webhook.', 0);
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------------------------------------- the ingest */

/**
 * Ingesting a record into its BHARAG workspace (2026-09-24, Destiny — the MCP
 * write tools). The same call the n8n ingest nodes make: `POST /ingest` with
 * `{ title, content, source_type, content_type, project_tags, metadata }`,
 * one workspace key per workspace, the key in `x-api-key`.
 *
 * **One variable per workspace, each named for it, no defaults** — the rule the
 * lane keys follow. A workspace with no key is not ingested into, and the
 * caller says so: a row that saved and did not ingest is `saved: true,
 * ingested_to_bharag: false`, never reported as full success.
 */
export const INGEST_KEY_VARS = {
  codex: 'BHARAG_CODEX_KEY',
  build_patterns: 'BHARAG_BUILD_PATTERNS_KEY',
  commercial: 'BHARAG_COMMERCIAL_KEY',
  /**
   * Research Twin's workspace (2026-09-24): `update_watched_client_question`
   * ingests each answered question here, as `UWC - Ingest To BHARAG` did with
   * n8n's "BHARAG - Research Twin" credential.
   *
   * **This has always been a separate credential from the incidents-read
   * one** (2026-09-28 correction): n8n has always kept "BHARAG - Research
   * Twin" (ingest) and "BHARAG - RT Incidents" (`LANE_KEY_VARS.research_twin`)
   * as two distinct, separately-scoped keys. An earlier version of this
   * comment claimed they were the same key reused across purposes — they
   * never were; that was this file's own mistake, not a BHARAG scope gap.
   */
  research_twin: 'BHARAG_RESEARCH_TWIN',
  /**
   * 11 Nov 2026 (Sovereign Context Layer): the two workspaces n8n wrote to on its own keys while only asking
   * the dashboard's guard first. Set, `POST /api/engine/bharag-write` checks and writes in one step for them
   * too; unset, it answers not_configured and nothing is sent.
   */
  north_star: 'BHARAG_NORTH_STAR_KEY',
  channel_archives: 'BHARAG_CHANNEL_ARCHIVES_KEY',
  /**
   * 14 Nov 2026 (D4, BHA RSS): the daily outside digest (outsideDigest.ts). Only the digest goes to BHARAG;
   * every raw item stays in BHA RSS's own tables. Set it to the rss-feed workspace key ragingester wrote with.
   */
  outside: 'BHARAG_OUTSIDE_KEY',
} as const;
export type IngestWorkspace = keyof typeof INGEST_KEY_VARS;

/**
 * Which variable holds a workspace's key. **Codex goes where Bays' Codex goes**
 * (2026-10-13, Destiny: "it should"): `BHARAG_SOPS_KEY` is the key of n8n's
 * "BHARAG - Codex" credential, the workspace Bays writes Codex logs and SOPs
 * into, and on 13 Oct `BHARAG_CODEX_KEY` opened a different workspace. So a
 * Codex ingest uses `BHARAG_SOPS_KEY` when it is set and falls back to
 * `BHARAG_CODEX_KEY` only when it is not; every answer names the one used.
 */
export function ingestKeyVar(ws: IngestWorkspace): string {
  if (ws === 'codex' && process.env.BHARAG_SOPS_KEY?.trim()) return 'BHARAG_SOPS_KEY';
  return INGEST_KEY_VARS[ws];
}

export function ingestConfigured(ws: IngestWorkspace): boolean {
  return Boolean(process.env[ingestKeyVar(ws)]?.trim());
}

export interface IngestDocument {
  title: string;
  content: string;
  source_type: string;
  content_type: string;
  project_tags: string[];
  metadata: Record<string, unknown>;
}

/**
 * Every ingest from this server goes through the write guard first
 * (2026-09-29, dataGovernance.ts): secrets redacted, a source tag stamped into
 * the metadata, and the decision recorded. `source` defaults to naming this
 * server and the workspace; a caller that knows its tool passes it.
 */
export async function ingest(
  ws: IngestWorkspace,
  doc: IngestDocument,
  opts: { kind?: GuardKind; outcome?: string | null; source?: string; run_id?: string | null; via?: 'dashboard' | 'n8n' } = {},
): Promise<{ ok: boolean; status: number | null; detail: string; id?: string | null; refused?: string | null; guard_outcome?: string | null; redactions?: Record<string, number>; key_variable?: string }> {
  const keyVar = ingestKeyVar(ws);
  const key = process.env[keyVar]?.trim();
  if (!key) return { ok: false, status: null, detail: `${keyVar} is not set on this server, so nothing was sent to BHARAG.`, key_variable: keyVar };
  const g = await guard({
    workspace: ws,
    title: doc.title,
    content: doc.content,
    kind: opts.kind ?? 'record',
    outcome: opts.outcome ?? null,
    source: opts.source ?? `dashboard:${ws}`,
    run_id: opts.run_id ?? null,
    metadata: doc.metadata,
    via: opts.via ?? 'dashboard',
  });
  if (!g.allow) return { ok: false, status: null, detail: `refused by the BHARAG write guard: ${g.reason}`, refused: g.reason, guard_outcome: g.outcome, key_variable: keyVar };
  doc = { ...doc, title: g.title, content: g.content, metadata: g.metadata };
  try {
    const r = await call<Record<string, unknown>>('/ingest', key, doc);
    const d = r && typeof r === 'object' ? ((r.document ?? r.data) as Record<string, unknown> | undefined) : undefined;
    const id = r && typeof r === 'object' ? (r.document_id ?? r.id ?? d?.document_id ?? d?.id ?? null) : null;
    return { ok: true, status: 200, id: id === null ? null : String(id), detail: `${id ? `ingested as ${String(id)}` : 'ingested'} (workspace key ${keyVar})`, guard_outcome: g.outcome, redactions: g.redactions, key_variable: keyVar };
  } catch (e) {
    return { ok: false, status: e instanceof BharagError ? e.status || null : null, detail: e instanceof Error ? e.message : String(e), guard_outcome: g.outcome, key_variable: keyVar };
  }
}

/* ------------------------------------------------------ document reads */

/**
 * Reading documents back out of an ingest workspace (2026-10-13, Destiny — the
 * SOPs tab on Codex). BHARAG's `GET /documents` and `GET /documents/:id`, with
 * the same workspace key the ingest uses: a workspace key is the one credential
 * those routes take. Read only; nothing here changes a document.
 */
export interface WorkspaceDocument {
  id: string;
  title: string | null;
  source_type?: string | null;
  source_url?: string | null;
  content_type?: string | null;
  status?: string | null;
  /** draft, active, superseded or archived. An ordinary document is active. */
  lifecycle?: string | null;
  /** Set only on a contract version; every version of one contract shares it. */
  contract_key?: string | null;
  revision?: number | null;
  project_tag?: unknown;
  metadata?: Record<string, unknown> | null;
  created_at?: string | null;
  updated_at?: string | null;
  raw_content?: string | null;
}

function ingestKey(ws: IngestWorkspace): string | null {
  return process.env[INGEST_KEY_VARS[ws]]?.trim() || null;
}

/** One page of a workspace's documents, newest first, as BHARAG orders them. `limit` is at most 100 there. */
export async function listDocuments(ws: IngestWorkspace, limit: number, offset: number, keyVar?: string): Promise<{ documents: WorkspaceDocument[]; hasMore: boolean }> {
  const key = keyVar ? process.env[keyVar]?.trim() || null : ingestKey(ws);
  if (!key) throw new BharagError(`${keyVar ?? INGEST_KEY_VARS[ws]} is not set on this server, so the ${ws} workspace cannot be read.`, 0);
  const r = await call<{ documents?: WorkspaceDocument[]; pagination?: { hasMore?: boolean } }>(`/documents?limit=${limit}&offset=${offset}`, key);
  const documents = Array.isArray(r?.documents) ? r.documents : [];
  return { documents, hasMore: r?.pagination?.hasMore === true };
}

/** One document with its full text. `null` when BHARAG says it is not in the workspace. */
export async function getDocument(ws: IngestWorkspace, id: string, keyVar?: string): Promise<WorkspaceDocument | null> {
  const key = keyVar ? process.env[keyVar]?.trim() || null : ingestKey(ws);
  if (!key) throw new BharagError(`${keyVar ?? INGEST_KEY_VARS[ws]} is not set on this server, so the ${ws} workspace cannot be read.`, 0);
  try {
    const r = await call<{ document?: WorkspaceDocument }>(`/documents/${encodeURIComponent(id)}?include_content=true`, key);
    return r?.document ?? null;
  } catch (e) {
    if (e instanceof BharagError && e.status === 404) return null;
    throw e;
  }
}

/**
 * The two SOP writes (2026-10-13, Destiny): log an SOP into the workspace Bays
 * writes SOPs into, and remove one. Both use the key named by `keyVar`
 * (`BHARAG_SOPS_KEY`), never a guessed one. An ingest goes through the write
 * guard first, as every ingest from this server does.
 */
export async function ingestWithKey(keyVar: string, doc: IngestDocument, source: string, workspace = 'codex'): Promise<{ ok: boolean; id: string | null; detail: string }> {
  const key = process.env[keyVar]?.trim();
  if (!key) return { ok: false, id: null, detail: `${keyVar} is not set on this server, so nothing was sent to BHARAG.` };
  const g = await guard({ workspace, title: doc.title, content: doc.content, kind: 'record', source, metadata: doc.metadata, via: 'dashboard' });
  if (!g.allow) return { ok: false, id: null, detail: `refused by the BHARAG write guard: ${g.reason}` };
  try {
    const r = await call<Record<string, unknown>>('/ingest', key, { ...doc, title: g.title, content: g.content, metadata: g.metadata });
    const d = (r?.document ?? r?.data) as Record<string, unknown> | undefined;
    const id = (r?.document_id ?? r?.id ?? d?.id ?? d?.document_id ?? null) as string | null;
    return id ? { ok: true, id: String(id), detail: `ingested as ${String(id)}` } : { ok: false, id: null, detail: 'BHARAG answered without a document id.' };
  } catch (e) {
    return { ok: false, id: null, detail: e instanceof Error ? e.message : String(e) };
  }
}

/* ------------------------------------------------- contract versions */

/**
 * Save one draft version of a contract (26 Dec 2026, Destiny — the draft and contract_key support BHARAG
 * has had since bharag2-v0.1.28). The first version of a `contract_key` is an ingest on the `rag` lane born
 * `draft`; a later one is a revision of the chain's head. **Nothing here makes a version live**: that is
 * `activateDocument`, a separate act. A draft needs `ingest`; a later revision needs `documents:write`.
 */
export async function saveDraft(
  keyVar: string,
  doc: IngestDocument,
  contractKey: string,
  source: string,
): Promise<{ ok: boolean; id: string | null; revision: number | null; detail: string }> {
  const fail = (detail: string) => ({ ok: false, id: null, revision: null, detail });
  const key = process.env[keyVar]?.trim();
  if (!key) return fail(`${keyVar} is not set on this server, so nothing was sent to BHARAG.`);
  const g = await guard({ workspace: 'codex', title: doc.title, content: doc.content, kind: 'record', source, metadata: doc.metadata, via: 'dashboard' });
  if (!g.allow) return fail(`refused by the BHARAG write guard: ${g.reason}`);
  const clean = { ...doc, title: g.title, content: g.content, metadata: g.metadata };
  const read = (r: Record<string, unknown> | null) => {
    const d = (r?.document ?? r?.data) as Record<string, unknown> | undefined;
    const id = (r?.document_id ?? r?.id ?? d?.id ?? d?.document_id ?? null) as string | null;
    const revision = typeof d?.revision === 'number' ? d.revision : null;
    return id ? { ok: true, id: String(id), revision, detail: `saved as draft ${String(id)}` } : fail('BHARAG answered without a document id.');
  };
  try {
    return read(await call<Record<string, unknown>>('/ingest', key, { ...clean, contract_key: contractKey, lifecycle: 'draft' }, 'POST', { 'payload-type': 'rag' }));
  } catch (e) {
    const head = e instanceof BharagError && e.code === 'CONTRACT_REVISION_REQUIRED' ? e.details?.document_id : null;
    if (typeof head !== 'string') return fail(e instanceof Error ? e.message : String(e));
    try {
      return read(await call<Record<string, unknown>>(`/documents/${encodeURIComponent(head)}/revisions`, key, { content: clean.content, title: clean.title, metadata: clean.metadata }, 'POST'));
    } catch (e2) {
      const msg = e2 instanceof Error ? e2.message : String(e2);
      const hint = e2 instanceof BharagError && e2.code === 'CONTRACT_DRAFT_EXISTS'
        ? ' One open draft is allowed per contract: correct that draft with edit_sop, or remove it with delete_sop.'
        : e2 instanceof BharagError && e2.status === 403 ? ' The key may lack documents:write.' : '';
      return fail(`${msg}${hint}`);
    }
  }
}

/** Make a draft the contract's live version; BHARAG supersedes the one before it in the same step. */
export async function activateDocument(keyVar: string, id: string): Promise<{ ok: boolean; superseded: string | null; detail: string }> {
  const key = process.env[keyVar]?.trim();
  if (!key) return { ok: false, superseded: null, detail: `${keyVar} is not set on this server.` };
  try {
    const r = await call<{ superseded?: { document_id?: string } | null }>(`/documents/${encodeURIComponent(id)}/activate`, key, {}, 'POST');
    return { ok: true, superseded: r?.superseded?.document_id ?? null, detail: 'activated' };
  } catch (e) {
    const hint = e instanceof BharagError && e.status === 403 ? ' The key lacks documents:lifecycle: ask Jegan for a key that carries it, or issue one in the BHARAG console.' : '';
    return { ok: false, superseded: null, detail: `${e instanceof Error ? e.message : String(e)}${hint}` };
  }
}

export async function deleteDocument(keyVar: string, id: string): Promise<{ ok: boolean; status: number | null; detail: string }> {
  const key = process.env[keyVar]?.trim();
  if (!key) return { ok: false, status: null, detail: `${keyVar} is not set on this server.` };
  try {
    await call<unknown>(`/documents/${encodeURIComponent(id)}`, key, undefined, 'DELETE');
    return { ok: true, status: 200, detail: 'deleted' };
  } catch (e) {
    return { ok: false, status: e instanceof BharagError ? e.status || null : null, detail: e instanceof Error ? e.message : String(e) };
  }
}

/* ------------------------------------------------------ edit in place */

/**
 * Edit one document in place (2 Nov 2026, Destiny — Jegan's PATCH /api/v1/documents/:id, bharag2-v0.1.22,
 * LOOP-1793257277585-KWV1). Send only what changes: `metadata` is merged key by key by BHARAG and a null
 * value removes a key; a `content` change re-chunks and re-embeds. The id never changes, so every link to
 * the document keeps working. The key needs `documents:write`; a key issued with no permission list has
 * it already. Never throws: the outcome is returned.
 */
export async function patchDocument(
  keyVar: string,
  id: string,
  changes: { title?: string; content?: string; metadata?: Record<string, unknown>; source_url?: string },
): Promise<{ ok: boolean; status: number | null; detail: string }> {
  const key = process.env[keyVar]?.trim();
  if (!key) return { ok: false, status: null, detail: `${keyVar} is not set on this server, so nothing was sent to BHARAG.` };
  try {
    const r = await call<Record<string, unknown>>(`/documents/${encodeURIComponent(id)}`, key, changes, 'PATCH');
    const edit = (r?.edit ?? null) as Record<string, unknown> | null;
    return { ok: true, status: 200, detail: `edited ${id} in place${edit && edit.reembedded === true ? ' (re-embedded)' : ''} (workspace key ${keyVar})` };
  } catch (e) {
    const status = e instanceof BharagError ? e.status || null : null;
    const msg = e instanceof Error ? e.message : String(e);
    const hint = status === 403 ? ' The key may lack documents:write: ask Jegan for a key that carries it, or issue one in the BHARAG console.' : '';
    return { ok: false, status, detail: `${msg}${hint}` };
  }
}

/**
 * Every document in a workspace whose metadata carries `key = value`, newest first. Walks
 * `GET /documents` a page at a time (BHARAG has no metadata filter); `complete` is false when the walk
 * stopped at the page cap, so a miss there is "not found yet", not "not there".
 */
export async function findByMetadata(
  keyVar: string,
  metaKey: string,
  value: string,
  maxPages = 60,
): Promise<{ ids: string[]; scanned: number; complete: boolean }> {
  const ids: string[] = [];
  let scanned = 0;
  let pages = 0;
  let more = true;
  while (more && pages < maxPages) {
    const r = await listDocuments('codex', 100, pages * 100, keyVar);
    pages++;
    for (const d of r.documents) {
      scanned++;
      const m = (d.metadata ?? {}) as Record<string, unknown>;
      if (String(m[metaKey] ?? '') === value) ids.push(d.id);
    }
    more = r.hasMore;
  }
  return { ids, scanned, complete: !more };
}
