/**
 * The tools an external Claude client can call against this dashboard.
 *
 * All read-only, deliberately: v1 has no write tool of any kind, so nothing
 * reachable from here can change a loop, a Codex status or an Airtable row.
 * There is no code path from a tool to a write — not a guarded one, none.
 *
 * Two rules run through every tool below, and they are the whole reason the
 * structure tools read source rather than describing it:
 *
 *  1. **A tool that cannot answer says why.** Every failure comes back as an
 *     explicit error naming what was looked for and where. A wrong answer about
 *     structure is worse than no answer, because the reader acts on it.
 *  2. **Nothing is cut silently.** Every answer that was capped says it was
 *     capped, says what the cap was, and says how to ask for the rest.
 */
import * as timers from '../timers';
import { statSync } from 'node:fs';
import path from 'node:path';
import { databaseIdentity, query as pgQuery, DATABASE_URL } from '../pg';
import * as airtable from '../airtable';
import * as bharag from '../bharag';
import * as recovery from '../recovery';
import * as systemFeeds from '../systemFeeds';
import * as publicationDecision from '../publicationDecision';
import * as doctrineGap from '../doctrineGap';
import * as monitoringTwin from '../monitoringTwin';
import * as vfarmHistory from '../vfarmHistory';
import * as vfarmEvidence from '../vfarmEvidence';
import * as engineEvents from '../engineEvents';
import * as approvals from '../approvals';
import * as genieApprovals from '../genieApprovals';
import * as protectedRecords from '../protectedRecords';
import { currentAgent } from './caller';
import { WRITE_TOOLS } from './writeTools';
import { DOC_WRITE_TOOLS, readSlackFile, readDoc } from './docTools';
import { transcribeSlackAudio, readSlackMedia } from './audioTools';
import { getN8nWorkflow, listN8nWorkflows, sweepAirtableNodes } from './n8nTools';
import { NORTH_STAR_TOOLS } from './northStarTools';
import { SLACK_WRITE_TOOLS } from './slackTools';
import { NUDGE_OUTSTANDING_WRITE_TOOLS } from './nudgeOutstandingTools';
import { REMINDER_WRITE_TOOLS } from './reminderTools';
import { DECISION_WATCH_WRITE_TOOLS } from './decisionWatchTools';
import { RESEARCH_TWIN_WRITE_TOOLS } from './researchTwinTools';
import { CANDIDATE_WRITE_TOOLS } from './candidateTools';
import { LANE_READ_TOOLS, LANE_WRITE_TOOLS } from './laneTools';
import { LOGSTREAM_READ_TOOLS } from './logstreamTools';
import { CLOSED_EVIDENCE_READ_TOOLS } from './closedEvidenceTools';
import { SPEND_READ_TOOLS } from './spendTools';
import { STRAIN_READ_TOOLS } from './strainTools';
import { BHARAG_DB_READ_TOOLS } from './bharagDbTools';
import { PROVIDER_READ_TOOLS } from './providerTools';
import { GENIE_BUILDER_READ_TOOLS, GENIE_BUILDER_WRITE_TOOLS } from './genieBuilderTools';
import { INCIDENT_WRITE_TOOLS } from './incidentTools';
import { SIGNAL_WRITE_TOOLS } from './signalTools';
import { LOOP_WRITE_TOOLS } from './loopTools';
import { MULTI_LOOP_WRITE_TOOLS } from './multiLoopTools';
import { CODEX_WRITE_TOOLS } from './codexTools';
import { LAYER0_WRITE_TOOLS } from './layer0Tools';
import { INTAKE2_WRITE_TOOLS } from './intake2Tools';
import { LEAD_MOVE_WRITE_TOOLS } from './leadMoveTools';
import { PILOT_STREAM_TOOLS, PILOT_STREAM_WRITE_TOOLS } from './pilotStreamTools';
import { UN9D_WRITE_TOOLS, UN9D_READ_TOOLS } from './un9dTools';
import { DRAFT_EVAL_WRITE_TOOLS } from './draftEvalTools';
import { SOP_READ_TOOLS, SOP_WRITE_TOOLS } from './sopTools';
import { DOCTRINE_DRILL_WRITE_TOOLS } from './doctrineDrillTools';
import { SUBMIT_LOG_TEST_WRITE_TOOLS } from './submitLogTestTools';
import { LOGSTREAM_E2E_WRITE_TOOLS } from './logstreamE2eTools';
import { SLACK_DELETE_WRITE_TOOLS } from './slackDeleteTools';
import { BUYER_FLOW_READ_TOOLS } from './buyerFlowTools';
import { ENTITLEMENT_READ_TOOLS, ENTITLEMENT_WRITE_TOOLS } from './entitlementTools';
import { CONFIDENCE_READ_TOOLS } from './confidenceTools';
import { CODEX_DELETE_WRITE_TOOLS } from './codexDeleteTools';
import { STRIPE_REPLAY_WRITE_TOOLS } from './stripeReplayTools';
import { COMP_SNAPSHOT_WRITE_TOOLS } from './compSnapshotTools';
import { INVENTORY_WRITE_TOOLS } from './inventoryTools';
import { VFARM_GATE_READ_TOOLS, VFARM_GATE_WRITE_TOOLS } from './vfarmGateTools';
import { MEDIA_POST_LOG_READ_TOOLS, MEDIA_POST_LOG_WRITE_TOOLS } from './mediaPostLogTools';
import { MEDIA_POSTS_READ_TOOLS, MEDIA_POSTS_WRITE_TOOLS } from './mediaPostsTools';
import { AGREEMENT_WRITE_TOOLS } from './agreementTools';
import { CHARGE_GATE_READ_TOOLS, CHARGE_GATE_WRITE_TOOLS } from './chargeGateTools';
import { BEFG_GUARD_READ_TOOLS } from './befgGuardTools';
import { SIT_WRITE_TOOLS } from './sitTools';
import { RUN_STATE_READ_TOOLS, RUN_STATE_WRITE_TOOLS } from './runStateTools';
import { P1_FAILURE_READ_TOOLS, P1_FAILURE_WRITE_TOOLS } from './p1FailureTools';
import { PAST_DUE_READ_TOOLS, PAST_DUE_WRITE_TOOLS } from './pastDueMissTools';
import { P1_DEBRIEF_WRITE_TOOLS } from './p1DebriefTools';
import { FRICTION_READ_TOOLS, FRICTION_WRITE_TOOLS } from './frictionTools';
import { SI_READ_TOOLS, SI_WRITE_TOOLS } from './siTools';
import { NUDGE_STORE_READ_TOOLS, NUDGE_STORE_WRITE_TOOLS } from './nudgeTools';
import { CLOSED_LOOP_READ_TOOLS, CLOSED_LOOP_WRITE_TOOLS } from './closedLoopFollowups';
import { SAFETY_BAR_WRITE_TOOLS } from './safetyBarTools';
import { BUILDER_HARNESS_READ_TOOLS, BUILDER_HARNESS_WRITE_TOOLS } from './builderHarnessTools';
import { P1_REQUEST_READ_TOOLS, P1_REQUEST_WRITE_TOOLS } from './p1RequestTools';
import { LOOP_CLOSURE_READ_TOOLS, LOOP_CLOSURE_WRITE_TOOLS } from './loopClosureTools';
import { FINISHABLE_TOOLS } from './finishableTools';
import { MILESTONE_READ_TOOLS, MILESTONE_WRITE_TOOLS } from './milestoneTools';
import { applyApprovalCommand, readApprovalState } from './approvalCommandTools';
import { ESSENCE_READ_TOOLS, ESSENCE_WRITE_TOOLS } from './essenceTools';
import { HELP_READ_TOOLS, HELP_WRITE_TOOLS } from './helpPageTools';
import { OUTSIDE_READ_TOOLS, OUTSIDE_SOURCE_READ_TOOLS, OUTSIDE_SOURCE_WRITE_TOOLS } from './outsideDigestTools';
import { GENIE_ASK_WRITE_TOOLS } from './genieAskTools';
import { SHARED_READ_TOOLS, SHARED_WRITE_TOOLS } from './sharedMemoryTools';
import { EVIDENCE_READ_TOOLS, EVIDENCE_WRITE_TOOLS } from './evidenceTools';
import { REGISTRY_READ_TOOLS, REGISTRY_WRITE_TOOLS } from './registryTools';
import { TRUE_HOME_READ_TOOLS } from './trueHomeTools';
import { readDroppedByRuling } from '../droppedByRuling';
import { BALANCE_READ_TOOLS } from './balanceTools';
import { SLACK_APPS_READ_TOOLS } from './slackAppsTools';
import { SLACK_APP_UPDATE_WRITE_TOOLS } from './slackAppUpdateTools';
import { OUTAGE_READ_TOOLS } from './outageTools';
import { SERVICE_READ_TOOLS, SERVICE_WRITE_TOOLS } from './serviceTools';
import { VFARM_VERIFY_WRITE_TOOLS } from './vfarmVerifyTools';
import { CODE_CHECK_READ_TOOLS, CODE_CHECK_WRITE_TOOLS } from './codeCheckTools';
import { REVIEW_CARD_WRITE_TOOLS } from './reviewCardTools';
import { PAY_NOTE_WRITE_TOOLS } from './payNoteTools';
import { PAY_HOLD_WRITE_TOOLS } from './payHoldTools';
import { POSTING_GUARD_READ_TOOLS } from './postingGuardTools';
import { PAY_EXPENSE_WRITE_TOOLS } from './payExpenseTools';
import { CODEX_GAP_WRITE_TOOLS } from './codexGapTools';
import { ACCEPTANCE_CHECK_WRITE_TOOLS } from './acceptanceCheckTools';
import { INCOME_BOARD_READ_TOOLS, INCOME_BOARD_WRITE_TOOLS } from './incomeBoardTools';
import { HARDWARE_PAY_READ_TOOLS } from './hardwarePayTools';
import { DOCUMENT_CHECK_READ_TOOLS } from './documentCheckTools';
import { APPROVAL_WRITE_TOOLS } from './approvalTools';
import { PROOF_PROMOTION_WRITE_TOOLS } from './proofPromotionTools';
import { APPROVED_GAP_READ_TOOLS, APPROVED_GAP_WRITE_TOOLS } from './approvedGapTools';
import { FILE_ASSET_READ_TOOLS, FILE_ASSET_WRITE_TOOLS } from './fileAssetTools';
import { BIG_MEDIA_READ_TOOLS, BIG_MEDIA_WRITE_TOOLS } from './bigMediaTools';
import { WATCH_PENALTY_READ_TOOLS, WATCH_PENALTY_WRITE_TOOLS } from './watchPenaltyTools';
import { WATCH_LESSON_READ_TOOLS, WATCH_LESSON_WRITE_TOOLS } from './watchLessonTools';
import { EXCUSED_READ_TOOLS, EXCUSED_WRITE_TOOLS } from './excusedSessionTools';
import { findRecords, READABLE_KINDS } from './findRecords';
import * as mirror from '../mirror';
import * as n8n from '../n8n';
import * as quota from '../quota';
import * as sources from '../sources';
import { grepSource, McpError, REPO_ROOT, sourceAvailable, assertSource } from './source';
import { component, dataSources, pageByPath, pageData, pageFiles, pages, pageStructure } from './structure';
import { assertAgentSql, describeTables, DEFAULT_ROWS, MAX_ROWS, runSelect } from './sql';
import { assertKind, diff, RESYNC_ROUTE, SOURCE_OF, status as mirrorStatus } from './inventory';
import * as logs from './logs';
import * as bharagDbWatch from '../bharagDbWatch';

