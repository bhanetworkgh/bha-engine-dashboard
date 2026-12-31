/**
 * The data module. One function per section, each returning one object.
 *
 * This is the only file that knows where data comes from: the dashboard's own
 * server, under /api on the same origin. The server holds the fixtures and
 * the record store in phase 1 and will hold the engine connection in phase 2;
 * either way nothing outside this directory changes.
 *
 * Chat threads are the exception. Bays keeps no memory of this dashboard's
 * conversations, so threads typed here persist in this browser only.
 */

import { api, ApiError } from './api';
import type {
  BaysData,
  BaysRemindersData,
  DecisionWatchData,
  ScheduledRunsData,
  LogstreamData,
  AskTraceDetail,
  AskTraceList,
  EvalRunDetail,
  EvalRunsData,
  GenieData,
  DoctrineData,
  VfarmLiveData,
  MonitoringTwinData,
  HeroBayData,
  CstData,
  ScorecardData,
  PatternCandidatesData,
  BuilderProfile,
  CandidateRegistered,
  PatternDraft,
  IncidentCloseResult,
  AuthSession,
  BuildPattern,
  BuildPatternDetail,
  BuildPatternsData,
  CodexData,
  CodexEntry,
  CodexEntryDetail,
  RecordStats,
  StatKind,
  ExecutionBackfill,
  ExecutionGrain,
  ExecutionWorkflowDetail,
  ExecutionsData,
  MonthlySeries,
  Resync,
  ClientsData,
  CommercialData,
  Loop,
  LoopEdit,
  LoopStatus,
  Handoffs,
  HealthData,
  HealthMetrics,
  NewLoop,
  NsData,
  PayData,
  PayMetrics,
  OpenLoopsData,
  Opportunity,
  OverviewData,
  Query,
  RecordKind,
  RecordMetrics,
  RegistryData,
  RegistryKind,
  RegistryRowOf,
  RepairsData,
  RecoveryData,
  McpWritesData,
  ApprovalsData,
  RecoveryRerunResult,
  RetryMetrics,
  RetryResult,
  RevertResult,
  PreparedActionResult,
  RtData,
  FinalImport,
  ServerStatus,
  SignInResult,
  VfarmLead,
  VfarmProposal,
  VfarmAgreement,
  VfarmLeadStatus,
  VfarmLeadsData,
  VfarmGatesData,
  SopsData,
  SopDoc,
  Intake2InviteOutcome,
  HelpPagesData,
  EvidenceData,
  EvidenceDoc,
  FileAssetData,
  CodeChecksData,
  GenieBuilderData,
  GenieControlsData,
  OutsideSourcesData,
  GenieBuildsData,
  PatternTrustData,
} from './types';

export * from './types';
export { ApiError } from './api';

function withLane(path: string, q: Query, extra: Record<string, string | null | undefined> = {}): string {
  const p = new URLSearchParams();
  if (q.lane !== 'all') p.set('lane', q.lane);
  for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}

/** Whole days from today to 31 October, computed at call time. */
export function daysToHalloween(now = new Date()): number {
  const y = now.getFullYear();
  let target = new Date(y, 9, 31);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (target < start) target = new Date(y + 1, 9, 31);
  return Math.round((target.getTime() - start.getTime()) / 86_400_000);
}

/* ------------------------------------------------------------------ auth */

/** The one account the team shares, matching BHARAG's console. Shown, never checked, here. */
export const TEAM_EMAIL = 'admin@bhanetwork.org';

/** Asks the server whether this browser's cookie is a live session. */
export async function getSession(): Promise<AuthSession | null> {
  const r = await api<{ signed_in: boolean; session: AuthSession | null }>('/api/auth/session', { quiet401: true });
  return r.signed_in && r.session ? r.session : null;
}

/** Posts the credential to the server. On success the server sets the session cookie. */
export async function signIn(email: string, password: string): Promise<SignInResult> {
  const e = email.trim().toLowerCase();
  if (!e || !password) return { ok: false, reason: 'missing', message: 'Enter an email address and a password.' };
  try {
    const r = await api<{ ok: true; session: AuthSession }>('/api/auth/login', { body: { email: e, password }, quiet401: true, timeoutMs: 15_000 });
    return { ok: true, session: r.session };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) return { ok: false, reason: 'rejected', message: err.message };
      if (err.status === 429) return { ok: false, reason: 'locked', message: err.message };
      if (err.status === 503) return { ok: false, reason: 'not-configured', message: err.message };
      if (err.kind === 'network' || err.kind === 'timeout') return { ok: false, reason: 'network', message: 'Could not reach the dashboard server to sign in.' };
      return { ok: false, reason: 'rejected', message: err.message };
    }
    return { ok: false, reason: 'network', message: 'Sign-in failed unexpectedly.' };
  }
}

export async function signOutOnServer(): Promise<void> {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {}, quiet401: true });
  } catch {
    // The cookie is cleared locally regardless.
  }
}

/**
 * The groups the final import runs, in the order the button runs them.
 *
 * Incidents are deliberately absent: they come from BHARAG rather than
 * Airtable, so there is no Airtable copy to import. `engine_events` is the two
 * Airtable tables Engine health reads — `error_counts` and `retry_attempts`,
 * and `bays` is the four tables the Bays workflows use, which are engine-only
 * from here on but each hold real history that has to come across once.
 */
export const FINAL_IMPORT_GROUPS = ['loops', 'codex', 'patterns', 'commercial', 'clients', 'ns', 'rt', 'pay', 'engine_events', 'builders', 'bays'] as const;
export type FinalImportGroup = (typeof FINAL_IMPORT_GROUPS)[number];

export function runFinalImport(group: FinalImportGroup): Promise<FinalImport> {
  // It reads every field of every row in a whole base group, so it is given the
  // same room the resyncs are rather than being cut off mid-sweep.
  return api<FinalImport>(`/api/engine/final-import/${group}`, { method: 'POST', timeoutMs: 180_000 });
}

export function getServerStatus(): Promise<ServerStatus> {
  return api<ServerStatus>('/api/status');
}

/* ----------------------------------------------------------------- reads */

export const getOverview = (q: Query) => api<OverviewData>(withLane('/api/overview', q));
export const getOpenLoops = (q: Query) => api<OpenLoopsData>(withLane('/api/open-loops', q));
export const getCodexEntries = (q: Query) => api<CodexData>(withLane('/api/codex', q));
/** The SOPs tab on Codex (2026-10-13): every SOP in BHARAG's codex workspace, read live by the server. */
export const getSops = (fresh = false) => api<SopsData>(!fresh ? '/api/sops' : '/api/sops?fresh=1', { timeoutMs: 120_000 });
export const getSop = (id: string) => api<SopDoc>(`/api/sops/doc?id=${encodeURIComponent(id)}`);
export const getBuildPatterns = (q: Query) => api<BuildPatternsData>(withLane('/api/build-patterns', q));
export const getPatternCandidates = () => api<PatternCandidatesData>('/api/pattern-candidates');
/** Builder Profiles, for the Candidates tab's acting-as and reassign pickers (2026-09-24). */
export const getBuilderProfiles = () => api<{ profiles: BuilderProfile[] }>('/api/builder-profiles');
/**
 * The three candidate actions (2026-09-24). The server checks the declared
 * actor against the candidate and writes through the MCP write tools' own
 * handlers; a refusal comes back as an ApiError carrying the server's reason.
 */