/** What the tools need from the server they are mounted on. */
export interface ToolDeps {
  /**
   * Runs a GET against this server's own /api router — the same function that
   * answers the browser, so `get_page_data` cannot drift from what the page
   * shows. It is the app's fetching code, not a second copy of it.
   */
  dispatch: (pathWithQuery: string) => Promise<{ status: number; body: unknown }>;
  /** The process start, for uptime. */
  startedAt: string;
  /**
   * Which connection the call came in on (2026-09-24): the read URL or the
   * write URL. The write tools read it for the audit line, and the catalogue
   * reads it to decide whether they exist at all.
   */
  /**
   * `page` (2026-09-24): a page action on the Build patterns Candidates tab,
   * which calls the same write handlers as the MCP tools so the guards, the
   * write path and the audit line cannot differ. It never selects a catalogue.
   */
  access: 'read' | 'write' | 'page';
  /**
   * The tools this caller may see and call, or null for the whole catalogue of
   * its access (2026-09-28, plan step 1.4). Set from the agent's own token by
   * the transport, never from anything the caller sends.
   */
  scope?: ReadonlySet<string> | null;
  /** The agent the token belongs to, or null for the shared secret. */
  agent?: string | null;
  /**
   * Set only by this server's own code, never by the transport and never from
   * anything a caller sends (2026-10-06, LOOP-1791233664168-BCYK).
   * `register_path` is candidateActions.register marking its own candidate:
   * the one caller update_record lets set a candidate to Registered.
   */
  internal?: 'register_path';
}

/**
 * The hints MCP defines for a tool, and what this server means by each.
 *
 * **The spec's default for an unannotated tool is "potentially destructive"**,
 * so every tool here carries them, the seven read-only ones included — leaving
 * them off would have a client checkpoint a `SELECT`.
 *
 * They are hints, and they are honest ones, but they are not the enforcement:
 * a client uses them to decide what to auto-run and what to pause on, and the
 * server still refuses what it refuses regardless of what any client believes.
 */
export interface ToolAnnotations {
  title?: string;
  /** Reads and changes nothing. True on every tool but `resync`. */
  readOnlyHint: boolean;
  /** Could destroy or overwrite something a person would miss. */
  destructiveHint?: boolean;
  /** Running it twice leaves the same state as running it once. */
  idempotentHint?: boolean;
  /** Touches a system outside this process — Airtable, BHARAG, n8n. */
  openWorldHint?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
  handler: (args: Record<string, unknown>, deps: ToolDeps) => Promise<unknown>;
}

/** A read of this repo's own files: no database, no network, nothing to undo. */
const READS_SOURCE: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** A read of this process's own database. */
const READS_DB: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** A read that calls out to Airtable, BHARAG or n8n. */
const READS_WORLD: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

/* --------------------------------------------------------------- helpers */

function str(args: Record<string, unknown>, key: string, required = false): string | null {
  const v = args[key];
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (required) throw new McpError('bad_argument', `"${key}" is required and must be a non-empty string.`);
  return null;
}

function num(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new McpError('bad_argument', `"${key}" must be a number.`);
  return n;
}

function bool(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  return v === true || v === 'true';
}

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? 'null');
}

/**
 * What a payload is, when the payload itself is too big to return.
 *
 * Deliberately a description of the shape and nothing else: no sample rows, no
 * "first three of". A fragment of data presented without saying it is a
 * fragment is the thing this whole file is built to avoid, and a shape with the
 * counts on it is enough to decide what to ask for next.
 */
function shapeOf(value: unknown, depth = 0): unknown {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return depth > 2 ? `array(${value.length})` : { array_of: value.length, item_shape: value.length ? shapeOf(value[0], depth + 1) : 'unknown (empty)' };
  }
  if (typeof value === 'object') {
    if (depth > 2) return `object(${Object.keys(value as object).length} keys)`;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = shapeOf(v, depth + 1);
    return out;
  }
  return typeof value;
}

/**
 * One value out of a payload, by dot path. `a.b.0.c` walks objects and arrays.
 *
 * Returns `found` separately from `value`, because a path that is not there and
 * a path whose value is genuinely `null` are different answers and a bare
 * `null` would collapse them. The whole point of this tool set is that it says
 * what it could not find.
 */
function pick(body: unknown, path: string): { found: boolean; value?: unknown } {
  let node: unknown = body;
  for (const step of path.split('.')) {
    if (node === null || node === undefined) return { found: false };
    if (Array.isArray(node)) {
      const i = Number(step);
      if (!Number.isInteger(i) || i < 0 || i >= node.length) return { found: false };
      node = node[i];
      continue;
    }
    if (typeof node !== 'object') return { found: false };
    const obj = node as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(obj, step)) return { found: false };
    node = obj[step];
  }
  return { found: true, value: node };
}

/* ----------------------------------------------------------------- tools */

const listPages: ToolDefinition = {
  name: 'list_pages',
  description:
    'Every route this dashboard serves: the path, the page title, the file that implements it, and a one-line description of what the page is for. Read out of the router (src/App.tsx), the sidebar (src/components/Layout.tsx) and each page’s own PageHeader, falling back to that page’s section in CLAUDE.md. Never a hand-written list. Where there is no description in source, the field is null and says so rather than being filled in.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { ...READS_SOURCE, title: 'List the routes this dashboard serves' },
  handler: async () => {
    assertSource();
    const all = pages();
    return {
      repo_root: REPO_ROOT,
      routes: all.length,
      pages: all,
      derivation:
        'Routes from the <Route> elements in src/App.tsx, with each element resolved through its import to the file that implements it. Sidebar label and group from the GROUPS array in src/components/Layout.tsx. Title and description from the page’s own <PageHeader title subtitle>; where a page has no subtitle, the description is the first sentence of that page’s section in CLAUDE.md, and the source of each is named beside it.',
    };
  },
};

const getPageStructure: ToolDefinition = {
  name: 'get_page_structure',
  description:
    'One page’s panel layout, in order: every component it renders, nested as written, each with the file it is declared in, the props that change what it shows, and the data expressions those props name. This is read by scanning the page’s own JSX, so it cannot drift from the page. Components this repo owns are opened up in place; a component passed in as a prop is listed under in_props. Raise expand_depth to go deeper, or call get_component for one part in full.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The route, as list_pages gives it — "/engine-health", "/" for the Overview.' },
      expand_depth: { type: 'number', description: 'How many levels of this repo’s own components to open up in place. Default 2, maximum 4.' },
      max_nodes: { type: 'number', description: 'Node budget for the answer. Default 400, maximum 1200. A cut answer says it was cut.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  annotations: { ...READS_SOURCE, title: 'One page’s panel layout' },
  handler: async (args) => {
    assertSource();
    return pageStructure(str(args, 'path', true)!, { expand_depth: num(args, 'expand_depth'), max_nodes: num(args, 'max_nodes') });
  },
};

const getComponent: ToolDefinition = {
  name: 'get_component',
  description:
    'The full source of one named component or function, with the doc comment above it and the file and lines it occupies. If the name is declared in more than one file the call fails and names every candidate, because two components with the same name do different things and picking one would be a guess.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The component or function name, e.g. "LaneView", "PageHeader".' },
      file: { type: 'string', description: 'Repo-relative file, when the name is declared in more than one place.' },
    },
    required: ['name'],
    additionalProperties: false,
  },
  annotations: { ...READS_SOURCE, title: 'The source of one component' },
  handler: async (args) => {
    assertSource();
    return component(str(args, 'name', true)!, str(args, 'file'));
  },
};