const candidatePath = (id: string, action: string) => `/api/pattern-candidates/${encodeURIComponent(id)}/${action}`;
export const registerCandidate = (id: string, actor_user_id: string, pattern: Record<string, string>) =>
  api<CandidateRegistered>(candidatePath(id, 'register'), { method: 'POST', body: { actor_user_id, pattern }, timeoutMs: 120_000 });
/** `extras`: notes the person adds and a Codex entry to read, sent into the same prompt as sources of their own (2026-09-25). */
export const draftCandidate = (id: string, actor_user_id: string, extras: { notes?: string; codex_entry_id?: string } = {}) =>
  api<PatternDraft>(candidatePath(id, 'draft'), { method: 'POST', body: { actor_user_id, ...extras }, timeoutMs: 120_000 });
export const declineCandidate = (id: string, actor_user_id: string, reason: string) => api<{ ok: boolean }>(candidatePath(id, 'decline'), { method: 'POST', body: { actor_user_id, reason } });
export const reassignCandidate = (id: string, actor_user_id: string, architect_user_id: string) =>
  api<{ ok: boolean; suggested_architect: string }>(candidatePath(id, 'reassign'), { method: 'POST', body: { actor_user_id, architect_user_id } });
export const getCommercial = (q: Query) => api<CommercialData>(withLane('/api/commercial', q));

/**
 * The twins' own ask ledgers, Research Twin's research queue, and the
 * watched-client lanes.
 *
 * Both twins have written to their own ledgers since 17 Sep 2026 — a row per
 * ask, mirrored the moment the run ends. The five `[LEGACY]` tables the pages
 * read until then have no writers left and are read by nothing here.
 */
export const getNsTelemetry = () => api<NsData>('/api/ns-telemetry');
export const getRtTelemetry = () => api<RtData>('/api/rt-telemetry');
export const getClients = () => api<ClientsData>('/api/clients');

/**
 * How often the two twins actually consult each other. One figure about the
 * pair, so it has one route rather than a copy computed on each page.
 */
export const getTwinHandoffs = () => api<Handoffs>('/api/twin-handoffs');
/** The agent maturity scorecard (2026-09-28). */
/** The eval history: every run held, and one run case by case (2026-10-05). */
export const getAskTraces = () => api<AskTraceList>('/api/ask-trace');
export const getAskTrace = (origin: string) => api<AskTraceDetail>(`/api/ask-trace?origin=${encodeURIComponent(origin)}`);
export const getEvalRuns = () => api<EvalRunsData>('/api/eval-runs');
export const getEvalRun = (runId: string) => api<EvalRunDetail>(`/api/eval-runs?run=${encodeURIComponent(runId)}`);
export const getAgentScorecard = () => api<ScorecardData>('/api/agent-scorecard');

/* -------------------------------------------------------- engine health */

/**
 * `/api/engine-health`, not `/api/health` — that one is the unauthenticated
 * liveness check the host polls, and a page's data route sharing its prefix is
 * how one of them eventually shadows the other.
 */
export const getEngineHealth = () => api<HealthData>('/api/engine-health');

/** Every figure, for one lane or for all three. */
export const getHealthMetrics = (lane?: string | null) =>
  api<HealthMetrics>(`/api/engine-health/metrics${lane ? `?lane=${encodeURIComponent(lane)}` : ''}`);

/** The retry loop's own record. */
export const getRetryMetrics = () => api<RetryMetrics>('/api/engine-health/retries');

/**
 * Reads all five sources — three BHARAG lanes, each with its own credential,
 * and the two Airtable tables — and makes this database match them.
 *
 * Slower than the record resyncs because the ledger is three sequential calls
 * to another host, so it gets the same long timeout they do.
 */
export const resyncHealth = () => api<Resync>('/api/engine-health/resync', { method: 'POST', timeoutMs: 180_000 });

/**
 * The repair record: every automated repair the bridge attempted.
 *
 * One route for the rows and the summary together, because the summary is
 * computed over exactly the rows the list holds — a strip answering one
 * question beside a table answering another is the reconciliation bug the
 * record pages already learned once.
 */
export const getRepairs = () => api<RepairsData>('/api/repairs');

/** The self-healing scorecard (19 Oct 2026, D2.5). Shape is server/src/selfHealing.ts. */
export interface HealShare { n: number; of: number; pct: number | null }
export interface FixTime { n: number; p50_minutes: number | null; p95_minutes: number | null }
export interface ClosedSplit { engine: number; cleared_itself: number; person: number; policy: number; not_recorded: number }
export interface SelfHealingWeek {
  week_start: string; partial: boolean; runs: number; failed_runs: number; failure_rate: HealShare;
  incidents: number; real_faults: number; real_faults_raised_by_alarm: number; counted_apart: Record<string, number>;
  automatic_fixes: { total: number; without_incident: number; by_kind: Record<string, number> };
  closed_real_faults: ClosedSplit; still_open: number;
}
export interface SelfHealingData {
  generated_at: string;
  window: { from: string; to: string; weeks: number };
  totals: {
    runs: number; failed_runs: number; failure_rate: HealShare; incidents: number; real_faults: number; counted_apart: number;
    automatic_fixes: number; automatic_fixes_without_incident: number; closed_real_faults: ClosedSplit; fixed_by_engine_share: HealShare;
    still_open: number; time_to_fix: { engine: FixTime; person: FixTime };
  };
  weeks: SelfHealingWeek[];
  healer_routes: { since: string; rows: { route: string | null; kind: string | null; n: number }[]; note: string };
  open_real_faults: { incident_id: string; workflow: string | null; node: string | null; occurred_at: string }[];
  recent_fixes: { key: string; kind: string; at: string; incident_id: string | null; workflow: string | null }[];
  definitions: string[];
}
export const getSelfHealing = () => api<SelfHealingData>('/api/engine-health/self-healing');

/**
 * Engine strain (27 Oct 2026, 7RZT): whether the engine is short of AI credit or answering on its backup, and
 * what each audience is told. The same read as the MCP tool read_engine_strain (server/src/engineStrain.ts).
 */
export interface EngineStrain {
  state: 'normal' | 'strained' | 'recovering';
  summary: string;
  reasons: string[];
  audiences: { team: string; pilot_operator: string; early_buyer: string; media_twin: string; genie: string };
  counts: Record<string, number | string | null>;
  at: string;
}
export const getEngineStrain = () => api<EngineStrain>('/api/engine-health/strain');

/** BHARAG2's database as the watcher last read it (30 Nov 2026, V957): server/src/bharagDbWatch.ts. */
export interface BharagDbState {
  status: 'ok' | 'degraded' | 'down' | 'watching' | 'not_read';
  headline: string;
  for_cst: string;
  for_vfarm: string;
  stale: boolean;
  last_read: { at: string; health: string; ms: number | null; detail: string } | null;
  episode: { id: string; kind: string; started_at: string; incident: { local_id: string; ledger_id: string | null } } | null;
  probe_url: string;
}
export const getBharagDb = () => api<BharagDbState>('/api/engine-health/bharag-db');