const searchSource: ToolDefinition = {
  name: 'search_source',
  description:
    'Search the repository’s source for a string or a regular expression. Returns the file, the line number, the matching line and a couple of lines either side. Results are paged: the answer says the total and how to ask for the next page. node_modules, dist and server-dist are never searched.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'A literal string, or a regular expression when regex is true.' },
      glob: { type: 'string', description: 'Limit to matching files, e.g. "src/screens/**" or "**/*.tsx".' },
      regex: { type: 'boolean', description: 'Treat the query as a regular expression. Default false.' },
      case_sensitive: { type: 'boolean', description: 'Default false.' },
      context: { type: 'number', description: 'Lines either side of a hit. Default 2, maximum 10.' },
      limit: { type: 'number', description: 'Hits per page. Default 50, maximum 200.' },
      offset: { type: 'number', description: 'Skip this many hits, for the next page.' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  annotations: { ...READS_SOURCE, title: 'Search the repository' },
  handler: async (args) =>
    grepSource(str(args, 'query', true)!, {
      glob: str(args, 'glob'),
      regex: bool(args, 'regex'),
      case_sensitive: bool(args, 'case_sensitive'),
      context: num(args, 'context'),
      limit: num(args, 'limit'),
      offset: num(args, 'offset'),
    }),
};

const listDataSources: ToolDefinition = {
  name: 'list_data_sources',
  description:
    'Every external source this dashboard reads — each Airtable base and table, the BHARAG incident ledger endpoint per lane, the two n8n endpoints, and its own Postgres — with the credential each needs, whether that credential is set on this service, the engine_* table the rows land in, and which pages consume it. Read from the exported constants in server/src/sources.ts and server/src/mirror.ts as this process holds them.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { ...READS_SOURCE, title: 'Every external source and which pages read it' },
  handler: async () => {
    assertSource();
    return dataSources();
  },
};

/** 120 KB of JSON per answer. Past it a route's payload is described, not sampled. */
const MAX_DATA_BYTES = 120 * 1024;

const getPageData: ToolDefinition = {
  name: 'get_page_data',
  description:
    'The data one page would render right now, as JSON. Each of the page’s own GET routes is run through this server’s /api router — the same code that answers the browser — so this cannot drift from what the page shows. Routes that need a row id (a loop, one Codex entry) are listed as skipped with the reason rather than guessed at. A payload past the size cap is returned as its shape with the cap stated.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The route, as list_pages gives it.' },
      route: { type: 'string', description: 'Fetch only this one /api route of the page’s, e.g. "/api/engine-health".' },
      fields: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Dot paths to return instead of the whole payload — "sessions_owed.n", "oldest_unpaid.builder", "leads.0.email". Most questions want two numbers out of a 6 KB payload, and asking for them by name means the answer is not subject to the size cap at all. A path that is not there is reported as not found rather than as null.',
      },
      max_bytes: { type: 'number', description: `Size cap for the whole answer. Default ${MAX_DATA_BYTES}. Ignored when \`fields\` is given.` },
    },
    required: ['path'],
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'What a page would render right now' },
  handler: async (args, deps) => {
    assertSource();
    const page = pageByPath(str(args, 'path', true)!);
    if (!page.file) throw new McpError('no_source', page.note ?? `No file implements ${page.path}, so there is no data to read for it.`);
    const only = str(args, 'route');
    const cap = Math.max(4096, Math.min(400 * 1024, num(args, 'max_bytes') ?? MAX_DATA_BYTES));

    const wanted = Array.isArray(args.fields) ? (args.fields as unknown[]).filter((f): f is string => typeof f === 'string' && f.trim() !== '').map((f) => f.trim()) : null;

    const routes = pageData(pageFiles(page.file)).api_routes;
    const fetched: { api: string; status: number; bytes: number; data?: unknown; shape?: unknown; note?: string }[] = [];
    const skipped: { api: string; reason: string }[] = [];
    const bodies: { api: string; body: unknown }[] = [];
    let spent = 0;

    for (const r of routes) {
      if (r.method !== 'GET') {
        skipped.push({ api: `${r.method} ${r.path_prefix}`, reason: `Not a read: ${r.name} is a ${r.method}. This tool set has no write tool, so it is never called from here.` });
        continue;
      }
      if (r.parameterised) {
        skipped.push({ api: r.path, reason: `Needs a value filled in (${r.path.slice(r.path_prefix.length)}), so there is no single answer for the page. Ask for one row through the page’s own list route instead.` });
        continue;
      }
      if (only && r.path_prefix !== only && r.path !== only) continue;
      // An agent's read is marked, so the admin gate holds for it (5 Nov 2026).
      const answer = await deps.dispatch(deps.agent ? `${r.path}${r.path.includes('?') ? '&' : '?'}__agent=1` : r.path);
      const bytes = bytesOf(answer.body);
      bodies.push({ api: r.path, body: answer.body });
      // With `fields` the answer is a handful of values, so the byte cap that
      // exists to stop a 40 KB payload landing whole has nothing to guard.
      if (wanted) continue;
      if (spent + bytes > cap) {
        fetched.push({
          api: r.path,
          status: answer.status,
          bytes,
          shape: shapeOf(answer.body),
          note: `Cut: this payload is ${bytes} bytes and the answer’s ${cap}-byte cap was already at ${spent}. Its shape is given instead of its rows — no sample, because a fragment read as the whole is the mistake worth avoiding. Ask for this route alone with route="${r.path}", or raise max_bytes.`,
        });
        continue;
      }
      spent += bytes;
      fetched.push({ api: r.path, status: answer.status, bytes, data: answer.body });
    }

    if (only && !fetched.length) {
      throw new McpError('no_such_route', `${page.path} does not read "${only}". It reads: ${routes.map((r) => `${r.method} ${r.path_prefix}`).join(', ') || 'nothing this tool could resolve'}.`);
    }

    const derivation =
      'Each route was resolved from the src/data functions the page’s files import, then run through this server’s own /api router — the same function that answers the browser, in this process, against the same Postgres.';

    if (wanted) {
      const picked = wanted.map((path) => {
        for (const b of bodies) {
          const hit = pick(b.body, path);
          if (hit.found) return { path, route: b.api, value: hit.value };
        }
        return {
          path,
          route: null,
          found: false,
          note: `No route on this page has "${path}". Call without \`fields\` to see the shape, then ask again.`,
        };
      });
      return {
        path: page.path,
        title: page.title,
        read_at: new Date().toISOString(),
        fields: picked,
        routes_read: bodies.map((b) => b.api),
        skipped,
        derivation: `${derivation} Only the paths asked for are returned, so the size cap does not apply.`,
      };
    }

    return {
      path: page.path,
      title: page.title,
      read_at: new Date().toISOString(),
      fetched,
      skipped,
      bytes: spent,
      cap,
      derivation,
    };
  },
};

/* ---------------------------------------------------------------- health */

interface Probe {
  source: string;
  credential: string;
  configured: boolean;
  reachable: boolean | null;
  ms: number | null;
  detail: string;
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ok: boolean; ms: number; detail: string }> {
  const t0 = Date.now();
  try {
    await fn();
    return { ok: true, ms: Date.now() - t0, detail: 'answered' };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, detail: e instanceof Error ? e.message : String(e) };
  }
}

const getHealth: ToolDefinition = {
  name: 'get_health',
  description:
    'What is deployed and whether each data source answers: the commit and branch Render built, how long this process has been up, and a live probe of Postgres, Airtable, the three BHARAG incident lanes and the n8n API. A source with no credential set is reported as not configured and never as unreachable — and never as healthy, because an unasked source and a healthy one look identical from the outside.',
  inputSchema: {
    type: 'object',
    properties: {
      probe: { type: 'boolean', description: 'Actually call each source. Default true. False reports only what is configured, and calls nothing.' },
    },
    additionalProperties: false,
  },
  annotations: { ...READS_WORLD, title: 'What is deployed, and whether each source answers' },
  handler: async (args, deps) => {
    const doProbe = bool(args, 'probe') ?? true;
    const probes: Probe[] = [];

    const db = databaseIdentity();
    const pg = doProbe && DATABASE_URL ? await timed(() => pgQuery('select 1')) : null;
    probes.push({
      source: db ? `postgres ${db.server_version} at ${db.host}/${db.database}` : 'postgres',
      credential: 'DATABASE_URL',
      configured: Boolean(DATABASE_URL),
      reachable: pg ? pg.ok : null,
      ms: pg?.ms ?? null,
      detail: DATABASE_URL ? (pg ? pg.detail : 'not probed') : 'DATABASE_URL is not set — this server does not start without it, so seeing this means something is very wrong.',
    });

    /**
     * Probed with `probeReachable`, which names no field and reads one record
     * (2026-09-20, the second fix of the day and the right one).
     *
     * This probe called `listRecordIds`, which hardcodes the field
     * `Submission ID` — present on the six builder tables and Layer 0 and
     * nowhere else. Against Build Patterns, whose id field is `pattern_id`,
     * Airtable refused the whole request with
     * `Unknown field name: "Submission ID"` and this probe reported the whole
     * of Airtable as unreachable while the token was working perfectly: 2,244ms
     * to say something false, live at 19:43 UTC. The same call also explains the
     * eight seconds seen on 18 Sep — it pages to the end, so it was walking all
     * 175 Build Patterns records to answer a yes/no question.
     *
     * The first attempt at this fix moved the probe to a table that *does*
     * carry `Submission ID`, which worked and left the trap armed: the field
     * name was still hardcoded, so the next person to repoint the probe would
     * have found it the same way. A liveness probe names no field, and this one
     * cannot break on a table's schema because it asks about no schema.
     */
    /**
     * Retired is its own answer, and deliberately neither of the other two
     * (2026-09-22). Not `reachable: true` — nothing was asked, and claiming
     * health for an unasked source is the exact failure this whole file is
     * written against. Not `reachable: false` either — that reads as a fault
     * and sends somebody to check a credential that is fine. So Airtable is
     * simply not probed, and the line says why in words.
     */
    const atRetired = airtable.retired();
    const atOk = airtable.airtableConfigured();
    const probeTable = sources.PATTERNS;
    const at = doProbe && atOk && !atRetired ? await timed(() => airtable.probeReachable(probeTable.base, probeTable.table, 8000)) : null;
    probes.push({
      source: atRetired
        ? `airtable ${airtable.AIRTABLE_URL} — retired for this engine, not probed`
        : `airtable ${airtable.AIRTABLE_URL} (probed with a one-record read of ${probeTable.label} ${probeTable.base}/${probeTable.table}, naming no field)`,
      credential: 'AIRTABLE_TOKEN',
      configured: atOk,
      reachable: atRetired ? null : at ? at.ok : null,
      ms: at?.ms ?? null,
      detail: atRetired
        ? airtable.RETIRED_REASON
        : atOk
          ? (at ? at.detail : 'not probed')
          : 'AIRTABLE_TOKEN is not set, so nothing edited here reaches Airtable and no page can resync.',
      ...(atRetired ? { retired: true } : {}),
    });

    for (const [lane, envVar] of Object.entries(bharag.LANE_KEY_VARS)) {
      const keyed = bharag.laneConfigured(lane);
      const r = doProbe && keyed ? await timed(() => bharag.openIncidents(lane)) : null;
      probes.push({
        source: `bharag incident ledger — ${lane} (${bharag.BHARAG_URL})`,
        credential: envVar,
        configured: keyed,
        reachable: r ? r.ok : null,
        ms: r?.ms ?? null,
        detail: keyed ? (r ? r.detail : 'not probed') : `${envVar} is not set, so this lane is never read. An unread lane is not a healthy lane.`,
      });
    }

    const nOk = n8n.n8nConfigured();
    const nr = doProbe && nOk ? await timed(() => n8n.workflows(1)) : null;
    probes.push({
      source: `n8n instance API ${n8n.n8nBase()} (probed with GET /workflows)`,
      credential: n8n.N8N_API_VAR,
      configured: nOk,
      reachable: nr ? nr.ok : null,
      ms: nr?.ms ?? null,
      detail: nOk ? (nr ? nr.detail : 'not probed') : `${n8n.N8N_API_VAR} is not set, so no execution is ever read and the Executions page says so rather than reading zero.`,
    });

    // What Render says it built. No guessing: absent means absent.
    const commit = process.env.RENDER_GIT_COMMIT?.trim() || null;
    const branch = process.env.RENDER_GIT_BRANCH?.trim() || null;
    const service = process.env.RENDER_SERVICE_ID?.trim() || null;
    let built: string | null = null;
    try {
      built = new Date(statSync(path.join(REPO_ROOT, 'dist', 'index.html')).mtimeMs).toISOString();
    } catch {
      built = null;
    }
    const upMs = Date.now() - new Date(deps.startedAt).getTime();

    return {
      deployed: {
        commit,
        branch,
        render_service_id: service,
        render_instance_id: process.env.RENDER_INSTANCE_ID?.trim() || null,
        front_end_built_at: built,
        node: process.version,
        note:
          commit
            ? null
            : 'RENDER_GIT_COMMIT is not set in this process, so the deployed commit cannot be read. It is not guessed at from the checkout, which may have moved since the build.',
      },
      process: {
        started_at: deps.startedAt,
        uptime_seconds: Math.round(upMs / 1000),
        uptime: `${Math.floor(upMs / 3_600_000)}h ${Math.floor((upMs % 3_600_000) / 60_000)}m`,
        memory: timers.memory(),
      },
      source_tree_readable: sourceAvailable(),
      probed: doProbe,
      sources: probes,
      // 30 Nov 2026 (V957): BHARAG2's database as the watcher last read it, never probed again here.
      bharag_db: await bharagDbWatch.read().catch((e) => ({ status: 'not_read', headline: `The BHARAG2 database watch could not be read: ${(e as Error).message}` })),
    };
  },
};