/**
 * Puts one repair back: restores the workflow as it stood before it.
 *
 * Every guard is on the server and the answer names which one refused, so this
 * function never decides whether a revert is allowed — it asks. The message it
 * returns is worded as what happened rather than as success, because a revert
 * also brings back the failure the repair addressed.
 */
export const revertRepair = (repairId: string) => api<RevertResult>(`/api/repairs/${encodeURIComponent(repairId)}/revert`, { method: 'POST', timeoutMs: 90_000 });

/**
 * Apply or Discard a fix the bridge prepared as a draft (30 Sep 2026). The bridge
 * re-checks the draft and the live version before it publishes anything, and the
 * answer is what it did, never what was asked.
 */
export const actOnPreparedFix = (repairId: string, action: 'apply' | 'discard') =>
  api<PreparedActionResult>(`/api/repairs/${encodeURIComponent(repairId)}/${action}`, { method: 'POST', timeoutMs: 120_000 });

/* ------------------------------------------------------------ pay tracker */

/**
 * The pay ledger: who is owed money, for what work, and what has been paid.
 *
 * Read-only from here. Paid status is set by the Slack card or by a monthly
 * statement closing, and two places to change the same fact is how records
 * drift — so there is no write in this module and no route to make one.
 */
export const getPay = () => api<PayData>('/api/pay');
export const getPayMetrics = (month: string | null = null) => api<PayMetrics>(`/api/pay/metrics${month ? `?month=${encodeURIComponent(month)}` : ''}`);
export const resyncPay = () => api<Resync>('/api/pay/resync', { method: 'POST', timeoutMs: 180_000 });

/**
 * Asks the healer to retry one incident — **the same path the 5-minute
 * schedule takes**, not a different mechanism. The answer says the retry was
 * handed over, never that it worked: that is decided by the retried run and
 * arrives on the next resync.
 */
/**
 * Closes incidents a person fixed, in the BHARAG ledger first (2026-09-22).
 * `expected` is the count the confirm dialog named; the server refuses a
 * request whose selection no longer matches it.
 */
export const closeIncidents = (ids: string[]) =>
  api<IncidentCloseResult>('/api/engine-health/incidents/close', { method: 'POST', body: { ids, expected: ids.length }, timeoutMs: 180_000 });

/** The engine-doctrine posting guard's audit view (31 Dec 2026). */
export interface PostingGuardData {
  wake: 'on' | 'off';
  channels: Array<{ channel: string; at: string | null; ok: boolean | null; error: string | null }>;
  counts: Array<{ author: string; name: string; violations: number; violations_7d: number; review_needed: number }>;
  events: Array<{ id: number; at: string; channel: string; author: string; name: string; outcome: string; routing: string; span: string; permalink: string }>;
  not_flagged: number;
}
export const getPostingGuard = () => api<PostingGuardData>('/api/engine-health/posting-guard');

/** Every call to an MCP write tool, newest first (2026-09-24). */
export const getMcpWrites = () => api<McpWritesData>('/api/engine-health/mcp-writes');

/** Every request an agent made that waited for a person, newest first (2026-10-04). */
export const getApprovals = () => api<ApprovalsData>('/api/engine-health/approvals');

/** The recovery watcher (2026-09-23): what waits on a dependency, the last probe and the last batch. */
export const getRecovery = () => api<RecoveryData>('/api/engine-health/recovery');
export const setRecoveryEnabled = (on: boolean) => api<RecoveryData>('/api/engine-health/recovery/toggle', { method: 'POST', body: { on } });
/** One waiting incident, re-run now whatever the last probe said. Up to two minutes: the ledger, n8n and the healer each answer in turn. */
export const rerunRecovery = (incidentId: string) =>
  api<RecoveryRerunResult>(`/api/engine-health/recovery/rerun/${encodeURIComponent(incidentId)}`, { method: 'POST', timeoutMs: 150_000 });

export const retryIncident = (incidentId: string) =>
  api<RetryResult>(`/api/engine-health/retry/${encodeURIComponent(incidentId)}`, { method: 'POST', timeoutMs: 90_000 });

/**
 * Executions, read from the rows this database holds — one row per n8n
 * execution, keyed on n8n's own id.
 *
 * `period` is the week, month or year in view; selecting one on the chart
 * re-reads at that key, so the figures, the workflow table, the comparison and
 * the exported report all describe the same span.
 */
export const getExecutions = (grain: ExecutionGrain = 'week', period?: string, scope: 'production' | 'internal' = 'production') =>
  api<ExecutionsData>(`/api/executions?grain=${grain}${period ? `&period=${encodeURIComponent(period)}` : ''}&scope=${scope}`);

/** One workflow opened up: its days inside the period, and its individual runs. */
export const getExecutionWorkflow = (workflowId: string, grain: ExecutionGrain, period?: string, scope: 'production' | 'internal' = 'production') =>
  api<ExecutionWorkflowDetail>(`/api/executions/workflow/${encodeURIComponent(workflowId)}?grain=${grain}${period ? `&period=${encodeURIComponent(period)}` : ''}&scope=${scope}`);

/** Reads n8n's whole history again. Idempotent — every row is keyed on the execution id. */
export const backfillExecutions = () => api<ExecutionBackfill>('/api/executions/backfill', { method: 'POST' });

/** The monthly rollup behind a record page's tracking panel. */
export const getMonthly = (kind: RecordKind) => api<MonthlySeries>(`/api/records/${kind}/monthly`);

/**
 * A record page's statistics tab: one month against the month before it. The
 * month is a parameter so the tab can look at any month held, not only the
 * current one, and the server decides what is honest to compare it against.
 */
export const getRecordStats = (kind: StatKind, month?: string | null) =>
  api<RecordStats>(`/api/records/${kind}/stats${month ? `?month=${encodeURIComponent(month)}` : ''}`);

/* --------------------------------------------------------------- records */

type MetricsOf<K extends RecordKind> = Extract<RecordMetrics, { kind: K }>;

/** The figures on a records page, computed by the server from the rows it holds. Filtered by builder where the kind has one. */
export function getRecordMetrics<K extends RecordKind>(kind: K, q: Query, builder?: string | null, month?: string | null): Promise<MetricsOf<K>> {
  return api<MetricsOf<K>>(
    withLane(`/api/records/${kind}/metrics`, q, { builder: builder && builder !== 'all' ? builder : null, month: month ?? null }),
  );
}

type RecordOf<K extends RecordKind> = K extends 'loops' ? Loop : K extends 'codex' ? CodexEntry : K extends 'patterns' ? BuildPattern : Opportunity;

/**
 * Changes one record's status. The server writes to Airtable first and answers
 * with the row as Airtable now holds it; if Airtable refuses, this throws and
 * nothing changed anywhere.
 */