/* ------------------------------------------------------- the held data */

const queryPostgres: ToolDefinition = {
  name: 'query_postgres',
  description:
    'Run one read-only SELECT against this dashboard\u2019s own Postgres. Answers anything about the rows this database holds without a tool having to exist for the question. **Bind values as positional parameters** — pass sql "select * from engine_loops where fields->>\'Status\' = $1" with parameters ["Open"] rather than interpolating into the string. Only a single SELECT or WITH \u2026 SELECT is accepted; it runs inside a read-only transaction with a five-second statement timeout, so a write cannot land regardless of the SQL. Rows are capped and the cap is stated when it bites. Use describe_schema first if you are unsure of a column name.',
  inputSchema: {
    type: 'object',
    properties: {
      sql: { type: 'string', description: 'One SELECT, or WITH \u2026 SELECT. Use $1, $2 for values.' },
      parameters: { type: 'array', description: 'Positional parameters bound to $1, $2 \u2026', items: {} },
      row_limit: { type: 'number', description: `Rows to return. Default ${DEFAULT_ROWS}, maximum ${MAX_ROWS}.` },
    },
    required: ['sql'],
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'Read-only SQL against the dashboard database' },
  handler: async (args, deps) => {
    const sql = str(args, 'sql', true)!;
    if (deps.agent) assertAgentSql(sql);
    const params = Array.isArray(args.parameters) ? (args.parameters as unknown[]) : [];
    return runSelect(sql, params, num(args, 'row_limit') ?? DEFAULT_ROWS);
  },
};

const describeSchema: ToolDefinition = {
  name: 'describe_schema',
  description:
    'The real columns, types, indexes and row counts of this database\u2019s tables, read from information_schema rather than from any list in the repository. Both faults found through this server on 20 Sep 2026 were field-name mismatches — a probe asking for a column a table has not got, and a handler reading a field its input never carried — so the cheapest way to see a true name is worth its tokens. Pass a table to narrow it; with no argument it returns every table, which is large.',
  inputSchema: {
    type: 'object',
    properties: { table: { type: 'string', description: 'One table, e.g. "engine_pay_sessions". Omitted returns them all.' } },
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'The database\u2019s real column names' },
  handler: async (args) => describeTables(str(args, 'table')),
};

/* --------------------------------------------------------- the mirrors */

const getMirrorStatus: ToolDefinition = {
  name: 'get_mirror_status',
  description:
    '**Start here when a page looks empty.** For every mirror kind, or one named kind: the engine_* table, its row count, when a row last changed, how many rows arrived from the engine versus from a resync, which Airtable base and table feeds it, and which page button refills it. Each kind carries a one-sentence verdict, because "never read" and "the source really is empty" look identical in a row count and only one of them is a dashboard fault. Reads nothing external — one query per kind. This is the call that would have replaced four on 20 Sep 2026.',
  inputSchema: {
    type: 'object',
    properties: { kind: { type: 'string', description: 'One mirror kind, e.g. "pay_sessions". Omitted returns all eighteen.' } },
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'Has each mirror been filled, and from where' },
  handler: async (args) => {
    const k = str(args, 'kind');
    return mirrorStatus(k ? assertKind(k) : null);
  },
};

const diffSourceVsMirror: ToolDefinition = {
  name: 'diff_source_vs_mirror',
  description:
    'For one mirror kind: the row count in the upstream Airtable table, the count in the engine_* table, the difference, and up to ten record ids present on one side and absent on the other, each side labelled. **This one is slow and costs external calls** — Airtable cannot be asked for record ids alone, so it reads the source tables whole, the same read a resync does. Use get_mirror_status first; come here when the two counts need settling. A source table that could not be read is named with its error and never counted as empty.',
  inputSchema: {
    type: 'object',
    properties: { kind: { type: 'string', description: 'The mirror kind to compare, e.g. "pay_sessions".' } },
    required: ['kind'],
    additionalProperties: false,
  },
  annotations: { ...READS_WORLD, title: 'Compare a source table against its mirror' },
  handler: async (args) => diff(assertKind(str(args, 'kind', true)!)),
};

/* ------------------------------------------------------------- the logs */