export function setRecordStatus<K extends RecordKind>(kind: K, id: string, status: string, note?: string): Promise<RecordOf<K>> {
  return api<RecordOf<K>>(`/api/records/${kind}/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status, note } });
}

export function setLoopStatus(id: string, status: LoopStatus, note?: string): Promise<Loop> {
  return setRecordStatus('loops', id, status, note);
}

/** Edits a record's own fields (Codex entries). Same write-through rule as a status change. */
export function updateRecordFields<K extends RecordKind>(kind: K, id: string, fields: Record<string, unknown>): Promise<RecordOf<K>> {
  return api<RecordOf<K>>(`/api/records/${kind}/${encodeURIComponent(id)}`, { method: 'PATCH', body: { fields } });
}

/**
 * Saves one loop: its What, status, lane, and which builder's table it lives in.
 * The last is a move, not a field — the server recreates the row in the
 * destination table and removes it from the source.
 */
export function saveLoop(id: string, edit: LoopEdit): Promise<Loop> {
  return api<Loop>(`/api/loops/${encodeURIComponent(id)}`, { method: 'PATCH', body: edit, timeoutMs: 60_000 });
}

/**
 * Removes the copy a half-landed move left in the source table, and only that.
 * Nothing is re-created and the destination row is untouched: the loop already
 * lives there.
 */
export function removeLoopDuplicate(id: string): Promise<Loop> {
  return api<Loop>(`/api/loops/${encodeURIComponent(id)}/duplicate`, { method: 'POST', timeoutMs: 60_000 });
}

/**
 * Pulls every Codex row from Airtable and makes the dashboard match it:
 * inserts what Airtable has and we do not, updates what changed there, removes
 * what is gone. Airtable wins every disagreement.
 *
 * Slow on purpose — it reads every field of every row — so it gets its own
 * timeout rather than the default.
 */
export function resyncCodex(): Promise<Resync> {
  return api<Resync>('/api/codex/resync', { method: 'POST', timeoutMs: 180_000 });
}

/**
 * The same pass for Build patterns, Commercial, Clients, Open loops and the two
 * twins. One shared table each for the first two; Clients reads the
 * watched-clients index and then the questions table each index row names in
 * `Table ID`; **Research Twin reads two tables** — its ask ledger and its
 * research queue, because a job is updated in place and the ask mirror never
 * touches it.
 *
 * Airtable wins every disagreement, and a table that could not be read is never
 * read as an emptied one.
 */
export function resyncRecords(kind: 'patterns' | 'commercial' | 'clients' | 'loops' | 'ns' | 'rt'): Promise<Resync> {
  return api<Resync>(`/api/${kind}/resync`, { method: 'POST', timeoutMs: 180_000 });
}

/** Sets Jason Status on one submission: Approved or Pending. */
export function setCodexStatus(id: string, jasonStatus: string): Promise<CodexEntry> {
  return api<CodexEntry>(`/api/codex/${encodeURIComponent(id)}`, { method: 'PATCH', body: { jason_status: jasonStatus }, timeoutMs: 60_000 });
}

/** What a reject answers (server/src/codexReject.ts). */
export interface CodexRejectResult {
  ok: boolean;
  rejected: boolean;
  submission_id: string | null;
  rejected_by: string;
  reason: string;
  cards?: { what: string; channel: string; ts: string; ok: boolean; error?: string }[];
  message?: string;
}

/** Rejects one Codex log (2026-10-15): Jason or Destiny, with a reason. */
export function rejectCodexLog(id: string, requesterUserId: string, reason: string): Promise<CodexRejectResult> {
  return api<CodexRejectResult>(`/api/codex/${encodeURIComponent(id)}/reject`, { method: 'POST', body: { requester_user_id: requesterUserId, reason }, timeoutMs: 60_000 });
}

/**
 * Deletes one submission from Airtable and from here. `confirm` is the Codex
 * entry id typed back — the server refuses anything else.
 */
/**
 * `airtable.state` is what actually happened on the other side, and the panel
 * words the confirmation from it rather than asserting both sides let go. With
 * AIRTABLE_WRITEBACK off (2026-09-21) the Airtable row is deliberately left in
 * place, and a toast saying "deleted from Airtable and from here" would be a
 * plain untruth.
 */
export function deleteCodexEntry(id: string, confirm: string): Promise<{ ok: true; identifier: string; airtable: { state: 'ok' | 'skipped' | 'failed'; reason: string | null } }> {
  return api(`/api/codex/${encodeURIComponent(id)}`, { method: 'DELETE', body: { confirm }, timeoutMs: 60_000 });
}

export function createLoop(input: NewLoop): Promise<Loop> {
  return api<Loop>('/api/records/loops', { method: 'POST', body: input });
}

export function getPatternDetail(id: string): Promise<BuildPatternDetail> {
  return api<BuildPatternDetail>(`/api/build-patterns/${encodeURIComponent(id)}`);
}

/** The full Codex entry text, fetched one entry at a time. The list carries only its opening. */
/** The Codex entry behind one pay session, resolved on the server. A 404 says no entry is held for it. */
export function getPaySessionCodex(sessionId: string): Promise<CodexEntryDetail> {
  return api<{ entry: CodexEntryDetail; matched_by: string }>(`/api/pay/sessions/${encodeURIComponent(sessionId)}/codex`).then((r) => r.entry);
}
export function getCodexDetail(id: string): Promise<CodexEntryDetail> {
  return api<CodexEntryDetail>(`/api/codex/${encodeURIComponent(id)}`);
}

/** Server-side search across every text field of every pattern. */
export function searchPatterns(q: string): Promise<{ patterns: BuildPattern[] }> {
  return api<{ patterns: BuildPattern[] }>(`/api/build-patterns/search?q=${encodeURIComponent(q)}`);
}

export { BUILDER_NAMES, LANE_LIST, LOOP_LANE_TAGS } from './names';

/* -------------------------------------------------------------- registry */

/**
 * The System Registry. Unlike the record kinds above, this dashboard is the
 * system of record: a write here goes straight to Postgres, because there is no
 * Airtable base behind these tables to write through to first.
 */
export function getRegistry(includeDeleted = false): Promise<RegistryData> {
  return api<RegistryData>(includeDeleted ? '/api/registry?deleted=true' : '/api/registry');
}

export function createRegistryRow<K extends RegistryKind>(kind: K, fields: Record<string, unknown>): Promise<RegistryRowOf[K]> {
  return api<RegistryRowOf[K]>(`/api/registry/${kind}`, { method: 'POST', body: fields });
}

/** Edits the fields named and leaves every other one alone. */
export function updateRegistryRow<K extends RegistryKind>(kind: K, id: string, fields: Record<string, unknown>): Promise<RegistryRowOf[K]> {
  return api<RegistryRowOf[K]>(`/api/registry/${kind}/${encodeURIComponent(id)}`, { method: 'PATCH', body: fields });
}

/** Soft delete: the row keeps its id and can be restored. Nothing here deletes outright. */
export function deleteRegistryRow<K extends RegistryKind>(kind: K, id: string): Promise<RegistryRowOf[K]> {
  return api<RegistryRowOf[K]>(`/api/registry/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function restoreRegistryRow<K extends RegistryKind>(kind: K, id: string): Promise<RegistryRowOf[K]> {
  return api<RegistryRowOf[K]>(`/api/registry/${kind}/${encodeURIComponent(id)}`, { method: 'POST', body: { restore: true } });
}

/* ------------------------------------------------------------ slack apps */

export interface SlackCommand {
  command: string;
  description: string | null;
  usage_hint: string | null;
  url: string | null;
  delivery: 'request_url' | 'socket_mode' | 'none';
}

export interface SlackApp {
  app_id: string;
  name: string | null;
  description: string | null;
  bot_user_id: string | null;
  engine_bot: string | null;
  listed: boolean;
  deleted: boolean;
  readable: boolean;
  read_error: string | null;
  commands: SlackCommand[];
  socket_mode: boolean | null;
  event_url: string | null;
  interactivity_url: string | null;
  bot_scopes: string[];
  user_scopes: string[];
  bot_events: string[];
  first_seen_at: string;
  listed_at: string | null;
  read_at: string | null;
  gone_at: string | null;
  group?: 'bha' | 'checkin' | 'team' | 'leftover' | 'third_party';
}

export interface SlackAppsData {
  apps: SlackApp[];
  shared_commands: Array<{ command: string; apps: string[] }>;
  last_read: { at?: string; ok?: boolean; reason?: string; message?: string; apps?: number; readable?: number; commands?: number } | null;
  token: { configured: boolean; rotated_at: string | null; expires_at: string | null };
  note: string;
  result?: { ok: boolean; reason?: string; message?: string; apps: number; readable: number; commands: number };
}

/** The Slack apps, read from Slack by the server. Read only. */
export function getSlackApps(): Promise<SlackAppsData> {
  return api<SlackAppsData>('/api/slack-apps');
}

/** Reads Slack again now. Changes nothing in Slack. */
export function readSlackAppsNow(appIds: string[] = []): Promise<SlackAppsData> {
  return api<SlackAppsData>('/api/slack-apps', { method: 'POST', body: { app_ids: appIds } });
}

/* --------------------------------------------------------- engine writes */


/* ----------------------------------------------- vFarm Early Access */

/**
 * The Early Access leads and the figures over them.
 *
 * Behind the session cookie like every other page read. The route that
 * *writes* these rows is public — it is the form on bhanetwork.org — and it can
 * never read one back; see server/src/earlyAccess.ts.
 */
export const getVfarmLeads = () => api<VfarmLeadsData>('/api/vfarm/leads');
/** Genie's asks and vFarm's live state, as each system pushed them (2026-09-29). */
export const getGenie = () => api<GenieData>('/api/genie');
export const getGenieBuilder = () => api<GenieBuilderData>('/api/genie/builder');
export const getGenieControls = () => api<GenieControlsData>('/api/genie/controls');
/** BHA RSS's sources, scores, changes and candidates (19 Nov 2026, Genie rebuild 8.8). */
export const getOutsideSources = () => api<OutsideSourcesData>('/api/genie/sources');
export const getGenieBuilds = () => api<GenieBuildsData>('/api/genie/builds');
export const getPatternTrust = () => api<PatternTrustData>('/api/pattern-trust');
/** Bays' ask ledger: Slack turns, scheduled task runs and panel questions (2026-10-05). */
export const getBays = () => api<BaysData>('/api/bays');
export const getBaysReminders = () => api<BaysRemindersData>('/api/bays/reminders');
/** Decisions being watched until somebody answers (2026-10-11, 5YQA). */
export const getDecisionWatches = () => api<DecisionWatchData>('/api/bays/decision-watches');
/** Every scheduler's runs on one page (2026-10-09, K9B7). */
export const getScheduledRuns = () => api<ScheduledRunsData>('/api/scheduled-runs');
/** The Production-Income Board (20 Nov 2026): server/src/incomeBoard.ts. */
export interface IncomeBlocker {
  kind: 'gate' | 'loop' | 'watch'; id: string; title: string; status: string; open: boolean; lane: string | null; owner: string | null;
  target_date: string | null; date_state: 'set' | 'date_to_set' | 'slipped' | 'closed'; days_slipped: number | null;
  section: string | null; section_label: string | null; impact: 'BLOCKS_PILOT_1' | 'QUALITY_OF_LIFE'; last_change: string | null; moved_this_week: boolean;
  reason: string; link: string | null;
}
export interface IncomeSection { key: string; label: string; covers: string; done: string[]; remaining: string[]; blocks_pilot_open: number; empty_note: string | null }
export interface IncomeOwnerView { key: string; label: string; blocks_pilot_1: string[]; quality_of_life: string[]; slipped: number; date_to_set: number }
export interface IncomeBoard {
  board_key: string; question: string; ready: 'Yes' | 'No'; why: string;
  fields: { Ready_for_first_paid_pilot: 'Yes' | 'No'; STAGE1_PASSED: boolean; CHARGE_GATE_OPEN: boolean };
  blocking: IncomeBlocker[]; gates: IncomeBlocker[]; items: IncomeBlocker[]; items_closed: number;
  sections: IncomeSection[]; owner_views: IncomeOwnerView[];
  this_week: { since: string; moved: { id: string; title: string; owner: string | null; status: string; last_change: string | null; link: string | null }[]; slipped: { id: string; title: string; owner: string | null; target_date: string | null; days_slipped: number | null; link: string | null }[]; date_to_set: number; stalled_cst_loops: number | null; rule: string };
  cst: { open_loops: number; moving: number; stalled: number; stalled_rule: string; open_watches: number; stalled_loops: { loop_id: string; what: string; owner: string | null; days_since_change: number; link: string }[] } | null;
  read_errors: string[]; rule: string; read_at: string;
}
export const getIncomeBoard = () => api<IncomeBoard>('/api/income-board');
/** The Decision Watch pay penalty (23 Nov 2026). */
export interface WatchPenaltyRow { penalty_id: string; watch_id: string; owner_user_id: string; lane: string; escalated_at: string; level: number; share: number | string; status: 'pending' | 'applied' | 'overridden'; applied_submission_id: string | null; override_reason: string | null; finding: string; pre_announcement?: boolean }
export interface WatchPenaltyData { on: boolean; enabled_at: string | null; rule: string; announcement?: { at: string; link: string; by: string } | null; policy_complete?: boolean; audit?: { policy_complete: boolean; in_full_effect_from: string | null; note: string }; in_penalty: WatchPenaltyRow[]; overridden: WatchPenaltyRow[]; in_scope: { groups: { group: string; watches: { watch_id: string; lane: string; owner_user_id: string; decision: string; link: string | null }[] }[]; total: number; no_lane: number; other_lane: number } }
export const getWatchPenalties = () => api<WatchPenaltyData>('/api/watch-penalties');
/** The change record (25 Nov 2026, PT9J): every state change with who, which run and who approved. */
export interface ChangeRecordRow { change_id: string; at: string; kind: string; record_id: string | null; from_state: string | null; to_state: string | null; run_id: string | null; incident_id: string | null; lane_id: string | null; handler_id: string | null; actor: string | null; via: string | null; approver_id: string | null; approved_at: string | null; approval: 'approved' | 'not_approved' | 'self' }
export interface ChangeRecordData { ok: true; window: { since: string; until: string; lane: string | null; kind: string | null; record_id: string | null }; total: number; by_kind: { kind: string; changes: number; who_recorded: number; approver_named: number }[]; changes: ChangeRecordRow[]; page: { limit: number; offset: number; returned: number; more: boolean }; rule: string[] }
export const getChangeRecord = (q: { days: number; lane: string; kind: string; offset: number }) => {
  const p = new URLSearchParams({ since: new Date(Date.now() - q.days * 86_400_000).toISOString(), limit: '50', offset: String(q.offset) });
  if (q.lane) p.set('lane', q.lane);
  if (q.kind) p.set('kind', q.kind);
  return api<ChangeRecordData>(`/api/change-record?${p.toString()}`);
};
/** The blockers page (23 Nov 2026): every open loop with "Blocked By" set. */
export interface BlockedLoop { loop_id: string; title: string; status: string; blocked_by: string; unblock_date: string | null; late: boolean; days_late: number | null; lane: string | null; tag: string | null; why: string | null; owner: string | null; link: string }
export interface BlockersData { rows: BlockedLoop[]; late: number; no_date: number; read_at: string; rule: string }
export const getBlockers = () => api<BlockersData>('/api/income-board/blockers');
export const setBlocked = (loopId: string, body: { blocked_by?: string; unblock_date?: string; tag?: string; why?: string; clear?: boolean }) =>
  api<{ ok: boolean; loop_id: string; cleared: boolean }>(`/api/income-board/blockers/${encodeURIComponent(loopId)}`, { method: 'POST', body });
/** Knowledge capture on the Income Board (23 Nov 2026): server/src/knowledgeCapture.ts. */
export interface KnowledgeRef { kind: string; ref: string; url: string | null }
export interface KnowledgeRow {
  item_id: string; holder: string; holder_name: string | null; area: string; piece: string; lives_in: KnowledgeRef[];
  mark: 'KNOWLEDGE_CAPTURE_REQUIRED' | 'BLOCKS_PILOT_1'; picked_up_by: string | null; picked_up_by_name: string | null;
  handover_date: string | null; status: 'not_started' | 'in_progress' | 'captured'; proof_ref: string | null; to_confirm: string | null; notes: string | null; late: boolean; updated_at: string;
}
export interface KnowledgeData { rows: KnowledgeRow[]; total: number; blocks_pilot: number; captured: number; no_pickup: number; no_date: number; late: number; to_confirm: number; by_holder: Record<string, number>; rule: string; read_at: string }
export const getKnowledge = () => api<KnowledgeData>('/api/income-board/knowledge');
export const setKnowledge = (body: Record<string, unknown>) => api<{ ok: boolean; item_id?: string }>('/api/income-board/knowledge', { method: 'POST', body });
export const getModelSpend = () => api<import('./types').ModelSpendData>('/api/model-spend');
/** Logstream v0: repeating faults, what crossed a threshold and what was done (2026-10-10). */
export const getLogstream = () => api<LogstreamData>('/api/logstream');
export const getVfarmLive = () => api<VfarmLiveData>('/api/vfarm/live');
/** The stage gates and the 5-rack pilot offer (2026-10-09, 7S0O). */
export const getVfarmGates = () => api<VfarmGatesData>('/api/vfarm/gates');
export const getMonitoringTwin = () => api<MonitoringTwinData>('/api/monitoring-twin');
/** The first flower, recorded (or cleared with null) by a named person (E2BV). */
export const recordFirstFlower = (body: { farm_id: string; first_flower_at: string | null; reason: string; requester_user_id: string }) =>
  api<{ ok: boolean }>('/api/monitoring-twin/first-flower', { method: 'POST', body });
/** The Halloween hero bay (FOCB): one bay, read only, every field classed. */
export const getHeroBay = () => api<HeroBayData>('/api/vfarm-hero-bay');
/** vFarm Assist's turns, as CST pushed them (2026-09-29). */
export const getCsTwin = () => api<CstData>('/api/cs-twin');
/** The CST help pages and their stage (27 Oct 2026). A read; pages are written over MCP by Destiny. */
export const getHelpPages = () => api<HelpPagesData>('/api/help-pages');
/** Destiny's code checks and November's outputs for Jason (29 Oct 2026). A read; checks are recorded over MCP. */
export const getCodeChecks = () => api<CodeChecksData>('/api/code-checks');
/** The evidence store (28 Oct 2026, D3). A read; documents are saved by Bays or on the connector. */
export const getEvidence = () => api<EvidenceData>('/api/evidence');
export const getEvidenceDoc = (id: string) => api<EvidenceDoc>(`/api/evidence/${encodeURIComponent(id)}`);
/** File records (7 Dec 2026): photos, videos and documents by loop, rack, plant, date and vantage. */
export const getFileAssets = (q: Record<string, string>) => api<FileAssetData>(`/api/file-assets?${new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString()}`);
/** Hardik's doctrine and contract changes, for the Media Twin page (2026-09-30). */
export const getMediaDoctrine = () => api<DoctrineData>('/api/media-doctrine');
/** The Media Twin post log (2026-10-22, H58Q): which vFarm picture went where. */
export interface MediaPost {
  log_id: string;
  asset_id: string;
  asset_version: string;
  asset_file_id: string | null;
  source_id: string;
  platform: string;
  classification: string;
  verified_current_p1_0: boolean;
  claim_state: string;
  approval: string;
  approved_by: string | null;
  approved_at: string | null;
  utm_url: string | null;
  publish_result: string;
  target_url: string | null;
  target_id: string | null;
  read_back: string;
  read_back_detail: string | null;
  loop_id: string | null;
  notes: string | null;
  logged_by: string;
  test: boolean;
  created_at: string;
  updated_at: string;
}
export interface MediaPostLogData {
  schema: string;
  approved_renders_folder: { id: string; url: string };
  counts: { rows: number; published: number; queued: number; awaiting_approval: number; test_rows: number };
  rows: MediaPost[];
  rules: string[];
}
export const getMediaPostLog = () => api<MediaPostLogData>('/api/media-post-log');

export const approveMediaPost = (id: string, platform: string) => api<{ ok: boolean }>(`/api/media-posts/${id}/approve`, { method: 'POST', body: { platform } });

export interface AdminSession {
  admin: boolean;
  by: string | null;
  configured: boolean;
  setup_open: boolean;
}
export const getAdminSession = () => api<AdminSession>('/api/admin/session');
export const adminLogin = (who: string, password: string) => api<{ ok: boolean; by: string }>('/api/admin/login', { method: 'POST', body: { who, password } });
export const adminSetup = (code: string, who: string, password: string) => api<{ ok: boolean; by: string }>('/api/admin/setup', { method: 'POST', body: { code, who, password } });
export const adminLogout = () => api<{ ok: boolean }>('/api/admin/logout', { method: 'POST', body: {} });

export interface Agreement {
  content_type: string;
  id: string;
  person_id: string;
  person_name: string;
  title: string;
  status: string;
  filename: string;
  size_bytes: number;
  note: string | null;
  uploaded_by: string;
  uploaded_at: string;
}
/** The founder comp snapshot (12 Nov 2026), behind the admin login: server/src/compSnapshot.ts. */
export interface CompSection { section_id: string; position: number; title: string; body: string; updated_at: string; updated_by: string }
export interface CompSnapshot {
  sections: CompSection[];
  rates: { builder: string; builder_slack_id: string; day_rate_usd: string; effective_from: string; note: string | null }[];
  stage1: { id: string; name: string; lane: string | null; plan_status: string | null; agreement_sent: string | null; signed: string | null; countersigned: string | null; knowledge_capture: string | null; updated_at: string }[];
  updated_at: string | null;
}
export const getCompSnapshot = () => api<CompSnapshot>('/api/comp-snapshot');
export const getAgreements = () => api<{ agreements: Agreement[]; key_configured: boolean }>('/api/agreements');
export const getAgreementText = (id: string) => api<{ text: string }>(`/api/agreements/${id}/text`);
export const uploadAgreement = (body: { person_id: string; person_name: string; status: string; filename: string; content_type: string; base64: string; note?: string }) =>
  api<Agreement>('/api/agreements', { method: 'POST', body, timeoutMs: 60_000 });

/** The Media Twin's drafts (2026-11-01): server/src/mediaPosts.ts. */
export interface TwinDraftPlatform {
  text: string;
  thread: string[];
  publish_at: string | null;
  claim_check_status: 'clean' | 'flagged' | 'blocked';
  claim_findings: { status: string; rule: string; text: string; why: string }[];
  decision: 'pending' | 'approved' | 'rejected';
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  posted_id: string | null;
  posted_url: string | null;
  posted_at: string | null;
}
export interface TwinDraft {
  post_id: string;
  run_date: string;
  occasion: string;
  occasion_label: string | null;
  angle: string | null;
  revision: number;
  parent_post_id: string | null;
  status: string;
  card: { kicker?: string; headline?: string; sub?: string; foot?: string; photo?: string };
  images: { platform: string; width: number; height: number; url: string }[];
  platforms: Record<string, TwinDraftPlatform>;
  claim_check_status: string;
  sources: Record<string, unknown>;
  /** The vFarm doctrine check (15 Nov 2026, YHGE): each platform's two answers and any tension. Null before then. */
  doctrine: {
    sops: string[];
    platforms: Record<string, { dust_collector: boolean; appliance: boolean; note: string | null }>;
    occasion_exempt: string | null;
    tensions: { line_wanted: string; product_today: string; wording_used: string }[];
  } | null;
  /** The clip and still with their generation record, the narrative and the asset that ships (5 Dec 2026). */
  media?: {
    assets: { kind: 'clip' | 'still'; label: string; ref: string; prompt: string; run_id: string; tool: string; model: string; size: string | null; length_s: number | null; ai_label: string | null; held: boolean; held_why: string | null }[];
    narrative: string;
    chosen: string | null;
    chosen_why: string | null;
    card_id: string | null;
  } | null;
  drafted_by: string;
  slack_channel: string | null;
  slack_ts: string | null;
  test: boolean;
  created_at: string;
  decisions: { platform: string; decision: string; decided_by: string; by_name: string; note: string | null; at: string }[];
  metrics: Record<string, unknown>[];
}
export interface TwinDraftsData {
  schema: string;
  counts: { drafts: number; waiting_on_decision: number; approved: number; rejected: number; blocked: number; test_drafts: number };
  posts: TwinDraft[];
  rules: string[];
}
export const getMediaDrafts = () => api<TwinDraftsData>('/api/media-posts');

/** The Media Twin measurement page (2026-11-28): server/src/mediaMeasure.ts. One row per asset. */
export interface MeasureTotals { impressions: number; reach: number; likes: number; comments: number; shares: number; saves: number; clicks: number }
export interface MeasureRow {
  asset: string;
  revisions: number;
  registered_asset: { asset_key: string; set: string; title: string } | null;
  what: { title: string; occasion: string; format: string | null; platforms: string[]; status: string; run_date: string | null; description?: string };
  how_made: { drafted_by?: string; execution?: unknown; clip?: unknown; made_from?: string; needs?: string | null };
  came_from: { codex: string[]; loops: string[]; news: number };
  points_to: { offer: string; tagged_platforms: string[]; tagged_in_text: string[]; untagged: string | null };
  did: MeasureTotals & { read: boolean; per_platform: Record<string, MeasureTotals & { read_at: string | null }>; live: { post_id: string; platform: string; posted_at: string; posted_url: string | null }[] };
  brought_in: { signups: number; toward_pilot_1: number; leads: { buyer_intake_id: string | null; created_at: string | null; stage: number; source: string | null; closed: boolean }[] };
  working: boolean;
  first_live_at: string | null;
}
export interface MeasureData {
  schema: string;
  read_at: string;
  window_days: number;
  totals_30d: MeasureTotals & { assets_posted: number; signups_tagged: number; signups_untagged: number; toward_pilot_1: number };
  untagged_by_source?: Array<{ label: string; words: string; signups: number }>;
  signups_named_campaign_30d?: number;
  weekend_cadence?: { drafts: number; live: number; signups: number; toward_pilot_1: number; how: string };
  named_campaigns?: Array<{ campaign: string; signups: number; toward_pilot_1: number }>;
  tagged_links_since: string | null;
  registered_assets: { asset_key: string; set: string; title: string; format: string; made: boolean; needs: string | null }[];
  rows: MeasureRow[];
  rules: string[];
}
export const getMediaMeasure = () => api<MeasureData>('/api/media-measure');

/** The Media Twin daily log and week counts (30 Nov 2026, Y31Y): server/src/mediaLog.ts. */
export interface MediaLogPlatform {
  platform: string;
  draft_text: string;
  edits: { at: string; by: string; by_name: string; reason: string; human: boolean }[];
  decisions: { decision: string; by: string; by_name: string; human: boolean; reason: string; via: string | null; at: string }[];
  decision_now: string;
  final_text: string | null;
  posted_url: string | null;
  posted_at: string | null;
  state: string;
}
export interface MediaLogWeek {
  from: string;
  to: string;
  drafts: number;
  originals: number;
  rewrites: number;
  platform_drafts: number;
  blocked_by_human: number;
  approved_by_human: number;
  human_edits_before_approval: number;
  platforms_edited_before_approval: number;
  went_live: number;
  by_reviewer_retired: number;
  test_drafts_left_out: number;
  by_platform: Record<string, { drafts: number; blocked_by_human: number; human_edits: number; approved_by_human: number; went_live: number }>;
  by_approver: Record<string, { approved: number; blocked: number }>;
}
export interface MediaLogData {
  day: string;
  timezone: string;
  drafts: { post_id: string; revision: number; replaces: string | null; status: string; headline: string; created_at: string; platforms: MediaLogPlatform[] }[];
  test_drafts_left_out: number;
  week: MediaLogWeek;
  approvers: { id: string; name: string; backup: boolean }[];
  reviewer_note: string;
  note: string | null;
}
export const getMediaLog = (day: string) => api<MediaLogData>(`/api/media-log?day=${encodeURIComponent(day)}`);

/**
 * A lead's status, or its notes, or both. Nothing else about a lead is
 * editable, and the server refuses anything else rather than ignoring it.
 */
export function editVfarmLead(id: string, changes: { status?: VfarmLeadStatus; notes?: string | null }): Promise<VfarmLead> {
  return api<VfarmLead>(`/api/vfarm/leads/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes });
}

/** Stage 4's agreement (28 Nov 2026): make it, or replace an unsigned one. */
export const createVfarmAgreement = (id: string) =>
  api<{ ok: boolean; agreement: VfarmAgreement; replaced: string | null }>(`/api/vfarm/leads/${encodeURIComponent(id)}/agreement`, { method: 'POST', body: {} });

/** Make or replace a lead's Stage 3 proposal (2026-10-17). Price in cents. */
export const createVfarmProposal = (id: string, body: { setup_name: string; summary: string; inclusions: string[]; price_amount: number; currency: string; timeline: string | null }) =>
  api<{ ok: boolean; proposal: VfarmProposal; replaced: string | null; send?: { outcome: 'sent' | 'failed'; to: string; error: string | null } }>(`/api/vfarm/leads/${encodeURIComponent(id)}/proposal`, { method: 'POST', body });

/** The Early Access CRM (2026-10-15): a note, the next step, close with a reason, reopen. */
export const addVfarmLeadNote = (id: string, text: string) => api<VfarmLead>(`/api/vfarm/leads/${encodeURIComponent(id)}/note`, { method: 'POST', body: { text } });
export const setVfarmLeadNextStep = (id: string, step: string | null, due: string | null) =>
  api<VfarmLead>(`/api/vfarm/leads/${encodeURIComponent(id)}/next-step`, { method: 'POST', body: { step, due } });
export const closeVfarmLead = (id: string, reason: string, note: string | null) =>
  api<VfarmLead>(`/api/vfarm/leads/${encodeURIComponent(id)}/close`, { method: 'POST', body: { reason, note } });
export const reopenVfarmLead = (id: string) => api<VfarmLead>(`/api/vfarm/leads/${encodeURIComponent(id)}/reopen`, { method: 'POST', body: {} });

/** Clear a lead's Unresponsive mark (2026-10-15). */
export function clearIntake2Unresponsive(id: string): Promise<{ ok: boolean; message: string }> {
  return api<{ ok: boolean; message: string }>(`/api/vfarm/leads/${encodeURIComponent(id)}/intake-2/responsive`, { method: 'POST', body: {} });
}

/** Send a lead's Intake-2 invite, or send it again (2026-10-14). Moving a lead to Stage 2 already sends it. */
export function sendIntake2Invite(id: string, resend: boolean): Promise<Intake2InviteOutcome> {
  return api<Intake2InviteOutcome>(`/api/vfarm/leads/${encodeURIComponent(id)}/intake-2/invite`, { method: 'POST', body: { resend } });
}

/** Move a lead between Stage 1 and Stage 2 (2026-10-03, VFIG). The move is appended to its history. */
export function moveVfarmLeadStage(id: string, stage: 1 | 2 | 3 | 4 | 5, reason: string | null): Promise<VfarmLead> {
  return api<VfarmLead>(`/api/vfarm/leads/${encodeURIComponent(id)}`, { method: 'PATCH', body: { stage, stage_reason: reason } });
}

/** A share of a day as a percentage, for reading (10 Nov 2026, Destiny). Stored shares stay 0 to 1. */
export const pctOfDay = (n: number | null | undefined): string => `${Math.round((n ?? 0) * 1000) / 10}%`;

/**
 * Pay notes (9 Nov 2026, Jason's DM 1794237173.152349): shares of a day credited, held or docked on each
 * approved log, behind the admin login. A log with no note counts as a full day.
 */
export interface PayNote {
  submission_id: string;
  codex_entry_id: string | null;
  builder_slack_id: string | null;
  builder: string | null;
  session_month: string | null;
  pay_recommendation: 'full' | 'half' | 'none' | 'custom_fraction';
  credited_share: number;
  held_share: number;
  released_share: number;
  docked_share: number;
  reason_tag: string | null;
  reason_note: string | null;
  release_condition: string | null;
  decided_by: string;
  decided_by_name: string | null;
  decided_at: string;
  released_by: string | null;
  released_at: string | null;
  release_month: string | null;
  proof_link: string | null;
  /** What the review suggested when it was decided (LogStream, 9 Nov 2026); null before it. */
  suggested: Record<string, unknown> | null;
  log_class: string | null;
  relog_of: string | null;
}
export interface PayNoteChoice {
  pay_recommendation: 'full' | 'half' | 'none' | 'custom_fraction';
  rest?: 'hold' | 'dock';
  credited_share?: number;
  held_share?: number;
  reason_tag?: string | null;
  reason_note?: string | null;
  release_condition?: string | null;
  correction_note?: string | null;
}
export const PAY_REASON_TAGS = ['LOCAL_ONLY', 'RELOG_OLD_WORK', 'PARTIAL_SCOPE', 'TEST_ONLY', 'OTHER', 'INSUFFICIENT_PROOF', 'AWAITING_REVIEW', 'BLOCKED_EXTERNAL', 'NEEDS_LIVE_EVENT', 'WAITING_ON_CUSTOMER', 'EXTRA_LOG'] as const;
export const getPayNotes = () => api<{ ok: boolean; notes: PayNote[]; held: PayNote[] }>('/api/pay/notes');
export const setPayNote = (ref: { submission_id?: string; codex_entry_id?: string }, choice: PayNoteChoice) =>
  api<{ ok: boolean; message: string; note: PayNote }>('/api/pay/notes', { method: 'POST', body: { ...ref, ...choice } });
export const releasePayNote = (ref: { submission_id?: string; codex_entry_id?: string }, proof_link: string, note?: string) =>
  api<{ ok: boolean; message: string; note: PayNote }>('/api/pay/notes/release', { method: 'POST', body: { ...ref, proof_link, note } });
/** Several logs released on one proof (10 Nov 2026): each is released on its own; one that cannot be is named. */
export const releasePayNotes = (submission_ids: string[], proof_link: string, note?: string) =>
  api<{ ok: boolean; message: string; released: number; failed: number; results: { ref: string; ok: boolean; message: string; reason?: string }[] }>('/api/pay/notes/release', {
    method: 'POST',
    body: { submission_ids, proof_link, note },
  });

/** The same checks the server makes, so the Approve pop-up says what is missing before anything is written. */
export function payChoiceProblem(c: PayNoteChoice): string | null {
  const credited = c.pay_recommendation === 'full' ? 1 : c.pay_recommendation === 'half' ? 0.5 : c.pay_recommendation === 'none' ? 0 : c.credited_share;
  if (credited === undefined || !Number.isFinite(credited) || credited < 0 || credited > 1) return 'A custom share needs "credited now" between 0 and 1.';
  const held =
    c.pay_recommendation === 'full' ? 0 : c.pay_recommendation === 'custom_fraction' && c.held_share !== undefined ? c.held_share : c.rest === 'dock' ? 0 : Math.round((1 - credited) * 1000) / 1000;
  if (!Number.isFinite(held) || held < 0 || credited + held > 1.0005) return 'Credited and held cannot add up to more than a day.';
  const docked = Math.round((1 - credited - held) * 1000) / 1000;
  if (c.pay_recommendation !== 'full' && !c.reason_tag) return 'Anything less than full needs a reason.';
  if (held > 0 && (c.release_condition ?? '').trim().length < 8) return 'A held share needs a release condition: what has to happen for it to be paid.';
  if (docked > 0 && (c.reason_note ?? '').trim().length < 3) return 'A docked share is never paid, so it needs a reason note.';
  if (c.reason_tag === 'OTHER' && (c.reason_note ?? '').trim().length < 3) return 'Reason OTHER needs a reason note.';
  return null;
}