const searchLogs: ToolDefinition = {
  name: 'search_logs',
  description:
    'Recent lines this process has logged and requests it has answered, newest first, filtered by route, status class ("2xx", "4xx", "5xx", "errors") and a time window in minutes. The buffer is **in memory only**: it starts empty at every boot and deploy and holds the last few thousand lines, so a window reaching further back is reported as not retained rather than as nothing having happened. Render holds the full log.',
  inputSchema: {
    type: 'object',
    properties: {
      route: { type: 'string', description: 'Substring of the route or the line, e.g. "/api/pay" or "early-access".' },
      status_class: { type: 'string', description: '"2xx", "4xx", "5xx", or "errors" for both of the last two. Requests only.' },
      contains: { type: 'string', description: 'Substring anywhere in the line.' },
      minutes: { type: 'number', description: 'How far back to look. Default 60, maximum 1440.' },
      limit: { type: 'number', description: 'Lines to return. Default 50, maximum 200.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Recent requests and log lines' },
  handler: async (args) =>
    logs.search({
      route: str(args, 'route'),
      status_class: str(args, 'status_class'),
      contains: str(args, 'contains'),
      minutes: num(args, 'minutes'),
      limit: num(args, 'limit'),
    }),
};

/* ------------------------------------------------------------- the copy */

/**
 * One run per resync pass per minute.
 *
 * Keyed on the pass rather than on the kind: pressing Resync on Pay Tracker
 * reads all three of its tables, so asking for `pay_builders` a second later
 * would re-run the same sweep under a different name. In flight is reported as
 * in flight rather than queued — a queue would turn an impatient caller into a
 * pile-up on Airtable's rate limit.
 */
const RESYNC_COOLDOWN_MS = 60_000;
const lastResync = new Map<string, { startedAt: number; finishedAt: number | null }>();

const resyncTool: ToolDefinition = {
  name: 'resync',
  description:
    'Fill a mirror from its source, by running exactly the resync the page\u2019s own button runs. Reports rows before, rows after, rows changed and how long it took. This is the one tool here that is not a read — and it copies rows that already exist from a source this dashboard already reads, so it destroys nothing and needs no confirmation. Several kinds share one pass (the three pay tables are one sweep, as are the three Engine health sources), and the answer names the siblings it also filled. One run per pass per 60 seconds: a second call inside that is refused with how long ago the last one ran, never queued.',
  inputSchema: {
    type: 'object',
    properties: { kind: { type: 'string', description: 'The mirror kind to fill, e.g. "pay_sessions".' } },
    required: ['kind'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Fill a mirror from its source' },
  handler: async (args) => {
    const kind = assertKind(str(args, 'kind', true)!);
    // Retired before anything else: the one tool here that acts must not act on
    // a source the engine no longer depends on (2026-09-22). **Only where that
    // source is Airtable** — incidents come from BHARAG, and refusing them with
    // the rest is how the ledger went unread from 17 Sep.
    if (airtable.retired() && SOURCE_OF[kind].system === 'airtable') throw new McpError('airtable_retired', airtable.RETIRED_REASON);
    const route = RESYNC_ROUTE[kind];
    if (!route) {
      throw new McpError(
        'no_resync',
        `Nothing resyncs "${kind}". It is filled only by the engine posting to /api/engine/${kind}, so an empty table means those posts are not arriving — which is an n8n question, not one this tool can answer. get_mirror_status("${kind}") says what is held.`,
      );
    }

    const held = lastResync.get(route.label);
    const now = Date.now();
    if (held && held.finishedAt === null) {
      throw new McpError('already_running', `"${route.label}" is already running — it started ${Math.round((now - held.startedAt) / 1000)}s ago. Wait for it rather than starting a second sweep of the same tables.`);
    }
    if (held && held.finishedAt !== null && now - held.finishedAt < RESYNC_COOLDOWN_MS) {
      const ago = Math.round((now - held.finishedAt) / 1000);
      throw new McpError(
        'too_soon',
        `"${route.label}" ran ${ago}s ago and the cooldown is ${RESYNC_COOLDOWN_MS / 1000}s. It is refused rather than queued. If the rows still are not there, the gap is upstream — run diff_source_vs_mirror("${kind}") to see whether the source has them at all.`,
      );
    }

    const before = await mirrorStatus(kind);
    lastResync.set(route.label, { startedAt: now, finishedAt: null });
    const t0 = Date.now();
    try {
      const result = await route.run('mcp');
      const after = await mirrorStatus(kind);
      const rowsBefore = before.kinds[0].rows;
      const rowsAfter = after.kinds[0].rows;
      return {
        kind,
        pass: route.label,
        also_fills: route.fills.filter((k) => k !== kind),
        rows_before: rowsBefore,
        rows_after: rowsAfter,
        rows_added: rowsAfter - rowsBefore,
        ms: Date.now() - t0,
        /** The resync's own report: inserted, updated, deleted, refused, per table. */
        resync: result,
        verdict:
          rowsAfter === rowsBefore
            ? `No change: ${rowsBefore} row(s) before and after. Either the mirror was already current, or the source has nothing more — diff_source_vs_mirror("${kind}") is what tells those apart.`
            : `${rowsBefore} → ${rowsAfter} row(s).`,
      };
    } finally {
      lastResync.set(route.label, { startedAt: now, finishedAt: Date.now() });
    }
  },
};

/* -------------------------------------------------------- recovery */

const getRecoveryStatus: ToolDefinition = {
  name: 'get_recovery_status',
  description:
    'The engine recovery watcher (2026-09-23): which open incidents are waiting on a dependency that was down (OpenRouter, Slack, Google, BHARAG), which were passed over and why, what the next five-minute tick would do, the last dependency probe, and the last recovery batch with the outcomes its Slack summary carried. **Calls nothing** — the same plan GET /api/engine/recovery/plan answers, read from what this database holds, plus the last batch. Use it to see whether a waiting failure will be re-run, and why not.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { ...READS_DB, title: 'What the recovery watcher is waiting on, and what it did last' },
  handler: async () => ({ ...(await recovery.plan()), last_batch: await recovery.lastBatch() }),
};

/* --------------------------------------------------------- find_records */

const findRecordsTool: ToolDefinition = {
  name: 'find_records',
  description:
    'One structured read for every writable kind — loops, codex, patterns, pattern_candidates, commercial, rt-jobs, lane_backlog, builder_profiles — plus two read-only kinds: layer0 (parked logs) and channel_tracking (which capture doc each Slack channel writes into now — doc_id — and the one before it — previous_doc_id). Filter on any field (exact, a value or a list; top-level columns builder_id, lane_id, table_id, natural_id, id too), search by words (the Bays router\u2019s own word match: every row gets a match_score 0–1, rows with no word matched are dropped, best first), exclude statuses with status_not ("Closed" is the usual "everything still open"), and order newest, oldest or status_age (In Progress, then Open, oldest first within each). Counts by status, lane and builder are over the whole filtered set, not the page. Loops come back one row per loop_id, the way the Open loops page counts them. An unknown field or a value outside a field\u2019s vocabulary is applied and warned about, never silently dropped. Long field values are cut (at 400 characters in a list, 4,000 for one row) and the answer says so in fields_cut; ask with fields: [names] for the ones you need whole, or full: true for one row whole. Use this instead of query_postgres for anything a kind\u2019s own fields can answer.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: READABLE_KINDS },
      filters: { type: 'object', description: 'Exact match, ANDed: { "lane_tag": "BAYS" }, { "Card ID": "CARD-…" }, { "Status": ["Open", "In Progress"] }. Field names exactly as the rows carry them.' },
      filters_gte: { type: 'object', description: 'At least, compared as text (ISO dates sort correctly): { "Date Raised": "2026-09-23" }, { "updated_at": "2026-09-23T00:00:00Z" }. The REST lookup\u2019s gte. — refused on id.' },
      filters_lte: { type: 'object', description: 'At most, compared as text: { "date": "2026-09-23" }. The REST lookup\u2019s lte. — refused on id.' },
      search: { type: 'string', description: 'Words to look for, e.g. "golden CAD run event provenance". Loops search What, loop_id and lane_tag; other kinds their title field, its companion and their natural id.' },
      status_not: { description: 'A status, or statuses, to leave out — e.g. "Closed".', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      order: { type: 'string', enum: ['newest', 'oldest', 'status_age'], description: 'Default newest; with a search, best match first.' },
      limit: { type: 'number', description: 'Rows to return. Default 20, at most 100.' },
      offset: { type: 'number', description: 'Rows to skip, for the next page.' },
      fields: { description: 'Field names to return whole, e.g. ["Orchestrator Layer2 Review"]. Other long fields are left out; short ones stay so the row is still recognisable.', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      full: { type: 'boolean', description: 'Every field whole. Use with a filter that finds one row; a list with full: true can be very large.' },
    },
    required: ['kind'],
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'Find records of any writable kind' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const out = await findRecords(args);
    await mirror.logWrite({
      endpoint: 'mcp:find_records',
      kind: String(out.kind),
      method: 'MCP',
      key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET',
      outcome: 'read',
      detail: `${JSON.stringify({ filters: args.filters ?? null, gte: args.filters_gte ?? null, lte: args.filters_lte ?? null, search: args.search ?? null, status_not: args.status_not ?? null, order: args.order ?? null }).slice(0, 300)} → ${String(out.returned)} of ${String(out.total)}`,
      ms: Date.now() - t0,
    });
    return out;
  },
};

/**
 * The n8n plan's execution quota, for Bays (2026-09-26, Destiny). Only Bays'
 * allow-list carries it: executions are engine operations, outside Research
 * Twin's and North Star's defined work.
 */
const getExecutionQuota: ToolDefinition = {
  name: 'get_execution_quota',
  description:
    'How much of the n8n Cloud plan\u2019s monthly execution quota this month has used: production runs used out of the quota, the percentage, the cycle start and reset, the last seven days\u2019 pace, where the month is heading and the day the quota runs out if that falls before the reset, and which alert lines (70/85/95/100%) have been crossed and announced. Only production runs count (webhooks, schedules and triggers, chat, automatic retries); manual, sub-workflow and error-workflow runs are free and reported apart. Counted from this dashboard\u2019s copy of n8n executions, so it can trail n8n by one poll. When the quota is reached n8n silently stops every production run \u2014 Bays included.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { ...READS_DB, title: 'The n8n execution quota, this month' },
  handler: async () => quota.usage(),
};

/**
 * The vFarm doctrine, for agents (2026-10-01, Destiny — T0NO). The same read
 * as the key-protected GET /api/engine/media-doctrine: one function, so an
 * agent and the website can never be told different rules.
 */
const readMediaDoctrine: ToolDefinition = {
  name: 'read_media_doctrine',
  description:
    'What BHA may and may not say about vFarm: every claim in the doctrines in force (B93H buyer capabilities, OWLG mechanical/media handoff, TSNR commercial state), resolved to T0NO’s seven fields: maturity_state, claim_state, config_hash, cad_provenance, evidence_publication_status, fail_closed and allowed_use. Filter by doctrine_id, claim_id or maturity (case does not matter). Missing evidence is explicit in fail_closed.reason and never inferred. A claim that is not held has no approved wording. A filter that matches nothing returns a warning naming what is in force, never a silent empty list. evidence carries the evidence rules in force, held in code: Coimbatore data is an agronomy reference only and never cabinet proof, cabinet cycle 1 starts at first flower, and a simulated farm is never the real rack. A claim that rests on the wrong class of evidence is not safe to make, whatever its maturity says.',
  inputSchema: {
    type: 'object',
    properties: {
      doctrine_id: { type: 'string', description: 'One doctrine, e.g. "B93H", "OWLG", "TSNR".' },
      claim_id: { type: 'string', description: 'One claim, e.g. "6.1", "FORM-A", "8.2".' },
      maturity: { type: 'string', description: 'Only claims at this maturity, e.g. "NOT_SAFE_TO_CLAIM".' },
    },
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'What may be said about vFarm, per the doctrine in force' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const s = (v: unknown) => (typeof v === 'string' ? v : null);
    const out = await systemFeeds.doctrineClaims({ doctrine_id: s(args.doctrine_id), claim_id: s(args.claim_id), maturity: s(args.maturity) });
    await mirror.logWrite({
      endpoint: 'mcp:read_media_doctrine',
      kind: 'media_doctrine',
      method: 'MCP',
      key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET',
      outcome: 'read',
      detail: `${JSON.stringify(out.filters).slice(0, 200)} → ${out.counts.claims_returned} of ${out.counts.claims_in_force} claim(s)`,
      ms: Date.now() - t0,
    });
    return out;
  },
};

/** The persisted VRFK decision for one exact doctrine claim and surface. */
const readPublicationDecision: ToolDefinition = {
  name: 'read_publication_decision',
  description:
    'Read the latest persisted VFAM.claim_publication_decision for one exact current doctrine claim and surface. The event is re-checked against current T0NO doctrine: missing, stale or contradictory decisions return needs_evidence and never authorize publication.',
  inputSchema: {
    type: 'object',
    properties: {
      doctrine_id: { type: 'string' },
      claim_id: { type: 'string' },
      surface: { type: 'string', enum: [...publicationDecision.SURFACES] },
    },
    required: ['doctrine_id', 'claim_id', 'surface'],
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'Read a publication decision trace' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const doctrineId = typeof args.doctrine_id === 'string' ? args.doctrine_id : '';
    const claimId = typeof args.claim_id === 'string' ? args.claim_id : '';
    const surface = args.surface as publicationDecision.PublicationSurface;
    if (!publicationDecision.SURFACES.includes(surface)) throw new McpError('bad_argument', `surface must be one of ${publicationDecision.SURFACES.join(', ')}.`);
    const doctrine = await systemFeeds.doctrineClaims({ doctrine_id: doctrineId, claim_id: claimId });
    if (doctrine.claims.length !== 1) throw new McpError('not_found', `Exactly one current doctrine claim must match ${doctrineId}:${claimId}; found ${doctrine.claims.length}.`);
    const out = await publicationDecision.readDecisions(doctrine.claims as publicationDecision.ResolvedClaim[], surface);
    await mirror.logWrite({
      endpoint: 'mcp:read_publication_decision',
      kind: 'engine_events',
      method: 'MCP',
      key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET',
      natural_id: `${doctrineId}:${claimId}:${surface}`,
      outcome: 'read',
      detail: `${out.decisions[0]?.decision ?? 'needs_evidence'} · ${out.decisions[0]?.reason ?? 'no decision'}`,
      ms: Date.now() - t0,
    });
    return out;
  },
};

/** Shared, read-only doctrine-gap aggregation for RT, North Star and Monitoring. */
const readDoctrineGapSummary: ToolDefinition = {
  name: 'read_doctrine_gap_summary',
  description: 'Read canonical doctrine-gap observations from engine.event.v1, grouped by T0NO claim and surface. This is analysis/guidance only: it never changes doctrine, publication decisions, cards or loops.',
  inputSchema: {
    type: 'object',
    properties: { hours: { type: 'number', description: 'Lookback in hours; default 24, capped at 720.' } },
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'Doctrine evidence gaps and recurrence' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const hours = typeof args.hours === 'number' ? args.hours : 24;
    const out = await doctrineGap.summary(hours);
    await mirror.logWrite({ endpoint: 'mcp:read_doctrine_gap_summary', kind: 'engine_events', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: `${out.counts.observations} observation(s), ${out.counts.groups} group(s)`, ms: Date.now() - t0 });
    return out;
  },
};

const readMonitoringTwin: ToolDefinition = {
  name: 'read_monitoring_twin',
  description:
    'The Monitoring Twin’s judgement of every vFarm farm, the same answer the Monitoring Twin page and GET /api/engine/monitoring-twin give: for each farm, whether its feed is arriving, the crop cycle and stage it is in with that stage’s target ranges (a versioned crop profile), uptime over the last 24 h (share of observed time with no device OFFLINE), every device’s state (LIVE ≤90 s, STALE ≤900 s, OFFLINE, NOT_WIRED, NO_FEED, GONE) with its readings checked against the stage targets, and the open and recent INC-VFARM incidents. A device may carry trust: HELD (the sensor is on hold: quote no value from it, its readings say held and its checks have ok: null, neither pass nor fail) or LOW_CONFIDENCE (the sensor is not accurate enough to carry a pass alone: say so with the value). Each farm carries farm_health: vFarm’s own health for the farm (neutral, healthy, warning, critical) with its device counts, as written to the ledger (engine event farm_health_signal, lane GENIE), with that entry’s id and time; asked for farm health, quote this and its time. Each farm lists blind_spots, what this read cannot see: never read a blind spot as healthy. Each farm also carries the twin envelope: farm_id, cabinet_id, config_hash, burn_in_state (not_started, burn_in, passed), worker_health (healthy or unhealthy, vFarm’s alert worker) and retry_envelope (how many incidents are self_healed, retrying, open or manually_resolved; there is no needs_human state, manually_resolved is the human signal); each device carries cabinet_id, config_hash and burn_in_state, and each incident its own retry_envelope. cabinet_id, config_hash and burn_in_state are null with source "not sent by vFarm yet" until vFarm sends them: say not sent, never guess. Simulated farms are marked synthetic: never describe them as the real rack. A device that is not LIVE has no current reading to quote. Each cycle says where day 0 is (day0, day0_means) and which stages are reference_only_stages: stages that happen at the supplier and that the cabinet never runs, so never infer or report them as cabinet stages. evidence carries the rules in force: Coimbatore and crop-profile figures are an agronomy reference and never cabinet proof; a claim about a cabinet needs cabinet_telemetry from a real farm. Research Twin: read this before writing a finding about a vFarm cabinet’s crop stage, timing, uptime or yield. Every farm carries evidence_status (BP-INFRA-002): live, degraded, absent or simulated, which devices may be reported (reportable_devices), an instruction and a fallback sentence. Follow the instruction: a silent feed, a device that is not LIVE or a simulated farm is never reported as a reading, a healthy rack or an empty one. A read that fails answers ok:false, degraded:true with the error: that means the dashboard could not look, never that there is nothing there. From 24 Oct 2026 each farm also carries feed_history (what else vFarm sends, by section: readings, rover runs and stops, frames, automation and drain events, commands, device events, alert history, layout; rows in all and in the last 24 h, and anything the newest snapshot marked truncated, failed or refused) and rover (six readings: heartbeat age, runs against the schedule, run time against its budget, limit hits, stops with no frame, upload backlog; no thresholds are set, and an input vFarm does not send yet says so). For the rows themselves use read_vfarm_history.',
  inputSchema: {
    type: 'object',
    properties: { farm_id: { type: 'string', description: 'Only this farm: its id, or its code or name (matched without case or punctuation, so "vFarm_01" finds Vfarm_01). A name nothing held answers to returns no farm, held_farms, and an evidence_status saying so, never "no real farm".' } },
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'What the Monitoring Twin sees on every vFarm farm' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const id = typeof args.farm_id === 'string' && args.farm_id.trim() ? args.farm_id.trim() : null;
    let out: Awaited<ReturnType<typeof monitoringTwin.monitoringData>>;
    try {
      out = await monitoringTwin.monitoringData();
    } catch (e) {
      // BP-INFRA-002: a failed read is "could not look", raised, never an empty success.
      const error = e instanceof Error ? e.message : String(e);
      await engineEvents.record({ event_type: 'vfarm_read_degraded', subject_id: id ?? 'all_farms', lane: 'VFARM_HARDWARE', actor: `mcp:${deps.access}`, detail: { tool: 'read_monitoring_twin', error } }).catch(() => undefined);
      await mirror.logWrite({ endpoint: 'mcp:read_monitoring_twin', kind: 'monitoring_twin', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'error', detail: error, ms: Date.now() - t0 }).catch(() => undefined);
      return {
        ok: false,
        degraded: true,
        raise: true,
        error,
        instruction: 'The dashboard could not read the Monitoring Twin. This says nothing about the rack: do not report any reading, health, uptime or incident count, and do not say there are none. Say the vFarm read failed and give the error.',
        fallback: 'I could not read the vFarm monitoring data just now, so I cannot say how the rack is doing.',
      };
    }
    // A farm is asked for by id, code or name (D6, 24 Oct 2026): "vFarm_01" is the farm Vfarm_01.
    const match = id ? vfarmEvidence.matchFarms(out.farms, id) : { farms: out.farms, matched_by: null };
    const farms = match.farms.map((f) => ({ ...f, evidence_status: vfarmEvidence.evidenceStatus(f) }));
    const real = farms.filter((f) => !f.synthetic);
    const held = out.farms.map((f) => ({ farm_id: f.farm_id, code: f.code, name: f.name, synthetic: f.synthetic, listed: f.listed }));
    await mirror.logWrite({
      endpoint: 'mcp:read_monitoring_twin',
      kind: 'monitoring_twin',
      method: 'MCP',
      key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET',
      outcome: 'read',
      detail: `${farms.length} farm(s)${id ? ` (farm_id ${id})` : ''}`,
      ms: Date.now() - t0,
    });
    return {
      ok: true,
      ...out,
      farms,
      matched_by: match.matched_by,
      held_farms: held,
      evidence_status: id && farms.length === 0
        ? vfarmEvidence.unknownFarm(id, held)
        : real.length
          ? { degraded: real.some((f) => f.evidence_status.degraded), by_farm: real.map((f) => ({ farm_id: f.farm_id, name: f.name, state: f.evidence_status.state })) }
          : id
            ? { degraded: false, by_farm: [], note: `"${id}" is a simulated farm; read its own evidence_status.` }
            : out.farms.some((f) => !f.synthetic) ? { degraded: true, by_farm: [] } : vfarmEvidence.noRealFarm(),
      warnings: [
        ...(id && farms.length === 0 ? [`No farm has the id, code or name "${id}". Held: ${held.map((f) => `${f.name ?? f.farm_id} (${f.farm_id})`).join(', ') || 'none yet'}.`] : []),
        ...(id && farms.length > 1 ? [`"${id}" matches ${farms.length} farms (${farms.map((f) => f.farm_id).join(', ')}); never merge them: speak for each by its own id.`] : []),
      ],
    };
  },
};

/**
 * Everything vFarm records, as rows (24 Oct 2026, Destiny — D5, migration 91). The Monitoring Twin
 * read summarises it; this returns the rows themselves, for one section at a time.
 */
const HISTORY_LIMIT_MAX = 500;
const readVfarmHistory: ToolDefinition = {
  name: 'read_vfarm_history',
  description:
    'The rows vFarm sends beyond current state, as the dashboard holds them from 24 Oct 2026 (migration 91), one section at a time: readings (every sensor reading, one row per device, metric and reading time), rover_passes (each scheduled rover pass as vFarm summarises it: stops done and planned, distance, photos taken and sent, failed stops, where it ended, needs_manual_check), rover_runs, rover_stops, rover_detections, rover_videos, vision_frames (camera frames: who, where, when; never the image), automation_events (relay, drain and other automation steps), device_commands, device_events, hw_events (hardware events by relay event id, from the vFarm backend), log_excerpts (short API request and nginx error lines, each with its request id), alert_changes (alerts opened and cleared), alert_firings, alert_events (every alert vFarm fired, the only section holding "device silent" alerts, rule_id device_silent: kind device_offline is a device going silent and device_online its return; counts gives the total per rule and kind over every match, so quote it for "how many"), and the setup sent whole every tick: layout_zones, layout_locations, layout_sublocations (room, cabinet, tray/rail/reservoir), rover_schedules, rover_settings, rover_rail_map. Each row is vFarm\'s own row as sent, with farm_id, device_id and at. farm_id is a farm\'s id, code or name ("vFarm_01" finds Vfarm_01); without it, every real (not simulated) farm. since/until bound `at` (ISO). Newest first, `limit` 50 by default and at most 500; `matched` is every row that matched, so a capped answer says how many there are. A section with no rows means vFarm has sent none for it yet, not that nothing happened before 24 Oct: nothing earlier was kept. Simulated farms are only included when named. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      section: { type: 'string', description: 'readings, or one of the history sections named above.' },
      farm_id: { type: 'string', description: 'A farm\'s id, code or name. Omit for every real farm.' },
      since: { type: 'string', description: 'ISO time; rows at or after it.' },
      until: { type: 'string', description: 'ISO time; rows at or before it.' },
      device_id: { type: 'string', description: 'Only this device: its id (rack1_ph) or the name vFarm shows for it (Ph_01).' },
      metric: { type: 'string', description: 'readings only: one metric, e.g. temperature.' },
      rule_id: { type: 'string', description: 'alert_events only: one alert rule, e.g. device_silent.' },
      limit: { type: 'number', description: 'Rows to return, newest first. Default 50, at most 500.' },
      include_gone: { type: 'boolean', description: 'Setup sections: include items vFarm stopped sending (marked gone). Default false.' },
      row_id: { type: 'string', description: 'One row by its own key, e.g. a relay event id (d272cd45-...) in hw_events, or a hw_events row id.' },
      contains: { type: 'string', description: 'Rows whose text holds this (case-insensitive), e.g. a request id c693ee05 or "413" in log_excerpts.' },
    },
    required: ['section'],
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'vFarm history rows: readings, rover, frames, events, alerts, layout' },
  handler: async (args) => {
    const asked = String(args.section ?? '').trim();
    // No history section is called "alerts"; Genie asked for it on 23 Dec 2026 and read its nought as "no alerts".
    const section = asked === 'alerts' ? 'alert_events' : asked;
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(section)) return { ok: false, reason: 'bad_section', message: `"${section}" is not a section name.` };
    const limit = Math.min(HISTORY_LIMIT_MAX, Math.max(1, Math.floor(Number(args.limit) || 50)));
    const held = await pgQuery<{ farm_id: string; code: string | null; name: string | null; synthetic: boolean; unlisted: boolean }>(
      `SELECT farm_id, code, name, coalesce((fields->>'synthetic')::boolean, false) AS synthetic, unlisted_at IS NOT NULL AS unlisted FROM engine_vfarm_farms`,
    );
    const ref = typeof args.farm_id === 'string' && args.farm_id.trim() ? args.farm_id.trim() : null;
    const match = ref ? vfarmEvidence.matchFarms(held.rows, ref) : { farms: held.rows.filter((f) => !f.synthetic), matched_by: null };
    if (ref && !match.farms.length) {
      return { ok: true, section, farms: [], matched: 0, rows: [], evidence_status: vfarmEvidence.unknownFarm(ref, held.rows.map((f) => ({ ...f, listed: !f.unlisted }))) };
    }
    const farmIds = match.farms.map((f) => f.farm_id);
    const iso = (v: unknown) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
    const deviceRef = typeof args.device_id === 'string' && args.device_id.trim() ? args.device_id.trim() : null;
    // 9 Dec 2026: a device may be named as vFarm shows it ("Ph_01") as well as by its id (rack1_ph).
    const device = deviceRef ? vfarmHistory.matchDevice(await vfarmHistory.devicesOf(farmIds), deviceRef) : null;
    if (deviceRef && device && !device.ids.length) {
      return { ok: true, section, farms: match.farms.map((f) => ({ farm_id: f.farm_id, code: f.code, name: f.name })), matched: 0, rows: [],
        note: `No device with the id or name "${deviceRef}" is listed for these farms, so nothing was read. Use the device id or the name vFarm shows (read_monitoring_twin lists both).` };
    }
    const opts = { farm_ids: farmIds, since: iso(args.since), until: iso(args.until), device_id: null, device_ids: device ? device.ids : null, limit };
    const rowId = typeof args.row_id === 'string' && args.row_id.trim() ? args.row_id.trim() : null;
    const contains = typeof args.contains === 'string' && args.contains.trim() ? args.contains.trim().slice(0, 200) : null;
    const events = section === 'alert_events'
      ? await vfarmHistory.readAlertEvents({ ...opts, farm_ids: ref ? farmIds : null, exclude_farm_ids: held.rows.filter((f) => f.synthetic).map((f) => f.farm_id), rule_id: typeof args.rule_id === 'string' && args.rule_id.trim() ? args.rule_id.trim() : null, row_id: rowId, contains })
      : null;
    const res = events ?? (section === 'readings'
      ? await vfarmHistory.readReadings({ ...opts, metric: typeof args.metric === 'string' ? args.metric : null })
      : await vfarmHistory.readRows({ ...opts, section, include_gone: args.include_gone === true, row_id: rowId, contains }));
    const other = res.matched === 0 && !events && !rowId && !contains
      ? await vfarmHistory.elsewhere({ farm_ids: farmIds, section, since: opts.since, until: opts.until, device_ids: opts.device_ids })
      : null;
    const found = other ? Object.entries(other.other_sections_same_window).map(([s, n]) => `${s} (${n})`) : [];
    return {
      ok: true,
      section,
      farms: match.farms.map((f) => ({ farm_id: f.farm_id, code: f.code, name: f.name, synthetic: f.synthetic, listed: !f.unlisted })),
      matched_by: match.matched_by,
      device: device ? { asked: deviceRef, device_ids: device.ids, matched_by: device.matched_by } : null,
      matched: res.matched,
      returned: res.rows.length,
      capped: res.matched > res.rows.length,
      ...(events ? { counts: events.counts } : {}),
      ...(other ? { elsewhere: other } : {}),
      rows: res.rows,
      note: res.matched === 0
        ? events
          ? 'No alert vFarm fired matches this. Check the rule, the dates and the farm before saying none fired.'
          : `No rows held for this section and farm. vFarm sends history from 24 Oct 2026; a section it has not sent yet is empty, which is not the same as nothing having happened.${found.length ? ` Do NOT say vFarm has no rows for this: the same window has rows in ${found.join(', ')}; read those first (relay and drain events are in hw_events).` : ''}${opts.since || opts.until ? ' Times here are UTC; India time is UTC+05:30.' : ''}${/^alert_/.test(section) ? ' The alerts vFarm fired, "device silent" ones included, are in section alert_events.' : ''}`
        : res.matched > res.rows.length
          ? `${res.matched} rows matched; the newest ${res.rows.length} are here. Narrow with since/until or device_id.`
          : null,
    };
  },
};

export const TOOLS: ToolDefinition[] = [
  // The reads, in the order the instructions suggest reaching for them.
  listPages,
  getPageStructure,
  getComponent,
  searchSource,
  listDataSources,
  getPageData,
  getHealth,
  getExecutionQuota,
  getMirrorStatus,
  diffSourceVsMirror,
  queryPostgres,
  describeSchema,
  searchLogs,
  getRecoveryStatus,
  findRecordsTool,
  // 2026-10-01: the vFarm doctrine, the same read as GET /api/engine/media-doctrine (T0NO).
  readMediaDoctrine,
  readPublicationDecision,
  readDoctrineGapSummary,
  // 2026-10-01: the Monitoring Twin's judgement of every vFarm farm.
  readMonitoringTwin,
  // 2026-12-13: the small read for threshold records.
  ...UN9D_READ_TOOLS,
  // 2026-10-24: everything else vFarm records, as rows (D5, migration 91).
  readVfarmHistory,
  // 2026-09-24: what the Bays agent read through n8n tools of its own.
  listN8nWorkflows,
  getN8nWorkflow,
  sweepAirtableNodes,
  readSlackFile,
  readDoc,
  // 2026-10-07: speech to text for a Slack voice note or audio file (834A).
  transcribeSlackAudio,
  // 2026-12-09: what a Slack picture or video shows (97UU, the media reviewer path).
  readSlackMedia,
  // 2026-09-24: North Star's three code tools, off its Tools Router.
  ...NORTH_STAR_TOOLS,
  // 2026-09-28: the weighted lane ranking North Star reads (Jason, #bha-north-star-twin).
  ...LANE_READ_TOOLS,
  ...LOGSTREAM_READ_TOOLS,
  ...CLOSED_EVIDENCE_READ_TOOLS,
  // 2026-10-10: tokens and tool calls per agent, from the ask ledgers.
  ...SPEND_READ_TOOLS,
  // 2026-10-09: the vFarm stage gates and 5-rack offer (7S0O).
  ...VFARM_GATE_READ_TOOLS,
  // 2026-10-14: one SOP's whole text, after a search found it (ZZVU operator playbooks).
  ...SOP_READ_TOOLS,
  ...BUYER_FLOW_READ_TOOLS,
  ...PILOT_STREAM_TOOLS,
  // 2026-10-31: a vFarm farm's entitlement, as vFarm reads it (Jason's contract, 30 Oct).
  ...ENTITLEMENT_READ_TOOLS,
  // 2026-11-28: VFARM_CONFIDENCE_SCORING_V0, a card's score, band and gates (XHRR).
  ...CONFIDENCE_READ_TOOLS,
  // 2026-10-22: the Media Twin post log (H58Q, Jason's SOURCE_TO_TARGET_LOG).
  ...MEDIA_POST_LOG_READ_TOOLS,
  ...MEDIA_POSTS_READ_TOOLS,
  ...CHARGE_GATE_READ_TOOLS,
  // 2026-12-06: BEFG Honest Gate row guard, read only (70X6).
  ...BEFG_GUARD_READ_TOOLS,
  ...ESSENCE_READ_TOOLS,
  // 2026-10-27: engine strain and what each audience is told (7RZT).
  ...STRAIN_READ_TOOLS,
  ...BHARAG_DB_READ_TOOLS,
  ...PROVIDER_READ_TOOLS,
  ...GENIE_BUILDER_READ_TOOLS,
  ...RUN_STATE_READ_TOOLS,
  ...P1_FAILURE_READ_TOOLS,
  ...POSTING_GUARD_READ_TOOLS,
  ...PAST_DUE_READ_TOOLS,
  ...FRICTION_READ_TOOLS,
  ...BUILDER_HARNESS_READ_TOOLS,
  ...SI_READ_TOOLS,
  ...NUDGE_STORE_READ_TOOLS,
  ...CLOSED_LOOP_READ_TOOLS,
  ...LOOP_CLOSURE_READ_TOOLS,
  ...P1_REQUEST_READ_TOOLS,
  ...FINISHABLE_TOOLS,
  ...MILESTONE_READ_TOOLS,
  readApprovalState,
  ...HELP_READ_TOOLS,
  ...OUTSIDE_READ_TOOLS,
  ...OUTSIDE_SOURCE_READ_TOOLS,
  ...SHARED_READ_TOOLS,
  ...EVIDENCE_READ_TOOLS,
  ...REGISTRY_READ_TOOLS,
  // 2026-11-11: the Sovereign Context Layer's reads: where a fact lives, and a record's earlier versions.
  ...TRUE_HOME_READ_TOOLS,
  readDroppedByRuling,
  ...INCOME_BOARD_READ_TOOLS,
  ...HARDWARE_PAY_READ_TOOLS,
  ...DOCUMENT_CHECK_READ_TOOLS,
  ...APPROVED_GAP_READ_TOOLS,
  ...FILE_ASSET_READ_TOOLS,
  ...BIG_MEDIA_READ_TOOLS,
  ...WATCH_PENALTY_READ_TOOLS,
  ...WATCH_LESSON_READ_TOOLS,
  ...EXCUSED_READ_TOOLS,
  ...BALANCE_READ_TOOLS,
  ...SLACK_APPS_READ_TOOLS,
  ...OUTAGE_READ_TOOLS,
  ...SERVICE_READ_TOOLS,
  ...CODE_CHECK_READ_TOOLS,
  // The one that is not a read.
  resyncTool,
];

/**
 * The tools a connection has. A read connection has the reads and `resync`; a
 * write connection has those **plus** the write tools. On a read connection the
 * write tools do not exist — not listed, not callable — which is the point: a
 * tool a client can see is a tool a model will try.
 */
function toolsFor(access: 'read' | 'write'): ToolDefinition[] {
  return access === 'write' ? [...TOOLS, ...WRITE_TOOLS, ...AGREEMENT_WRITE_TOOLS, ...DOC_WRITE_TOOLS, ...SLACK_WRITE_TOOLS, ...NUDGE_OUTSTANDING_WRITE_TOOLS, ...REMINDER_WRITE_TOOLS, ...RESEARCH_TWIN_WRITE_TOOLS, ...CANDIDATE_WRITE_TOOLS, ...LANE_WRITE_TOOLS, ...INCIDENT_WRITE_TOOLS, ...INVENTORY_WRITE_TOOLS, ...VFARM_GATE_WRITE_TOOLS, ...LOOP_WRITE_TOOLS, ...MULTI_LOOP_WRITE_TOOLS, ...CODEX_WRITE_TOOLS, ...LAYER0_WRITE_TOOLS, ...INTAKE2_WRITE_TOOLS, ...LEAD_MOVE_WRITE_TOOLS, ...PILOT_STREAM_WRITE_TOOLS, ...UN9D_WRITE_TOOLS, ...SOP_WRITE_TOOLS, ...SIGNAL_WRITE_TOOLS, ...DECISION_WATCH_WRITE_TOOLS, ...DRAFT_EVAL_WRITE_TOOLS, ...DOCTRINE_DRILL_WRITE_TOOLS, ...SUBMIT_LOG_TEST_WRITE_TOOLS, ...LOGSTREAM_E2E_WRITE_TOOLS, ...SLACK_DELETE_WRITE_TOOLS, ...MEDIA_POST_LOG_WRITE_TOOLS, ...MEDIA_POSTS_WRITE_TOOLS, ...CHARGE_GATE_WRITE_TOOLS, ...CODEX_GAP_WRITE_TOOLS, ...ESSENCE_WRITE_TOOLS, ...HELP_WRITE_TOOLS, ...CODE_CHECK_WRITE_TOOLS, ...REVIEW_CARD_WRITE_TOOLS, ...PAY_NOTE_WRITE_TOOLS, ...PAY_HOLD_WRITE_TOOLS, ...PAY_EXPENSE_WRITE_TOOLS, ...EVIDENCE_WRITE_TOOLS, ...REGISTRY_WRITE_TOOLS, ...ENTITLEMENT_WRITE_TOOLS, ...CODEX_DELETE_WRITE_TOOLS, ...SERVICE_WRITE_TOOLS, ...COMP_SNAPSHOT_WRITE_TOOLS, ...ACCEPTANCE_CHECK_WRITE_TOOLS, ...SLACK_APP_UPDATE_WRITE_TOOLS, ...SHARED_WRITE_TOOLS, ...OUTSIDE_SOURCE_WRITE_TOOLS, ...GENIE_ASK_WRITE_TOOLS, ...INCOME_BOARD_WRITE_TOOLS, ...GENIE_BUILDER_WRITE_TOOLS, ...WATCH_PENALTY_WRITE_TOOLS, ...WATCH_LESSON_WRITE_TOOLS, ...EXCUSED_WRITE_TOOLS, ...APPROVAL_WRITE_TOOLS, ...PROOF_PROMOTION_WRITE_TOOLS, ...APPROVED_GAP_WRITE_TOOLS, ...FILE_ASSET_WRITE_TOOLS, ...BIG_MEDIA_WRITE_TOOLS, ...SIT_WRITE_TOOLS, ...RUN_STATE_WRITE_TOOLS, ...P1_FAILURE_WRITE_TOOLS, ...PAST_DUE_WRITE_TOOLS, ...P1_DEBRIEF_WRITE_TOOLS, ...FRICTION_WRITE_TOOLS, ...SI_WRITE_TOOLS, ...NUDGE_STORE_WRITE_TOOLS, ...CLOSED_LOOP_WRITE_TOOLS, ...LOOP_CLOSURE_WRITE_TOOLS, ...P1_REQUEST_WRITE_TOOLS, ...SAFETY_BAR_WRITE_TOOLS, ...BUILDER_HARNESS_WRITE_TOOLS, ...MILESTONE_WRITE_TOOLS, applyApprovalCommand, ...STRIPE_REPLAY_WRITE_TOOLS, ...VFARM_VERIFY_WRITE_TOOLS] : TOOLS;
}

/**
 * The names of the tools only the write connection has (2 Oct 2026): the
 * agent inventory classes an MCP tool as a write by this list, so the
 * classification is this server's own registry rather than a second copy.
 * `resync` is on the read connection and is not a write by this measure.
 */
export function mcpWriteToolNames(): string[] {
  const reads = new Set(TOOLS.map((t) => t.name));
  // A write-connection tool that declares itself read-only (list_writable_kinds)
  // is not a write: the tool's own annotation is the registry's statement.
  return toolsFor('write')
    .filter((t) => !reads.has(t.name) && t.annotations?.readOnlyHint !== true)
    .map((t) => t.name);
}

export function toolByName(name: string, access: 'read' | 'write' = 'read'): ToolDefinition | null {
  return toolsFor(access).find((t) => t.name === name) ?? null;
}

/**
 * How an approved request is run (2026-10-04, 8185): the gated tool's own
 * handler, on the write connection, so the checks, the action and the audit
 * line are exactly an MCP call's. Only the gated tools can be run this
 * way, whatever a stored row says.
 */
approvals.setExecutor(async (tool, args) => {
  if (!approvals.GATED_TOOLS.includes(tool) && !approvals.DESTINATION_GATED_TOOLS.includes(tool) && !approvals.PROTECTED_GATED_TOOLS.includes(tool)) return { ok: false, reason: 'not_a_gated_tool', message: `${tool} is not an action that runs on approval.` };
  const t = toolByName(tool, 'write');
  if (!t) return { ok: false, reason: 'no_such_tool', message: `${tool} is not registered on the write connection.` };
  return (await t.handler(args, { access: 'write', startedAt: new Date().toISOString(), dispatch: async () => ({ status: 404, body: null }), agent: currentAgent() })) as Record<string, unknown>;
});

/**
 * The preview for Genie's one-card flow (30 Nov 2026): is this call a change to a protected record, and what
 * would change? Worked out from the tool's own dry run, so it is exactly the change the call would make. Only
 * update_record and archive_record are previewed; every other call keeps the engine's own card.
 */
genieApprovals.setProtectedPreview(async (tool, args) => {
  if (tool !== 'update_record' && tool !== 'archive_record') return null;
  const t = toolByName(tool, 'write');
  if (!t) return null;
  const dry = (await t.handler({ ...args, dry_run: true }, { access: 'write', startedAt: new Date().toISOString(), dispatch: async () => ({ status: 404, body: null }), agent: 'genie' })) as Record<string, unknown>;
  if (dry.ok !== true || dry.id === undefined) return null;
  const kind = String(args.kind ?? '');
  const row = await mirror.readRow(kind as mirror.MirrorKind, String(dry.id));
  if (!row) return null;
  const change = ((tool === 'update_record' ? dry.would_merge : dry.would_set) ?? {}) as Record<string, unknown>;
  const key = String(row.natural_id ?? row.id);
  const why = protectedRecords.protectedReason(kind, key, row.fields ?? {}, change);
  if (!why) return null;
  const lines = protectedRecords.diffLines(row.fields ?? {}, change);
  if (!lines.length && tool !== 'archive_record') return null;
  return { held_because: why, target: `${kind} ${key}`, lines: tool === 'archive_record' && !lines.length ? ['archive the record'] : lines };
});

/**
 * The catalogue as `tools/list` returns it: no handlers, just the contract.
 *
 * The annotations go out with it. The spec's default for a tool without them is
 * "potentially destructive", so a client seeing this list unannotated would
 * offer to checkpoint before a `SELECT`.
 */
export function toolCatalogue(access: 'read' | 'write' = 'read'): { name: string; description: string; inputSchema: Record<string, unknown>; annotations: ToolAnnotations }[] {
  return toolsFor(access).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
}

/** Kept honest in one place: the source tree is what every structure tool needs. */
export function sourceWarning(): string | null {
  return sourceAvailable() ? null : `The source tree is not readable from ${REPO_ROOT}, so list_pages, get_page_structure, get_component, search_source and list_data_sources will all fail. get_health and get_page_data still work.`;
}
