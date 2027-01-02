/**
 * The dashboard server. One Node process, one dependency: `pg`.
 *
 *   /api/*   JSON, behind the session cookie (only /api/auth/*, /api/health
 *            and, with their own key, /api/engine/* and /api/inbound/* are open)
 *   /*       the built front end from dist/, with the SPA fallback
 *
 * Secrets live in this process's environment and never reach the browser:
 * the login credential, the session signing key, the Ask Bays API key, the
 * engine's inbound key and DATABASE_URL. There is no Airtable token any more —
 * step 3 of the migration (2026-09-13) removed the last Airtable read path.
 *
 * `pg` (2026-09-12, on Destiny's instruction) is the one dependency past Node
 * itself. Until then the store was SQLite through node:sqlite, under a
 * DATA_DIR that Render wipes on every deploy and every spin-down; the state is
 * in Postgres now and there is no other store to fall back to. The process
 * refuses to start without it — see boot() at the bottom of this file.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { authConfigured, login, logout, readSession, sessionInfo, sessionSecretConfigured } from './auth';
import { databaseIdentity } from './db';
import { migrate, MIGRATION_COUNT } from './migrations';
import * as buildUsedRule from './buildUsed';
import * as engineWriteMod from './engineWrite';
import { assertDatabase, closePool, DATABASE_URL, query, withTransaction, type Queryable } from './pg';
import * as engine from './engine';
import * as store from './store';
import * as registry from './registry';
import * as airtable_ from './airtable';
import { LOOPS_BASE_ID, OPEN_LOOPS_BASE_VAR, RETIRED_VAR, SUBMISSIONS_BASE_FROM_ENV, SUBMISSIONS_BASE_ID, SUBMISSIONS_BASE_VAR, WRITEBACK_VAR, airtableConfigured, retired as airtableRetired, writebackEnabled as airtableWritebackEnabled } from './airtable';
import { IMPORT_GROUPS, finalImport as runFinalImport, isImportGroup } from './finalImport';
import * as codex from './codex';
import * as un9d from './un9d';
import * as codexReject from './codexReject';
import * as layer0Void from './layer0Void';
import * as codexSelfHeal from './codexSelfHeal';
import * as codexRunFields from './codexRunFields';
import * as writeTools from './mcp/writeTools';
import * as loops from './loops';
import * as mirror from './mirror';
import * as confidenceScore from './confidenceScore';
import * as engineWrite from './engineWrite';
import * as events from './events';
import { shared, cached, forget } from './singleFlight';

/** How old an engine-health read may be before it is read again (15 Dec 2026). */
const EH_TTL_MS = 15_000;
import * as paySync from './paySync';
import * as sameDay from './sameDay';
import * as executions from './executions';
import * as health from './health';
import * as selfHealing from './selfHealing';
import * as engineStrain from './engineStrain';
import * as providers from './providers';
import * as healthReport from './healthReport';
import * as repairs from './repairs';
import * as doctrineDrillTools from './mcp/doctrineDrillTools';
import * as slackAppUpdateTools from './mcp/slackAppUpdateTools';
import * as submitLogTestTools from './mcp/submitLogTestTools';
import * as logstreamE2eTools from './mcp/logstreamE2eTools';
import * as un9dTools from './mcp/un9dTools';
import * as leadMoveTools from './mcp/leadMoveTools';
import * as stripeReplayTools from './mcp/stripeReplayTools';
import * as loopTools from './mcp/loopTools';
import * as nudgeTools from './mcp/nudgeTools';
import * as slackDeleteTools from './mcp/slackDeleteTools';
import * as recovery from './recovery';
import * as scorecard from './scorecard';
import * as pay from './pay';
import * as bharag from './bharag';
import { monthly } from './monthly';
import { isStatKind, stats } from './stats';
import { N8N_API_VAR, n8nBase, n8nConfigured } from './n8n';
import * as n8n from './n8n';
import * as fallbackFailures from './fallbackFailures';
import { N8N_MCP_VAR, n8nMcpConfigured, n8nMcpUrl } from './n8nMcp';
import * as slack from './slack';
import * as google from './google';
import { handleMcp, mcpConfigured, mcpMountPath, mcpWriteConfigured, agentTokensConfigured, MCP_SECRET_VAR, MCP_WRITE_TOKEN_VAR, MCP_ONE_URL } from './mcp';
import * as mcpLogs from './mcp/logs';
import * as adminAuth from './adminAuth';
import * as agreements from './agreements';
import * as compSnapshot from './compSnapshot';
import * as incomeBoard from './incomeBoard';
import * as watchPenalty from './watchPenalty';
import * as knowledgeCapture from './knowledgeCapture';
import { extractFileText } from './mcp/docTools';
import { readDocument } from './documentRead';
import * as earlyAccess from './earlyAccess';
import * as stripeLedger from './stripeLedger';
import * as vfarmEntitlement from './vfarmEntitlement';
import * as proposal from './proposal';
import * as agreement from './agreement';
import * as intake2 from './intake2';
import * as pilotStream from './pilotStream';
import * as p1Guards from './p1Guards';
import * as guardWatch from './guardWatch';
import * as p1EmailGate from './p1EmailGate';
import * as intake2Page from './intake2Page';
import * as systemFeeds from './systemFeeds';
import * as genieBuilder from './genieBuilder';
import * as mediaWeekly from './mediaWeekly';
import * as payNote from './payNote';
import * as heldPay from './heldPay';
import * as payCard from './payCard';
import * as narrationAudio from './narrationAudio';
import * as outsideDigest from './outsideDigest';
import * as rssReports from './rssReports';
import * as genieControl from './genieControl';
import * as outsideSources from './outsideSources';
import * as sharedMemory from './sharedMemory';
import * as genieApprovals from './genieApprovals';
import * as reviewCard from './reviewCard';
import * as paySuggest from './paySuggest';
import * as logPrecheck from './logPrecheck';
import * as intentCheck from './intentCheck';
import * as loopConvergence from './loopConvergence';
import * as coolerSweep from './coolerSweep';
import * as stage1Digest from './stage1Digest';
import * as closedEvidence from './closedEvidence';
import * as patternTrust from './patternTrust';
import * as reuseCheck from './reuseCheck';
import * as builderTrailBoot from './builderTrail';
import * as buildGateUpkeep from './buildGate';
import { FORMER_BUILDERS as GATE_FORMER } from './sources';
import { postAsGenie } from './genieSlack';
import * as gateTimers from './timers';
import * as recordCheck from './recordCheck';
import * as mediaRead from './mediaRead';
import * as intentHeal from './intentHeal';
import * as incidentVerify from './incidentVerify';
import * as layer0Notice from './layer0Notice';
import * as baysAsks from './baysAsks';
import * as scheduledRuns from './scheduledRuns';
import * as askTrace from './askTrace';
import * as evalRuns from './evalRuns';
import * as reminderTools from './mcp/reminderTools';
import * as slackTools from './mcp/slackTools';
import * as publishGate from './publishGate';
import * as draftEval from './draftEval';
import * as decisionWatch from './decisionWatch';
import * as watchLessons from './watchLessons';
import * as patternCapture from './patternCapture';
import * as codexGap from './codexGap';
import * as changeAnnounce from './changeAnnounce';
import * as blockerAlerts from './blockerAlerts';
import * as drainNudge from './drainNudge';
import * as cab02Guard from './cab02Guard';
import * as eodReport from './eodReport';
import * as heldPayWatch from './heldPayWatch';
import * as payHold from './payHold';
import * as orderWatch from './orderWatch';
import * as postingGuard from './postingGuard';
import * as pastDueMiss from './pastDueMiss';
import * as pastDueMissTools from './mcp/pastDueMissTools';
import * as proofWatch from './proofWatch';
import * as mediaCardMiss from './mediaCardMiss';
import * as siCardClicks from './selfImprovement/cardClicks';
import * as loopClosure from './loopClosure';
import * as p1Request from './p1Request';
import * as safetyBarShadow from './safetyBarShadow';
import * as builderHarness from './builderHarness';
import * as gbChecks from './gbChecks';
import * as p1NudgeFlow from './p1NudgeFlow';
import * as debrief from './debrief';
import { openImprovementTask } from './mcp/genieBuilderTools';
import * as p1Failure from './p1Failure';
import * as p1Debrief from './p1Debrief';
import * as p1CoverageSweep from './p1CoverageSweep';
import * as codexAlerting from './codexAlerting';
import * as acceptanceCheckTools from './mcp/acceptanceCheckTools';
import * as renewalReminder from './renewalReminder';
import * as skillWatch from './skillWatch';
import * as nudgeRetry from './nudgeRetry';
import * as writeReplay from './writeReplay';
import { realReplayer as heldWriteReplayer } from './mcp/writeReplayRunner';
import * as nudgeSweepJob from './nudgeSweep';
import { realReplayer as nudgeRealReplayer } from './mcp/nudgeTools';
import * as codeCheckWatch from './codeCheckWatch';
import * as sopCheck from './sopCheck';
import * as approvedGaps from './approvedGaps';
import * as fileAssets from './fileAssets';
import * as bigMedia from './bigMedia';
import * as mediaIntake from './mediaIntake';
import * as watchSupervisor from './watchSupervisor';
import * as codeCheckTools from './mcp/codeCheckTools';
import * as codeCheckDraft from './codeCheckDraft';
import * as serviceReads from './serviceReads';
import * as prFiles from './prFiles';
import * as sops from './sops';
import { toolByName as mcpToolByName } from './mcp/tools';
import { callerStore } from './mcp/caller';
import * as dataGovernance from './dataGovernance';
import * as monitoringTwin from './monitoringTwin';
import * as monitoringWindows from './monitoringWindows';
import * as heroBay from './heroBay';
import * as qualityAlert from './qualityAlert';
import * as logstream from './logstream';
import * as researchSignals from './researchSignals';
import * as vfarmCustomerEvents from './vfarmCustomerEvents';
import * as creditOut from './creditOut';
import * as bharagDbWatch from './bharagDbWatch';
import * as mediaLog from './mediaLog';
import * as apifyUsage from './apifyUsage';
import * as genieSkipWarn from './genieSkipWarn';
import * as modelSpend from './modelSpend';
import * as doctrineConsumer from './doctrineConsumer';
import * as engineEvents from './engineEvents';
import * as vfarmGates from './vfarmGates';
import * as vfarmGateAuto from './vfarmGateAuto';
import * as mediaPostLog from './mediaPostLog';
import * as mediaPosts from './mediaPosts';
import * as mediaMeasure from './mediaMeasure';
import * as helpPages from './helpPages';
import * as cstHelp from './cstHelp';
import * as cstFarmStatus from './cstFarmStatus';
import * as evidence from './evidence';
import * as codeChecks from './codeChecks';
import * as publicationDecision from './publicationDecision';
import * as doctrineGap from './doctrineGap';
import * as approvals from './approvals';
import * as typedApproval from './typedApproval';
import * as agentInventory from './agentInventory';
import * as slackApps from './slackApps';
import * as candidateActions from './candidateActions';
import * as patternDraft from './patternDraft';
import * as codeReview from './codeReview';
import * as changeContext from './changeContext';
import * as changeRecord from './changeRecord';
import type { Freshness, NewLoop, RecordKind, ServerStatus } from '../../src/data/types';
import { INTAKE2_FILE_MAX_BYTES } from '../../src/data/intake2';

/**
 * Inbound writes from n8n carry this key in x-dashboard-key. Same pattern as
 * ASK_BAYS_API_KEY but the other way round: n8n proves itself to us. Held in
 * this process only. Since step 3 of the migration these tables are where the
 * rows on the pages come from, so a push here is the record, not a copy of one.
 */
const INBOUND_KEY = process.env.DASHBOARD_INBOUND_KEY || null;

/** Every kind's row count and age, for /api/status and for the line each page prints. */
async function freshnessAll(): Promise<Record<RecordKind, Freshness>> {
  const pairs = await Promise.all(store.KINDS.map(async (k) => [k, await store.freshness(k)] as const));
  return Object.fromEntries(pairs) as Record<RecordKind, Freshness>;
}


/**
 * `fields_b64` on an engine POST or PATCH (16 Oct 2026, Destiny —
 * LOOP-1792141106249-FZX3). Render's edge filter refuses a request whose body
 * reads like a shell command before it reaches this server, so a Codex log that
 * quoted one (Submit Actions run 39814) could not be saved. The same answer as
 * the guard's `content_b64`: the caller may send `fields` as base64 of its JSON,
 * which the filter does not read. Decoded here, checked to be an object, and put
 * back as `fields`, so everything after this line is the ordinary path. Sending
 * both is refused: two statements of one record would have to disagree somewhere.
 */
/** A file-record call on an engine route: a refusal is the status its rule names, with nothing written. */
async function assetCall(run: () => Promise<{ written: boolean; message: string } & Record<string, unknown>>): Promise<Record<string, unknown>> {
  try {
    const r = await run();
    return { ...r, inserted: 0, updated: r.written ? 1 : 0, unchanged: r.written ? 0 : 1 };
  } catch (e) {
    if (e instanceof fileAssets.AssetError) throw new systemFeeds.FeedError(e.status, `${e.reason}: ${e.message}`);
    throw e;
  }
}

/** A big-media call on an engine route: a refusal is the status its rule names, with nothing written. */
async function bigMediaCall(run: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  try {
    const r = await run();
    return { ...r, inserted: 0, updated: 1, unchanged: 0 };
  } catch (e) {
    if (e instanceof bigMedia.BigMediaError) throw new systemFeeds.FeedError(e.status, `${e.reason}: ${e.message}`);
    throw e;
  }
}

function decodeFieldsB64(body: Record<string, unknown>): void {
  if (body.fields_b64 === undefined) return;
  if (typeof body.fields_b64 !== 'string' || !body.fields_b64.trim()) {
    throw new HttpError(422, '"fields_b64" must be base64 of the JSON fields object.');
  }
  if (body.fields !== undefined) {
    throw new HttpError(422, 'Send "fields" or "fields_b64", not both.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body.fields_b64, 'base64').toString('utf8'));
  } catch {
    throw new HttpError(422, '"fields_b64" did not decode to JSON. It must be base64 of the UTF-8 JSON of the fields object.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(422, '"fields_b64" must decode to a JSON object of fields.');
  }
  body.fields = parsed;
  delete body.fields_b64;
}

/**
 * `body_b64` on the repair report, then on every engine POST and PATCH (3 Nov 2026, Destiny). A repair report quotes the failed run, and on
 * 3 Nov Render's firewall refused REP-5AFqtZQaeKFFiGqe-63850 three times because of what it quoted, so the
 * record never landed. The whole body may come as base64 of its JSON, which the firewall does not read.
 */
function decodeBodyB64(body: Record<string, unknown>): Record<string, unknown> {
  if (body.body_b64 === undefined) return body;
  if (typeof body.body_b64 !== 'string' || !body.body_b64.trim()) throw new HttpError(422, '"body_b64" must be base64 of the JSON body.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body.body_b64, 'base64').toString('utf8'));
  } catch {
    throw new HttpError(422, '"body_b64" did not decode to JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(422, '"body_b64" must decode to a JSON object.');
  return parsed as Record<string, unknown>;
}

function inboundOk(req: IncomingMessage): boolean {
  if (!INBOUND_KEY) return false;
  const given = req.headers['x-dashboard-key'];
  const v = Array.isArray(given) ? given[0] : given;
  return typeof v === 'string' && v.length === INBOUND_KEY.length && v === INBOUND_KEY;
}

const PORT = Number(process.env.PORT || 8787);
const DIST = path.resolve(process.cwd(), 'dist');
const STARTED_AT = new Date().toISOString();

/* -------------------------------------------------------------- helpers */

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(text);
}

/** The why, evidence and assumptions a close from the page carries (OERU). */
function closeFrom(body: Record<string, unknown>): { why?: string; evidence?: string; assumptions?: string } {
  const t = (v: unknown) => (typeof v === 'string' ? v.slice(0, 4000) : undefined);
  return { why: t(body.close_why), evidence: t(body.close_evidence), assumptions: t(body.close_assumptions) };
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const v = JSON.parse(text) as unknown;
        const obj = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
        // 17 Nov 2026: body_b64 is decoded here for every route, not route by route. The lead stage move
        // (/api/engine/vfarm-leads/stage) and fifteen other engine routes read the plain body, so a call sent
        // as body_b64 reached them as an empty body ("NaN" is not a stage, n8n run 93505).
        try {
          resolve(decodeBodyB64(obj));
        } catch (e) {
          reject(e);
        }
      } catch {
        reject(new HttpError(400, 'The request body was not JSON.'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'The request body could not be read.')));
  });
}

/** A request body as bytes, for the Intake-2 file upload. */
async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `Each file can be up to ${Math.round(limit / 1024 / 1024)} MB.`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => reject(new HttpError(400, 'The request body could not be read.')));
  });
}

function str(v: unknown, max = 4000): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

/* ------------------------------------------------------------------ api */

/**
 * `internal` is only ever true for a call this process made to itself — see
 * dispatchApi below, which is how the MCP server reads a page's data through
 * the same handlers the browser hits. It cannot be set from outside: nothing
 * about a request sets it, and the only caller that passes it is in this file.
 */
async function api(req: IncomingMessage, res: ServerResponse, url: URL, internal = false): Promise<void> {
  const method = req.method ?? 'GET';
  const p = url.pathname.replace(/\/+$/, '') || '/api';
  const q = { lane: engine.parseLane(url.searchParams.get('lane')) };

  // Open routes.
  if (p === '/api/auth/login' && method === 'POST') {
    const body = await readJson(req);
    const email = str(body.email, 320);
    const password = str(body.password, 1024);
    if (!email || !password) return send(res, 400, { ok: false, message: 'Enter an email address and a password.' });
    const r = login(req, res, email, password);
    if (!r.ok) return send(res, r.status, { ok: false, message: r.message });
    return send(res, 200, { ok: true, session: { expires_at: r.expires_at, email: sessionInfo(req).email } });
  }
  if (p === '/api/auth/session' && method === 'GET') {
    const s = sessionInfo(req);
    return send(res, 200, { signed_in: s.signed_in, session: s.signed_in ? { expires_at: s.expires_at, email: s.email } : null });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    logout(req, res);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/health' && method === 'GET') {
    return send(res, 200, { ok: true, started_at: STARTED_AT });
  }
  /**
   * Intake-2's three public calls (14 Oct 2026): the page's state, one file,
   * and the answers. The token in the path is the only credential; a token that
   * opens nothing is a plain 404, whatever the reason.
   */
  const pub2 = p.match(/^\/api\/public\/intake-2\/([A-Za-z0-9_-]{1,80})(\/file|\/report)?$/);
  if (pub2) {
    const token = pub2[1];
    const wrap = async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        if (e instanceof intake2.Intake2Error) return send(res, e.status, { ok: false, reason: e.reason, message: e.message, ...(e.errors ? { errors: e.errors } : {}) });
        throw e;
      }
    };
    if (pub2[2] === '/report') {
      // The page tells us it failed in the buyer's browser (10 Dec 2026: Shibu's submit never reached the server and
      // nothing could say why). Best effort, one event per buyer per hour, never an error back to the page.
      if (method !== 'POST') throw new HttpError(405, 'POST a short error report.');
      return wrap(async () => {
        const body = await readJson(req, 4 * 1024);
        await intake2.reportClientError(token, body, typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null);
        send(res, 200, { ok: true });
      });
    }
    if (pub2[2]) {
      if (method !== 'POST') throw new HttpError(405, 'POST one file.');
      return wrap(async () => {
        const fieldNo = Number(url.searchParams.get('field'));
        let name = 'file';
        try {
          name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'file'));
        } catch {
          /* keep the default */
        }
        const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        const bytes = await readRaw(req, INTAKE2_FILE_MAX_BYTES + 1024);
        const f = await intake2.upload(token, fieldNo, name, mime, bytes);
        send(res, 200, { ok: true, file: { file_id: f.file_id, name: f.name, size: f.size } });
      });
    }
    if (method === 'GET') {
      return wrap(async () => {
        const st = await intake2.pageState(token);
        if (!st) return send(res, 404, { ok: false, reason: 'not_found', message: 'This link is not valid.' });
        send(res, 200, { ok: true, ...st });
      });
    }
    if (method === 'POST') {
      return wrap(async () => {
        const body = await readJson(req, 256 * 1024);
        const r = await intake2.submit(token, body, typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null);
        send(res, 200, r);
      });
    }
    throw new HttpError(405, 'GET the form state or POST the answers.');
  }
  /**
   * Stripe's webhook (17 Oct 2026, D4). Public because Stripe holds no key of ours; the
   * Stripe-Signature over the raw body is the lock, checked before anything is parsed.
   * 200 for stored, duplicate, unmatched and ignored (Stripe stops retrying); 400 for a
   * call that is not Stripe's; 500 when the database fails, so Stripe tries again.
   */
  if (p === '/api/public/stripe/webhook') {
    if (method !== 'POST') throw new HttpError(405, 'POST a Stripe event.');
    const t0 = Date.now();
    const raw = await readRaw(req, 512 * 1024);
    const sigHeader = req.headers['stripe-signature'];
    const v = stripeLedger.verify(raw, Array.isArray(sigHeader) ? sigHeader[0] : sigHeader);
    if (!v.ok) {
      void stripeLedger.refused(v.reason, earlyAccess.clientIp(req));
      void stripeLedger.logCall('rejected', null, `signature: ${v.reason}`, Date.now() - t0);
      return send(res, v.reason === 'not_configured' ? 503 : 400, { ok: false, reason: v.reason });
    }
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    } catch {
      void stripeLedger.logCall('rejected', null, 'signed but not JSON', Date.now() - t0);
      return send(res, 400, { ok: false, reason: 'not_json' });
    }
    if (typeof ev.livemode === 'boolean' && ev.livemode !== (v.mode === 'live')) {
      void stripeLedger.refused('mode_mismatch', earlyAccess.clientIp(req));
      void stripeLedger.logCall('rejected', String(ev.id ?? ''), `livemode ${ev.livemode} verified by the ${v.mode} secret`, Date.now() - t0);
      return send(res, 400, { ok: false, reason: 'mode_mismatch' });
    }
    try {
      const h = await stripeLedger.handle(ev, v.mode);
      void stripeLedger.logCall(h.outcome === 'duplicate' ? 'unchanged' : h.outcome === 'recorded' ? 'inserted' : h.status >= 400 ? 'rejected' : 'unchanged', h.event_id, `${h.outcome}: ${h.detail}`, Date.now() - t0);
      return send(res, h.status, { ok: h.status < 400, outcome: h.outcome, event_id: h.event_id });
    } catch (e) {
      console.error('[stripe] webhook', e);
      void stripeLedger.logCall('error', String(ev.id ?? ''), e instanceof Error ? e.message : String(e), Date.now() - t0);
      return send(res, 500, { ok: false, reason: 'store_failed' });
    }
  }
  // CST's voice agent reads the help pages here (30 Oct 2026). Which key called decides what it
  // sees: the live key only approved pages, the preview key every page marked by stage. cstHelp.ts.
  if (p === '/api/public/cst-help') {
    if (method !== 'GET') throw new HttpError(405, 'GET the help pages.');
    const t0 = Date.now();
    const hk = req.headers['x-cst-help-key'];
    const m = cstHelp.modeFor(Array.isArray(hk) ? hk[0] : hk);
    if (!m.ok) {
      void mirror.logWrite({ endpoint: p, kind: 'help_pages', method, key_label: null, outcome: m.status === 401 ? 'unauthorised' : 'error', detail: m.reason, ms: Date.now() - t0 });
      return send(res, m.status, { ok: false, reason: m.reason });
    }
    const view = cstHelp.agentView(await helpPages.list(), m.mode);
    void mirror.logWrite({ endpoint: p, kind: 'help_pages', method, key_label: cstHelp.KEY_VARS[m.mode], outcome: 'read', detail: `${m.mode}: ${view.pages.length} page(s) — ${view.pages.map((x) => `${x.page_id} ${x.status}`).join(', ') || 'none'}${view.held.length ? `; held: ${view.held.map((x) => x.page_id).join(', ')}` : ''}`, ms: Date.now() - t0 });
    return send(res, 200, { ok: true, ...view }, { 'Cache-Control': 'no-store' });
  }
  // vFarm Assist's farm status on the call line (3 Dec 2026, D5, 9YQU). The same Monitoring Twin read
  // Engine Health shows; the key decides the mode and the caller's own number decides the farm, never the
  // agent (SOP 64a268b0). cstFarmStatus.ts.
  if (p === '/api/public/cst-farm-status') {
    if (method !== 'GET') throw new HttpError(405, 'GET the farm status.');
    const t0 = Date.now();
    const hk = req.headers['x-cst-farm-key'];
    const m = cstFarmStatus.modeFor(Array.isArray(hk) ? hk[0] : hk);
    if (!m.ok) {
      void mirror.logWrite({ endpoint: p, kind: 'cst_farm_status', method, key_label: null, outcome: m.status === 401 ? 'unauthorised' : 'error', detail: m.reason, ms: Date.now() - t0 });
      return send(res, m.status, { ok: false, reason: m.reason });
    }
    const caller = url.searchParams.get('caller_id') ?? undefined;
    // An unmapped caller is answered without any read; a mapped one waits at most READ.wait_ms.
    const ref = cstFarmStatus.mappingFor(m.mode, caller).farm_ref;
    const farms = ref
      ? ((await cstFarmStatus.farmsFor(async () => ({ farms: await monitoringTwin.farmForStatus(ref) }), Date.now, cstFarmStatus.READ.wait_ms, ref).catch((e) => { console.error('[cst-farm-status] monitoring read', e); return null; })) as cstFarmStatus.MonitoredFarm[] | null)
      : [];
    const a = cstFarmStatus.answer(m.mode, caller, farms);
    const masked = cstFarmStatus.e164(caller)?.replace(/\d(?=\d{4})/g, '*') ?? 'none';
    void mirror.logWrite({ endpoint: p, kind: 'cst_farm_status', method, key_label: cstFarmStatus.KEY_VARS[m.mode], outcome: 'read', detail: `${m.mode}: caller ${masked} mapped=${a.caller_mapped}${a.reason ? ` (${a.reason})` : ''}${a.rack ? ` health=${a.rack.health.state} incidents=${a.rack.open_incidents.count}` : ''}`, ms: Date.now() - t0 });
    return send(res, 200, a, { 'Cache-Control': 'no-store' });
  }
  if (p === '/api/public/vfarm-doctrine' && method === 'GET') {
    const origin = earlyAccess.originOf(req);
    const cors = earlyAccess.corsHeaders(origin);
    if (origin && !earlyAccess.originAllowed(origin)) return send(res, 403, { ok: false, message: 'Origin not allowed.' });
    return send(res, 200, systemFeeds.vfarmDoctrineState(await systemFeeds.doctrineClaims()), { 'Cache-Control': 'no-store', ...cors });
  }

  /**
   * The vFarm Early Access form (2026-09-20, on Destiny's instruction).
   *
   * **The one public write route in this application.** It is here, among the
   * open routes and above the cookie guard, because the static site at
   * bhanetwork.org calls it and has no session. Everything past the guard is
   * unchanged; nothing else was opened up to make this work.
   *
   * What it will say back is `{ ok: true }` and a status code, and that is the
   * whole of it: never the stored row, never a count, never whether the address
   * was already on file. It records an expression of interest — no subscriber,
   * payment, entitlement, reservation or delivery state is set, read or implied
   * anywhere in this handler.
   *
   * The order matters. Origin, then method, then rate, then shape, then the
   * write: a refused origin never reaches the body, and a flood is turned away
   * before it costs a database round trip.
   */
  /*
   * SUPERSEDED (2026-09-23): kept, but the site no longer posts here. Form A
   * leads arrive at POST /api/engine/vfarm-leads from Hardik's n8n tracker —
   * see earlyAccess.ts.
   */
  if (p === '/api/public/vfarm-early-access') {
    const origin = earlyAccess.originOf(req);
    const cors = earlyAccess.corsHeaders(origin);

    // The preflight. Answered for an allowed origin and refused for anything
    // else, so a browser on another site never gets as far as the POST.
    if (method === 'OPTIONS') {
      if (!earlyAccess.originAllowed(origin)) {
        console.log(`[early-access] preflight refused for origin ${origin ?? '(none)'}`);
        return send(res, 403, { ok: false, message: 'Origin not allowed.' });
      }
      res.writeHead(204, { 'Content-Length': '0', 'Cache-Control': 'no-store', ...cors });
      res.end();
      return;
    }
    if (method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST, OPTIONS', 'Cache-Control': 'no-store', ...cors });
      res.end(JSON.stringify({ ok: false, message: 'POST a submission.' }));
      return;
    }

    /**
     * An Origin that is present and not on the list is refused outright, not
     * merely left without a CORS header.
     *
     * Said plainly because it is easy to overstate: **CORS is a browser
     * mechanism and cannot be an authorization boundary.** A request with no
     * Origin at all — curl, a server, anything not a browser — is allowed
     * through, because Origin is unauthenticated and refusing its absence would
     * only inconvenience honest callers. What actually protects this route is
     * the validation and the rate limit below, and the fact that it can answer
     * with nothing.
     */
    if (origin && !earlyAccess.originAllowed(origin)) {
      console.log(`[early-access] refused a submission from origin ${origin}`);
      return send(res, 403, { ok: false, message: 'Origin not allowed.' }, cors);
    }

    const ipHash = earlyAccess.hashIp(earlyAccess.clientIp(req));
    const rate = earlyAccess.checkRate(ipHash);
    if (!rate.ok) {
      // The reason is logged, never sent: how close somebody is to a limit is
      // information about the limit.
      console.log(`[early-access] rate limited (${rate.reason})`);
      return send(res, 429, { ok: false, message: 'Too many submissions. Try again later.' }, { ...cors, 'Retry-After': String(rate.retry_after_seconds ?? 600) });
    }

    let submission: earlyAccess.Submission;
    try {
      submission = earlyAccess.readSubmission(await readJson(req, 32 * 1024));
    } catch (e) {
      if (e instanceof earlyAccess.SubmissionError) return send(res, e.status, { ok: false, message: e.message }, cors);
      if (e instanceof HttpError) return send(res, e.status, { ok: false, message: e.message }, cors);
      throw e;
    }

    const ua = req.headers['user-agent'];
    const stored = await earlyAccess.store(submission, ipHash, (Array.isArray(ua) ? ua[0] : ua)?.slice(0, 500) ?? null);
    console.log(`[early-access] stored ${stored.id}${stored.is_repeat_email ? ' (repeat address)' : ''} from ${submission.source_page ?? 'an unstated page'}`);

    /**
     * The notification is started and not awaited. The lead is already stored,
     * and Slack being down is not a reason to hold a browser open or to answer
     * anything other than 201.
     */
    void earlyAccess.notify(stored, submission);

    return send(res, 201, { ok: true }, cors);
  }

  /**
   * The older inbound route, kept working for whatever in n8n still calls it.
   *
   *   POST   /api/inbound/:kind          { id, record: { id, createdTime, fields }, table?, builder?, at? }
   *   PATCH  /api/inbound/:kind/:id      the same, with the id in the path
   *   DELETE /api/inbound/:kind/:id      drop the row
   *
   * It writes to the same mirror tables as /api/engine/:kind below, which is
   * the route to use. The one thing that changed on 13 Sep is that `record`
   * is now required: this server no longer reads Airtable, so a payload that
   * only names a record has nothing to fetch it from and says so.
   */
  const inbound = p.match(/^\/api\/inbound\/(resync\/)?([^/]+)(?:\/([^/]+))?$/);
  if (inbound) {
    if (!INBOUND_KEY) throw new HttpError(503, 'DASHBOARD_INBOUND_KEY is not set on the server, so inbound writes are off.');
    if (!inboundOk(req)) throw new HttpError(401, 'The x-dashboard-key header is missing or wrong.');
    const kind = inbound[2] as RecordKind;
    if (inbound[1]) {
      throw new HttpError(410, 'There is no resync any more: the pages read the engine tables directly, so there is nothing to rebuild them from. Post the record to /api/engine/:kind instead.');
    }
    if (!store.KINDS.includes(kind)) throw new HttpError(404, 'No such record kind.');
    const idInPath = inbound[3] ? decodeURIComponent(inbound[3]) : null;
    try {
      if (method === 'DELETE') {
        if (!idInPath) throw new HttpError(400, 'An id is required.');
        return send(res, 200, { ok: true, removed: await store.removeInbound(kind, idInPath) });
      }
      if (method !== 'POST' && method !== 'PATCH') throw new HttpError(405, 'POST, PATCH or DELETE.');
      const body = await readJson(req, 256 * 1024);
      const record = body.record && typeof body.record === 'object' && !Array.isArray(body.record) ? (body.record as { id: string; createdTime: string; fields: Record<string, unknown> }) : undefined;
      if (record && (typeof record.fields !== 'object' || record.fields === null)) throw new HttpError(400, 'record.fields must be an object.');
      // The id can come from the path, the body, or the record itself — n8n's Airtable node returns the record with its id inside.
      const id = idInPath ?? (str(body.id, 40) || (record ? str(record.id, 40) : ''));
      const builder = str(body.builder, 40);
      const tableFromBuilder = builder ? (kind === 'codex' ? engine.codexTableFor(builder) : engine.loopTableFor(builder)) : null;
      const table = str(body.table, 40) || tableFromBuilder || undefined;
      const result = await store.applyInbound(kind, { id, table, record, at: str(body.at, 40) || undefined });
      return send(res, result.inserted ? 201 : 200, { ok: true, ...result });
    } catch (e) {
      if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  /**
   * The engine's own write surface: n8n POSTs a record here and it lands in
   * the mirror tables (see mirror.ts) — which, since step 3 of the migration,
   * are the tables every page reads. A row that arrives here is on screen on
   * the next request; there is no sync in between and nothing to rebuild.
   *
   * Authenticated by the same DASHBOARD_INBOUND_KEY in the same x-dashboard-key
   * header as /api/inbound above: one service key for the engine, already set
   * on this service and already in n8n's hands. A second key would be a second
   * thing to rotate and a second thing to get wrong.
   *
   * The key is checked here, before the router looks at the kind or reads the
   * body, so an unauthenticated request never reaches a handler.
   */
  /**
   * The one path under `/api/engine` that is NOT the service key's, and it is
   * spelled out here rather than left to be discovered (2026-09-22).
   *
   * `POST /api/engine/final-import/:group` is a button on a page, so it is
   * behind the session cookie like every other resync, and it is handled far
   * below with them. It lives under this prefix because it is the last act of
   * the engine cutover and belongs beside the routes that made it — but a
   * prefix that means "service key" with one exception in it is a trap unless
   * the exception is named where the rule is, which is what this is.
   */
  const FINAL_IMPORT = /^\/api\/engine\/final-import\/([^/]+)$/;
  if ((p === '/api/engine' || p.startsWith('/api/engine/')) && !FINAL_IMPORT.test(p)) {
    const t0 = Date.now();
    const endpoint = p;
    if (!INBOUND_KEY) {
      await mirror.logWrite({ endpoint, kind: '-', method, key_label: null, outcome: 'unauthorised', detail: 'DASHBOARD_INBOUND_KEY is not set on the server' });
      throw new HttpError(503, 'DASHBOARD_INBOUND_KEY is not set on the server, so engine writes are off.');
    }
    if (!inboundOk(req)) {
      // Who called (2026-10-08, Destiny). A refused call used to say only that
      // it was refused, so two keyless GETs on 8 Oct could not be traced from
      // here and had to be read out of Render's request log. The address and
      // user agent are kept on refused calls only: an accepted call is named
      // by its key, and nothing else about a caller is stored.
      const sentKey = req.headers['x-dashboard-key'];
      const ua = String(req.headers['user-agent'] ?? 'no user agent').replace(/[\u0000-\u001f]/g, ' ').slice(0, 160);
      const who = `${sentKey ? 'wrong key sent' : 'no key sent'} · from ${earlyAccess.clientIp(req)} · ${ua}`;
      await mirror.logWrite({ endpoint, kind: '-', method, key_label: null, outcome: 'unauthorised', detail: `missing or wrong x-dashboard-key · ${who}` });
      throw new HttpError(401, 'The x-dashboard-key header is missing or wrong.');
    }

    if (p === '/api/engine/backfill') {
      throw new HttpError(
        410,
        'The backfill is gone with the Airtable client it read through (13 Sep 2026, step 3 of the migration). The engine tables are the record now; post rows to /api/engine/:kind.',
      );
    }

    /**
     * The repair bridge's result (2026-09-20). Not a mirror kind: the row is
     * born of this engine's own repair loop rather than copied out of Airtable,
     * so it has its own table and its own shape.
     *
     * It is here, inside the engine block, so it carries exactly the same
     * authentication as every other engine write — one service key, already in
     * n8n's hands — and lands on the same write log, so a repair that was
     * refused is visible on the Engine writes tab beside everything else.
     *
     * An upsert on the bridge's own `repair_id`: it posts once when a run
     * finishes and n8n retries a failed HTTP node, so the same result arriving
     * twice must update one row rather than add a second.
     */
    /**
     * The bridge reads a workflow's earlier repairs before it diagnoses (30 Sep 2026),
     * and posts back the verdict on a prepared fix once it has been applied.
     */
    if ((p === '/api/engine/repair' || p === '/api/engine/repairs') && method === 'GET') {
      const url = new URL(req.url ?? p, 'http://x');
      const wf = url.searchParams.get('workflow_id');
      if (!wf) throw new HttpError(422, 'workflow_id is required.');
      return send(res, 200, { ok: true, repairs: await repairs.recentFor(wf, Number(url.searchParams.get('limit') ?? 6)) });
    }
    const preparedOutcome = p.match(/^\/api\/engine\/repairs\/([^/]+)\/prepared-outcome$/);
    if (preparedOutcome) {
      if (method !== 'POST') throw new HttpError(405, 'POST only.');
      const body = await readJson(req);
      try {
        const repair = await repairs.preparedOutcome(decodeURIComponent(preparedOutcome[1]), body);
        await mirror.logWrite({ endpoint, kind: 'repairs', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: decodeURIComponent(preparedOutcome[1]), outcome: repair ? 'updated' : 'rejected', detail: `prepared fix ${String(body.state)}`, ms: Date.now() - t0 });
        if (!repair) throw new HttpError(404, 'No such repair.');
        return send(res, 200, { ok: true, repair });
      } catch (e) {
        if (e instanceof repairs.RepairError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
    // Where n8n posted a repair's #bha-self-healing card (20 Oct 2026), so the settle can reply in its thread.
    if (p === '/api/engine/repair/report-link') {
      if (method !== 'POST') throw new HttpError(405, 'POST {repair_id, channel, ts}.');
      const body = await readJson(req, 16 * 1024);
      try {
        const out = await repairs.recordReportLink(body);
        await mirror.logWrite({ endpoint, kind: 'repairs', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: out.repair_id, outcome: 'updated', detail: `report card ${out.report_link.channel}/${out.report_link.ts}`, ms: Date.now() - t0 });
        return send(res, 200, { ok: true, ...out });
      } catch (e) {
        if (e instanceof repairs.RepairError) {
          await mirror.logWrite({ endpoint, kind: 'repairs', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }
    // Restate a settled repair's proof (20 Oct 2026, CODEX-035): the same function as correct_repair_proof.
    if (p === '/api/engine/repair/proof-correction') {
      if (method !== 'POST') throw new HttpError(405, 'POST {repair_id, verified_by, reason, by}.');
      const body = await readJson(req, 64 * 1024);
      try {
        const out = await repairs.correctProof({
          repair_id: String(body.repair_id ?? ''),
          verified_by: Array.isArray(body.verified_by) ? (body.verified_by as never) : [],
          reason: String(body.reason ?? ''),
          by: `engine:${String(body.by ?? 'n8n').slice(0, 80)}`,
          proof_type: typeof body.proof_type === 'string' ? body.proof_type : null,
        });
        await mirror.logWrite({ endpoint, kind: 'repairs', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: out.repair_id, outcome: 'updated', detail: 'proof corrected', ms: Date.now() - t0 });
        return send(res, 200, { ok: true, ...out });
      } catch (e) {
        if (e instanceof repairs.RepairError) {
          await mirror.logWrite({ endpoint, kind: 'repairs', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }
    // The QNDM drill's steps, the same handler as run_doctrine_drill (2026-10-20), for when the
    // connector's tool list has not picked the tool up. Same guards: Destiny or Jason, confirm
    // "DRILL QNDM", drill doctrine only; audited on engine_mcp_writes and logged here.
    if (p === '/api/engine/doctrine-drill') {
      if (method !== 'POST') throw new HttpError(405, 'POST {step, run, label, confirm, requester_user_id}.');
      const body = await readJson(req, 16 * 1024);
      const out = (await doctrineDrillTools.runDoctrineDrillTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; step?: string; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'doctrine_drill', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: 'QNDM-DRILL', outcome: out.ok ? 'updated' : 'rejected', detail: `${String(body.step ?? '')}${out.ok ? '' : `: ${out.reason} ${out.message ?? ''}`}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, out.ok ? 200 : 422, out);
    }
    // update_slack_app's handler (15 Nov 2026), for when the connector's tool list has not picked the tool up.
    // Same guards: Destiny or Jason, a reason, confirm "UPDATE <app_id>" to write; audited on engine_mcp_writes.
    if (p === '/api/engine/slack-app-update') {
      if (method !== 'POST') throw new HttpError(405, 'POST the update_slack_app arguments.');
      const body = decodeBodyB64(await readJson(req, 64 * 1024));
      const out = (await slackAppUpdateTools.updateSlackApp.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; applied?: boolean; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'slack_apps', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: String((body as Record<string, unknown>).app_id ?? ''), outcome: out.ok ? (out.applied ? 'updated' : 'read') : 'rejected', detail: out.message ?? out.reason ?? null });
      return send(res, out.ok ? 200 : 422, out);
    }
    // prepare_code_check's own handler (3 Nov 2026), for when the connector's tool list has not picked the
    // tool up: Claude's connector kept its old list after a refresh. Same guards; audited on engine_mcp_writes.
    if (p === '/api/engine/code-check/prepare') {
      if (method !== 'POST') throw new HttpError(405, 'POST the prepare_code_check arguments.');
      const body = decodeBodyB64(await readJson(req, 256 * 1024));
      const out = (await codeCheckTools.prepareCodeCheck.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'code_checks', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: String((body as Record<string, unknown>).codex_entry_id ?? ''), outcome: out.ok ? 'updated' : 'rejected', detail: out.message ?? out.reason ?? null });
      return send(res, out.ok ? 200 : 422, out);
    }
    // start_code_check's handler, for the same reason as above (4 Nov 2026).
    if (p === '/api/engine/code-check/start') {
      if (method !== 'POST') throw new HttpError(405, 'POST the start_code_check arguments.');
      const body = decodeBodyB64(await readJson(req, 16 * 1024));
      const out = (await codeCheckTools.startCodeCheck.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'code_checks', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: String((body as Record<string, unknown>).codex_entry_id ?? ''), outcome: out.ok ? 'updated' : 'rejected', detail: out.message ?? out.reason ?? null });
      return send(res, out.ok ? 200 : 422, out);
    }
    // One read per service, so a key is proved by a real answer (4 Nov 2026). Says what each answered, never a value.
    if (p === '/api/engine/service-reads/check') {
      if (method !== 'POST') throw new HttpError(405, 'POST with no body.');
      const reads: Array<[serviceReads.Service, string, Record<string, string>]> = [
        ['github', '/repos/bhanetworkgh/bhavfarm/commits', { per_page: '1' }],
        ['github', '/repos/bhanetworkgh/bharag', {}],
        ['render', '/services', { limit: '1' }],
        ['twilio', '/Calls.json', { PageSize: '1' }],
        ['twilio', '/monitor/v1/Alerts', { PageSize: '1' }],
        ['elevenlabs', '/convai/conversations', { page_size: '1' }],
        ['stripe', '/events', { limit: '1' }],
      ];
      const results = [];
      for (const [service, path, q] of reads) {
        const r = await serviceReads.read(service, path, q);
        results.push({ service, path, ok: r.ok === true, status: r.status ?? null, reason: r.reason ?? null, chars: r.total_chars ?? null, message: r.ok === true ? null : r.message ?? null });
      }
      return send(res, 200, { ok: results.every((x) => x.ok), results });
    }
    // The log form's field check, the same handler as test_submit_log (2026-10-21), for when the
    // connector's tool list has not picked the tool up. Same guards: Destiny or Jason, confirm
    // "TEST SUBMIT LOG", a broken submission only; audited on engine_mcp_writes and logged here.
    if (p === '/api/engine/submit-log-test') {
      if (method !== 'POST') throw new HttpError(405, 'POST {case, channel_id, run, confirm, requester_user_id, dry_run}.');
      const body = await readJson(req, 16 * 1024);
      const out = (await submitLogTestTools.testSubmitLogTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string; execution_id?: string | null };
      await mirror.logWrite({ endpoint, kind: 'codex_test', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: out.execution_id ?? null, outcome: out.ok ? 'updated' : 'rejected', detail: `${String(body.case ?? 'swapped')}${out.ok ? ' passed' : `: ${out.reason ?? 'failed'} ${out.message ?? ''}`}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, out.ok ? 200 : 422, out);
    }
    // The LogStream end-to-end test, the same handler as test_logstream_e2e (10 Nov 2026), for when the
    // connector's tool list has not picked the tool up. Same guards; audited on engine_mcp_writes and logged here.
    // delete_slack_messages (10 Nov 2026), the same handler, for when the connector's tool list has not picked it up.
    if (p === '/api/engine/slack-delete') {
      if (method !== 'POST') throw new HttpError(405, 'POST {messages | channel+contains, since_hours, with_replies, confirm, reason, requester_user_id}.');
      const body = decodeBodyB64(await readJson(req, 64 * 1024));
      const out = (await slackDeleteTools.deleteSlackMessagesTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string; deleted_count?: number; found_count?: number };
      await mirror.logWrite({ endpoint, kind: 'slack', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: null, outcome: out.ok ? 'updated' : 'rejected', detail: `${out.deleted_count != null ? `deleted ${out.deleted_count}` : `preview ${out.found_count ?? 0}`}${out.ok ? '' : `: ${out.reason ?? 'failed'} ${out.message ?? ''}`}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // edit_genie_message (30 Nov 2026), the same handler, for when the connector's tool list has not picked it up.
    if (p === '/api/engine/genie-message-edit') {
      if (method !== 'POST') throw new HttpError(405, 'POST {message | channel+ts+thread_ts, edits, confirm, reason, requester_user_id}.');
      const body = decodeBodyB64(await readJson(req, 64 * 1024));
      const out = (await slackDeleteTools.editGenieMessageTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string; link?: string };
      await mirror.logWrite({ endpoint, kind: 'slack', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: out.link ?? null, outcome: out.ok ? 'updated' : 'rejected', detail: `${out.ok ? 'ok' : `${out.reason ?? 'failed'} ${out.message ?? ''}`}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // edit_vfarm_lead (28 Nov 2026), the same handler, for when the connector's tool list has not picked it up.
    if (p === '/api/engine/vfarm-lead-edit') {
      if (method !== 'POST') throw new HttpError(405, 'POST {action, lead, requester_user_id, reason, close_reason | email | waterfall_pct+buyer_pct+source, dry_run}.');
      const body = decodeBodyB64(await readJson(req, 64 * 1024));
      const out = (await leadMoveTools.editVfarmLeadTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: typeof body.lead === 'string' ? body.lead : null, outcome: out.ok ? 'updated' : 'rejected', detail: `${String(body.action)}${out.ok ? '' : `: ${out.reason ?? 'failed'} ${out.message ?? ''}`}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // The past-due miss tools (31 Dec 2026), the same handlers, for when the connector's tool list has not picked them up.
    if (p === '/api/engine/past-due-miss') {
      if (method !== 'POST') throw new HttpError(405, 'POST { op: "log" | "decide" | "read", ...the tool\'s own arguments }.');
      const { op, ...args } = decodeBodyB64(await readJson(req, 16 * 1024)) as Record<string, unknown>;
      const tool = op === 'log' ? pastDueMissTools.logPastDueMiss : op === 'decide' ? pastDueMissTools.decidePastDueMiss : op === 'read' ? pastDueMissTools.readPastDueMisses : null;
      if (!tool) throw new HttpError(422, 'op is log, decide or read.');
      const out = (await tool.handler(args, { access: 'write' } as never)) as { ok: boolean; reason?: string; miss_id?: string };
      await mirror.logWrite({ endpoint, kind: 'past_due_miss', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: out.miss_id ?? (typeof args.miss_id === 'string' ? args.miss_id : null), outcome: !out.ok ? 'rejected' : op === 'read' ? 'read' : 'updated', detail: `${String(op)}${out.ok ? '' : `: ${out.reason ?? 'failed'}`}`, ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // replay_stripe_test_event (9 Dec 2026, the BEFG repeat-200 drill), the same handler, for when the connector's tool list has not picked it up.
    if (p === '/api/engine/stripe-replay') {
      if (method !== 'POST') throw new HttpError(405, 'POST {event_id, requester_user_id, reason, dry_run?}.');
      const body = decodeBodyB64(await readJson(req, 16 * 1024));
      const out = (await stripeReplayTools.replayStripeTestEventTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'stripe', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: typeof body.event_id === 'string' ? body.event_id : null, outcome: out.ok ? 'read' : 'rejected', detail: String(out.message ?? out.reason ?? '').slice(0, 300), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // reassign_loops (29 Nov 2026, S0AD), the same handler, for when the connector's tool list has not picked it up.
    // The tool's own call context is set here, so every row it writes carries via mcp:reassign_loops and the
    // change announcer says the handover once.
    if (p === '/api/engine/reassign-loops') {
      if (method !== 'POST') throw new HttpError(405, 'POST {from_builder, reason, requester_user_id, to_builder?, confirm?}.');
      const body = decodeBodyB64(await readJson(req, 64 * 1024));
      const who = typeof body.requester_user_id === 'string' ? body.requester_user_id : null;
      const out = (await changeContext.run({ actor: who, run_id: changeContext.newRunId('mcp'), via: 'mcp:reassign_loops', handler: null }, () =>
        loopTools.reassignLoopsTool.handler(body as Record<string, unknown>, { access: 'write' } as never))) as { ok: boolean; moved?: number; found?: number; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'loops', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: typeof body.from_builder === 'string' ? body.from_builder : null, outcome: out.ok ? (out.moved ? 'updated' : 'read') : 'rejected', detail: String(out.message ?? out.reason ?? '').slice(0, 300), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // set_nudge_due (1 Jan 2027), the same handler, for when the connector's tool list has not picked it up.
    if (p === '/api/engine/nudge-due') {
      if (method !== 'POST') throw new HttpError(405, 'POST {nudge_id, due_date, source_id, requester_user_id, dry_run?}.');
      const body = decodeBodyB64(await readJson(req, 16 * 1024));
      const out = (await nudgeTools.setNudgeDue.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; dry_run?: boolean; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'nudges', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: typeof body.nudge_id === 'string' ? body.nudge_id : null, outcome: out.ok ? (out.dry_run ? 'read' : 'updated') : 'rejected', detail: String(out.message ?? out.reason ?? '').slice(0, 300), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // A file's text, for Genie (21 Nov 2026, Destiny): Genie downloads a file attached in Slack with its own bot
    // token and sends a PDF's or a Word file's bytes here, so they are read by the one extractor read_slack_file
    // and the evidence store use. Reads only: nothing is stored, and the log line carries the name and size, never the text.
    if (p === '/api/engine/file-text') {
      if (method !== 'POST') throw new HttpError(405, 'POST {name, content_type, bytes_b64}.');
      const body = await readJson(req, 22 * 1024 * 1024);
      const name = String(body.name ?? 'file').slice(0, 200);
      const b64 = typeof body.bytes_b64 === 'string' ? body.bytes_b64 : '';
      if (!b64) throw new HttpError(422, 'bytes_b64 is required: the file, base64.');
      const bytes = Buffer.from(b64, 'base64');
      if (!bytes.length || bytes.length > 15 * 1024 * 1024) throw new HttpError(422, 'The file must be between 1 byte and 15 MB.');
      const ft = await readDocument(bytes, String(body.content_type ?? ''), name);
      await mirror.logWrite({ endpoint, kind: 'file_text', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: null, outcome: 'read', detail: `${name} (${bytes.length} bytes) → ${ft.ok ? `${ft.text.length} chars` : String((ft as Record<string, unknown>).reason)}`.slice(0, 300) });
      if (!ft.ok) return send(res, 200, ft);
      return send(res, 200, { ok: true, outcome: 'extracted', ...ft.extra, bytes: bytes.length, chars: ft.text.length, text: ft.text });
    }
    // The media read, for Genie (9 Dec 2026, Destiny — 97UU): what a picture or video shows. Genie sends a file id
    // (read here with the Bays token) or the bytes it downloaded with its own token. Reads only: nothing is stored,
    // and the log line carries the name, size and how it was read, never the description.
    if (p === '/api/engine/media-read') {
      if (method !== 'POST') throw new HttpError(405, 'POST {file_id, question?} or {name, content_type, bytes_b64, frame_b64?, question?}.');
      const body = await readJson(req, 36 * 1024 * 1024);
      const question = typeof body.question === 'string' ? body.question.slice(0, 300) : null;
      let out: Record<string, unknown>;
      let name = '';
      if (typeof body.file_id === 'string' && body.file_id.trim()) {
        name = body.file_id.trim();
        out = await mediaRead.readSlackMedia(name, question);
      } else {
        name = String(body.name ?? 'file').slice(0, 200);
        const b64 = typeof body.bytes_b64 === 'string' ? body.bytes_b64 : '';
        if (!b64) throw new HttpError(422, 'file_id or bytes_b64 is required.');
        const bytes = Buffer.from(b64, 'base64');
        if (!bytes.length || bytes.length > mediaRead.MEDIA_MAX_BYTES) throw new HttpError(422, `The file must be between 1 byte and ${mediaRead.MEDIA_MAX_BYTES / 1048576} MB.`);
        const frameB64 = typeof body.frame_b64 === 'string' ? body.frame_b64 : '';
        out = await mediaRead.describeBytes({ bytes, content_type: String(body.content_type ?? ''), name, question, frame: frameB64 ? { bytes: Buffer.from(frameB64, 'base64'), content_type: 'image/jpeg' } : null });
      }
      await mirror.logWrite({ endpoint, kind: 'media_read', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: null, outcome: 'read', detail: `${name} → ${out.ok ? String(out.read) : String(out.reason)}`.slice(0, 300), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // The record check, for Genie (21 Nov 2026, Destiny): the ids a file names, looked up before Genie answers
    // about it, so a file's claim about a loop, watch, incident or log is read beside what is on record.
    // Reads only; the log line carries the counts and the ids not held.
    if (p === '/api/engine/record-check') {
      if (method !== 'POST') throw new HttpError(405, 'POST {ids: [LOOP-…, DW-…, INC-…, CODEX-…, EV-…, CAND-…, TASK-…, BP-…]}.');
      const body = decodeBodyB64(await readJson(req, 64 * 1024));
      if (!Array.isArray(body.ids)) throw new HttpError(422, 'ids is required: a list of record ids.');
      const out = await recordCheck.check(body.ids);
      await mirror.logWrite({ endpoint, kind: 'record_check', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: null, outcome: 'read', detail: `${out.checked} checked, ${out.on_record} on record${out.not_on_record.length ? `, not held: ${out.not_on_record.join(', ')}` : ''}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // 11 Dec 2026 (Destiny): a pull request's changed files, whole, for Genie's review_pr_checks (its model could not
    // pass 19 diffs through tools that cut at 40,000 characters). Reads only.
    if (p === '/api/engine/pr-files') {
      if (method !== 'POST') throw new HttpError(405, 'POST {repo, pull_number}.');
      const body = decodeBodyB64(await readJson(req, 4 * 1024));
      const out = await prFiles.readPrFiles(String(body.repo ?? '').trim(), Number(body.pull_number));
      await mirror.logWrite({ endpoint, kind: 'pr_files', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: `${String(body.repo ?? '')}#${String(body.pull_number ?? '')}`, outcome: 'read', detail: out.ok ? `${out.files_returned} of ${out.changed_files} files` : String(out.reason) });
      return send(res, 200, out);
    }
    // 4 Dec 2026 (Destiny): the error handlers ask which backups also failed in a run, because n8n's Error
    // Trigger hands them the primary's error only (execution 131528 blamed Anthropic for an outage of both).
    if (p === '/api/engine/execution-fallbacks') {
      if (method !== 'POST') throw new HttpError(405, 'POST {execution_id}.');
      const body = decodeBodyB64(await readJson(req, 4 * 1024));
      const id = String(body.execution_id ?? '').trim();
      if (!/^\d+$/.test(id)) throw new HttpError(422, 'execution_id is required: the n8n execution id, digits only.');
      const read = await n8n.executionDetailBounded(id, 24 * 1024 * 1024);
      const failures = read.status === 'ok' ? fallbackFailures.findFallbackFailures(read.execution) : [];
      const out = {
        ok: read.status === 'ok',
        execution_id: id,
        read: read.status,
        ...(read.status === 'too_large' ? { bytes: read.bytes } : {}),
        failures,
        sentence: fallbackFailures.sentence(failures),
      };
      await mirror.logWrite({ endpoint, kind: 'n8n', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: id, outcome: 'read', detail: `${read.status}; ${failures.length} backup(s) failed${failures.length ? ': ' + failures.map((f) => f.node).join(', ') : ''}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // run_stress_test (10 Nov 2026, LOOP-1794168643405-SK22), the same handler, for when the connector's tool list has not picked it up.
    if (p === '/api/engine/stress-test') {
      if (method !== 'POST') throw new HttpError(405, 'POST {farm_id, window_minutes, label, record}.');
      const body = decodeBodyB64(await readJson(req, 16 * 1024));
      const out = (await un9dTools.runStressTestTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string; verdict?: string };
      await mirror.logWrite({ endpoint, kind: 'vfarm', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: String(body.farm_id ?? '') || null, outcome: out.ok ? 'updated' : 'rejected', detail: (out.ok ? `stress test ${out.verdict}` : `${out.reason ?? 'failed'} ${out.message ?? ''}`).slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    // check_acceptance_evidence (13 Nov 2026), the same handler, for when the connector's tool list has not picked it up.
    if (p === '/api/engine/acceptance-check') {
      if (method !== 'POST') throw new HttpError(405, 'POST {record, requester_user_id, dry_run}.');
      const body = decodeBodyB64(await readJson(req, 64 * 1024));
      const out = (await acceptanceCheckTools.checkAcceptanceEvidenceTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string; event_id?: number | null; summary?: string };
      await mirror.logWrite({ endpoint, kind: 'acceptance', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: out.event_id != null ? String(out.event_id) : null, outcome: out.ok ? 'inserted' : 'rejected', detail: (out.ok ? String(out.summary ?? '') : `${out.reason ?? 'failed'} ${out.message ?? ''}`).slice(0, 400), ms: Date.now() - t0 });
      return send(res, out.ok ? 200 : 422, out);
    }
    if (p === '/api/engine/logstream-e2e') {
      if (method !== 'POST') throw new HttpError(405, 'POST {step, case, run, channel_id, confirm, requester_user_id, dry_run}.');
      const body = decodeBodyB64(await readJson(req, 16 * 1024));
      const out = (await logstreamE2eTools.testLogstreamE2eTool.handler(body as Record<string, unknown>, { access: 'write' } as never)) as { ok: boolean; reason?: string; message?: string };
      await mirror.logWrite({ endpoint, kind: 'codex_test', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: String(body.run ?? '') || null, outcome: out.ok ? 'updated' : 'rejected', detail: `${String(body.step ?? '')} ${String(body.case ?? '')}${out.ok ? ' ok' : `: ${out.reason ?? 'failed'} ${out.message ?? ''}`}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    if (p === '/api/engine/repair' || p === '/api/engine/repairs') {
      if (method !== 'POST') throw new HttpError(405, 'POST. An upsert on repair_id, so the same result twice updates rather than duplicating.');
      const body = decodeBodyB64(await readJson(req, 4 * 1024 * 1024));
      try {
        const result = await repairs.store(body);
        await mirror.logWrite({
          endpoint,
          kind: 'repairs',
          method,
          key_label: 'DASHBOARD_INBOUND_KEY',
          natural_id: result.repair_id,
          outcome: result.inserted ? 'inserted' : 'updated',
          detail: `repair reported as ${result.outcome}`,
          ms: Date.now() - t0,
        });
        // A failure with no build pattern on record becomes a pattern candidate (15 Oct 2026). Never awaited:
        // the capture cannot fail the bridge's own write, and the sweep picks up anything it misses.
        void patternCapture.fromRepair(result.repair_id);
        // A fix that was awaiting proof has settled (20 Oct 2026): Bays answers in the repair card's thread. Never awaited,
        // so Slack cannot fail the bridge's write; notifySettled records where the notice went.
        if (result.settled) void repairs.notifySettled(result.repair_id).catch((e) => console.error(`repairs: settle notice for ${result.repair_id} failed`, e));
        return send(res, result.inserted ? 201 : 200, { ok: true, repair_id: result.repair_id, outcome: result.outcome, stored: result.inserted ? 'inserted' : 'updated' });
      } catch (e) {
        if (e instanceof repairs.RepairError) {
          await mirror.logWrite({ endpoint, kind: 'repairs', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }

    /**
     * One vFarm Early Access lead from Hardik's Form A tracker (2026-09-23).
     * Not a mirror kind — the row lives in engine_vfarm_leads beside the
     * Early Access tab's own status and notes — so it is handled here, with
     * the same key and the same write log as every other engine write. An
     * upsert on buyer_intake_id. It posts nothing to Slack: the tracker does.
     */
    /**
     * The pay ledger brought into line with every approved session log
     * (2026-09-23). The sync runs on every log write already; this is the
     * backfill, and the thing to run if a write ever reports that its pay row
     * did not land. Safe to repeat: a second run straight after the first
     * reports every session unchanged.
     */
    if (p === '/api/engine/confidence/backfill') {
      if (method !== 'POST') throw new HttpError(405, 'POST to score every commercial card again under the confidence rule. It takes no body.');
      const r = await runConfidenceBackfill('route');
      return send(res, 200, { ok: true, version: confidenceScore.RULE.version, ...r });
    }
    if (p === '/api/engine/pay/reconcile') {
      if (method !== 'POST') throw new HttpError(405, 'POST to bring the pay ledger into line with the session logs. It takes no body.');
      const r = await paySync.reconcile();
      await mirror.logWrite({
        endpoint,
        kind: 'pay_sessions',
        method,
        key_label: 'DASHBOARD_INBOUND_KEY',
        outcome: r.created || r.updated || r.statements_closed ? 'updated' : 'unchanged',
        detail: `reconcile: ${r.checked} checked, ${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged, ${r.statements_closed} statement(s) closed${r.failed.length ? `, ${r.failed.length} failed` : ''}`,
        ms: r.ms,
      });
      return send(res, 200, { ok: r.failed.length === 0, ...r });
    }

    /**
     * Genie and vFarm, pushed as it happens (2026-09-29, Destiny — D3). Each
     * system posts in its own shape with the same key as every engine write;
     * see systemFeeds.ts for the three contracts and docs/contracts/ for what
     * each builder was handed.
     */
    const FEEDS: Record<string, { kind: string; store: (b: Record<string, unknown>) => Promise<Record<string, unknown>>; describe: (r: Record<string, unknown>) => string; hint: string }> = {
      '/api/engine/genie-events': {
        kind: 'genie_events',
        store: async (b) => ({ ...(await systemFeeds.storeGenie(b)) }),
        describe: (r) => `${r.received} event(s): ${r.inserted} new, ${r.updated} updated`,
        hint: "POST one Genie event envelope, or { events: [...] } with at most 200. An upsert on eventId.",
      },
      '/api/engine/vfarm-alerts': {
        kind: 'vfarm_alerts',
        store: async (b) => ({ ...(await systemFeeds.storeVfarmAlert(b)) }),
        describe: (r) => `${r.received} device fire(s): ${r.inserted} new, ${r.updated} updated`,
        hint: 'POST one vfarm.alert.v1 envelope, exactly as vFarm sends it to any alert webhook. An upsert on each device entry\'s event_id.',
      },
      '/api/engine/vfarm-snapshot': {
        kind: 'vfarm_state',
        // The Monitoring Twin judges every snapshot as it lands (2026-10-01), so a
        // sensor going OFFLINE is an incident within a second of vFarm saying so.
        store: async (b) => {
          const r = await systemFeeds.storeVfarmSnapshot(b);
          return { ...r, monitoring_twin: r.dry_run ? null : await monitoringTwin.afterSnapshot() };
        },
        describe: (r) => `snapshot ${r.taken_at}: ${r.farms} farm(s), ${r.devices} device(s), ${r.open_alerts} open alert(s); ${r.devices_gone} device(s) gone, ${r.alerts_closed} alert(s) closed`,
        hint: 'POST one vfarm.snapshot.v1: every farm it covers, their devices and their open alerts.',
      },
      '/api/engine/cst-events': {
        kind: 'cst_turns',
        store: async (b) => ({ ...(await systemFeeds.storeCst(b)) }),
        describe: (r) => `${r.received} event(s) (${r.turns} turn, ${r.deliveries} delivery): ${r.inserted} new, ${r.updated} updated, ${r.unchanged} unchanged`,
        hint: 'POST one cst.event.v1 (event_type cst.turn or cst.delivery), or { events: [...] } with at most 200. An upsert on turn_id.',
      },
      /** Genie Builder interactions, the Logstream record for the genie-slack-n8n rail (2026-11-09, Destiny; genieBuilder.ts). */
      '/api/engine/genie-builder': {
        kind: 'genie_builder',
        store: async (b) => ({ ...(await genieBuilder.store(b)) }),
        describe: (r) => `${r.received} stage message(s): ${r.inserted} new interaction(s), ${r.updated} updated (${(r.interaction_ids as string[] | undefined)?.join(', ') ?? ''})`.slice(0, 400),
        hint: 'POST one genie.builder.interaction.v1 stage message (queued, approval, terminal or review), or { messages: [...] } with at most 50. One row per interaction_id; docs/contracts/genie-builder-interactions.md.',
      },
      /** The Media Twin weekly readiness report (2026-11-09, Destiny; mediaWeekly.ts): the week's facts, read. */
      '/api/engine/media-weekly-facts': {
        kind: 'media_posts',
        store: async (b) => ({ ...(await mediaWeekly.facts(b)) }),
        describe: (r) => `week ${r.from} to ${r.to}: ${(r.days as unknown[]).length} day(s), ${(r.rejects as unknown[]).length} reject(s), ${(r.auto_post_failures as unknown[]).length} failed auto-post(s)`,
        hint: 'POST { from, to } (YYYY-MM-DD). Reads the week; writes nothing.',
      },
      /** ...and logged in the Codex under Destiny's name as a report: straight in, no review, no pay. */
      '/api/engine/media-weekly-log': {
        kind: 'codex',
        store: async (b) => ({ ...(await mediaWeekly.log(b)) }),
        describe: (r) => `${r.dry_run ? 'dry run ' : ''}${r.codex_entry_id}${r.written ? `, row ${r.row_id}, BHARAG ${r.ingested_to_bharag ? 'in' : 'NOT in'}` : ''}`,
        hint: 'POST { from, to, summary_text, dry_run? }. One Codex report per week (Submission ID MTWR-<to>); a repeat updates it.',
      },
      /**
       * Pay notes (2026-11-09, Destiny; Jason's DM 1794237173.152349; payNote.ts). Set by the Approve pop-up
       * through Bays — Submit Actions, released with a proof link, and read for the monthly statement.
       */
      '/api/engine/pay-note': {
        kind: 'pay_sessions',
        store: async (b) => {
          const r = await payNote.set(b, { dry_run: b.dry_run === true });
          return { ...r, inserted: r.action === 'set' ? 1 : 0, updated: r.action === 'correct' ? 1 : 0, unchanged: r.action === 'unchanged' ? 1 : 0 };
        },
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { submission_id or codex_entry_id, pay_recommendation (full | half | none | custom_fraction), rest? (hold | dock), credited_share?, held_share?, reason_tag?, reason_note?, release_condition?, decided_by (Destiny or Jason, Slack id), via?, correction_note?, dry_run? }.',
      },
      '/api/engine/pay-note-release': {
        kind: 'pay_sessions',
        store: async (b) => {
          const r = Array.isArray(b.submission_ids) || Array.isArray(b.codex_entry_ids) ? await payNote.releaseMany(b, { dry_run: b.dry_run === true }) : await payNote.release(b, { dry_run: b.dry_run === true });
          return { ...r, inserted: 0, updated: r.written ? 1 : 0 };
        },
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { submission_id or codex_entry_id, or submission_ids / codex_entry_ids (up to 50 on one proof), released_by (Destiny or Jason, Slack id), proof_link (https), note?, dry_run? }.',
      },
      /** The pay note of a deleted log, removed (11 Nov 2026, payNote.removeForDeletedLog; delete_pay_note is the same). */
      '/api/engine/pay-note-delete': {
        kind: 'pay_sessions',
        store: async (b) => {
          const sub = typeof b.submission_id === 'string' ? b.submission_id.trim() : '';
          if (b.dry_run !== true && String(b.confirm ?? '').trim() !== `DELETE ${sub}`) throw new payNote.PayNoteError('confirm_mismatch', `Send confirm "DELETE ${sub}" to remove this pay note.`);
          const r = await payNote.removeForDeletedLog(b, { dry_run: b.dry_run === true });
          return { ...r, inserted: 0, updated: r.removed ? 1 : 0 };
        },
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { submission_id, removed_by (Destiny or Jason, Slack id), reason, confirm "DELETE <submission_id>", dry_run? }. Only the note of a log no longer on the Codex, with nothing released.',
      },
      /** The daily outside digest from BHA RSS (14 Nov 2026, D4, outsideDigest.ts): stored, sent to BHARAG once, read with read_outside_digest. */
      '/api/engine/outside-digest': {
        kind: 'outside_digests',
        store: async (b) => {
          try {
            return await outsideDigest.store(b);
          } catch (e) {
            if (e instanceof outsideDigest.DigestError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `${r.dry_run ? 'dry run ' : ''}outside digest ${r.digest_date}${r.stored ? ` ${r.stored}, BHARAG ${r.ingested_to_bharag ? 'in' : `NOT in (${r.bharag})`}` : ''}`.slice(0, 400),
        hint: 'POST { digest_date (YYYY-MM-DD), title, body, period_start, period_end, items_used, sources_used, model?, items?: [{title,url,kind,source}], dry_run? }, or { body_b64 }. One row per day; a repeat replaces it.',
      },
      /** Post a held outside digest again in the current card (16 Nov 2026, rssReports.repostDigest). */
      '/api/engine/outside-digest/post': {
        kind: 'outside_digests',
        store: async (b) => {
          try {
            const r = await rssReports.repostDigest(b);
            return { ...r, inserted: r.posted ? 1 : 0, updated: 0 };
          } catch (e) {
            if (e instanceof rssReports.RssReportError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `outside digest ${r.digest_date ?? ''} ${r.dry_run ? 'dry run' : r.posted ? 'posted again' : `NOT posted: ${String(r.error ?? '')}`}`.slice(0, 400),
        hint: 'POST { digest_date? (newest held by default), confirm "REPOST <date>", dry_run? }. Posts it to #bha-engine-digests once more.',
      },
      /** BHA RSS's sources scored from real use, once a day after the digest (19 Nov 2026, Genie rebuild 8.8, outsideSources.ts). */
      '/api/engine/outside-sources/score': {
        kind: 'outside_sources',
        store: async (b) => {
          try {
            return await outsideSources.score(b);
          } catch (e) {
            if (e instanceof outsideSources.SourcesError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `outside sources ${r.tune_date ?? ''} scored ${r.scored ?? 0}, ${Array.isArray(r.changes) ? r.changes.length : 0} change(s), ${Array.isArray(r.approved) ? r.approved.length : 0} approved candidate(s)`.slice(0, 400),
        hint: 'POST { tune_date, history_days, sources: [{ id, kind, name, url, active, every_hours, base_every_hours, created_at, cited, cited_urls }], candidates: [{ host, evidence }], dry_run? }.',
      },
      /** What BHA RSS really changed after a score (19 Nov 2026, outsideSources.applied). */
      '/api/engine/outside-sources/applied': {
        kind: 'outside_sources',
        store: async (b) => outsideSources.applied(b),
        describe: (r) => `outside sources applied ${r.applied ?? 0}, failed ${r.failed ?? 0}, added ${r.added ?? 0}`.slice(0, 400),
        hint: 'POST { tune_date, applied: [change_id], failed: [{ id, error }], added: [{ candidate_id, source_id }] }.',
      },
      /** Genie's controls: channel settings and memory, daily usage, recurring tasks (16 Nov 2026, genieControl.ts). */
      '/api/engine/genie-control': {
        kind: 'genie_events',
        store: async (b) => {
          try {
            return await genieControl.handle(b);
          } catch (e) {
            if (e instanceof genieControl.GenieControlError) throw new systemFeeds.FeedError(e.status, e.message);
            if (e instanceof sharedMemory.SharedMemoryError || e instanceof genieApprovals.ApprovalError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `genie control: ${r.ok === false ? String(r.reason ?? 'refused') : 'ok'}`.slice(0, 400),
        hint: 'POST { op, ... }: op is channel, set_channel, remember, forget, usage, followed, create_task, list_tasks, cancel_task, due_tasks, task_result or log_nudge. See server/src/genieControl.ts.',
      },
      /** BHA RSS errors to #bha-pipeline-errors as Bays, once per kind and subject per day (16 Nov 2026, Genie rebuild step 4.2, rssReports.ts). */
      '/api/engine/rss-error': {
        kind: 'outside_digests',
        store: async (b) => {
          try {
            const r = await rssReports.reportError(b);
            return { ...r, inserted: r.posted ? 1 : 0, updated: 0 };
          } catch (e) {
            if (e instanceof rssReports.RssReportError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `${r.dry_run ? 'dry run ' : ''}rss error ${r.kind} ${r.subject}: ${r.posted ? `posted ${r.ts}` : String(r.reason ?? r.error ?? '')}`.slice(0, 400),
        hint: 'POST { kind (source_failed, enrichment_failed, digest_failed, digest_not_delivered, pass_failed), subject, error, source_name?, source_url?, digest_date?, at?, dry_run? }, or { body_b64 }. Said once per kind and subject per UTC day.',
      },
      /** Pause or resume the BHA RSS error cards (16 Nov 2026); held reports are kept as rss_error_held events. */
      '/api/engine/rss-error/pause': {
        kind: 'outside_digests',
        store: async (b) => {
          try {
            const r = await rssReports.setPause(b);
            return { ...r, inserted: 0, updated: 1 };
          } catch (e) {
            if (e instanceof rssReports.RssReportError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => (r.paused ? `rss error cards paused until ${r.until}` : 'rss error cards resumed'),
        hint: 'POST { until (ISO time with zone, at most 7 days ahead), by } or { resume: true, by }. Destiny or Jason.',
      },
      /** Narration to one mp3 in Destiny's or Jason's DM, made here because n8n ran out of memory joining it (11 Nov 2026, narrationAudio.ts). */
      '/api/engine/narration-audio': {
        kind: 'codex',
        store: async (b) => {
          let job: narrationAudio.Job;
          try {
            job = narrationAudio.parse(b);
          } catch (e) {
            if (e instanceof narrationAudio.NarrationError) throw new systemFeeds.FeedError(422, `${e.reason}: ${e.message}`);
            throw e;
          }
          const { chunks, characters } = narrationAudio.split(job.text);
          if (b.dry_run !== true) {
            void narrationAudio.run(job).catch((e) => console.error('[narration-audio] crashed:', e));
          }
          return { ok: true, started: b.dry_run !== true, dry_run: b.dry_run === true, title: job.title, deliver_to: job.deliver_to, pieces: chunks.length, characters, inserted: 0, updated: 0, unchanged: 1 };
        },
        describe: (r) => `${r.dry_run ? 'would make' : 'making'} narration audio "${r.title}": ${r.pieces} pieces, ${r.characters} characters, to ${r.deliver_to}`.slice(0, 400),
        hint: 'POST { text or text_b64, title?, deliver_to? (Destiny or Jason), model?, voice?, dry_run? }. Answers at once; the mp3 arrives in the DM, or a DM saying where it stopped.',
      },
      /** A checked help page into cst-help-manuals, the same handler as publish_help_page, for when the connector has not picked the tool up (16 Nov 2026). */
      '/api/engine/help-page-publish': {
        kind: 'help_pages',
        store: async (b) => {
          try {
            const r = await helpPages.publish(
              { page_id: String(b.page_id ?? ''), requester_user_id: String(b.requester_user_id ?? ''), body_sha256: typeof b.body_sha256 === 'string' ? b.body_sha256 : null, note: typeof b.note === 'string' ? b.note : null },
              { dry_run: b.dry_run === true },
            );
            return { ...r, page: { page_id: r.page.page_id, stage: r.page.stage, bharag_doc_id: r.page.bharag_doc_id, body_sha256: r.page.body_sha256 }, inserted: 0, updated: r.written ? 1 : 0, unchanged: r.written ? 0 : 1 };
          } catch (e) {
            if (e instanceof helpPages.HelpPageError) throw new systemFeeds.FeedError(e.reason === 'not_found' ? 404 : e.reason === 'not_permitted' ? 403 : 422, `${e.reason}: ${e.message}`);
            throw e;
          }
        },
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { page_id, requester_user_id (Destiny or Jason), body_sha256?, note?, dry_run? }. Only a page Hardik checked; sent, read back, then recorded in_corpus.',
      },
      /** The pay part of a log's review card, rewritten in place from its Pay Suggestion (10 Nov 2026, reviewCard.ts). */
      '/api/engine/review-card/refresh-pay': {
        kind: 'codex',
        store: async (b) => {
          try {
            const r = await reviewCard.refreshPay(b);
            return { ...r, inserted: 0, updated: r.updated ? 1 : 0, unchanged: r.updated ? 0 : 1 };
          } catch (e) {
            if (e instanceof reviewCard.CardError) throw new systemFeeds.FeedError(e.status, `${e.reason}: ${e.message}`);
            throw e;
          }
        },
        describe: (r) => `${r.submission_id}: ${r.dry_run ? 'would rewrite' : 'rewrote'} the pay part of its review card${r.line ? ` (${r.line})` : ''}`.slice(0, 400),
        hint: 'POST { submission_id, why?, dry_run? }. Rewrites only the Suggested pay part and the buttons\' pop-up suggestion on the log\'s review card, from its Codex row; a log not Pending is refused.',
      },
      /** What an early approval left missing, asked for once (7 Dec 2026, approvedGaps.ts). */
      '/api/engine/approved-gaps/ask': {
        kind: 'codex',
        store: async (b) => {
          const r = await approvedGaps.askBySubmission(b);
          if (r.ok !== true) throw new systemFeeds.FeedError(r.reason === 'not_found' ? 404 : 422, `${r.reason ?? 'refused'}: ${r.message ?? r.error ?? ''}`);
          return { ...r, inserted: 0, updated: r.dry_run ? 0 : 1, unchanged: r.dry_run ? 1 : 0 };
        },
        describe: (r) => `${r.submission_id ?? ''}: ${r.dry_run ? 'would ask' : 'asked'} for ${((r.missing ?? (r.prompt as { missing?: string[] } | undefined)?.missing) as string[] | undefined)?.join(', ') ?? 'nothing'}`.slice(0, 400),
        hint: 'POST { submission_id, dry_run? }. Asks the builder of an approved log, in their log channel, for the parts missing at approval; the reply is saved on the log.',
      },
      /** The backlog of logs approved with missing parts (7 Dec 2026, Jason in C0AUKTND199): one ask per builder. */
      '/api/engine/approved-gaps/backlog': {
        kind: 'codex',
        store: async (b) => {
          const r = await approvedGaps.chaseBacklog(b);
          return { ...r, inserted: 0, updated: r.dry_run ? 0 : Number(r.logs), unchanged: r.dry_run ? 1 : 0 };
        },
        describe: (r) => `backlog ${r.dry_run ? 'preview' : 'asked'}: ${r.builders} builder(s), ${r.logs} log(s)`,
        hint: 'POST { builder_user_id?, dry_run? (default true) }. One message per builder in their log channel listing the parts their approved logs lack; replies are saved on the logs they name.',
      },
      /** The tracking read: approved logs still missing parts, by builder. Writes nothing. */
      '/api/engine/approved-gaps/report': {
        kind: 'codex',
        store: async () => ({ ...(await approvedGaps.report()), dry_run: true }),
        describe: (r) => `${r.total_open} approved log(s) still missing parts`,
        hint: 'POST {}. Every approved log still missing parts, by builder, with the filter used.',
      },
      /** File records, Media / Evidence Ingestion v1 (7 Dec 2026, fileAssets.ts): one record per file, on a list of loops. */
      '/api/engine/assets': {
        kind: 'file_assets',
        store: async (b) => assetCall(() => fileAssets.register(b as unknown as fileAssets.RegisterInput, { via: 'engine:/api/engine/assets', dry_run: b.dry_run === true })),
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { slack_file | drive_file | evidence_id, loop_ids, uploader_id, requester_user_id, rack_id?, plant_ids?, vantage?, captured_on?, note?, caption?, mirror_evidence_id?, label_message_link?, dry_run? }.',
      },
      /** Big media above the evidence store's 25 MB, in a private bucket (bigMedia.ts, 17 Dec 2026). */
      '/api/engine/media-upload/begin': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => bigMedia.begin(b as unknown as bigMedia.BeginInput)),
        describe: (r) => String(r.message ?? r.status ?? '').slice(0, 400),
        hint: 'POST { file_name, content_type?, size_bytes, sha256?, requester_user_id }. 25 MB to 500 MB; answers a presigned URL per part.',
      },
      '/api/engine/media-upload/resume': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => bigMedia.resume(String(b.object_id))),
        describe: (r) => String(r.message ?? r.status ?? '').slice(0, 400),
        hint: 'POST { object_id }. Fresh part URLs for the parts the bucket does not hold yet.',
      },
      '/api/engine/media-upload/complete': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => bigMedia.complete(String(b.object_id))),
        describe: (r) => String(r.message ?? r.status ?? '').slice(0, 400),
        hint: 'POST { object_id }. Joins the parts, reads the object back and checks the checksum.',
      },
      '/api/engine/media-upload/from-slack': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => bigMedia.fromSlack(b as unknown as bigMedia.FromSlackInput)),
        describe: (r) => String(r.message ?? r.status ?? '').slice(0, 400),
        hint: 'POST { slack_file, requester_user_id }. Streams a Slack file into the bucket server-side.',
      },
      '/api/engine/media-upload/link': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => bigMedia.link(b as unknown as bigMedia.LinkInput)),
        describe: (r) => String(r.message ?? r.status ?? '').slice(0, 400),
        hint: 'POST { object_id, asset_id, requester_user_id }. Needs the asset caption and its text EV; immutable after.',
      },
      '/api/engine/media-upload/signed-link': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => bigMedia.signedLink(String(b.object_id), b.ttl_s === undefined ? undefined : Number(b.ttl_s))),
        describe: (r) => String(r.message ?? r.status ?? '').slice(0, 400),
        hint: 'POST { object_id, ttl_s? }. A read link, 5 minutes at most.',
      },
      '/api/engine/media-upload/list': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => bigMedia.list(typeof b.status === 'string' ? b.status : undefined).then((rows) => ({ objects: rows, message: `${rows.length} objects` }))),
        describe: (r) => String(r.message ?? r.status ?? '').slice(0, 400),
        hint: 'POST { status? }. The records, never the bytes.',
      },
      '/api/engine/media-intake': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => mediaIntake.ingest(b as unknown as mediaIntake.IntakeInput) as unknown as Promise<Record<string, unknown>>),
        describe: (r) => String(r.message ?? r.skipped ?? r.status ?? '').slice(0, 400),
        hint: 'POST { slack_file, channel, user, text?, ts?, dry_run? }. A Slack image or video in a watched channel goes to the bucket (stored, not approved for posts).',
      },
      '/api/engine/media-intake/channels': {
        kind: 'file_assets',
        store: async (b) => bigMediaCall(() => (b.channel_id ? mediaIntake.setChannel(b as never) : mediaIntake.channels()) as unknown as Promise<Record<string, unknown>>),
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST {} lists the watched channels; POST { channel_id, kind, label?, active?, requester_user_id } sets one (Destiny or Jason).',
      },
      '/api/engine/assets/drive-folder': {
        kind: 'file_assets',
        store: async (b) => assetCall(() => fileAssets.registerDriveFolder(b as never, { via: 'engine:/api/engine/assets/drive-folder', dry_run: b.dry_run === true })),
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { folder, loop_ids, uploader_id, requester_user_id, rack_id?, note?, dry_run? }. One unlabelled record per file, plants unknown.',
      },
      '/api/engine/assets/label': {
        kind: 'file_assets',
        store: async (b) => assetCall(() => fileAssets.label(b as unknown as fileAssets.LabelInput, { via: 'engine:/api/engine/assets/label', dry_run: b.dry_run === true })),
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { asset_id, requester_user_id, rack_id?, plant_ids?, vantage?, captured_on?, note?, caption?, mirror_evidence_id?, label_message_link?, verify?, reason?, dry_run? }.',
      },
      '/api/engine/assets/link': {
        kind: 'file_assets',
        store: async (b) => assetCall(() => fileAssets.relink(b as never, 'link', { via: 'engine:/api/engine/assets/link', dry_run: b.dry_run === true })),
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { asset_id, loop_id, requester_user_id, dry_run? }.',
      },
      '/api/engine/assets/unlink': {
        kind: 'file_assets',
        store: async (b) => assetCall(() => fileAssets.relink(b as never, 'unlink', { via: 'engine:/api/engine/assets/unlink', dry_run: b.dry_run === true })),
        describe: (r) => String(r.message ?? '').slice(0, 400),
        hint: 'POST { asset_id, loop_id, reason, requester_user_id, dry_run? }. A file keeps at least one loop.',
      },
      '/api/engine/assets/find': {
        kind: 'file_assets',
        store: async (b) => assetCall(async () => ({ ...(await fileAssets.find(b)), written: false, message: '' })),
        describe: (r) => `${r.total} file record(s)`,
        hint: 'POST { loop_id?, rack_id?, plant_id?, date?, date_from?, date_to?, vantage?, label_status?, media_kind?, proof_only?, limit?, offset? }. Reads only.',
      },
      /** SOP-aware LogStream, first pass (11 Nov 2026, sopCheck.ts): check one Codex log against the modularity SOP now. */
      '/api/engine/sop-check': {
        kind: 'codex',
        store: async (b) => {
          const r = await sopCheck.checkBySubmission(b);
          if (r.ok !== true && r.reason !== 'before_sop') throw new systemFeeds.FeedError(r.reason === 'not_found' ? 404 : 422, `${r.reason}: ${r.message ?? ''}`);
          return { ...r, inserted: 0, updated: r.dry_run || r.ok !== true ? 0 : 1, unchanged: r.dry_run || r.ok !== true ? 1 : 0 };
        },
        describe: (r) => `${r.submission_id ?? ''}: SOP check ${r.dry_run ? '(dry run) ' : ''}${(r.verdict as { result?: string } | undefined)?.result ?? r.reason ?? ''}`.slice(0, 400),
        hint: 'POST { submission_id, dry_run? }. Checks the log against SOP -- vFarm Hardware Modularity and Swapability; a conflict flags it and asks the author why in their log channel.',
      },
      /** The suggested pay the Approve pop-up opens on, read live from the Codex row (18 Nov 2026, reviewCard.ts). Reads only. */
      '/api/engine/review-card/suggestion': {
        kind: 'codex',
        store: async (b) => {
          try {
            return { ...(await reviewCard.suggestionFor(b)), dry_run: true, inserted: 0, updated: 0, unchanged: 1 };
          } catch (e) {
            if (e instanceof reviewCard.CardError) throw new systemFeeds.FeedError(e.status, `${e.reason}: ${e.message}`);
            throw e;
          }
        },
        describe: (r) => `${r.submission_id}: suggested pay for the Approve pop-up ${r.sg ? 'read' : 'none on the row'}`.slice(0, 400),
        hint: 'POST { submission_id }. Answers { sg } in the shape the review card button carries ({ r, s, c, h, t, n, k, l, x }), or null.',
      },
      /** The review card rewritten as approved: whose log, the session, when, and who approved it (11 Nov 2026, reviewCard.ts). */
      '/api/engine/review-card/approved': {
        kind: 'codex',
        store: async (b) => {
          try {
            const r = await reviewCard.markApproved(b);
            return { ...r, inserted: 0, updated: r.updated ? 1 : 0, unchanged: r.updated ? 0 : 1 };
          } catch (e) {
            if (e instanceof reviewCard.CardError) throw new systemFeeds.FeedError(e.status, `${e.reason}: ${e.message}`);
            throw e;
          }
        },
        describe: (r) => `${r.submission_id}: ${r.dry_run ? 'would rewrite' : 'rewrote'} its review card as approved`.slice(0, 400),
        hint: 'POST { submission_id, approver_user_id, channel?, ts?, approved_at?, early_reason?, missing?, notes_added?, dry_run? }. Rewrites the card to say whose log it was, the session, when, and who approved it.',
      },
      /** A parked log completed by hand with no second review (20 Nov 2026, Destiny; reviewCard.completeParked). The same function complete_parked_log calls. */
      '/api/engine/review-card/complete-parked': {
        kind: 'codex',
        store: async (b) => {
          if (!['U0AEW3TBYH1', 'U0A9V97949F'].includes(String(b.requester_user_id ?? ''))) throw new systemFeeds.FeedError(403, 'not_permitted: only Destiny or Jason may complete a parked log.');
          try {
            const ctx: engineWrite.WriteCtx = { endpoint: '/api/engine/review-card/complete-parked', method: 'PATCH', key_label: 'DASHBOARD_INBOUND_KEY', t0: Date.now(), note: 'completed by hand, no second review' };
            const r = await reviewCard.completeParked(b, (kind, id, fields) => engineWrite.patchRecord(kind, id, fields, ctx));
            return { ...r, inserted: 0, updated: r.dry_run ? 0 : 1, unchanged: r.dry_run ? 1 : 0 };
          } catch (e) {
            if (e instanceof reviewCard.CardError) throw new systemFeeds.FeedError(e.status, `${e.reason}: ${e.message}`);
            throw e;
          }
        },
        describe: (r) => `${r.submission_id}: ${r.dry_run ? 'would complete' : 'completed'} a parked log with no second review${r.ok === false ? `; ${r.message}` : ''}`.slice(0, 400),
        hint: 'POST { submission_id, answers: { <missing field>: <answer> }, requester_user_id (Destiny or Jason), dry_run? }.',
      },
      /** The end of day report (24 Nov 2026, eodReport.ts): dry_run builds today's report and posts nothing; force posts it now, once per New York day. */
      /** BHARAG2 database watch (30 Nov 2026, V957): one look on demand. simulate (outage|slow|ok) is the forced path and never writes or posts. */
      '/api/engine/bharag-db/check': {
        kind: 'incidents',
        store: async (b) => {
          const sim = b.simulate === 'outage' || b.simulate === 'slow' || b.simulate === 'ok' ? b.simulate : undefined;
          if (b.simulate != null && !sim) throw new systemFeeds.FeedError(422, 'simulate must be outage, slow or ok.');
          const r = await bharagDbWatch.check({ simulate: sim, dry_run: b.dry_run !== false, streak: Number(b.streak) || undefined });
          return { ...r, inserted: 0, updated: r.dry_run ? 0 : 1, unchanged: r.dry_run ? 1 : 0 };
        },
        describe: (r) => `bharag2 db: ${String((r.read as { health?: string })?.health)}${r.forced ? ' (forced)' : ''}${r.opened ? ', episode opened' : ''}${r.dry_run ? ', dry run' : ''}`.slice(0, 400),
        hint: 'POST { dry_run? (default true: judges against a copy and writes nothing), simulate? (outage | slow | ok: a made-up read, always a dry run), streak? (1 to 5 made-up reads in a row) }.',
      },
      '/api/engine/eod-report': {
        kind: 'loops',
        store: async (b) => {
          const preview = typeof b.preview_channel === 'string' && /^[CG][A-Z0-9]{6,}$/.test(b.preview_channel) ? b.preview_channel : undefined;
          const r = await eodReport.run(new Date(), { force: b.force === true, dry_run: preview ? false : b.dry_run !== false, preview_channel: preview });
          return { ...r, ok: !r.error, dry_run: b.dry_run !== false, inserted: 0, updated: r.posted ? 1 : 0, unchanged: r.posted ? 0 : 1 };
        },
        describe: (r) => `end of day report: ${r.posted ? `posted ${String(r.ts)}` : r.already ? 'already posted today' : r.error ? `not posted: ${String(r.error)}` : r.dry_run ? 'built, not posted (dry run)' : 'not due yet'}`.slice(0, 400),
        hint: 'POST { dry_run? (default true: returns the text and blocks), force? (post now, before 17:00 New York; still once per day), preview_channel? (post today\'s report as Genie to that channel, e.g. the sandbox, without claiming the day) }.',
      },
      /** /held-pay (15 Nov 2026, Destiny; heldPay.ts): the asker's held pay, why, and what proof releases it, for Bays to post only to them. Reads; writes nothing. */
      '/api/engine/held-pay': {
        kind: 'pay_sessions',
        store: async (b) => {
          try {
            return { ...(await heldPay.answer(b)), dry_run: true };
          } catch (e) {
            if (e instanceof heldPay.HeldPayError) throw new systemFeeds.FeedError(e.status, `${e.reason}: ${e.message}`);
            throw e;
          }
        },
        describe: (r) => `/held-pay for ${String(r.target)}: ${String(r.logs)} held log(s), ${String(r.held_share)} of a day`,
        hint: 'POST { user_id (the Slack id that typed the command), text? (a name, a mention or "all"; only Destiny or Jason may name someone else) }. Answers { text } for an ephemeral reply.',
      },
      /** LogStream (9 Nov 2026): the builder's approved logs this one may repeat. Layer 0 asks before the completeness check. Reads; writes nothing. */
      '/api/engine/relog-check': {
        kind: 'codex',
        store: async (b) => {
          const [relog, extra] = await Promise.all([paySuggest.relogCheck(b), sameDay.extraOfDay({ query } as Queryable, { builder_user_id: b.builder_user_id, submission_id: b.submission_id, at: b.at }).catch(() => null)]);
          return { ...relog, extra_of_day: extra, dry_run: true };
        },
        describe: (r) => `${(r.matches as unknown[]).length} earlier approved log(s) matched${r.extra_of_day ? `; an extra log of ${(r.extra_of_day as { day_date: string }).day_date}` : ''}${r.unread ? ` (${r.unread})` : ''}`,
        hint: 'POST { builder_user_id, session_url?, transcript?, submission_id?, at? }. Reads the builder\'s approved logs, and says (extra_of_day) when this is a second or later log of their UTC day; writes nothing.',
      },
      /** The code review at submission (14 Nov 2026, codeReview.ts): the brief and the task Submit Actions' code review agent is given. Reads; writes nothing. */
      '/api/engine/code-review/prepare': {
        kind: 'codex',
        store: async (b) => ({ ...(await codeReview.prepare(b)), dry_run: true }),
        describe: (r) => `code review prepared${r.extra ? ` for an extra log, ${String(r.held)} held part(s) listed` : ''}`,
        hint: 'POST { builder_user_id, builder_name?, session_url?, session_description?, summary?, transcript?, extra_of_day?, with_schema? } (or body_b64). Answers { brief, task }, and schema (the Code Review Output Parser\'s, read from Submit Actions) when with_schema is true.',
      },
      /** After Jason approves (14 Nov 2026): one short summary of the Codex and the code review in the Codex entry's thread. */
      '/api/engine/code-review/thread-summary': {
        kind: 'codex',
        store: async (b) => ({ ...(await codeReview.threadSummary(b)) }),
        describe: (r) => `code review summary ${r.posted ? 'posted' : 'not posted'}: ${String(r.message ?? '').slice(0, 200)}`,
        hint: 'POST { submission_id, channel, thread_ts, codex_entry_id?, codex_summary?, dry_run? }. Posts as Bays in the thread.',
      },
      /** The reply check (13 Nov 2026, intentCheck.ts; SOP 4c413e97): does Bays' reply answer the message? Agent Delivery asks before posting. Reads; writes nothing. */
      '/api/engine/answer-check': {
        kind: 'bays-asks',
        store: async (b) => ({ ...(await intentCheck.answerCheck(b)), dry_run: true }),
        describe: (r) => `reply ${r.answers ? 'answers' : 'does not answer'} (${r.checked}): ${String(r.reason ?? '')}`.slice(0, 400),
        hint: 'POST { ask, reply, agent? (Bays, Genie or North Star; default Bays), channel_id?, thread_ts? } (or body_b64). A Bays reply that hands the question to Genie answers it when the hand-off for that thread is on record. Answers { answers, reason, checked: model | phrase | unchecked }. Writes nothing.',
      },
      /** The reuse check at log submission (19 Nov 2026, Genie rebuild 10.10): matches the log against patterns, open
       *  loops, the backlog and approved Codex logs. A flag for Jason's card and the Codex row; never a pay hold. Writes
       *  only the `shown` lines the pattern trust record keeps. */
      '/api/engine/reuse-check': {
        kind: 'codex',
        store: async (b) => ({ ...(await reuseCheck.check({ ...b, text: b.text ?? [b.description, b.summary].filter(Boolean).join('\n') })), dry_run: true }),
        describe: (r) => `reuse check ${r.ran ? `ran: ${(r.matches as unknown[]).length} match(es)` : `did not run: ${String(r.reason ?? '')}`}`.slice(0, 400),
        hint: 'POST { text } or { description, summary }, with source_ref (the Submission ID) and exclude_submission_id (or body_b64). Answers { ran, matches, summary, choices }.',
      },
      /** Loop closes from a log review (13 Nov 2026, intentCheck.ts; SOP 05ccd8ab): each proposed close checked against the log, held open when twice unbacked. Writes events only. */
      '/api/engine/loop-close-check': {
        kind: 'loops',
        store: async (b) => ({ ...(await intentCheck.loopCloseCheck(b)) }),
        describe: (r) => `loop close check (${r.checked}): ${(r.held as unknown[]).length} held, ${(r.kept as unknown[]).length} kept`.slice(0, 400),
        hint: 'POST { closes: [{loop_id, what, evidence}], log, submission_id?, codex_entry_id? } (or body_b64). Answers { held: [{loop_id, reason}], kept, checked }.',
      },
      /** Media Twin rewrites against Jason's notes (13 Nov 2026, intentCheck.ts; SOP 4c413e97). Reads; writes nothing. */
      '/api/engine/rewrite-check': {
        kind: 'media_posts',
        store: async (b) => ({ ...(await intentCheck.rewriteCheck(b)) }),
        describe: (r) => `rewrite check (${r.checked}): ${(r.missed as unknown[]).length} platform(s) missed the note`.slice(0, 400),
        hint: 'POST { rewrites: [{platform, note, old, new}] } (or body_b64). Answers { missed: [{platform, note, reason}], addressed, checked }.',
      },
      /** The log pre-check (10 Nov 2026, logPrecheck.ts): the exact Layer 1 review, read live, and the pay it would give. Both read; neither writes. */
      '/api/engine/log-precheck/prompt': {
        kind: 'codex',
        store: async (b) => {
          try {
            return { ...(await logPrecheck.prompt(b)) };
          } catch (e) {
            if (e instanceof logPrecheck.PrecheckError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `review prompt read from Submit Actions ${r.workflow_version}`,
        hint: 'POST { transcript or submission_id, source? }. The Layer 1 review as it stands now: system_message, prompt (with the log in place) and schema. Writes nothing.',
      },
      /** 19 Nov 2026 (Genie rebuild 10.2c): what Genie is handed to write a log's Codex entry, read live from Submit Actions. */
      '/api/engine/layer2/prompt': {
        kind: 'codex',
        store: async (b) => {
          try {
            return { ...(await logPrecheck.layer2Prompt(b)) };
          } catch (e) {
            if (e instanceof logPrecheck.PrecheckError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `Codex prompt read from Submit Actions ${r.workflow_version}`,
        hint: 'POST { fields } (or body_b64): the submission row. Answers system_message, prompt and schema for the Codex entry. Writes nothing.',
      },
      '/api/engine/log-precheck/pay': {
        kind: 'codex',
        store: async (b) => {
          try {
            return { ...(await logPrecheck.pay(b)) };
          } catch (e) {
            if (e instanceof logPrecheck.PrecheckError) throw new systemFeeds.FeedError(e.status, e.message);
            throw e;
          }
        },
        describe: (r) => `pre-check: ${r.line}`,
        hint: 'POST { review (the Layer 1 answer), builder_user_id, transcript?, session_url? }. The pay the engine would suggest. Writes nothing.',
      },
      /** Pay figures on the pay review card (12 Nov 2026, Destiny; Jason on the 11 Nov card). */
      '/api/engine/pay-card': {
        kind: 'pay_sessions',
        store: async (b) => ({ ...(await payCard.forCard(b)), dry_run: !(b.claim === true || b.claim === 'true') }),
        describe: (r) => String(r.line),
        hint: 'POST { submission_id, claim?: true when the card is being posted, paid?: true for the paid card, card?: the chat.postMessage/update body }. Answers the figures, the pay blocks and the card with them put in.',
      },
      '/api/engine/pay-card/rewrite': {
        kind: 'pay_sessions',
        store: async (b) => ({ ...(await payCard.rewrite(b)) }),
        describe: (r) => `${r.dry_run ? 'dry run: ' : ''}${r.rewritten} card(s) rewritten`,
        hint: 'POST { submission_ids: [...], dry_run? }. Rewrites the pay review cards already posted, in place.',
      },
      /** Redraws a builder's unpaid pay cards from the ledger as it stands (12 Nov 2026, Jason's refresh ask). Runs by itself after every Yes, Paid. */
      '/api/engine/pay-card/refresh': {
        kind: 'pay_sessions',
        store: async (b) => ({ ...(await payCard.refreshUnpaid(String(b.builder_slack_id ?? '').trim(), b.dry_run === true || b.dry_run === 'true')), dry_run: b.dry_run === true || b.dry_run === 'true' }),
        describe: (r) => `${r.dry_run ? 'dry run: ' : ''}${r.rewritten ?? 0} unpaid card(s) redrawn`,
        hint: 'POST { builder_slack_id, dry_run? }. Redraws every unpaid pay review card of that builder in place.',
      },
      '/api/engine/pay-statement-facts': {
        kind: 'pay_statements',
        store: async (b) => ({ ...(await payNote.statementFacts(b)), dry_run: true }),
        describe: (r) => `${r.month} ${r.pay_mode}: ${(r.statements as unknown[]).length} statement(s)`,
        hint: 'POST { month: YYYY-MM, pay_mode?: Monthly | Daily }. Reads; writes nothing.',
      },
      /** Hardik's doctrine and contract changes, for the Media Twin page (2026-09-30, HMJV's third section). */
      '/api/engine/media-doctrine': {
        kind: 'media_doctrine',
        store: async (b) => ({ ...(await systemFeeds.storeDoctrine(b)) }),
        describe: (r) => `${r.received} doctrine change(s): ${r.inserted} new, ${r.unchanged} already held`,
        hint: 'POST one media.doctrine.v1 change, or { changes: [...] } with at most 100. Keyed on change_id; a version is never restated with different content.',
      },
    };
    /**
     * The doctrine, read back (2026-10-01, Destiny — T0NO). The one feed that
     * also answers GET: Media Twin, /vfarm and Genie read the claims Hardik
     * posts from here, with the same key, instead of keeping their own copy.
     * Filters: ?doctrine_id=B93H, ?claim_id=6.1, ?maturity=IN_BUILD. The same
     * function backs the read_media_doctrine MCP tool.
     */
    if (p === '/api/engine/media-doctrine' && method === 'GET') {
      const r = await systemFeeds.doctrineClaims({
        doctrine_id: url.searchParams.get('doctrine_id'),
        claim_id: url.searchParams.get('claim_id'),
        maturity: url.searchParams.get('maturity'),
      });
      await mirror.logWrite({
        endpoint,
        kind: 'media_doctrine',
        method,
        key_label: 'DASHBOARD_INBOUND_KEY',
        outcome: 'read',
        detail: `${JSON.stringify(r.filters).slice(0, 200)} → ${r.counts.claims_returned} of ${r.counts.claims_in_force} claim(s)${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ''}`,
        ms: Date.now() - t0,
      });
      return send(res, 200, { ok: true, ...r });
    }
    /** SE8L: the shared RT/NS/Monitoring read over engine.event.v1 observations. */
    if (p === '/api/engine/doctrine-gaps' && method === 'GET') {
      const hours = Number(url.searchParams.get('hours') ?? 24);
      const r = await doctrineGap.summary(Number.isFinite(hours) ? hours : 24);
      await mirror.logWrite({ endpoint, kind: 'engine_events', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${r.counts.observations} doctrine-gap observation(s), ${r.counts.groups} group(s)`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...r });
    }
    /**
     * VRFK's durable publication trace. Doctrine is resolved first; the event
     * writer may record only the decision that the current T0NO claim yields.
     * GET reads the latest exact claim+surface event and re-validates it
     * against current doctrine, so stale or contradictory rows fail closed.
     */
    /**
     * The Media Twin post log (2026-10-22, Destiny — H58Q, Jason's SOURCE_TO_TARGET_LOG).
     * GET reads (?asset_id, ?platform, ?log_id, ?include_test=1). POST logs or updates one
     * post: { log_id?, fields, requester_user_id, test?, dry_run? }. Every rule is in
     * mediaPostLog.ts; a refusal is 422 (or 503 when Drive cannot say) with its reason,
     * writes nothing, and is a `rejected` line on engine_writes.
     */
    if (p === '/api/engine/media-post-log') {
      if (method === 'GET') {
        const r = await mediaPostLog.read({ asset_id: url.searchParams.get('asset_id'), platform: url.searchParams.get('platform'), log_id: url.searchParams.get('log_id'), include_test: url.searchParams.get('include_test') === '1' });
        await mirror.logWrite({ endpoint, kind: 'media_post_log', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${r.rows.length} row(s)`, ms: Date.now() - t0 });
        return send(res, 200, { ok: true, ...r });
      }
      if (method !== 'POST') throw new HttpError(405, 'GET reads the post log; POST { log_id?, fields, requester_user_id, test?, dry_run? } logs or updates one post.');
      const body = await readJson(req, 256 * 1024);
      try {
        const r = await mediaPostLog.write({
          log_id: str(body?.log_id, 40) || null,
          fields: (body?.fields ?? {}) as Record<string, unknown>,
          by: str(body?.requester_user_id, 40),
          via: 'http',
          test: body?.test === true,
          dry_run: body?.dry_run === true,
          inApprovedFolder: mediaPostLog.inApprovedFolder,
        });
        await mirror.logWrite({ endpoint, kind: 'media_post_log', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: r.row.log_id, outcome: r.dry_run || !r.written ? 'unchanged' : r.created ? 'inserted' : 'updated', detail: r.message, ms: Date.now() - t0 });
        return send(res, r.written && r.created ? 201 : 200, r);
      } catch (e) {
        if (e instanceof mediaPostLog.MediaPostLogError) {
          await mirror.logWrite({ endpoint, kind: 'media_post_log', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: str(body?.log_id, 40) || null, outcome: 'rejected', detail: `${e.status} ${e.reason}: ${e.message}`.slice(0, 300), ms: Date.now() - t0 });
          return send(res, e.status, { ok: false, reason: e.reason, message: `${e.message} Nothing was written.`, ...e.extra });
        }
        throw e;
      }
    }
    /**
     * Media Twin posts (2026-11-01, Destiny). The record of every draft, decision and later the
     * analytics. Rules in mediaPosts.ts. POST /api/engine/media-posts creates a draft (claim check
     * run here); PATCH /api/engine/media-posts/:id attaches images and the Slack card;
     * POST …/:id/decision records an Approve or Reject; POST …/:id/metrics adds analytics.
     * GET reads (?post_id, ?status, ?slack_ts, ?include_test=1). A refusal writes nothing.
     */
    // 26 Nov 2026 (Destiny): the second review and the autopost pause are gone; Approve posts.
    {
      const mp = p.match(/^\/api\/engine\/media-posts(?:\/([A-Za-z0-9-]+))?(?:\/(decision|metrics|edit|posted|review|media))?$/);
      if (mp) {
        const [, postId, sub] = mp;
        const log = (outcome: string, detail: string, id: string | null = postId ?? null) =>
          mirror.logWrite({ endpoint, kind: 'media_posts', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: id, outcome: outcome as never, detail: detail.slice(0, 300), ms: Date.now() - t0 });
        try {
          // 29 Nov 2026: every waiting draft brought onto its tagged /vfarm links (mediaPosts.retagWaiting).
          if (postId === 'retag' && !sub && method === 'POST') {
            const body = (await readJson(req, 16 * 1024)) ?? {};
            const r = await mediaPosts.retagWaiting({ dry_run: body?.dry_run === true });
            await log(r.retagged && !r.dry_run ? 'updated' : 'unchanged', `retag: ${r.checked} checked, ${r.retagged} ${r.dry_run ? 'would be ' : ''}retagged`, null);
            return send(res, 200, r);
          }
          // 30 Nov 2026 (Y31Y): Jason's daily log and the week's counts (mediaLog.ts), for n8n's daily report.
          if (postId === 'daily-log' && !sub && method === 'GET') {
            const r = await mediaLog.dailyLog(url.searchParams.get('day'));
            await log('read', `daily log ${r.day}: ${r.drafts.length} draft(s)`, null);
            return send(res, 200, { ok: true, ...r });
          }
          if (!postId && method === 'GET') {
            const slackTs = url.searchParams.get('slack_ts');
            const r = await mediaPosts.read({ post_id: url.searchParams.get('post_id'), status: url.searchParams.get('status'), include_test: url.searchParams.get('include_test') === '1', limit: Number(url.searchParams.get('limit')) || undefined });
            const posts = slackTs ? r.posts.filter((x) => x.slack_ts === slackTs || Object.values(x.platforms).some((p) => p?.slack_ts === slackTs)) : r.posts;
            await log('read', `${posts.length} post(s)`);
            return send(res, 200, { ok: true, ...r, posts });
          }
          if (!postId && method === 'POST') {
            const body = await readJson(req, 256 * 1024);
            const r = await mediaPosts.create(body as unknown as mediaPosts.CreateInput);
            await log(r.written ? 'inserted' : 'unchanged', r.message, r.post.post_id);
            return send(res, r.written ? 201 : 200, r);
          }
          if (postId && !sub && method === 'PATCH') {
            const body = await readJson(req, 64 * 1024);
            const r = await mediaPosts.attach(postId, body ?? {});
            await log('updated', `images ${r.post.images.length}, slack ${r.post.slack_channel ?? '-'}/${r.post.slack_ts ?? '-'}`);
            return send(res, 200, r);
          }
          if (postId && sub === 'decision' && method === 'POST') {
            const body = await readJson(req, 64 * 1024);
            const r = await mediaPosts.decide(postId, { platform: str(body?.platform, 20), decision: str(body?.decision, 10), by: str(body?.by, 40), note: str(body?.note, 2000) || null, via: str(body?.via, 60) || 'http' });
            await log('updated', `${r.decided.platform} ${r.decided.decision} by ${r.decided.by_name}`);
            return send(res, 200, r);
          }
          if (postId && sub === 'edit' && method === 'POST') {
            // The same function as edit_media_post, for when the connector has not picked that tool up.
            const body = await readJson(req, 64 * 1024);
            const r = await mediaPosts.editText(postId, { platform: str(body?.platform, 20), text: typeof body?.text === 'string' ? body.text : null, thread: Array.isArray(body?.thread) ? (body.thread as string[]) : null, by: str(body?.by, 40), reason: str(body?.reason, 500), dry_run: body?.dry_run === true });
            await log(r.written ? 'updated' : 'read', `edit ${str(body?.platform, 20)}, claim check ${r.claim_check_status}`);
            return send(res, 200, r);
          }
          if (postId && sub === 'media' && method === 'POST') {
            // The same function as set_media_post_media (5 Dec 2026), for when the connector has not picked that tool up.
            const body = await readJson(req, 128 * 1024);
            const r = await mediaPosts.setMedia(postId, { media: body?.media, by: str(body?.by, 40), dry_run: body?.dry_run === true });
            await log(r.written ? 'updated' : 'read', `media ${r.media.assets.map((a) => a.label).join(', ')}, ships ${r.media.chosen ?? 'none'}`);
            return send(res, 200, r);
          }
          if (postId && sub === 'posted' && method === 'POST') {
            const body = await readJson(req, 64 * 1024);
            const r = await mediaPosts.recordPosted(postId, body ?? {});
            await log(r.written ? 'updated' : 'read', `posted ${str(body?.platform, 20)}: ${str(body?.posted_url, 200)}`);
            return send(res, 200, r);
          }
          if (postId && sub === 'metrics' && method === 'POST') {
            const body = await readJson(req, 64 * 1024);
            const r = await mediaPosts.addMetrics(postId, body ?? {});
            await log('inserted', `metrics ${str(body?.platform, 20)}`);
            return send(res, 201, r);
          }
          throw new HttpError(405, 'GET or POST /api/engine/media-posts; PATCH /api/engine/media-posts/:id; POST …/:id/decision or …/:id/metrics.');
        } catch (e) {
          if (e instanceof mediaPosts.MediaPostError) {
            await log('rejected', `${e.status} ${e.reason}: ${e.message}`);
            return send(res, e.status, { ok: false, reason: e.reason, message: `${e.message} Nothing was written.` });
          }
          throw e;
        }
      }
    }
    if (p === '/api/engine/publication-decision') {
      const body = method === 'POST' ? await readJson(req, 64 * 1024) : null;
      if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'GET or POST only.');
      const doctrineId = method === 'GET' ? url.searchParams.get('doctrine_id') : str(body?.doctrine_id, 100);
      const claimId = method === 'GET' ? url.searchParams.get('claim_id') : str(body?.claim_id, 200);
      const surfaceRaw = method === 'GET' ? url.searchParams.get('surface') : str(body?.surface, 40);
      // A refused POST is a refused write: it is logged as rejected, like every engine write
      // (logWrite never throws, so a failed log line cannot change the answer). A refusal that
      // carries a reason is answered with it and its details; the rest as before.
      const refuse = async (status: number, message: string, reason: string | null = null, details: Record<string, unknown> | null = null): Promise<void> => {
        if (method === 'POST') {
          await mirror.logWrite({ endpoint, kind: 'engine_events', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: str(body?.decision_id, 200), outcome: 'rejected', detail: `${status}${reason ? ` ${reason}` : ''}: ${message}`.slice(0, 300), ms: Date.now() - t0 });
        }
        if (reason) return send(res, status, { ok: false, reason, message, ...(details ?? {}) });
        throw new HttpError(status, message);
      };
      if (!doctrineId || !claimId || !publicationDecision.SURFACES.includes(surfaceRaw as publicationDecision.PublicationSurface))
        return refuse(422, `doctrine_id, claim_id and surface (${publicationDecision.SURFACES.join(', ')}) are required.`);
      const doctrine = await systemFeeds.doctrineClaims({ doctrine_id: doctrineId, claim_id: claimId });
      if (doctrine.claims.length !== 1)
        return refuse(404, `Exactly one current doctrine claim must match ${doctrineId}:${claimId}; found ${doctrine.claims.length}.`);
      const claim = doctrine.claims[0] as publicationDecision.ResolvedClaim;
      try {
        if (method === 'GET') {
          const result = await publicationDecision.readDecisions([claim], surfaceRaw as publicationDecision.PublicationSurface);
          await mirror.logWrite({ endpoint, kind: 'engine_events', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: `${claim.doctrine_id}:${claim.claim_id}:${surfaceRaw}`, outcome: 'read', detail: `${publicationDecision.EVENT_NAME} → ${result.decisions[0]?.decision ?? 'needs_evidence'}`, ms: Date.now() - t0 });
          return send(res, 200, { ok: true, ...result });
        }
        const result = await publicationDecision.storeDecision(body ?? {}, claim);
        await mirror.logWrite({ endpoint, kind: 'engine_events', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: result.decision.decision_id, outcome: result.dry_run ? 'unchanged' : result.recorded ? 'inserted' : 'unchanged', detail: `${publicationDecision.EVENT_NAME} ${result.decision.decision} for ${claim.doctrine_id}:${claim.claim_id}:${surfaceRaw}${result.dry_run ? ' (dry run)' : ''}`, ms: Date.now() - t0 });
        return send(res, result.recorded ? 201 : 200, { ok: true, event_shape: engineEvents.EVENT_SHAPE, ...result });
      } catch (e) {
        if (e instanceof publicationDecision.PublicationDecisionError) return refuse(e.status, e.message, e.reason, e.details);
        throw e;
      }
    }
    /**
     * The Monitoring Twin (2026-10-01, Destiny — tomato-first memo, UN9D). One
     * read for everything that shows the twin's judgement (this page, North
     * Star, Genie, later the kiosk and app), the versioned crop profiles, which
     * cycle a farm is running, and a check on demand. Same key, same log.
     */
    if (p === '/api/engine/monitoring-twin' && method === 'GET') {
      // Shared with the signed-in page's read (14 Dec 2026): callers that arrive while one read is running
      // join it. Two of these at once took 14 and 16 s each on 14 Dec, against 6 s for one.
      const r = await shared('monitoring-twin', () => monitoringTwin.monitoringData());
      await mirror.logWrite({ endpoint, kind: 'monitoring_twin', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${r.farms.length} farm(s), ${r.counts.open_incidents} open incident(s)`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...r });
    }
    // Which farm holds which cabinet, lean, for vFarm Assist's rack check (14 Dec 2026, L2KX).
    if (p === '/api/engine/cabinet-farms' && method === 'GET') {
      const r = await monitoringTwin.cabinetFarms();
      await mirror.logWrite({ endpoint, kind: 'monitoring_twin', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `cabinet ids for ${r.farms.length} farm(s): ${r.farms.filter((f) => f.envelope.cabinet_id).length} carry one`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...r });
    }
    // The planned maintenance windows still running or to come, lean, for CST's device watch (2 Jan 2027, APA3).
    if (p === '/api/engine/monitoring-windows' && method === 'GET') {
      const list = await monitoringWindows.current();
      await mirror.logWrite({ endpoint, kind: 'monitoring_twin', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${list.length} planned window(s) running or to come`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, windows: list });
    }
    // Each rover's rover_state verdict on one farm, for CST's topology (3 Dec 2026, APA3).
    if (p === '/api/engine/rover-state' && method === 'GET') {
      const farmId = (url.searchParams.get('farm_id') ?? '').trim();
      if (!farmId) throw new HttpError(422, 'farm_id is required.');
      const rovers = await monitoringTwin.roverStates(farmId);
      await mirror.logWrite({ endpoint, kind: 'monitoring_twin', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `rover_state for ${farmId}: ${rovers.map((r) => `${r.device_id} ${String(r.state)}${r.decides ? (r.quiet ? ' quiet' : ' fault') : ' undecided'}`).join(', ') || 'none'}`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, farm_id: farmId, fresh_s: monitoringTwin.ROVER_STATE_FRESH_S, rovers });
    }
    const TWIN_WRITES: Record<string, (b: Record<string, unknown>) => Promise<Record<string, unknown>>> = {
      '/api/engine/monitoring-profile': (b) => monitoringTwin.storeProfile(b),
      '/api/engine/monitoring-cycle': (b) => monitoringTwin.storeCycle(b),
      '/api/engine/monitoring-twin/evaluate': () => monitoringTwin.evaluate('manual'),
    };
    if (TWIN_WRITES[p]) {
      if (method !== 'POST') throw new HttpError(405, p === '/api/engine/monitoring-profile' ? 'POST one crop profile version: { profile_id, version, previous_version, crop, reason, stages: [...] }.' : p === '/api/engine/monitoring-cycle' ? 'POST { farm_id, profile_id, profile_version?, transplanted_at, time_scale?, synthetic? }.' : 'POST, with no body, to judge every farm now.');
      const body = p.endsWith('/evaluate') ? {} : await readJson(req, 1024 * 1024);
      try {
        const r = await TWIN_WRITES[p](body);
        const inserted = (r as { stored?: string }).stored === 'inserted';
        await mirror.logWrite({ endpoint, kind: 'monitoring_twin', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: inserted ? 'inserted' : 'updated', detail: JSON.stringify(r).slice(0, 300), ms: Date.now() - t0 });
        return send(res, inserted ? 201 : 200, { ok: true, ...r });
      } catch (e) {
        if (e instanceof monitoringTwin.TwinError) {
          await mirror.logWrite({ endpoint, kind: 'monitoring_twin', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }
    const feed = FEEDS[p];
    if (feed) {
      if (method !== 'POST') throw new HttpError(405, p === '/api/engine/media-doctrine' ? `${feed.hint} GET reads the claims in force.` : feed.hint);
      // body_b64 on every feed too (9 Nov 2026): the pay note routes are called that way from Bays — Submit Actions,
      // and the feeds were the one engine door that did not unwrap it, so every pay note arrived empty.
      const body = decodeBodyB64(await readJson(req, 4 * 1024 * 1024));
      const vfarmRoute = p === '/api/engine/vfarm-snapshot' ? 'snapshot' : p === '/api/engine/vfarm-alerts' ? 'alert' : null;
      try {
        const r = await feed.store(body);
        const dry = r.dry_run === true;
        await mirror.logWrite({
          endpoint,
          kind: feed.kind,
          method,
          key_label: 'DASHBOARD_INBOUND_KEY',
          outcome: dry ? 'unchanged' : Number(r.inserted ?? 1) > 0 ? 'inserted' : r.updated === 0 && Number(r.unchanged ?? 0) > 0 ? 'unchanged' : 'updated',
          detail: `${dry ? 'dry run, rolled back: ' : ''}${feed.describe(r)}`,
          ms: Date.now() - t0,
        });
        // The first real vFarm post of each kind DMs Destiny once (2026-10-15, D3). Never awaited.
        if (vfarmRoute) void un9d.firstRealData(vfarmRoute, body, dry ? 'dry_run' : 'stored', feed.describe(r));
        return send(res, !dry && Number(r.inserted ?? 1) > 0 ? 201 : 200, { ok: true, ...r });
      } catch (e) {
        if (e instanceof systemFeeds.FeedError) {
          if (vfarmRoute) void un9d.firstRealData(vfarmRoute, body, 'refused', e.message);
          await mirror.logWrite({ endpoint, kind: feed.kind, method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }

    /**
     * Data governance (2026-09-29, Destiny — plan steps 5.4 and 5.5). The write
     * guard answers every n8n ingest node before it writes to BHARAG: 200 with
     * `allow` either way, because a refusal is a decision, not a failure; the
     * decision itself is a row in engine_bharag_guard. The retention run is the
     * weekly job's own code path, on demand, with a dry run that can pretend to
     * be a later date so the clearing can be proved before any row is old enough.
     */
    if (p === '/api/engine/bharag-guard') {
      if (method !== 'POST') throw new HttpError(405, 'POST { workspace, title, content (or content_b64), kind, outcome, source, run_id, metadata }, or the whole body as body_b64. The answer says allow or not, and carries the title, content and metadata to ingest.');
      // 3 Nov 2026: the title and metadata quote the question too, so content_b64 alone did not get
      // past the filter (ask NS-1793706713994-Y6HX). The whole body may come as body_b64.
      const b = decodeBodyB64(await readJson(req, 8 * 1024 * 1024));
      const text = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
      const kind = text(b.kind) as dataGovernance.GuardKind;
      if (!dataGovernance.GUARD_KINDS.includes(kind)) throw new HttpError(422, `kind must be one of ${dataGovernance.GUARD_KINDS.join(', ')}; got "${text(b.kind)}".`);
      // 15 Oct 2026: Render's edge filter blocks a request whose body reads like a shell
      // command ("curl https://…"), before it reaches this server. A playbook that tells a
      // person to run one was refused that way and reported as "the guard did not answer".
      // So the content may arrive base64 as content_b64, which the filter does not read.
      let content = text(b.content);
      if (typeof b.content_b64 === 'string' && b.content_b64) {
        const decoded = Buffer.from(b.content_b64, 'base64').toString('utf8');
        if (!decoded || Buffer.from(decoded, 'utf8').toString('base64').replace(/=+$/, '') !== b.content_b64.replace(/\s+/g, '').replace(/=+$/, '')) {
          throw new HttpError(422, 'content_b64 is not valid base64 of UTF-8 text.');
        }
        content = decoded;
      }
      const g = await dataGovernance.guard({
        workspace: text(b.workspace),
        title: text(b.title),
        content,
        kind,
        outcome: b.outcome === undefined || b.outcome === null ? null : text(b.outcome),
        source: text(b.source),
        run_id: b.run_id === undefined || b.run_id === null ? null : text(b.run_id),
        metadata: b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata) ? (b.metadata as Record<string, unknown>) : null,
        via: 'n8n',
        dry_run: b.dry_run === true,
      });
      return send(res, 200, { ok: true, ...g });
    }
    /**
     * The BHARAG write door (11 Nov 2026, Destiny; the Sovereign Context Layer). Until it, an n8n workflow asked
     * the guard above and then wrote to BHARAG itself on its own key, so the dashboard approved every write but
     * made none of them. Here the dashboard checks and writes in one step, with the workspace key it holds
     * (bharag.INGEST_KEY_VARS), and answers what BHARAG answered. Same body as the guard plus the document's
     * source_type, content_type and project_tags. 200 either way: `stored` true only when BHARAG returned an id;
     * a refusal is allow false with the reason; a workspace whose key is not set is not_configured, nothing sent.
     */
    if (p === '/api/engine/bharag-write') {
      if (method !== 'POST') throw new HttpError(405, 'POST { workspace, title, content (or content_b64), kind, outcome, source, run_id, metadata, source_type, content_type, project_tags }, or the whole body as body_b64.');
      const b = decodeBodyB64(await readJson(req, 8 * 1024 * 1024));
      const text = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
      const kind = text(b.kind) as dataGovernance.GuardKind;
      if (!dataGovernance.GUARD_KINDS.includes(kind)) throw new HttpError(422, `kind must be one of ${dataGovernance.GUARD_KINDS.join(', ')}; got "${text(b.kind)}".`);
      const workspace = text(b.workspace);
      if (!Object.prototype.hasOwnProperty.call(bharag.INGEST_KEY_VARS, workspace)) {
        throw new HttpError(422, `workspace must be one of ${Object.keys(bharag.INGEST_KEY_VARS).join(', ')}; got "${workspace}".`);
      }
      let content = text(b.content);
      if (typeof b.content_b64 === 'string' && b.content_b64) {
        const decoded = Buffer.from(b.content_b64, 'base64').toString('utf8');
        if (!decoded || Buffer.from(decoded, 'utf8').toString('base64').replace(/=+$/, '') !== b.content_b64.replace(/\s+/g, '').replace(/=+$/, '')) {
          throw new HttpError(422, 'content_b64 is not valid base64 of UTF-8 text.');
        }
        content = decoded;
      }
      const ws = workspace as bharag.IngestWorkspace;
      if (!bharag.ingestConfigured(ws)) {
        return send(res, 200, { ok: false, stored: false, allow: null, reason: 'not_configured', workspace, message: `${bharag.ingestKeyVar(ws)} is not set on this server, so nothing was sent to BHARAG.` });
      }
      const tags = Array.isArray(b.project_tags) ? b.project_tags.map((t) => text(t)).filter(Boolean) : [];
      const r = await bharag.ingest(
        ws,
        {
          title: text(b.title),
          content,
          source_type: text(b.source_type) || 'manual',
          content_type: text(b.content_type) || 'doc',
          project_tags: tags,
          metadata: b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata) ? (b.metadata as Record<string, unknown>) : {},
        },
        { kind, outcome: b.outcome === undefined || b.outcome === null ? null : text(b.outcome), source: text(b.source), run_id: b.run_id === undefined || b.run_id === null ? null : text(b.run_id), via: 'n8n' },
      );
      const refused = r.refused ?? null;
      return send(res, 200, {
        ok: r.ok,
        stored: r.ok && !!r.id,
        allow: refused ? false : true,
        id: r.id ?? null,
        workspace,
        reason: refused,
        guard_outcome: r.guard_outcome ?? null,
        redactions: r.redactions ?? {},
        key_variable: r.key_variable ?? null,
        message: r.detail,
      });
    }
    /**
     * The quality alert on demand (2026-10-03): what it would post now, or a
     * real check with { dry_run: false }. Same key and log as every engine write.
     */
    if (p === '/api/engine/quality-alert/check') {
      if (method !== 'POST') throw new HttpError(405, 'POST { dry_run }. dry_run defaults to true.');
      const b = await readJson(req, 4 * 1024);
      const r = await qualityAlert.check(b.dry_run !== false);
      await mirror.logWrite({ endpoint, kind: 'quality_alert', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${r.would_post.length} due, ${r.posted.length} posted, ${r.failed.length} failed`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...r });
    }
    /**
     * One engine event (2026-10-03, MG0X): POST the engine.event.v1 shape.
     * Append-only; a dedupe_key already held answers 200 recorded:false.
     */
    if (p === '/api/engine/events') {
      if (method !== 'POST') throw new HttpError(405, 'POST { event_type, subject_id, at?, lane?, actor?, source_ref?, detail?, dedupe_key? }.');
      const b = (await readJson(req, 32 * 1024)) as Record<string, unknown>;
      const subject = typeof b.subject_id === 'string' ? b.subject_id.trim().slice(0, 300) : undefined;
      const useRefused = doctrineConsumer.externalUseRefusal(b.event_type) ?? engineEvents.externalRefusal(b.event_type);
      if (useRefused) {
        await mirror.logWrite({ endpoint, kind: 'engine_events', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: subject || undefined, outcome: 'rejected', detail: useRefused, ms: Date.now() - t0 });
        throw new HttpError(403, useRefused);
      }
      try {
        const r = await engineEvents.record(b as unknown as engineEvents.EngineEvent);
        await mirror.logWrite({ endpoint, kind: 'engine_events', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: subject, outcome: r.recorded ? 'inserted' : 'unchanged', detail: `${String(b.event_type)}${r.recorded ? '' : ' (dedupe_key already held)'}`, ms: Date.now() - t0 });
        return send(res, r.recorded ? 201 : 200, { ok: true, shape: engineEvents.EVENT_SHAPE, ...r });
      } catch (e) {
        if (e instanceof engineEvents.EventError) {
          await mirror.logWrite({ endpoint, kind: 'engine_events', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: subject || undefined, outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(422, e.message);
        }
        throw e;
      }
    }
    /**
     * The vFarm stage gates and 5-rack offer (2026-10-09, 7S0O). GET reads
     * every record; POST { kind, object_id?, fields, by, fixture?, dry_run? }
     * creates or updates one through vfarmGates.writeGate, the same function
     * the MCP tool calls, so the order is enforced here too. A refusal is a
     * 409 with ok:false and its reason; nothing is written.
     */
    if (p === '/api/engine/vfarm-gates') {
      if (method === 'GET') return send(res, 200, { ok: true, ...(await vfarmGateAuto.scoreboard()) });
      if (method !== 'POST') throw new HttpError(405, 'GET, or POST { kind, object_id?, fields, by, reason, fixture?, dry_run? }.');
      const b = (await readJson(req, 128 * 1024)) as Record<string, unknown>;
      const oid = typeof b.object_id === 'string' && b.object_id.trim() ? b.object_id.trim() : undefined;
      try {
        const r = await vfarmGates.writeGate({
          kind: typeof b.kind === 'string' ? b.kind : '',
          object_id: oid ?? null,
          fields: (b.fields ?? {}) as Record<string, unknown>,
          fixture: typeof b.fixture === 'boolean' ? b.fixture : undefined,
          by: typeof b.by === 'string' ? b.by : '',
          reason: typeof b.reason === 'string' ? b.reason : '',
          via: 'engine',
          dry_run: b.dry_run === true,
        });
        await mirror.logWrite({ endpoint, kind: 'vfarm_gates', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: r.record.id, outcome: r.dry_run ? 'read' : !r.written ? 'unchanged' : r.created ? 'inserted' : 'updated', detail: r.message.slice(0, 500), ms: Date.now() - t0 });
        return send(res, r.written && r.created ? 201 : 200, r);
      } catch (e) {
        if (e instanceof vfarmGates.GateRefused) {
          await mirror.logWrite({ endpoint, kind: 'vfarm_gates', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: oid, outcome: 'rejected', detail: `${e.reason}: ${e.message}`.slice(0, 500), ms: Date.now() - t0 });
          return send(res, 409, { ok: false, written: false, reason: e.reason, message: `${e.message} Nothing was written.`, ...e.extra });
        }
        throw e;
      }
    }
    /**
     * The channel-post guard (2026-10-11): n8n's Bays — Slack Send asks before
     * it posts. A known destination answers decision "allow" and n8n posts as
     * it always has. An unknown one is not posted: the message is stored on an
     * approval and a card goes to a person (decision "held"), and it is posted
     * from here once approved. A card that could not be posted is "held_failed"
     * with raise:true. dry_run answers the verdict and stores nothing.
     */
    if (p === '/api/engine/p1-email-gate') {
      // n8n's email senders ask this before Gmail (GZ9J, SOP 4dc711f9). allow false: do not send. The refusal is already on record.
      if (method !== 'POST') throw new HttpError(405, 'POST { to, kind, send_id, where, link?, update? }.');
      const b = decodeBodyB64(await readJson(req, 128 * 1024));
      const s1 = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      if (!s1(b.to) || !s1(b.kind) || !s1(b.send_id)) throw new HttpError(422, 'to, kind and send_id are required.');
      const v = await p1EmailGate.guard({ to: s1(b.to), kind: s1(b.kind), send_id: s1(b.send_id), link: s1(b.link), update: b.update && typeof b.update === 'object' ? (b.update as p1EmailGate.Outgoing['update']) : null }, `n8n: ${s1(b.where) || 'unnamed'}`);
      await mirror.logWrite({ endpoint, kind: 'p1_email_gate', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: s1(b.send_id), outcome: v.allow ? 'read' : 'rejected', detail: v.allow ? (v.applies ? 'allowed: all three conditions met' : 'allowed: not a P1 pilot buyer') : `blocked: ${v.reasons.join('; ')}`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...v });
    }
    if (p === '/api/engine/cab02-guard-drill') {
      if (method !== 'POST') throw new HttpError(405, 'POST {}.');
      const d = await cab02Guard.drill();
      await mirror.logWrite({ endpoint, kind: 'cab02_guard', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `drill: off violation ${d.off.violation}, forced on-rack violation ${d.on_rack_forced.violation}`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...d });
    }
    if (p === '/api/engine/slack-destination') {
      if (method !== 'POST') throw new HttpError(405, 'POST { channel, text, parts?, thread_ts?, dry_run? }.');
      const b = decodeBodyB64(await readJson(req, 512 * 1024));
      const dest = typeof b.channel === 'string' ? b.channel.trim().replace(/^<[@#]?([A-Z0-9]+)(\|[^>]*)?>$/, '$1') : '';
      const text = typeof b.text === 'string' ? b.text : '';
      if (!/^[CDGUW][A-Z0-9]{6,}$/.test(dest) || !text.trim()) {
        await mirror.logWrite({ endpoint, kind: 'slack_destination', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: dest || undefined, outcome: 'rejected', detail: 'channel is not a Slack id, or text is empty', ms: Date.now() - t0 });
        throw new HttpError(422, 'channel (C…, G…, D… or U…) and a non-empty text are required.');
      }
      const verdict = await slackTools.destinationVerdict(dest);
      if (verdict.known || b.dry_run === true) {
        await mirror.logWrite({ endpoint, kind: 'slack_destination', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: dest, outcome: 'read', detail: `${verdict.known ? 'allow' : 'would hold'}: ${verdict.why}`, ms: Date.now() - t0 });
        return send(res, 200, { ok: true, decision: verdict.known ? 'allow' : 'would_hold', destination: dest, why: verdict.why, dry_run: b.dry_run === true });
      }
      const tool = mcpToolByName('post_channel_message', 'write');
      if (!tool) throw new HttpError(500, 'post_channel_message is not registered.');
      const args: Record<string, unknown> = { destination: dest, text, ...(Array.isArray(b.parts) ? { parts: b.parts } : {}), ...(typeof b.thread_ts === 'string' && b.thread_ts.trim() ? { thread_ts: b.thread_ts.trim() } : {}) };
      const a = (await callerStore.run({ agent: 'bays' }, () => tool.handler(args, { access: 'write', startedAt: STARTED_AT, dispatch: async () => ({ status: 404, body: null }), agent: 'bays' }))) as Record<string, unknown>;
      const heldOk = a.reason === 'awaiting_approval';
      await mirror.logWrite({ endpoint, kind: 'slack_destination', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: dest, outcome: heldOk ? 'unchanged' : 'error', detail: `${heldOk ? 'held' : 'held, and the card was not posted'}: ${verdict.why} (${String(a.approval_id ?? 'no approval id')})`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, decision: heldOk ? 'held' : 'held_failed', raise: !heldOk, destination: dest, why: verdict.why, approval_id: a.approval_id ?? null, card_link: a.card_link ?? null, message: heldOk ? `Nothing was posted. ${dest} is ${verdict.why}, so the message is waiting on an Approve / Deny card (${String(a.card_link)}). Only Destiny or Jason can decide; it is posted from the dashboard once approved. Do not post it again.` : `Nothing was posted, and nobody could be asked to approve: ${String(a.message ?? a.reason)}.` });
    }
    /**
     * A tag on Bays goes to Genie (23 Nov 2026, Destiny: "let's have bays redirect whatever is asked to genie").
     * Bays — Front Door posts here when someone tags Bays in a channel, and the ask is handed over through
     * ask_genie's own handler, so the checks (a known person, a known channel), the audit line and the
     * genie_handoff_requested event are the tool's. Genie answers in the thread as if it had been tagged.
     * handed_over false means nothing reached Genie: n8n posts the old pointer and raises.
     */
    if (p === '/api/engine/genie-handoff') {
      if (method !== 'POST') throw new HttpError(405, 'POST { question, channel_id, thread_ts, asked_by, dry_run? }.');
      const b = decodeBodyB64(await readJson(req, 256 * 1024));
      const tool = mcpToolByName('ask_genie', 'write');
      if (!tool) throw new HttpError(500, 'ask_genie is not registered.');
      const question = String(b.question ?? '').replace(/<@U0BD5EA1F71(\|[^>]*)?>/g, '').trim();
      const args: Record<string, unknown> = { question, channel_id: b.channel_id, thread_ts: b.thread_ts, asked_by: b.asked_by, ...(b.dry_run === true ? { dry_run: true } : {}) };
      const a = (await callerStore.run({ agent: 'bays' }, () => tool.handler(args, { access: 'write', startedAt: STARTED_AT, dispatch: async () => ({ status: 404, body: null }), agent: 'bays' }))) as Record<string, unknown>;
      const handed = a.handed_over === true || (a.ok === true && a.dry_run === true);
      await mirror.logWrite({ endpoint, kind: 'genie', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: `${String(b.channel_id ?? '')}/${String(b.thread_ts ?? '')}`, outcome: handed ? (b.dry_run === true ? 'read' : 'inserted') : 'rejected', detail: handed ? `handed to Genie${b.dry_run === true ? ' (dry run)' : ''}` : `not handed over: ${String(a.reason ?? '')} ${String(a.message ?? '')}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, { ...a, handed_over: a.handed_over === true, raise: !handed });
    }
    /**
     * Codex self-heal, K1 and K2 (16 Dec 2026, codexSelfHeal.ts, SOP d4db78f8): n8n's Error Handler posts a failed
     * Codex save with the review output it preserved. A 200 with ok:false is a business answer; `raise: true` means a
     * person must look (a safety stop or a spent budget).
     */
    if (p === '/api/engine/codex-self-heal') {
      if (method !== 'POST') throw new HttpError(405, 'POST { submission_id, fields, failure: {status, message}, review_at, transcript_at?, probe?, failed_run?, builder_user_id?, dry_run? }.');
      const b = (await readJson(req, 1024 * 1024)) as Record<string, unknown>;
      const fields = b.fields && typeof b.fields === 'object' && !Array.isArray(b.fields) ? (b.fields as Record<string, unknown>) : null;
      const sub = typeof b.submission_id === 'string' ? b.submission_id.trim() : '';
      if (!sub || !fields) throw new HttpError(422, 'submission_id and fields (the preserved Codex fields) are required.');
      const f = (b.failure && typeof b.failure === 'object' ? b.failure : {}) as Record<string, unknown>;
      const r = await codexSelfHeal.run({
        submission_id: sub, fields,
        failure: { status: typeof f.status === 'number' ? f.status : null, message: typeof f.message === 'string' ? f.message : null },
        failed_run: typeof b.failed_run === 'string' ? b.failed_run : null,
        review_at: typeof b.review_at === 'string' ? b.review_at : null,
        transcript_at: typeof b.transcript_at === 'string' ? b.transcript_at : null,
        probe: Array.isArray(b.probe) ? b.probe.map((x) => x === true) : null,
        builder_user_id: typeof b.builder_user_id === 'string' ? b.builder_user_id : null,
        loop_id: typeof b.loop_id === 'string' ? b.loop_id : null,
        dry_run: b.dry_run === true,
      });
      await mirror.logWrite({ endpoint, kind: 'codex', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: sub, outcome: r.ok ? (r.outcome === 'dry_run' ? 'read' : 'updated') : 'rejected', detail: `self-heal ${r.klass ?? 'unclassified'}: ${r.outcome} ${r.code ?? ''}`.slice(0, 400), ms: Date.now() - t0 });
      return send(res, 200, r);
    }
    /**
     * Codex self-heal, the hook (16 Dec 2026, codexRunFields.ts): Bays — Error Handler gives the failed execution's id;
     * this reads that run (bounded), and answers the payload the runner's webhook takes: the Codex fields rebuilt from
     * the run's recorded review output, and the failure the write node recorded. `matches: false` says why the run is
     * not a Codex save failure (another workflow, another node), so the handler does nothing with it. Reads only.
     */
    if (p === '/api/engine/codex-self-heal-prepare') {
      if (method !== 'POST') throw new HttpError(405, 'POST { execution_id }.');
      const b = (await readJson(req, 16 * 1024)) as Record<string, unknown>;
      const id = String(b.execution_id ?? '').trim();
      if (!/^\d+$/.test(id)) throw new HttpError(422, 'execution_id (the failed n8n execution id) is required.');
      const d = await n8n.executionDetailBounded(id, 24 * 1024 * 1024);
      let out: Record<string, unknown>;
      if (d.status !== 'ok') out = { ok: true, matches: false, reason: d.status === 'gone' ? 'n8n no longer holds that execution.' : `The execution is too large to read (${d.bytes} bytes).` };
      else {
        const ex = d.execution as unknown as { workflowData?: { name?: string }; data?: { resultData?: { runData?: Record<string, unknown>; error?: unknown } } };
        const runData = ex.data?.resultData?.runData ?? {};
        const wfName = ex.workflowData?.name ?? '';
        const wrote = (runData[codexRunFields.WRITE_NODE] as Array<{ error?: unknown }> | undefined)?.[0];
        if (wfName !== codexRunFields.WORKFLOW_NAME || !wrote || !wrote.error) out = { ok: true, matches: false, reason: `Not a failed Codex save (workflow "${wfName}", write node ${wrote ? 'ran without an error' : 'did not run'}).` };
        else {
          const rb = codexRunFields.rebuild(runData, new Date().toISOString());
          out = rb.ok
            ? { ok: true, matches: true, submission_id: rb.submission_id, builder_user_id: rb.builder_user_id, fields: rb.fields, failure: codexRunFields.failureOf(runData, ex.data?.resultData?.error), review_at: rb.review_at, transcript_at: rb.transcript_at, failed_run: id }
            : { ok: true, matches: true, rebuilt: false, reason: rb.reason, failure: codexRunFields.failureOf(runData, ex.data?.resultData?.error), failed_run: id, raise: true };
        }
      }
      await mirror.logWrite({ endpoint, kind: 'codex', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: id, outcome: 'read', detail: `self-heal prepare: matches ${String(out.matches)}${out.reason ? ` — ${String(out.reason).slice(0, 200)}` : ''}`, ms: Date.now() - t0 });
      return send(res, 200, out);
    }
    /**
     * Void a parked log from n8n (2026-10-25, layer0Void.ts): the Void this log
     * button on the builder's parked-log form opens a pop-up asking why, and its
     * submit lands here with the Slack id of whoever clicked. The rules are
     * voidLog's; void_parked_log is the same function over MCP. A refusal is a
     * 200 with ok:false, reason and a sentence n8n shows the person as it is;
     * `raise: true` means the void landed but a Slack post did not.
     */
    if (p === '/api/engine/layer0/void') {
      if (method !== 'POST') throw new HttpError(405, 'POST { log, requester_user_id, reason, replaced_by?, dry_run? }.');
      const b = (await readJson(req, 16 * 1024)) as Record<string, unknown>;
      const requester = typeof b.requester_user_id === 'string' ? b.requester_user_id.trim() || null : null;
      const args = { log: b.log, requester_user_id: requester, reason: b.reason, replaced_by: b.replaced_by, dry_run: b.dry_run === true };
      const audit = await writeTools.auditOpen({ tool: 'void_parked_log', args, access: 'engine', kind: 'layer0', requester, dry_run: args.dry_run });
      try {
        const r = await layer0Void.voidLog({
          ref: typeof b.log === 'string' || typeof b.log === 'number' ? String(b.log) : '',
          requester_user_id: requester,
          reason: typeof b.reason === 'string' ? b.reason : null,
          replaced_by: typeof b.replaced_by === 'string' ? b.replaced_by : null,
          dry_run: args.dry_run,
          actor: `n8n:${requester ?? 'unknown'}`,
        });
        await writeTools.auditClose(audit, { outcome: args.dry_run ? 'dry_run' : r.ok ? 'applied' : 'applied_with_errors', detail: 'message' in r && r.message ? String(r.message) : args.dry_run ? 'dry run' : `voided by ${r.voided_by}`, record_id: r.row_id, natural_id: r.submission_id, after: r });
        return send(res, 200, { ...r, audit_id: audit });
      } catch (e) {
        if (e instanceof layer0Void.VoidError) {
          await writeTools.auditClose(audit, { outcome: 'refused', detail: `${e.reason}: ${e.message}`, guard_result: { reason: e.reason } });
          await mirror.logWrite({ endpoint, kind: 'layer0', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: typeof b.log === 'string' ? b.log : undefined, outcome: 'rejected', detail: `${e.reason}: ${e.message}`.slice(0, 500), ms: Date.now() - t0 });
          return send(res, 200, { ok: false, voided: false, reason: e.reason, message: `${e.message} Nothing was changed.`, audit_id: audit });
        }
        await writeTools.auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
        throw e;
      }
    }
    /**
     * One click on an approval card (2026-10-04, 8185). n8n's Bays — Front Door
     * checks Slack's signature and sends the click here; the Slack id it
     * carries is the only thing that says who decided, so this route is only
     * as trustworthy as that check. A business answer (not an approver,
     * already decided) is a 200 with ok:false; `raise: true` means something
     * the person was told would happen did not, and n8n raises it.
     */
    if (p === '/api/engine/approvals/decide') {
      if (method !== 'POST') throw new HttpError(405, 'POST { approval_id, decision: "approve" | "deny", user_id, channel_id? }.');
      const b = (await readJson(req, 16 * 1024)) as Record<string, unknown>;
      const approvalId = typeof b.approval_id === 'string' ? b.approval_id.trim() : '';
      const said = typeof b.decision === 'string' ? b.decision.trim().toLowerCase() : '';
      const decision = said === 'approve' || said === approvals.ACTION_APPROVE ? 'approve' : said === 'deny' || said === approvals.ACTION_DENY ? 'deny' : null;
      const userId = typeof b.user_id === 'string' ? b.user_id.trim() : '';
      if (!approvalId || !decision || !/^[UW][A-Z0-9]{6,}$/.test(userId)) {
        await mirror.logWrite({ endpoint, kind: 'approvals', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: approvalId || undefined, outcome: 'rejected', detail: 'approval_id, decision (approve or deny) and a Slack user_id are all required', ms: Date.now() - t0 });
        throw new HttpError(422, 'approval_id, decision ("approve" or "deny") and user_id (a Slack user id) are all required.');
      }
      // A vFarm gate card (2026-10-09, 7S0O) uses the same two buttons; its id starts VFP-.
      // A code check card (2 Nov 2026) has one button, Mark reviewed; its id starts CCR-.
      // A held pay release card (18 Nov 2026, D7): Release / Not yet; its id starts HPR-.
      // A proof type nudge on Jason's review card (5 Dec 2026, D6): its id starts PTN-.
      const r = pastDueMiss.isCardId(approvalId)
        ? await pastDueMiss.click({ id: approvalId, user_id: userId, why: typeof b.why === 'string' ? b.why : null, channel_id: typeof b.channel_id === 'string' ? b.channel_id.trim() : null })
        : proofWatch.isNudgeId(approvalId)
        ? await proofWatch.decide({ id: approvalId, decision, user_id: userId, channel_id: typeof b.channel_id === 'string' ? b.channel_id.trim() : null })
        : heldPayWatch.isCardId(approvalId)
        ? await heldPayWatch.decide({ id: approvalId, decision, user_id: userId })
        : codeCheckDraft.isDraftId(approvalId)
        ? await codeCheckDraft.click({ id: approvalId, decision, user_id: userId })
        : codeCheckWatch.isReviewId(approvalId)
        ? await codeCheckWatch.markReviewed({ id: approvalId, user_id: userId })
        : vfarmGateAuto.isPromptId(approvalId)
        ? await vfarmGateAuto.decide({ prompt_id: approvalId, decision, user_id: userId, channel_id: typeof b.channel_id === 'string' ? b.channel_id.trim() : null, why: typeof b.why === 'string' ? b.why : null, trigger_id: typeof b.trigger_id === 'string' ? b.trigger_id : null })
        : await approvals.decide({ approval_id: approvalId, decision, user_id: userId, channel_id: typeof b.channel_id === 'string' ? b.channel_id.trim() : null, why: typeof b.why === 'string' ? b.why : null, trigger_id: typeof b.trigger_id === 'string' ? b.trigger_id : null });
      await mirror.logWrite({
        endpoint,
        kind: 'approvals',
        method,
        key_label: 'DASHBOARD_INBOUND_KEY',
        natural_id: approvalId,
        outcome: r.status === 404 ? 'rejected' : r.body.ok === true ? 'updated' : r.body.raise === true ? 'error' : 'unchanged',
        detail: `${decision} by ${userId}: ${String(r.body.reason ?? (r.body.done === true ? 'done' : r.body.decision ?? ''))}${typeof r.body.message === 'string' ? ` — ${r.body.message.slice(0, 200)}` : ''}`,
        ms: Date.now() - t0,
      });
      return send(res, r.status, r.body);
    }
    /** A Self-Improvement card press or its why pop-up, signature checked by n8n's Bays — Front Door. */
    if (p === '/api/engine/si-decisions/slack') {
      if (method !== 'POST') throw new HttpError(405, 'POST { action_id, value, user_id, channel_id, message_ts, trigger_id, view }.');
      const r = await siCardClicks.click((await readJson(req, 64 * 1024)) as siCardClicks.Press);
      await mirror.logWrite({ endpoint, kind: 'si_decisions', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: r.status !== 200 ? 'rejected' : r.body.raise === true ? 'error' : r.body.ok ? 'updated' : 'unchanged', detail: `${String(r.body.reason ?? '')}${typeof r.body.message === 'string' ? ` — ${r.body.message.slice(0, 200)}` : ''}`, ms: Date.now() - t0 });
      return send(res, r.status, r.body);
    }
    if (p === '/api/engine/retention/run') {
      if (method !== 'POST') throw new HttpError(405, 'POST { dry_run, as_of }. as_of is accepted only with dry_run: true.');
      const b = await readJson(req, 16 * 1024);
      try {
        const r = await dataGovernance.runAndRecord({ dry_run: b.dry_run === true, as_of: typeof b.as_of === 'string' ? b.as_of : undefined }, 'DASHBOARD_INBOUND_KEY');
        return send(res, 200, { ok: true, ...r });
      } catch (e) {
        throw new HttpError(422, e instanceof Error ? e.message : String(e));
      }
    }

    /**
     * Move a lead between stages from n8n (2026-10-03, VFIG): the Stage 2
     * follow-up path posts { buyer_intake_id, stage: 2, by, reason } when a
     * lead enters it. Same key and log as every other engine write.
     */
    /**
     * The same invite from n8n or a person's tool (14 Oct 2026), by the lead's
     * buyer_intake_id: { buyer_intake_id, by, resend, dry_run }.
     */
    /** The Stripe ledger's canonical read-back (17 Oct 2026, D4): stored events and each lead's payment. */
    if (p === '/api/engine/vfarm-payments') {
      if (method !== 'GET') throw new HttpError(405, 'GET the Stripe ledger.');
      const r = await stripeLedger.readBack({ lead_id: url.searchParams.get('lead_id'), limit: Number(url.searchParams.get('limit')) || 50 });
      await mirror.logWrite({ endpoint, kind: 'stripe_events', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${r.events.length} events, ${r.payments.length} payments`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...r });
    }
    /**
     * vFarm entitlement (31 Oct 2026, Destiny — Jason's contract, #bha-coordination
     * 1793375674.351769): vFarm reads one farm's record by farm_id on the snapshot's own
     * key and keeps the last good copy. No record is a 200 with found: false, so vFarm
     * caches the Monitor / pending floor rather than retrying a 404. Read only.
     */
    if (p === '/api/engine/vfarm-entitlement') {
      if (method !== 'GET') throw new HttpError(405, 'GET ?farm_id=<vFarm farm id>. The Engine record is the only writer; vFarm only reads it.');
      try {
        const r = await vfarmEntitlement.read(url.searchParams.get('farm_id'));
        await mirror.logWrite({ endpoint, kind: 'vfarm_entitlement', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: r.farm_id, outcome: 'read', detail: r.found ? `${r.record_id}: plan ${r.plan ?? 'none'}, ${r.status}` : 'no record: floor', ms: Date.now() - t0 });
        return send(res, 200, { ok: true, ...r });
      } catch (e) {
        if (e instanceof vfarmEntitlement.EntitlementError) {
          await mirror.logWrite({ endpoint, kind: 'vfarm_entitlement', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }
    if (p === '/api/engine/vfarm-leads/intake-2/invite') {
      if (method !== 'POST') throw new HttpError(405, 'POST { buyer_intake_id, by, resend, dry_run }.');
      const body = (await readJson(req)) as Record<string, unknown>;
      const intake = typeof body.buyer_intake_id === 'string' ? body.buyer_intake_id.trim() : '';
      try {
        const id = await intake2.leadIdByBuyer(intake);
        const r = await intake2.issueInvite(id, { by: typeof body.by === 'string' ? body.by : 'engine', resend: body.resend === true, dry_run: body.dry_run === true });
        await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: intake, outcome: r.ok ? 'updated' : 'error', detail: `intake-2 invite: ${r.reason}${r.send?.error ? ` — ${r.send.error.slice(0, 200)}` : ''}`, ms: Date.now() - t0 });
        return send(res, r.ok ? 200 : 502, r);
      } catch (e) {
        if (e instanceof intake2.Intake2Error) {
          await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: intake || undefined, outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
        }
        throw e;
      }
    }

    if (p === '/api/engine/vfarm-leads/stage') {
      if (method !== 'POST') throw new HttpError(405, 'POST { buyer_intake_id, stage, by, reason }.');
      const body = (await readJson(req)) as Record<string, unknown>;
      const intake = typeof body.buyer_intake_id === 'string' ? body.buyer_intake_id.trim() : '';
      try {
        const l = await earlyAccess.moveStage({ buyer_intake_id: intake }, Number(body.stage), typeof body.by === 'string' ? body.by : '', typeof body.reason === 'string' ? body.reason : null, 'engine');
        await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: intake, outcome: 'updated', detail: `moved to stage ${l.stage}`, ms: Date.now() - t0 });
        return send(res, 200, { ok: true, id: l.id, buyer_intake_id: intake, stage: l.stage, stage_history: l.stage_history });
      } catch (e) {
        if (e instanceof earlyAccess.SubmissionError) {
          await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', natural_id: intake || undefined, outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }

    if (p === '/api/engine/vfarm-lead-attribution') {
      if (method !== 'POST') throw new HttpError(405, 'POST { email, utm: { utm_source, ... }, page, at } after the website signup is saved.');
      const body = decodeBodyB64((await readJson(req)) as Record<string, unknown>);
      try {
        const a = earlyAccess.readAttribution(body);
        const w = await earlyAccess.storeAttribution(a);
        await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'inserted', detail: `attribution: ${w.utm_keys.length ? w.utm_keys.join(', ') : 'no utm tags'}${w.applied_to ? `, copied onto lead ${w.applied_to}` : ', no lead yet'}; label ${w.label}${w.label_applied_to ? ` on lead ${w.label_applied_to}` : ''}`, ms: Date.now() - t0 });
        return send(res, 201, { ok: true, ...w });
      } catch (e) {
        if (e instanceof earlyAccess.SubmissionError) {
          await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }
    if (p === '/api/engine/vfarm-leads') {
      if (method !== 'POST') throw new HttpError(405, 'POST one lead. An upsert on buyer_intake_id, so the same submission twice updates one row.');
      const body = await readJson(req, 256 * 1024);
      try {
        const w = await earlyAccess.storeFormA(body as Record<string, unknown>);
        await mirror.logWrite({
          endpoint,
          kind: 'vfarm_leads',
          method,
          key_label: 'DASHBOARD_INBOUND_KEY',
          natural_id: w.buyer_intake_id,
          outcome: w.stored === 'merged' ? 'updated' : w.inserted ? 'inserted' : 'updated',
          detail: `${w.stored === 'merged' ? `repeat sign-up added to lead ${w.merged_into?.id}, no new lead; ` : ''}${w.answers} answers${w.missing_questions.length ? `, ${w.missing_questions.length} questions not sent` : ''}${w.unexpected_questions.length ? `, ${w.unexpected_questions.length} unexpected` : ''}`,
          ms: Date.now() - t0,
        });
        return send(res, w.inserted ? 201 : 200, { ok: true, ...w });
      } catch (e) {
        if (e instanceof earlyAccess.SubmissionError) {
          await mirror.logWrite({ endpoint, kind: 'vfarm_leads', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }

    /**
     * The recovery plan (2026-09-23): what the next five-minute tick would do,
     * read from what is held and calling nothing. Above the kind routes,
     * because `recovery/plan` would otherwise read as kind + row id.
     */
    /**
     * Research signals (2026-10-11, Q9CR): what is waiting on the daily budget
     * or on credit, for Monday's research digest. GET, read only. `all=1`
     * returns the newest signals in every state.
     */
    /**
     * The change record (25 Nov 2026, PT9J / MPMD Part A). GET, read only: every state change in a
     * window with Jason's six change fields and the two approver fields. `since`, `until`, `lane`,
     * `kind`, `record_id`, `limit`, `offset`.
     */
    if (p === '/api/engine/change-record') {
      if (method !== 'GET') throw new HttpError(405, 'GET the change record. It is a read: nothing is written through it.');
      const sp = new URL(req.url ?? '', 'http://x').searchParams;
      const r = await changeRecord.read({ since: sp.get('since'), until: sp.get('until'), lane: sp.get('lane'), kind: sp.get('kind'), record_id: sp.get('record_id'), limit: Number(sp.get('limit')) || undefined, offset: Number(sp.get('offset')) || undefined }).catch((e: unknown) => {
        throw new HttpError(422, e instanceof Error ? e.message : String(e));
      });
      await mirror.logWrite({ endpoint, kind: 'change_record', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${r.total} change(s) ${r.window.since.slice(0, 10)} to ${r.window.until.slice(0, 10)}`, ms: Date.now() - t0 });
      return send(res, 200, r);
    }
    if (p === '/api/engine/research-signals') {
      if (method !== 'GET') throw new HttpError(405, 'GET the signals. The pass runs on its own clock, or through the MCP tool run_research_signals.');
      const all = new URL(req.url ?? '', 'http://x').searchParams.get('all') === '1';
      const r = await researchSignals.read({ held_only: !all, limit: 200 });
      await mirror.logWrite({ endpoint, kind: 'research_signals', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `${all ? 'all' : 'waiting'}: ${(r.signals as unknown[]).length} signal(s)`, ms: Date.now() - t0 });
      return send(res, 200, { ok: true, ...r });
    }

    /**
     * The weekly engine health report (19 Oct 2026, D2.7). GET, read only: n8n's
     * `Engine — Weekly Health Report` asks for it every Monday and posts `slack_text`
     * as Bays. `now` may move the report back to an earlier week, for a rerun.
     */
    /**
     * The week's twin critique into BHARAG (19 Oct 2026, LOOP-RYHY). POST, once a week: n8n
     * calls it after the report has posted. A repeat answers with the document already filed.
     */
    if (p === '/api/engine/health-report/twin-critique') {
      if (method !== 'POST') throw new HttpError(405, 'POST to file the week\'s twin critique.');
      const qs = new URL(req.url ?? '', 'http://x').searchParams;
      const at = qs.get('now');
      const nowParam = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : undefined;
      const dry = qs.get('dry_run') === 'true' || qs.get('dry_run') === '1';
      const r = await healthReport.fileTwinCritique({ now: nowParam, dry_run: dry });
      await mirror.logWrite({ endpoint, kind: 'health_report', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: r.ok ? (r.filed ? 'inserted' : 'unchanged') : 'error', detail: `twin critique ${r.week}: ${r.detail}`, ms: Date.now() - t0 });
      return send(res, r.ok ? 200 : 502, r);
    }

    if (p === '/api/engine/health-report') {
      if (method !== 'GET') throw new HttpError(405, 'GET the report. Posting it is the n8n workflow\'s job.');
      const at = new URL(req.url ?? '', 'http://x').searchParams.get('now');
      const nowParam = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : undefined;
      const r = await healthReport.build({ now: nowParam });
      await mirror.logWrite({ endpoint, kind: 'health_report', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `week of ${r.data.period.label}: ${r.slack_text.length} chars`, ms: Date.now() - t0 });
      return send(res, 200, r);
    }

    if (p === '/api/engine/recovery/plan') {
      if (method !== 'GET') throw new HttpError(405, 'GET the plan. It calls nothing; the watcher itself runs on its own clock.');
      const plan = await recovery.plan();
      await mirror.logWrite({ endpoint, kind: 'recovery', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'read', detail: `plan: ${plan.waiting.length} waiting, ${plan.replaying.length} replaying`, ms: Date.now() - t0 });
      return send(res, 200, plan);
    }

    const one = p.match(/^\/api\/engine\/([^/]+)$/);
    const withId = p.match(/^\/api\/engine\/([^/]+)\/([^/]+)$/);

    /**
     * The lookup: GET /api/engine/:kind (2026-09-21, Destiny).
     *
     * BHA's Airtable workspace hit its monthly API cap on 20 Sep at about
     * 23:00 UTC and every n8n workflow that reads or writes Airtable is
     * failing, so Airtable is being cut out of the engine: every Airtable node
     * becomes an HTTPS call to this dashboard, and these tables become the
     * only record. n8n could already write a whole record here. It could not
     * read one back, which an Airtable node does constantly — so this exists,
     * and **it is the only readable thing under /api/engine.**
     *
     * The 403 that used to cover the whole prefix still covers everything
     * else, on every other method and on the internal loopback (see
     * dispatchApi), which refuses this prefix by name whatever the method.
     *
     * Same key, same header, same log. A lookup lands on engine_writes as
     * `read` rather than as one of the write outcomes, so a reader counting
     * what the engine actually wrote can leave the reads out — which is why it
     * is its own outcome rather than a detail on an existing one.
     */
    if (method === 'GET') {
      const kind = one?.[1] ?? null;
      if (!kind || !mirror.isKind(kind)) {
        const detail = withId ? 'a row id in the path' : kind ? 'unknown kind' : 'no kind';
        await mirror.logWrite({ endpoint, kind: kind ?? '-', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail, ms: Date.now() - t0 });
        throw new HttpError(
          404,
          withId
            ? `GET /api/engine/${withId[1]} reads rows; a row id is a query parameter rather than a path segment — GET /api/engine/${withId[1]}?id=${withId[2]}. The path with an id on it is PATCH only.`
            : `"${kind ?? ''}" is not a kind this engine holds. One of: ${mirror.KIND_LIST.join(', ')}.`,
        );
      }

      /**
       * Every filter, in the order it arrived, all ANDed (2026-09-22).
       *
       * Two spellings, and both end up in the same list. A bare reserved column
       * name — `natural_id=…`, `builder_id=…` — is an equality filter, which is
       * what it has always been. A prefixed one is an operator: `f.` equals,
       * `nf.` does not (and matches a row missing the field), `c.` contains,
       * `in.` any of, `gte.`/`lte.` string comparison. The prefix form works on
       * a reserved column too, which is what makes `c.natural_id=LOOP-17880`
       * possible.
       *
       * The names are Airtable's own, spaces and all, so they arrive
       * percent-encoded and `URLSearchParams` has already decoded them:
       * `f.Jason%20Status` is the key `Jason Status`, and `f.Layer1%20Review%20`
       * keeps the trailing space that field really has. A field name goes into
       * the statement as a bound parameter, never concatenated — see
       * mirror.lookup.
       *
       * Anything else in the query string is left alone: `limit`, `order` and
       * `lane` are read below, and an unprefixed name that is not a reserved
       * column is not a filter, so a stray parameter cannot silently narrow a
       * result.
       */
      const filters: mirror.LookupFilter[] = [];
      const reserved = new Set<string>(mirror.LOOKUP_FILTER_COLUMNS);
      for (const [k, v] of url.searchParams) {
        const dot = k.indexOf('.');
        if (dot > 0 && mirror.isLookupOperator(k.slice(0, dot))) {
          const name = k.slice(dot + 1);
          if (!name) {
            throw new HttpError(400, `A filter needs a name after "${k.slice(0, dot)}." — f.Jason%20Status=Approved. Airtable itself refuses a request that names an empty field, and so does this.`);
          }
          filters.push({ op: k.slice(0, dot) as mirror.LookupOperator, name, value: v });
          continue;
        }
        if (reserved.has(k)) filters.push({ op: 'f', name: k, value: v });
      }

      const orderParam = url.searchParams.get('order');
      if (orderParam !== null && orderParam !== 'created_asc' && orderParam !== 'created_desc') {
        throw new HttpError(400, `"order": "${orderParam}" is not an order. One of: created_desc (the default), created_asc.`);
      }
      const limitParam = url.searchParams.get('limit');
      if (limitParam !== null && !/^\d+$/.test(limitParam.trim())) {
        throw new HttpError(400, `"limit": "${limitParam}" is not a number. Between 1 and ${mirror.LOOKUP_LIMIT_MAX}; the default is ${mirror.LOOKUP_LIMIT_DEFAULT}.`);
      }

      try {
        const r = await mirror.lookup(kind, {
          filters,
          limit: limitParam === null ? mirror.LOOKUP_LIMIT_DEFAULT : Number(limitParam),
          order: orderParam === 'created_asc' ? 'created_asc' : 'created_desc',
        });
        const named = filters.map((f) => mirror.describeFilter(f));
        await mirror.logWrite({
          endpoint,
          kind,
          method,
          key_label: 'DASHBOARD_INBOUND_KEY',
          outcome: 'read',
          // What was asked and what came back, so an empty answer on the log
          // can be told apart from a filter nobody sent.
          detail: `${named.length ? named.join(' AND ') : 'no filter'} → ${r.rows.length} of ${r.count}`,
          ms: Date.now() - t0,
        });
        // Loops also carry the one open-loop total (2026-09-23), so a workflow
        // asking "how many loops are open" gets the figure Home prints rather
        // than whatever its own filter happened to count.
        return send(res, 200, { kind: r.kind, count: r.count, rows: r.rows, ...(kind === 'loops' ? { open_loops: await store.countOpenLoops() } : {}) });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const status = e instanceof mirror.MirrorError ? e.status : 500;
        await mirror.logWrite({ endpoint, kind, method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: status >= 500 ? 'error' : 'rejected', detail: message, ms: Date.now() - t0 });
        throw new HttpError(status, message);
      }
    }

    /**
     * The partial update: PATCH /api/engine/:kind/:id (2026-09-21, Destiny).
     *
     * The other half of what an Airtable node does that a whole-record POST
     * cannot: set one field and leave the rest of the row alone. `fields` is
     * merged into the stored blob, keys not sent are untouched, and a key sent
     * as null is removed. The promoted columns are re-derived from the merged
     * blob so they cannot drift from it — see mirror.patchFields, which is
     * also where the single-statement merge and the `changed` comparison live.
     *
     * The id in the path is this table's own bigint id, which is what the
     * lookup above returns. Not the Airtable record id: a row the engine wrote
     * before Airtable had it has no record id at all, and after the cut there
     * will be rows that never have one.
     */
    if (method === 'PATCH') {
      /**
       * Two paths, one merge (2026-09-22).
       *
       *   PATCH /api/engine/:kind/:id
       *   PATCH /api/engine/:kind/by-natural/:natural_id
       *
       * The second exists because n8n holds `loop_id` and `Submission ID`, not
       * this database's bigint id. Making every workflow look the id up first
       * and feed it back in is two calls for one change with a race in between,
       * which is the shape an Airtable node never had.
       *
       * `by-natural` resolves to exactly one row or refuses — 404 for none, 409
       * naming both ids for more than one — and everything after that point is
       * the ordinary path, so the two cannot merge differently.
       */
      const byNatural = p.match(/^\/api\/engine\/([^/]+)\/by-natural\/(.+)$/);
      if (!withId && !byNatural) {
        await mirror.logWrite({ endpoint, kind: one?.[1] ?? '-', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: 'no row id in the path', ms: Date.now() - t0 });
        throw new HttpError(
          404,
          `PATCH /api/engine/:kind/:id, where :id is the row id GET /api/engine/:kind returns — or PATCH /api/engine/:kind/by-natural/:natural_id to name the row by its own id instead. :kind is one of: ${mirror.KIND_LIST.join(', ')}.`,
        );
      }
      const kind = byNatural ? byNatural[1] : withId![1];
      if (!mirror.isKind(kind)) {
        await mirror.logWrite({ endpoint, kind, method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: 'unknown kind', ms: Date.now() - t0 });
        throw new HttpError(404, `"${kind}" is not a kind this engine holds. One of: ${mirror.KIND_LIST.join(', ')}.`);
      }
      /**
       * Resolved before the body is read, so a natural id that names no row —
       * or two — costs nothing and is refused with the same shape whether the
       * body was valid or not.
       */
      let rowId: string;
      const naturalKey = byNatural ? decodeURIComponent(byNatural[2]) : null;
      const ctx: engineWrite.WriteCtx = { endpoint, method, key_label: 'DASHBOARD_INBOUND_KEY', t0 };
      if (naturalKey !== null) {
        try {
          rowId = await engineWrite.resolveRow(kind, naturalKey, ctx);
        } catch (e) {
          throw new HttpError(e instanceof mirror.MirrorError ? e.status : 500, e instanceof Error ? e.message : String(e));
        }
      } else {
        rowId = decodeURIComponent(withId![2]);
      }
      const body = decodeBodyB64(await readJson(req, 512 * 1024));
      decodeFieldsB64(body);
      const patch = body.fields;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        await mirror.logWrite({ endpoint, kind, method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: '"fields" was missing or not an object', ms: Date.now() - t0 });
        throw new HttpError(422, '"fields" is required and must be an object holding only the keys to change — { "fields": { "Status": "Closed" } }. Send null for a key to remove it; a key not sent is left exactly as it is.');
      }
      try {
        // The same function the MCP write tools call (engineWrite.ts): the
        // merge, the status dating and the log line, in one place. `r`
        // carries `changed`, decided by Postgres, beside the whole row.
        const patched = await engineWrite.patchRecord(kind, rowId, patch as Record<string, unknown>, ctx, naturalKey);
        // A pattern whose text an n8n PATCH changed is sent to BHARAG again (2026-10-15, D2),
        // the same as update_record does; its outcome travels in the answer and never fails the write.
        if (kind === 'patterns' && patched.changed && writeTools.touchesPatternText(patch as Record<string, unknown>)) {
          const bharag = await writeTools.reingestPattern(rowId, `engine:PATCH ${p}`, { access: 'write' } as never);
          return send(res, 200, { ...patched, reingested_to_bharag: bharag.ok, bharag });
        }
        return send(res, 200, patched);
      } catch (e) {
        throw new HttpError(e instanceof mirror.MirrorError ? e.status : 500, e instanceof Error ? e.message : String(e));
      }
    }

    const m = one;
    if (!m) throw new HttpError(404, `POST /api/engine/:kind, where :kind is one of: ${mirror.KIND_LIST.join(', ')}.`);
    const kind = m[1];
    /**
     * The pay ledger posts to one route and says which of its tables the row
     * belongs to in the body, rather than to three kind-named routes.
     *
     * That is what n8n was given, so it is what this accepts. The body's `kind`
     * is read before anything else looks at it and mapped onto the mirror kind;
     * everything after this point is the ordinary path, so a pay row lands with
     * the same envelope, the same auth and the same write log as any other. The
     * three kind-named routes work too — this only adds a name for them.
     */
    if (kind === 'pay' && method === 'POST') {
      const peek = await readJson(req, 256 * 1024);
      const said = typeof peek.kind === 'string' ? peek.kind.trim().toLowerCase() : '';
      const PAY_KINDS: Record<string, mirror.MirrorKind> = { session: 'pay_sessions', sessions: 'pay_sessions', statement: 'pay_statements', statements: 'pay_statements', builder: 'pay_builders', builders: 'pay_builders' };
      const mapped = PAY_KINDS[said];
      if (!mapped) {
        await mirror.logWrite({ endpoint, kind: 'pay', method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: `kind was ${said ? `"${said}"` : 'absent'}` });
        throw new HttpError(422, `"kind" is required on /api/engine/pay and must be "session" or "statement" — it decides which of the ledger's tables the row belongs to, and there is no safe default. Got ${said ? `"${said}"` : 'nothing'}.`);
      }
      try {
        const result = await mirror.upsert(mapped, peek as mirror.MirrorInput, 'engine');
        await mirror.logWrite({
          endpoint,
          kind: mapped,
          method,
          key_label: 'DASHBOARD_INBOUND_KEY',
          airtable_record_id: result.airtable_record_id,
          natural_id: result.natural_id,
          outcome: result.inserted ? 'inserted' : result.changed ? 'updated' : 'unchanged',
          detail: `via /api/engine/pay as "${said}", matched on ${result.matched_on}`,
          ms: Date.now() - t0,
        });
        return send(res, 200, {
          ok: true,
          id: result.id,
          kind: result.kind,
          airtable_record_id: result.airtable_record_id,
          natural_id: result.natural_id,
          outcome: result.inserted ? 'inserted' : result.changed ? 'updated' : 'unchanged',
          matched_on: result.matched_on,
        });
      } catch (e) {
        if (e instanceof mirror.MirrorError) {
          await mirror.logWrite({ endpoint, kind: mapped, method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: e.message, ms: Date.now() - t0 });
          throw new HttpError(e.status, e.message);
        }
        throw e;
      }
    }
    if (!mirror.isKind(kind)) {
      await mirror.logWrite({ endpoint, kind, method, key_label: 'DASHBOARD_INBOUND_KEY', outcome: 'rejected', detail: 'unknown kind' });
      throw new HttpError(404, `"${kind}" is not a kind this engine holds. One of: ${mirror.KIND_LIST.join(', ')}.`);
    }
    if (method !== 'POST') throw new HttpError(405, 'POST to upsert a whole record — the same row twice updates rather than duplicating. GET /api/engine/:kind to read rows back, PATCH /api/engine/:kind/:id to change part of one.');

    const body = decodeBodyB64(await readJson(req, 512 * 1024));
    decodeFieldsB64(body);
    try {
      // The same function the MCP write tools call (engineWrite.ts). The
      // outcome is said plainly so a caller can tell a real change from a repeat.
      return send(res, 200, await engineWrite.postRecord(kind, body as mirror.MirrorInput, { endpoint, method, key_label: 'DASHBOARD_INBOUND_KEY', t0 }));
    } catch (e) {
      throw new HttpError(e instanceof mirror.MirrorError ? e.status : 500, e instanceof Error ? e.message : String(e));
    }
  }

  // Everything else needs the cookie. An internal call has no browser and no
  // cookie to carry; it is authenticated by whatever let it into the process.
  if (!internal && !readSession(req)) throw new HttpError(401, 'Sign in to continue.');

  /**
   * The admin login (5 Nov 2026, Destiny). A second gate behind the team login, for what is Destiny's and
   * Jason's alone. A person on the shared connector comes through the loopback as internal; an agent's token
   * marks its loopback `__agent=1` and is never admin. See server/src/adminAuth.ts for what is gated.
   */
  const agentLoopback = internal && url.searchParams.get(adminAuth.AGENT_MARK) === '1';
  const isAdmin = internal ? !agentLoopback : Boolean(adminAuth.readAdmin(req));
  if (!isAdmin && adminAuth.gated(p, method, agentLoopback)) throw new HttpError(403, adminAuth.NEEDED);
  if (p === '/api/admin/session' && method === 'GET') return send(res, 200, await adminAuth.status(req));
  if (p === '/api/admin/login' && method === 'POST') {
    const body = await readJson(req);
    const r = await adminAuth.login(req, res, str(body.who, 20) ?? '', str(body.password, 1024) ?? '');
    if (!r.ok) throw new HttpError(r.status, r.message);
    return send(res, 200, { ok: true, by: r.by });
  }
  if (p === '/api/admin/setup' && method === 'POST') {
    const body = await readJson(req);
    const r = await adminAuth.setup(req, res, str(body.code, 200) ?? '', str(body.who, 20) ?? '', str(body.password, 1024) ?? '');
    if (!r.ok) throw new HttpError(r.status, r.message);
    return send(res, 200, { ok: true, by: r.by });
  }
  if (p === '/api/admin/logout' && method === 'POST') {
    adminAuth.logout(req, res);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/comp-snapshot' && method === 'GET') return send(res, 200, await compSnapshot.read());
  // The Production-Income Board (20 Nov 2026, Destiny; Jason 1795202126.334919).
  if (p === '/api/watch-penalties' && method === 'GET') return send(res, 200, await watchPenalty.read());
  if (p === '/api/proof-watch' && method === 'GET') return send(res, 200, await proofWatch.read());
  if (p === '/api/income-board' && method === 'GET') return send(res, 200, await shared('income-board', () => incomeBoard.read()));
  if (p === '/api/income-board/blockers' && method === 'GET') return send(res, 200, await shared('income-board-blockers', () => incomeBoard.blockers()));
  const blockedSet = p.match(/^\/api\/income-board\/blockers\/(LOOP-[^/]+)$/);
  if (blockedSet && method === 'POST') {
    try {
      return send(res, 200, await incomeBoard.setBlocked(decodeURIComponent(blockedSet[1]), await readJson(req)));
    } catch (e) {
      if (e instanceof incomeBoard.BlockedError) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
      throw e;
    }
  }
  if (p === '/api/income-board/knowledge' && method === 'GET') return send(res, 200, await knowledgeCapture.read());
  if (p === '/api/income-board/knowledge' && method === 'POST') {
    try {
      const admin = adminAuth.readAdmin(req);
      if (!admin) return send(res, 403, { ok: false, reason: 'admin_login', message: 'Changing a knowledge capture row is behind the admin login. Sign in at /admin.' });
      const b = (await readJson(req)) as Record<string, unknown>;
      return send(res, 200, await knowledgeCapture.setItem(b, adminAuth.slackId(admin.by)));
    } catch (e) {
      if (e instanceof knowledgeCapture.KnowledgeError) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
      throw e;
    }
  }
  if (p === '/api/agreements' && method === 'GET') return send(res, 200, await agreements.list());
  if (p === '/api/agreements' && method === 'POST') {
    const body = await readJson(req, 22 * 1024 * 1024);
    const admin = adminAuth.readAdmin(req);
    try {
      return send(res, 201, await agreements.save({
        person_id: str(body.person_id, 80) ?? '',
        person_name: str(body.person_name, 120) ?? '',
        status: str(body.status, 20) ?? '',
        filename: str(body.filename, 200) ?? '',
        content_type: str(body.content_type, 100) ?? '',
        bytes: Buffer.from(typeof body.base64 === 'string' ? body.base64 : '', 'base64'),
        note: str(body.note, 500),
        by: admin?.by ?? 'admin',
      }));
    } catch (e) {
      if (e instanceof agreements.AgreementError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  const agreementText = p.match(/^\/api\/agreements\/([A-Za-z0-9-]+)\/text$/);
  if (agreementText && method === 'GET') {
    try {
      const f = await agreements.open(agreementText[1]);
      const t = extractFileText(f.bytes, f.row.content_type);
      if (!t.ok) throw new HttpError(422, String(t.message ?? 'That file has no text to show.'));
      return send(res, 200, { text: t.text });
    } catch (e) {
      if (e instanceof agreements.AgreementError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  const agreementFile = p.match(/^\/api\/agreements\/([A-Za-z0-9-]+)\/file$/);
  if (agreementFile && method === 'GET') {
    try {
      const f = await agreements.open(agreementFile[1]);
      res.writeHead(200, {
        'Content-Type': f.row.content_type,
        'Content-Length': f.bytes.length,
        'Content-Disposition': `inline; filename="${f.row.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        // The Stage 1 window shows the document in a frame. This one route, and this site only.
        'X-Frame-Options': 'SAMEORIGIN',
      });
      return void res.end(f.bytes);
    } catch (e) {
      if (e instanceof agreements.AgreementError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  /**
   * The live pages' change stream (2026-09-23): Server-Sent Events, one
   * `{kind, id, at}` per stored change, behind the same cookie as every page
   * route. It carries what changed, never the row — a page re-reads through
   * its own route. A comment every 25 seconds keeps Render's router from
   * closing an idle connection, and `X-Accel-Buffering: no` stops a proxy from
   * holding events back until a buffer fills.
   */
  if (p === '/api/events' && method === 'GET' && !internal) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 3000\n: connected ${new Date().toISOString()}\n\n`);
    const off = events.onChange((e) => {
      res.write(`event: change\ndata: ${JSON.stringify(e)}\n\n`);
    });
    const beat = setInterval(() => res.write(`: keep-alive ${new Date().toISOString()}\n\n`), 25_000);
    const close = () => {
      clearInterval(beat);
      off();
    };
    req.on('close', close);
    res.on('error', close);
    return;
  }

  // A fresh read of the Slack apps from Slack (13 Nov 2026). It changes nothing in Slack.
  if (p === '/api/slack-apps' && method === 'POST') {
    const body = (await readJson(req).catch(() => ({}))) as { app_ids?: unknown };
    const extra = Array.isArray(body.app_ids) ? body.app_ids.map(String) : [];
    const r = await slackApps.read({ extra, by: 'page' });
    return send(res, r.ok || r.reason === 'too_soon' ? 200 : 502, { result: r, ...(await slackApps.show()) });
  }

  if (method === 'GET') {
    switch (p) {
      case '/api/status': {
        const db = databaseIdentity();
        const status: ServerStatus = {
          auth_configured: authConfigured(),
          session_secret_configured: sessionSecretConfigured,
          // Where the rows actually are. Host and database only — the URL
          // carries the password and this response reaches the browser.
          data_dir: db ? `postgres ${db.server_version} · ${db.host}/${db.database}${db.internal ? ' (internal)' : ''}` : 'postgres (not connected)',
          history_since: await store.historySince(),
          records_held: await store.held(),
          started_at: STARTED_AT,
          inbound_configured: Boolean(INBOUND_KEY),
          airtable_configured: airtableConfigured(),
          airtable_writeback: airtableWritebackEnabled(),
          airtable_retired: airtableRetired(),
          airtable_base: LOOPS_BASE_ID,
          airtable_submissions_base: SUBMISSIONS_BASE_ID,
          writeback_failures: await store.writebackFailures(),
          writable: store.writable(),
          freshness: await freshnessAll(),
        };
        return send(res, 200, status);
      }
      case '/api/overview':
        return send(res, 200, await shared(`overview:${url.search}`, () => engine.getOverview(q)));
      case '/api/open-loops':
        return send(res, 200, await shared(`open-loops:${url.search}`, () => engine.getOpenLoops(q)));
      case '/api/codex':
        return send(res, 200, await engine.getCodexEntries(q));
      /** The SOPs tab on Codex (2026-10-13): every SOP in BHARAG's codex workspace, read live. A read. */
      case '/api/sops':
        return send(res, 200, await sops.read({ fresh: url.searchParams.get('fresh') === '1' }));
      /** One SOP's full text, by BHARAG document id. A read. */
      case '/api/sops/doc': {
        const r = await sops.doc((url.searchParams.get('id') || '').trim());
        return send(res, r.ok ? 200 : r.status, r.ok ? r : { ...r, message: r.reason });
      }
      case '/api/build-patterns':
        return send(res, 200, await engine.getBuildPatterns(q));
      /** The Candidates tab on /build-patterns. Behind the cookie like every page route; read only. */
      case '/api/pattern-candidates':
        return send(res, 200, await engine.getPatternCandidates());
      /** Who can act, and who can be made an architect: Builder Profiles, for the Candidates tab's two pickers. */
      case '/api/builder-profiles':
        return send(res, 200, { profiles: await candidateActions.profiles() });
      case '/api/commercial':
        return send(res, 200, await engine.getCommercial(q));
      case '/api/ns-telemetry':
        return send(res, 200, await engine.getNorthStarTelemetry());
      case '/api/rt-telemetry':
        return send(res, 200, await engine.getResearchTwinTelemetry());
      /**
       * How often the two twins consult each other, across both ledgers. Its
       * own route rather than a field on either page, because it is one figure
       * about the pair — a copy on each would be two drawings of one count, and
       * two drawings drift.
       */
      case '/api/twin-handoffs':
        return send(res, 200, await engine.getTwinHandoffs());
      /** The agent maturity scorecard (2026-09-28): stored scores beside the live metrics behind them. */
      /** Every eval run held, and one run case by case with ?run= (2026-10-05). */
      case '/api/eval-runs': {
        const id = url.searchParams.get('run');
        return send(res, 200, id ? await evalRuns.run(id) : await evalRuns.runs());
      }
      case '/api/agent-scorecard':
        return send(res, 200, await scorecard.data());
      /**
       * Engine Health. The rows it holds, and the figures over them — split the
       * same way every other page splits them, so the page can re-read the
       * figures for a different lane without re-reading every row.
       */
      /**
       * `/api/engine-health`, not `/api/health`: that one is the
       * unauthenticated liveness check the host polls, and a page's data route
       * sharing its prefix is how one of them eventually shadows the other.
       */
      case '/api/engine-health':
        return send(res, 200, await cached('eh:data', EH_TTL_MS, () => health.data()));
      case '/api/engine-health/retries':
        return send(res, 200, await cached('eh:retries', EH_TTL_MS, () => health.retryMetrics()));
      /** The recovery watcher: what waits on a dependency, the last probe, the last batch. */
      case '/api/engine-health/recovery':
        return send(res, 200, await recovery.data());
      /**
       * The MCP write tools' audit (2026-09-24): the last hundred calls to
       * create, update, archive or delete a record over MCP, refusals and dry
       * runs included. The gate's own rows (no kind) are left out.
       */
      /** The posting guard's audit view (31 Dec 2026). A read. */
      case '/api/engine-health/posting-guard':
        return send(res, 200, await postingGuard.read());
      case '/api/engine-health/mcp-writes': {
        const r = await query<Record<string, unknown>>(
          `SELECT id::int AS id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, access, tool, kind, record_id, natural_id, outcome, detail, dry_run, requester_user_id,
                  guard_result->>'reason' AS reason
             FROM engine_mcp_writes WHERE kind IS NOT NULL OR tool IN ('create_record','update_record','archive_record','delete_record')
            ORDER BY id DESC LIMIT 100`,
        );
        return send(res, 200, { writes: r.rows, write_configured: mcpWriteConfigured() });
      }
      /**
       * The approval gate's record (2026-10-04, 8185): every time an agent
       * asked to share a doc, grant Drive access or delete a record, who
       * decided and what came of it. The arguments are left out: the summary
       * says what was asked, in words.
       */
      case '/api/engine-health/approvals': {
        const rows = await approvals.list(100);
        return send(res, 200, {
          approvers: approvals.APPROVERS,
          ttl_hours: approvals.TTL_HOURS,
          gated_tools: approvals.GATED_TOOLS,
          approvals: rows.map((a) => ({
            approval_id: a.approval_id,
            tool: a.tool,
            summary: a.summary,
            agent: a.agent,
            requester_user_id: a.requester_user_id,
            status: a.status,
            decided_by: a.decided_by,
            decided_at: a.decided_at,
            executed_at: a.executed_at,
            result_ok: a.result_ok,
            result_message: a.result && typeof a.result.message === 'string' ? a.result.message : null,
            card_channel: a.card_channel,
            card_ts: a.card_ts,
            card_error: a.card_error,
            created_at: a.created_at,
            expires_at: a.expires_at,
          })),
        });
      }
      /**
       * The repair record. Newest first, with the summary computed over the
       * same rows the list holds, so the strip above the table can never
       * disagree with the table under it.
       */
      case '/api/repairs':
        return send(res, 200, await repairs.list());
      /** Genie's asks and vFarm's state, as each system pushed them (2026-09-29). */
      case '/api/genie':
        return send(res, 200, await systemFeeds.genieData());
      /** Genie Builder interactions on the rail, with the figures the proof is read from (2026-11-09). */
      /** Genie's controls for its page: channels, recurring tasks, the admin log (16 Nov 2026). */
      case '/api/genie/controls':
        return send(res, 200, await genieControl.page());
      case '/api/genie/sources':
        return send(res, 200, await outsideSources.page());
      /** The build trail (10.9) and the pattern trust record (10.11), for the Genie and Build patterns pages. */
      case '/api/genie/builds':
        return send(res, 200, { ok: true, builds: await genieApprovals.list() });
      case '/api/pattern-trust':
        return send(res, 200, await patternTrust.read());
      case '/api/genie/builder':
        return send(res, 200, await genieBuilder.read({
          rail_id: url.searchParams.get('rail_id'),
          surface: url.searchParams.get('surface'),
          used_genie: url.searchParams.get('used_genie') === 'true' ? true : url.searchParams.get('used_genie') === 'false' ? false : null,
          search: url.searchParams.get('q'),
          limit: 500,
        }));
      /** Bays' own ledger: Slack turns, scheduled task runs and panel questions (2026-10-05). */
      case '/api/bays':
        return send(res, 200, await baysAsks.baysData());
      /** One ask's hops across Bays, North Star and Research Twin, by origin id (2026-10-08, UDC7). A read. */
      case '/api/ask-trace': {
        const origin = (url.searchParams.get('origin') || '').trim();
        return send(res, 200, origin ? await askTrace.trace(origin) : await askTrace.origins());
      }
      /** Reminder posts scheduled through Bays (2026-10-05). A read. */
      case '/api/bays/reminders':
        return send(res, 200, await reminderTools.reminders());
      /** Decisions being watched until somebody answers (2026-10-11, 5YQA). A read. */
      case '/api/bays/decision-watches':
        return send(res, 200, await decisionWatch.read({ fixtures: url.searchParams.get('fixtures') === '1' }));
      /** Every scheduler's runs on one page (2026-10-09, K9B7). A read. */
      case '/api/logstream':
        return send(res, 200, await logstream.read());
      /** The change record (25 Nov 2026, PT9J): every state change with who, which run and who approved. A read. */
      case '/api/change-record':
        return send(
          res,
          200,
          await changeRecord
            .read({ since: url.searchParams.get('since'), until: url.searchParams.get('until'), lane: url.searchParams.get('lane'), kind: url.searchParams.get('kind'), record_id: url.searchParams.get('record_id'), limit: Number(url.searchParams.get('limit')) || undefined, offset: Number(url.searchParams.get('offset')) || undefined })
            .catch((e: unknown) => {
              throw new HttpError(422, e instanceof Error ? e.message : String(e));
            }),
        );
      case '/api/scheduled-runs':
        return send(res, 200, await scheduledRuns.scheduledRuns());
      /** Model spend (2026-11-02, Destiny): OpenRouter's measured dollars and every agent's tokens. A read. */
      case '/api/model-spend':
        return send(res, 200, await modelSpend.read({ days: Number(url.searchParams.get('days')) || undefined }));
      case '/api/vfarm/live':
        return send(res, 200, await systemFeeds.vfarmData());
      /** The stage gates and the 5-rack offer, for the Gates tab (2026-10-09, 7S0O). A read. */
      case '/api/vfarm/gates':
        return send(res, 200, await vfarmGateAuto.scoreboard());
      case '/api/cs-twin':
        return send(res, 200, await systemFeeds.cstData());
      /** Hardik's doctrine and contract changes, as posted (2026-09-30). */
      /** The Media Twin post log, for the page's Posts tab (2026-10-22, H58Q). A read; tests left out. */
      // 2026-10-27: the CST help pages and their stage, for the Help pages tab on /cs-twin. A read.
      case '/api/help-pages':
        return send(res, 200, { ...(await helpPages.read()), history: await helpPages.history(undefined, 200) });
      // 2026-10-29: the code checks (Destiny's second review of approved logs) and November's outputs for
      // Jason, for the Code checks tab on /pay. A read.
      case '/api/code-checks':
        return send(res, 200, await codeChecks.read());
      case '/api/media-post-log':
        return send(res, 200, await mediaPostLog.read({ limit: 500 }));
      /** The Media Twin daily log (30 Nov 2026, Y31Y): mediaLog.dailyLog, the Daily log tab and read_media_posts log_day share it. */
      case '/api/media-log':
        return send(res, 200, await mediaLog.dailyLog(url.searchParams.get('day')));
      case '/api/media-posts':
        return send(res, 200, await mediaPosts.read({ limit: 200 }));
      case '/api/media-measure':
        return send(res, 200, await mediaMeasure.read());
      case '/api/media-doctrine': {
        // Media Twin renders the history and consumes the exact same resolved
        // T0NO gate as HTTP/MCP readers. The history remains presentation;
        // publication also requires VRFK's current surface-scoped trace.
        const [data, resolved] = await Promise.all([systemFeeds.doctrineData(), systemFeeds.doctrineClaims()]);
        const publication_decisions = await publicationDecision.readDecisions(resolved.claims as publicationDecision.ResolvedClaim[], 'media_twin');
        return send(res, 200, { ...data, resolved, publication_decisions });
      }
      /** The Monitoring Twin's judgement of every farm vFarm sends (2026-10-01). */
      case '/api/monitoring-twin':
        return send(res, 200, await shared('monitoring-twin', () => monitoringTwin.monitoringData()));
      /** The Halloween hero bay, P1.0 Tray A, every field classed REAL / SIMULATED / NOT_VERIFIED (FOCB, 2026-10-30). Reads only. */
      case '/api/vfarm-hero-bay':
        return send(res, 200, await heroBay.heroBayData());
      /** Pay Tracker: the ledger's rows, and the figures over them. */
      case '/api/pay':
        return send(res, 200, await pay.data());
      case '/api/pay/metrics': {
        // The month the page is showing; omitted is every month. A value that
        // is not a month is refused rather than read as "every month", which
        // would answer a different question without saying so.
        const mon = url.searchParams.get('month');
        if (mon && !/^\d{4}-\d{2}$/.test(mon)) throw new HttpError(400, `month must be YYYY-MM, not "${mon}".`);
        return send(res, 200, await pay.metrics(mon || null));
      }
      /** One lane, or all three when `lane` is absent. */
      /** The self-healing scorecard (19 Oct 2026, D2.5). The tab and read_self_healing share it. */
      case '/api/engine-health/self-healing':
        {
          const weeks = Number(url.searchParams.get('weeks')) || undefined;
          return send(res, 200, await cached(`eh:sh:${weeks ?? ''}`, EH_TTL_MS, () => selfHealing.scorecard({ weeks })));
        }
      /** Engine strain and what each audience is told (27 Oct 2026, 7RZT). The page and read_engine_strain share it. */
      case '/api/engine-health/strain':
        {
          const hours = Number(url.searchParams.get('hours')) || 24;
          return send(res, 200, await cached(`eh:strain:${hours}`, EH_TTL_MS, () => engineStrain.read(hours)));
        }
      /** Which AI provider each part runs on (8 Nov 2026). The page route and read_providers share providers.read. */
      /** BHARAG2's database state (30 Nov 2026, V957). The page's line and get_health share bharagDbWatch.read. */
      case '/api/engine-health/bharag-db':
        return send(res, 200, await bharagDbWatch.read());
      case '/api/engine-health/providers':
        return send(res, 200, await providers.read());
      case '/api/engine-health/metrics': {
        const lane = url.searchParams.get('lane');
        if (lane && !health.LANE_KEYS.includes(lane)) throw new HttpError(404, `"${lane}" is not a lane this engine reports on. One of: ${health.LANE_KEYS.join(', ')}.`);
        return send(res, 200, await cached(`eh:metrics:${lane ?? ''}`, EH_TTL_MS, () => health.metrics(lane || null)));
      }
      case '/api/clients':
        return send(res, 200, await engine.getClients());
      /**
       * The Early Access leads, for the tab on /vfarm. Behind the cookie like
       * every other page route — the public endpoint above writes these rows
       * and can never read one back.
       */
      case '/api/vfarm/leads':
        return send(res, 200, await earlyAccess.leads());
      // The Slack apps on the workspace, their commands and bots, read from Slack (13 Nov 2026). Read only:
      // the POST takes a fresh read from Slack and changes nothing in Slack.
      case '/api/slack-apps':
        return send(res, 200, await slackApps.show());
      case '/api/registry': {
        // Everything the page shows, in one response. Five small tables; a
        // request per tab would only make the age of each one harder to state.
        //
        // Named rather than positional. It read the kinds off KIND_LIST and
        // destructured them in order, so adding or removing a kind silently
        // swapped two tabs' contents; each one now asks for itself.
        //
        // `credentials` is deliberately not among them (decision 2026-09-14,
        // Destiny): there is no credentials registry. The table is not dropped,
        // because nothing drops a table, but it is neither read nor served.
        const deleted = url.searchParams.get('deleted') === 'true';
        const [workflows, services, endpoints, bases, people, keys, stage1, truth, builders] = await Promise.all([
          registry.list('workflows', deleted),
          registry.list('services', deleted),
          registry.list('endpoints', deleted),
          registry.list('bases', deleted),
          registry.list('people', deleted),
          registry.list('keys', deleted),
          registry.list('stage1', deleted),
          registry.list('truth', deleted),
          // The Builders registry is the roster with its live figures beside
          // it, read from the record tables rather than from a fixture.
          store.builderFigures(),
        ]);
        return send(res, 200, {
          admin: isAdmin,
          workflows,
          services: isAdmin ? services : services.map(adminAuth.withoutCosts),
          endpoints,
          bases,
          people,
          keys,
          stage1: isAdmin ? stage1 : [],
          truth,
          builders,
          // Computed by the server from the rows, per CLAUDE.md section 4.
          spend: registry.spendOf(isAdmin ? services : []),
          // Digest delivery health sits with the registry because the base it
          // is read from is described on the same page.
          digest_health: await mirror.digestHealth(),
          includes_deleted: deleted,
        });
      }
    }
    const metrics = p.match(/^\/api\/records\/([^/]+)\/metrics$/);
    if (metrics) {
      const kind = metrics[1] as RecordKind;
      if (!store.KINDS.includes(kind)) throw new HttpError(404, 'No such record kind.');
      const b = url.searchParams.get('builder');
      // The month the page is showing. Omitted is every month, which is what
      // the kinds without a month picker still ask for.
      const mon = url.searchParams.get('month');
      return send(res, 200, await shared(`metrics:${kind}:${b ?? ''}:${mon ?? ''}`, () => store.metrics(kind, { builder: b && b !== 'all' ? b : null, month: mon || null })));
    }
    if (p === '/api/build-patterns/search') {
      return send(res, 200, { patterns: await store.searchPatterns(url.searchParams.get('q') ?? '') });
    }
    const patternDetail = p.match(/^\/api\/build-patterns\/([^/]+)$/);
    if (patternDetail) {
      const d = await store.patternDetail(decodeURIComponent(patternDetail[1]));
      if (!d) throw new HttpError(404, 'That pattern is not held by this dashboard.');
      return send(res, 200, d);
    }
    /**
     * The Codex entry behind a pay session, for the Open button on Pay
     * Tracker (2026-09-23). Resolved here, never guessed in the client.
     */
    /**
     * The evidence store (2026-10-28, D3): the list, one document with its text, and the original file.
     * Reads only; a document is saved by Bays or on the connector (save_evidence), never edited.
     */
    /** File records (7 Dec 2026, Media / Evidence Ingestion v1). Reads only. */
    if (p === '/api/file-assets') {
      const q = url.searchParams;
      try {
        return send(res, 200, await fileAssets.find({ loop_id: q.get('loop') ?? undefined, rack_id: q.get('rack') ?? undefined, plant_id: q.get('plant') ?? undefined, date: q.get('date') ?? undefined, vantage: q.get('vantage') ?? undefined, include_test: q.get('test') === '1', limit: 200 }));
      } catch (e) {
        if (e instanceof fileAssets.AssetError) throw new HttpError(422, e.message);
        throw e;
      }
    }
    if (p === '/api/evidence') {
      return send(res, 200, await evidence.read({ include_test: url.searchParams.get('test') === '1' }));
    }
    const evFile = p.match(/^\/api\/evidence\/(EV-[0-9]+-[A-Z0-9]{4})\/file$/);
    if (evFile) {
      const f = await evidence.file(evFile[1]);
      if (!f) throw new HttpError(404, 'That evidence record is not held.');
      const safe = f.file_name.replace(/[^A-Za-z0-9._ -]/g, '_');
      res.writeHead(200, {
        'Content-Type': f.content_type || 'application/octet-stream',
        'Content-Length': f.bytes.length,
        'Content-Disposition': `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(f.file_name)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(f.bytes);
      return;
    }
    const evDoc = p.match(/^\/api\/evidence\/([^/]+)$/);
    if (evDoc) {
      const d = await evidence.get(decodeURIComponent(evDoc[1]), { test: url.searchParams.get('test') === '1' });
      if (!d) throw new HttpError(404, 'That evidence record is not held.');
      return send(res, 200, { ...d, versions: await evidence.versions(d.name, d.test), file_url: `/api/evidence/${d.evidence_id}/file`, rules: evidence.RULES });
    }
    const payCodex = p.match(/^\/api\/pay\/sessions\/([^/]+)\/codex$/);
    if (payCodex) {
      try {
        const r = await store.codexForPaySession(decodeURIComponent(payCodex[1]));
        if (!r) throw new HttpError(404, 'No Codex entry is held for this session.');
        return send(res, 200, r);
      } catch (e) {
        if (e instanceof store.AmbiguousCodex) throw new HttpError(409, e.message);
        throw e;
      }
    }
    // The full Codex entry (Orchestrator Layer2 Review) is thousands of words,
    // so it is fetched one entry at a time rather than carried on the list.
    const codexDetail = p.match(/^\/api\/codex\/([^/]+)$/);
    if (codexDetail) {
      const d = await engine.getCodexDetail(decodeURIComponent(codexDetail[1]));
      if (!d) throw new HttpError(404, 'That Codex entry is not held by this dashboard.');
      return send(res, 200, d);
    }
  }

  /**
   * Send (or resend) a lead's Intake-2 invite from the Early Access tab
   * (14 Oct 2026). Moving a lead to Stage 2 already sends it; this is for a
   * lead that was in Stage 2 before Intake-2 existed, or a send that failed.
   */
  /**
   * The Early Access CRM's four writes (15 Oct 2026): a note, the next step, close with a
   * reason, reopen. Each lands on the lead's timeline. Behind the cookie like the rest.
   */
  /** Stage 3's proposal (17 Oct 2026): make or replace it for a lead in Stage 3. Behind the cookie. */
  const prop = p.match(/^\/api\/vfarm\/leads\/([^/]+)\/proposal$/);
  if (prop && method === 'POST') {
    const body = await readJson(req);
    try {
      const r = await proposal.create(decodeURIComponent(prop[1]), body, typeof body.by === 'string' ? body.by : 'the dashboard login');
      return send(res, 200, { ok: true, ...r });
    } catch (e) {
      if (e instanceof proposal.ProposalError) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
      throw e;
    }
  }
  /** Stage 4's agreement (28 Nov 2026, 08KI): make it, or replace an unsigned one, for a lead in Stage 4. Behind the cookie. */
  const agr = p.match(/^\/api\/vfarm\/leads\/([^/]+)\/agreement$/);
  if (agr && method === 'POST') {
    const body = await readJson(req);
    try {
      const r = await agreement.create(decodeURIComponent(agr[1]), typeof body.by === 'string' ? body.by : 'the dashboard login');
      return send(res, 200, { ok: true, ...r });
    } catch (e) {
      if (e instanceof agreement.AgreementError) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
      throw e;
    }
  }
  const crm = p.match(/^\/api\/vfarm\/leads\/([^/]+)\/(note|next-step|close|reopen|email)$/);
  if (crm && method === 'POST') {
    const body = await readJson(req);
    const id = decodeURIComponent(crm[1]);
    const by = typeof body.by === 'string' ? body.by : undefined;
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    try {
      if (crm[2] === 'note') return send(res, 200, await earlyAccess.addNote(id, str(body.text) ?? '', by));
      if (crm[2] === 'next-step') return send(res, 200, await earlyAccess.setNextStep(id, str(body.step), str(body.due), by));
      if (crm[2] === 'close') return send(res, 200, await earlyAccess.close(id, str(body.reason) ?? '', str(body.note), by));
      if (crm[2] === 'email') return send(res, 200, await earlyAccess.correctEmail(id, str(body.email) ?? '', str(body.reason) ?? '', by ?? 'the dashboard login'));
      return send(res, 200, await earlyAccess.reopen(id, by));
    } catch (e) {
      if (e instanceof earlyAccess.SubmissionError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  const invite2 = p.match(/^\/api\/vfarm\/leads\/([^/]+)\/intake-2\/invite$/);
  const resp2 = p.match(/^\/api\/vfarm\/leads\/([^/]+)\/intake-2\/responsive$/);
  if (resp2 && method === 'POST') {
    const body = await readJson(req);
    try {
      return send(res, 200, await intake2.clearUnresponsive(decodeURIComponent(resp2[1]), typeof body.by === 'string' ? body.by : 'the dashboard login'));
    } catch (e) {
      if (e instanceof intake2.Intake2Error) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
      throw e;
    }
  }
  if (invite2 && method === 'POST') {
    const body = await readJson(req);
    try {
      const by = typeof body.by === 'string' && body.by.trim() ? body.by : 'the dashboard login';
      const r = await intake2.issueInvite(decodeURIComponent(invite2[1]), { by, resend: body.resend === true });
      return send(res, r.ok ? 200 : 502, r);
    } catch (e) {
      if (e instanceof intake2.Intake2Error) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
      throw e;
    }
  }

  /**
   * Record or clear a first flower from the Monitoring Twin page (26 Dec 2026, Destiny;
   * LOOP-1796714600427-E2BV: Jegan records it from the dashboard). The same handler as the
   * record_first_flower tool, so the same people, checks and audit line (access `page`). The page
   * has one shared login, so who is recording is declared, as on the Codex Reject button.
   */
  if (p === '/api/monitoring-twin/first-flower' && method === 'POST') {
    const body = await readJson(req);
    const args = { farm_id: body.farm_id, first_flower_at: body.first_flower_at, reason: body.reason, note: body.reason, requester_user_id: body.requester_user_id };
    const r = (await un9dTools.recordFirstFlowerTool.handler(args as Record<string, unknown>, { access: 'page' } as never)) as { ok: boolean; message?: string };
    if (!r.ok) throw new HttpError(422, r.message ?? 'The first flower was not recorded.');
    return send(res, 200, r);
  }

  /**
   * Reject one Codex log (2026-10-15, Destiny): Jason's or Destiny's, with a
   * reason, and only for a log that will never be approved. The rules and the
   * Slack cards are codexReject.reject's; the MCP tool reject_codex_log calls
   * the same function. Audited on engine_mcp_writes as access `page`.
   */
  const codexReject_ = p.match(/^\/api\/codex\/([^/]+)\/reject$/);
  if (codexReject_) {
    const body = await readJson(req);
    const requester = typeof body.requester_user_id === 'string' ? body.requester_user_id : null;
    const args = { id: decodeURIComponent(codexReject_[1]), reason: body.reason, requester_user_id: requester };
    const audit = await writeTools.auditOpen({ tool: 'reject_codex_log', args, access: 'page', kind: 'codex', requester, dry_run: false });
    try {
      const r = await codexReject.reject({ ref: args.id, requester_user_id: requester, reason: typeof body.reason === 'string' ? body.reason : null, actor: sessionInfo(req).email });
      await writeTools.auditClose(audit, { outcome: r.ok ? 'applied' : 'applied_with_errors', detail: 'message' in r ? String(r.message) : `rejected by ${r.rejected_by}`, record_id: r.row_id, natural_id: r.submission_id, after: r });
      return send(res, 200, r);
    } catch (e) {
      if (e instanceof codexReject.RejectError) {
        await writeTools.auditClose(audit, { outcome: 'refused', detail: `${e.reason}: ${e.message}`, guard_result: { reason: e.reason } });
        throw new HttpError(e.status, e.message);
      }
      await writeTools.auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  if (method === 'PATCH') {
    /**
     * One lead's status, or its notes, or both. Nothing else about a lead is
     * editable: the rest of the row is what a person told the site about
     * themselves, and a record somebody can quietly rewrite is not a record.
     */
    const lead = p.match(/^\/api\/vfarm\/leads\/([^/]+)$/);
    if (lead) {
      const body = await readJson(req);
      // A stage move (2026-10-03, VFIG) is its own action, never mixed with a
      // status or notes edit, so the history line says exactly one thing.
      if (body.stage !== undefined) {
        try {
          const by = typeof body.stage_by === 'string' && body.stage_by.trim() ? body.stage_by : 'the dashboard login';
          return send(res, 200, await earlyAccess.moveStage({ id: decodeURIComponent(lead[1]) }, Number(body.stage), by, typeof body.stage_reason === 'string' ? body.stage_reason : null, 'page'));
        } catch (e) {
          if (e instanceof earlyAccess.SubmissionError) throw new HttpError(e.status, e.message);
          throw e;
        }
      }
      const changes: { status?: string; notes?: string | null } = {};
      if (typeof body.status === 'string') changes.status = body.status.trim();
      if (body.notes === null || typeof body.notes === 'string') changes.notes = body.notes === null ? null : String(body.notes);
      try {
        return send(res, 200, await earlyAccess.patch(decodeURIComponent(lead[1]), changes));
      } catch (e) {
        if (e instanceof earlyAccess.SubmissionError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }

    /**
     * One loop, edited. What, status, lane and the builder — which is a move,
     * not a field, because the builder is which table the row sits in.
     *
     * Airtable's own field names are not used on the wire: the browser sends
     * this dashboard's vocabulary and the server maps it in one place
     * (loops.asFields), so a field name lives in exactly one file.
     */
    const loop = p.match(/^\/api\/loops\/([^/]+)$/);
    if (loop) {
      // A What is never cut (12 Nov 2026, LOOP-1792104121807-XXHH): this line
      // sliced it to 4,000, and a status change from the panel saved a
      // 14,006-character What at 4,000 with nothing saying so. Too long is
      // refused whole, naming the length; anything under it is saved whole.
      const body = await readJson(req, 512 * 1024);
      const patch: loops.LoopPatch = {};
      if (typeof body.title === 'string') {
        if (body.title.length > loops.WHAT_MAX) throw new HttpError(422, `That What is ${body.title.length} characters; a loop's What can be at most ${loops.WHAT_MAX}. Nothing was saved.`);
        patch.title = body.title;
      }
      if (typeof body.status === 'string') patch.status = str(body.status, 40) as loops.LoopPatch['status'];
      if (body.lane_tag === null || typeof body.lane_tag === 'string') patch.lane_tag = body.lane_tag === null ? null : str(body.lane_tag, 40);
      if (typeof body.builder === 'string') patch.builder = str(body.builder, 40);
      try {
        return send(res, 200, await store.editLoop(decodeURIComponent(loop[1]), patch, sessionInfo(req).email, closeFrom(body)));
      } catch (e) {
        if (e instanceof loops.LoopError) throw new HttpError(e.status, e.message);
        if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }

    /**
     * One Codex submission's review decision. Approve, or send it back to
     * pending; "Input Added" is the pipeline's to set and is never a button
     * here, so it is not accepted.
     */
    const codexEdit = p.match(/^\/api\/codex\/([^/]+)$/);
    if (codexEdit) {
      const body = await readJson(req);
      try {
        return send(res, 200, await store.setJasonStatus(decodeURIComponent(codexEdit[1]), str(body.jason_status, 40), sessionInfo(req).email));
      } catch (e) {
        if (e instanceof codex.CodexError) throw new HttpError(e.status, e.message);
        if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }

    const m = p.match(/^\/api\/records\/([^/]+)\/([^/]+)$/);
    if (m) {
      const kind = m[1] as RecordKind;
      if (!store.KINDS.includes(kind)) throw new HttpError(404, 'No such record kind.');
      const body = await readJson(req);
      const id = decodeURIComponent(m[2]);
      try {
        // Two shapes: { status, note? } changes state; { fields: {...} } edits the record's own fields.
        if (body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields)) {
          return send(res, 200, await store.updateFields(kind, id, body.fields as Record<string, unknown>));
        }
        const status = str(body.status, 40);
        if (!status) throw new HttpError(400, 'A status, or a fields object, is required.');
        const note = typeof body.note === 'string' ? body.note.slice(0, 2000) : undefined;
        // Who made the change, for the write-back's `actor`. One shared login,
        // so this is that account rather than a person — which is the truth,
        // and better than a literal "dashboard" that says nothing at all.
        return send(res, 200, await store.setStatus(kind, id, status, note, sessionInfo(req).email, closeFrom(body)));
      } catch (e) {
        if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
  }

  /**
   * Deleting one Codex submission, from Airtable and from here.
   *
   * The body has to carry the Codex entry id back. Mid-test there are several
   * near-identical rows on screen and the id is the only thing that tells them
   * apart, which is what a yes/no dialog would not ask about. The whole row is
   * written to the deletion log before either side lets go.
   */
  /**
   * The monthly rollup behind each record page's tracking panel.
   *
   * Every month in it carries its own coverage, because several of the date
   * fields only started being written recently and a low bar drawn for a month
   * that had no instrumentation reads as a quiet month. See monthly.ts.
   */
  /**
   * The statistics tab behind six record pages: one month against the month
   * before it. One route and one engine (stats.ts), because six pages
   * computing a month-over-month change separately would eventually disagree
   * about what "down 12%" means.
   *
   * A month still running is compared against the same elapsed stretch of the
   * previous one and says which days it used, and a comparison whose window
   * predates everything held is refused rather than reported as a collapse.
   */
  const statsRoute = p.match(/^\/api\/records\/([^/]+)\/stats$/);
  if (statsRoute && method === 'GET') {
    const kind = statsRoute[1];
    if (!isStatKind(kind)) throw new HttpError(404, `${kind} has no statistics tab.`);
    try {
      return send(res, 200, await shared(`stats:${kind}:${url.searchParams.get('month') ?? ''}`, () => stats(kind, url.searchParams.get('month'))));
    } catch (e) {
      if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  const month = p.match(/^\/api\/records\/([^/]+)\/monthly$/);
  if (month && method === 'GET') {
    const kind = month[1] as RecordKind;
    if (!store.KINDS.includes(kind)) throw new HttpError(404, 'No such record kind.');
    try {
      return send(res, 200, await shared(`monthly:${kind}`, () => monthly(kind)));
    } catch (e) {
      if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  /**
   * Executions, read from the rows this database holds rather than from n8n.
   *
   * Not because n8n discards them — that has never been observed, and the page
   * no longer says it does. The rows are here so the record does not depend on
   * another system's retention policy, and so a period can be grouped, drilled
   * into and exported without asking n8n anything.
   *
   * Nothing is refreshed on the way through: the poll runs every 45 seconds of
   * its own accord, and the page says when it last ran. A read that triggered a
   * write would make every page load a load test on n8n.
   */
  if (p === '/api/executions' && method === 'GET') {
    const grain = url.searchParams.get('grain') ?? 'week';
    if (!executions.isGrain(grain)) throw new HttpError(400, 'grain must be week, month or year.');
    const scope = url.searchParams.get('scope') ?? 'production';
    if (!executions.isScope(scope)) throw new HttpError(400, 'scope must be production or internal.');
    return send(res, 200, await executions.read(grain, url.searchParams.get('period') ?? undefined, scope));
  }

  /** One workflow opened up: its days inside the period, and its individual runs. */
  const execWorkflow = p.match(/^\/api\/executions\/workflow\/([^/]+)$/);
  if (execWorkflow && method === 'GET') {
    const grain = url.searchParams.get('grain') ?? 'week';
    if (!executions.isGrain(grain)) throw new HttpError(400, 'grain must be week, month or year.');
    const scope = url.searchParams.get('scope') ?? 'production';
    if (!executions.isScope(scope)) throw new HttpError(400, 'scope must be production or internal.');
    const detail = await executions.workflow(decodeURIComponent(execWorkflow[1]), grain, url.searchParams.get('period') ?? undefined, 500, scope);
    if (!detail) throw new HttpError(404, 'No execution of that workflow has ever been read.');
    return send(res, 200, detail);
  }

  /**
   * Read the whole history again, by hand.
   *
   * Idempotent, because every row is keyed on n8n's own execution id: it inserts
   * what is missing, updates what changed and touches nothing else. Manual, like
   * the four record resyncs — the poll keeps the page current on its own.
   */
  if (p === '/api/executions/backfill' && method === 'POST') {
    return send(res, 200, await executions.runSync(true));
  }

  const codexDelete = p.match(/^\/api\/codex\/([^/]+)$/);
  if (codexDelete && method === 'DELETE') {
    const body = await readJson(req);
    try {
      const r = await store.deleteCodex(decodeURIComponent(codexDelete[1]), str(body.confirm, 120), sessionInfo(req).email);
      return send(res, 200, { ok: true, ...r });
    } catch (e) {
      if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  // The registry: this dashboard is the system of record for these six tables,
  // so unlike every other kind here the write goes straight to Postgres and
  // there is no Airtable round trip to make first.
  const reg = p.match(/^\/api\/registry\/([^/]+)(?:\/([^/]+))?$/);
  if (reg && (method === 'POST' || method === 'PATCH' || method === 'DELETE')) {
    const kind = reg[1];
    if (!registry.isKind(kind)) throw new HttpError(404, 'No such registry kind.');
    const id = reg[2] ? decodeURIComponent(reg[2]) : null;
    if (kind === 'stage1' && !isAdmin) throw new HttpError(403, adminAuth.NEEDED);
    try {
      if (method === 'POST') {
        if (id) {
          // POST to a row is the undelete: /api/registry/:kind/:id/... is not a
          // shape this router has, so the body says what to do instead.
          const body = await readJson(req);
          if (body.restore === true) return send(res, 200, await registry.setDeleted(kind, id, false));
          throw new HttpError(400, 'Send { restore: true } to restore a row.');
        }
        const row = await readJson(req);
        if (kind === 'services' && !isAdmin && adminAuth.touchesCosts(row)) throw new HttpError(403, adminAuth.NEEDED);
        return send(res, 201, await registry.create(kind, row));
      }
      if (!id) throw new HttpError(400, 'An id is required.');
      if (method === 'DELETE') return send(res, 200, await registry.setDeleted(kind, id, true));
      const patch = await readJson(req);
      if (kind === 'services' && !isAdmin && adminAuth.touchesCosts(patch)) throw new HttpError(403, adminAuth.NEEDED);
      return send(res, 200, await registry.update(kind, id, patch));
    } catch (e) {
      if (e instanceof registry.RegistryError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  /**
   * The Held tab's reads (15 Nov 2026). These two GETs lived inside the POST block below, so they were
   * never reached and the tab answered 404 ("could not load this section"). Same handlers, same admin gate.
   */
  if (method === 'GET' && (p === '/api/pay/notes' || p === '/api/pay/notes/history')) {
    if (p === '/api/pay/notes/history') {
      return send(res, 200, { ok: true, history: await payNote.history({ codex_entry_id: url.searchParams.get('codex_entry_id') ?? '', submission_id: url.searchParams.get('submission_id') ?? '' }) });
    }
    return send(res, 200, { ok: true, notes: await payNote.all(), held: await payNote.held() });
  }

  if (method === 'POST') {
    /**
     * Remove the copy a half-landed move left behind. Its own route rather than
     * a field on the PATCH: it is a repair to Airtable alone, it changes
     * nothing about the loop, and it must never be reachable by a save that
     * happens to carry the wrong body.
     */
    /**
     * Pull every Codex row from Airtable and make this database match it.
     *
     * Manual only — never on load, never scheduled — because it reads every
     * field of every row and it deletes. Slow by nature: the client gives it
     * its own timeout.
     */
    /**
     * Every route that reads Airtable answers 410 once it is retired
     * (2026-09-22). Checked in one place, above all of them, so a route cannot
     * be added later that quietly still reads.
     *
     * **410 rather than 404**: the route was here, it did something, and it is
     * finished. A 404 would read as a typo to whoever is re-running a saved
     * request, and send them looking for a path that never existed.
     */
    /**
     * **Engine health is not in this list** (2026-09-22). Its resync reads the
     * incident ledger from BHARAG, which is not Airtable, and refusing it with
     * the rest stopped every incident after 17 Sep reaching this page. The
     * pass itself skips its two Airtable tables when Airtable is retired.
     */
    if (/^\/api\/(codex|patterns|commercial|clients|loops|ns|rt|pay|builders)\/resync$/.test(p) || FINAL_IMPORT.test(p)) {
      if (airtableRetired()) throw new HttpError(410, airtable_.RETIRED_REASON);
    }

    /**
     * The final import (2026-09-22, Destiny): the last read of Airtable, and
     * the one that must not lose anything.
     *
     * Not a flag on the resync, deliberately. A resync is Airtable-wins by
     * design, which is right while Airtable is the record and wrong the moment
     * the engine is writing here — it would take a loop Bays closed after the
     * cutover and reopen it. This keeps what this database has changed since
     * then, names it, and deletes nothing. See server/src/finalImport.ts.
     */
    const finalImport = p.match(FINAL_IMPORT);
    if (finalImport) {
      const group = finalImport[1];
      if (!isImportGroup(group)) {
        throw new HttpError(404, `"${group}" is not a group the final import knows. One of: ${IMPORT_GROUPS.join(', ')}. Incidents are not among them: they come from BHARAG rather than Airtable, so there is no Airtable copy to import.`);
      }
      return send(res, 200, await runFinalImport(group, sessionInfo(req).email));
    }

    if (p === '/api/codex/resync') {
      return send(res, 200, await store.resyncCodex(sessionInfo(req).email));
    }

    /**
     * The same pass for the other three record pages (2026-09-15, Destiny).
     * Build patterns and Commercial are a single shared table each, so theirs
     * is one sweep; Clients reads the watched-clients index and then follows
     * the `Table ID` on each of its rows to that lane's own questions table.
     *
     * Same semantics in all four cases: insert what Airtable has and we do not,
     * update what changed there, delete what is gone, and never treat a table
     * that could not be read as a table that was emptied. Manual only.
     */
    /**
     * Engine Health reads five sources — three BHARAG lanes, each with its own
     * credential, and two Airtable tables — so it has its own pass rather than
     * the shared one, which is Airtable-shaped. It answers in the same `Resync`
     * shape, so the shared button and its toast are unchanged.
     */
    if (p === '/api/pay/resync') {
      return send(res, 200, await pay.resync(sessionInfo(req).email));
    }
    if (p === '/api/engine-health/resync') {
    forget();
      return send(res, 200, await health.resync(sessionInfo(req).email));
    }
    /**
     * Close incidents a person fixed (2026-09-22, Destiny). Written to the
     * BHARAG ledger first, one at a time with the incident's own lane key; a
     * row here is marked closed only once the ledger has accepted it, and a
     * refusal comes back per incident with BHARAG's own reason.
     */
    if (p === '/api/engine-health/incidents/close') {
    forget();
      const body = await readJson(req);
      const ids = Array.isArray(body.ids) ? body.ids.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()) : [];
      if (!ids.length) throw new HttpError(400, 'Send `ids`: the incident ids to close, as the page lists them.');
      if (ids.length > 500) throw new HttpError(400, `${ids.length} incidents in one request is more than the 500 this closes at once.`);
      // The confirm step's own count, checked here too: a selection that changed
      // between the dialog and the request is not the one somebody agreed to.
      if (body.expected !== ids.length) throw new HttpError(400, `The confirmation named ${String(body.expected)} incident(s) and the request carries ${ids.length}. Nothing was closed; reopen the dialog.`);
      return send(res, 200, await health.closeIncidents([...new Set(ids)], sessionInfo(req).email));
    }
    /**
     * Put one repair back (2026-09-20). The only thing in this application that
     * changes a workflow, and it changes it in one direction: back to how it
     * was before an automated repair.
     *
     * Every guard is on the server — the outcome, the restore point, whether it
     * has already been reverted, and whether the workflow has been edited since
     * — and the answer names which one refused it. A guard that lives only in
     * the button is not a guard.
     */
    /**
     * Acting on a pattern candidate (2026-09-24, Destiny): register it as a
     * pattern, decline it with a reason, or give it another architect. Behind
     * the cookie like every page route; the acting person is declared in the
     * body (the login is shared) and checked against the candidate before any
     * write. Every write is the MCP write tools' own handler, so the guards and
     * the engine_mcp_writes line are the same ones — see candidateActions.ts.
     */
    // 5 Nov 2026, Destiny: Approve on the Drafts tab, beside the Slack card's button, through the same decide().
    const mediaApprove = p.match(/^\/api\/media-posts\/([A-Za-z0-9-]+)\/approve$/);
    if (mediaApprove) {
      if (req.method !== 'POST') throw new HttpError(405, 'POST only.');
      const body = await readJson(req);
      try {
        return send(res, 200, await mediaPosts.decide(mediaApprove[1], { platform: String(body.platform ?? ''), decision: 'approve', by: adminAuth.slackId(adminAuth.readAdmin(req)?.by), via: 'dashboard' }));
      } catch (e) {
        if (e instanceof mediaPosts.MediaPostError) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
        throw e;
      }
    }

    /**
     * Pay notes from the dashboard (2026-11-09, Destiny; payNote.ts). Behind the admin login (/api/pay is
     * gated), so the person deciding is the admin cookie's own Destiny or Jason, never a body field.
     */
    if (p === '/api/pay/notes' || p === '/api/pay/notes/release' || p === '/api/pay/notes/history') {
      const by = adminAuth.slackId(adminAuth.readAdmin(req)?.by);
      try {
        if (p === '/api/pay/notes/history') {
          if (req.method !== 'GET') throw new HttpError(405, 'GET ?codex_entry_id= or ?submission_id=.');
          return send(res, 200, { ok: true, history: await payNote.history({ codex_entry_id: url.searchParams.get('codex_entry_id') ?? '', submission_id: url.searchParams.get('submission_id') ?? '' }) });
        }
        if (p === '/api/pay/notes' && req.method === 'GET') return send(res, 200, { ok: true, notes: await payNote.all(), held: await payNote.held() });
        if (req.method !== 'POST') throw new HttpError(405, 'POST only.');
        const body = await readJson(req);
        if (p === '/api/pay/notes/release') {
          const many = Array.isArray(body.submission_ids) || Array.isArray(body.codex_entry_ids);
          return send(res, 200, { ok: true, ...(many ? await payNote.releaseMany({ ...body, released_by: by, via: 'dashboard' }) : await payNote.release({ ...body, released_by: by, via: 'dashboard' })) });
        }
        return send(res, 200, { ok: true, ...(await payNote.set({ ...body, decided_by: by, via: 'dashboard_approve' })) });
      } catch (e) {
        if (e instanceof payNote.PayNoteError) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
        throw e;
      }
    }

    const candidateAction = p.match(/^\/api\/pattern-candidates\/([^/]+)\/(register|decline|reassign|draft)$/);
    if (candidateAction) {
      if (req.method !== 'POST') throw new HttpError(405, 'POST only.');
      const ref = decodeURIComponent(candidateAction[1]);
      const body = await readJson(req);
      const actor = typeof body.actor_user_id === 'string' ? body.actor_user_id.trim() : null;
      try {
        const out =
          candidateAction[2] === 'draft'
            ? await candidateActions.draftFor(ref, { actor_user_id: actor, notes: typeof body.notes === 'string' ? body.notes : null, codex_entry_id: typeof body.codex_entry_id === 'string' ? body.codex_entry_id : null })
            : candidateAction[2] === 'register'
            ? await candidateActions.register(ref, { actor_user_id: actor, pattern: body.pattern && typeof body.pattern === 'object' && !Array.isArray(body.pattern) ? (body.pattern as Record<string, unknown>) : {} })
            : candidateAction[2] === 'decline'
              ? await candidateActions.decline(ref, { actor_user_id: actor, reason: body.reason })
              : await candidateActions.reassign(ref, { actor_user_id: actor, architect_user_id: body.architect_user_id });
        return send(res, 200, out);
      } catch (e) {
        if (e instanceof candidateActions.CandidateError) return send(res, e.status, { ok: false, reason: e.reason, message: e.message });
        throw e;
      }
    }
    /** Apply or Discard a fix the bridge prepared but did not publish (30 Sep 2026). */
    const prepared = p.match(/^\/api\/repairs\/([^/]+)\/(apply|discard)$/);
    if (prepared) {
      if (req.method !== 'POST') throw new HttpError(405, 'POST only.');
      return send(res, 200, await repairs.actOnPrepared(decodeURIComponent(prepared[1]), prepared[2] as 'apply' | 'discard', sessionInfo(req).email));
    }
    const revert = p.match(/^\/api\/repairs\/([^/]+)\/revert$/);
    if (revert) {
      return send(res, 200, await repairs.revert(decodeURIComponent(revert[1]), sessionInfo(req).email));
    }

    /**
     * The recovery switch (2026-09-23). Stored in Postgres so it flips without a
     * deploy; RECOVERY_ENABLED=false on the service still overrides it. Every
     * flip is logged with who made it.
     */
    if (p === '/api/engine-health/recovery/toggle') {
      const body = await readJson(req);
      if (typeof body.on !== 'boolean') throw new HttpError(400, 'Send { on: true } or { on: false }.');
      return send(res, 200, await recovery.setEnabled(body.on, sessionInfo(req).email));
    }
    /** Re-run now: one waiting incident, through the same steps a batch takes, ignoring the probe. */
    const rerun = p.match(/^\/api\/engine-health\/recovery\/rerun\/(.+)$/);
    if (rerun) {
      return send(res, 200, await recovery.rerun(decodeURIComponent(rerun[1]), sessionInfo(req).email));
    }

    /** One manual retry. The same path the 5-minute schedule takes. */
    const retryNow = p.match(/^\/api\/engine-health\/retry\/(.+)$/);
    if (retryNow) {
      forget();
      return send(res, 200, await health.retryNow(decodeURIComponent(retryNow[1]), sessionInfo(req).email));
    }
    /**
     * `builders` has no button on any page (2026-09-23): nothing in the
     * interface reads Builder Profiles yet, and a control that filled a table
     * no screen shows would be one nobody could check the result of. The route
     * exists because the MCP `resync` tool and the final import need it, and
     * because a kind with no way to be filled is the fault mcp/inventory.ts
     * was written to stop.
     */
    const sweep = p.match(/^\/api\/(patterns|commercial|clients|loops|ns|rt|builders)\/resync$/);
    if (sweep) {
      return send(res, 200, await store.resync(sweep[1] as store.ResyncKind, sessionInfo(req).email));
    }

    const dup = p.match(/^\/api\/loops\/([^/]+)\/duplicate$/);
    if (dup) {
      try {
        return send(res, 200, await store.resolveDuplicate(decodeURIComponent(dup[1]), sessionInfo(req).email));
      } catch (e) {
        if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
    if (p === '/api/records/loops') {
      const body = await readJson(req);
      const input: NewLoop = {
        title: str(body.title, 400),
        owner: str(body.owner, 40),
        lane_tag: str(body.lane_tag, 40) as NewLoop['lane_tag'],
        raised_by: typeof body.raised_by === 'string' ? body.raised_by.slice(0, 120) : undefined,
        note: typeof body.note === 'string' ? body.note.slice(0, 2000) : undefined,
      };
      try {
        return send(res, 201, await store.createLoop(input, sessionInfo(req).email));
      } catch (e) {
        if (e instanceof store.StoreError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
  }

  throw new HttpError(404, 'No such route.');
}

/* ----------------------------------------------------------- in-process GET */

/**
 * Runs one GET through this server's own /api router, in this process.
 *
 * This is what the MCP server's `get_page_data` reads through, and the reason
 * it is a loopback rather than a second set of queries: it is literally the
 * function that answers the browser, against the same Postgres, so the tool
 * cannot report something the page would not show. A copy of the read logic
 * would be right until the first time one of them changed.
 *
 * GET only, and /api only. Every write route in the router above sits behind a
 * POST, PATCH or DELETE, so a GET cannot reach one — and the two service-key
 * routes are refused by name as well, because "unreachable by construction" is
 * a claim worth making twice on a path that skips the cookie.
 */
/**
 * Who a request's changes belong to (25 Nov 2026, PT9J). An engine route is n8n's (or the system that
 * names itself in `x-bha-actor`), and its run is the n8n execution id when the caller sends one in
 * `x-n8n-execution-id` or `x-bha-run-id`, else this request's own id. Anything else under /api is the
 * dashboard page. The values are what the caller said: nothing here is a sign-in.
 */
function requestChangeContext(req: IncomingMessage, url: URL): changeContext.ChangeContext {
  const h = (n: string) => {
    const v = req.headers[n];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const engineRoute = url.pathname.startsWith('/api/engine/') || url.pathname.startsWith('/api/inbound/') || url.pathname.startsWith('/api/public/');
  const via = `${engineRoute ? 'engine' : 'page'}:${req.method ?? 'GET'} ${url.pathname}`;
  const run = h('x-n8n-execution-id') ?? h('x-bha-run-id');
  if (url.pathname.startsWith('/api/public/')) return { actor: 'public', run_id: changeContext.newRunId('req'), via, handler: 'dashboard' };
  if (engineRoute) return { actor: h('x-bha-actor') ?? 'n8n', run_id: run ? `n8n:${run}` : changeContext.newRunId('req'), via, handler: 'n8n' };
  // Under the admin login the person is the one who signed in (declared at sign-in, as every name
  // under the shared login is); otherwise the page alone.
  const admin = adminAuth.readAdmin(req);
  return { actor: admin ? `page:${admin.by}` : 'page', run_id: changeContext.newRunId('req'), via, handler: 'dashboard page' };
}

async function dispatchApi(pathWithQuery: string): Promise<{ status: number; body: unknown }> {
  const url = new URL(pathWithQuery, 'http://localhost');
  if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
    throw new HttpError(400, `"${pathWithQuery}" is not an /api route, so it cannot be read this way.`);
  }
  if (url.pathname === '/api/events') {
    throw new HttpError(400, '/api/events is a stream that stays open, so it cannot be read as one answer. It carries only which kinds changed; read the page route instead.');
  }
  if (url.pathname.startsWith('/api/engine/') || url.pathname.startsWith('/api/inbound/')) {
    throw new HttpError(403, 'The engine write routes are not readable. Nothing in this process reads a page through them.');
  }
  const req = {
    method: 'GET',
    url: pathWithQuery,
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
    on: () => undefined,
  } as unknown as IncomingMessage;
  let status = 200;
  let text = '';
  const res = {
    setHeader: () => undefined,
    getHeader: () => undefined,
    writeHead: (s: number) => {
      status = s;
      return res;
    },
    write: () => true,
    end: (chunk?: unknown) => {
      if (typeof chunk === 'string') text = chunk;
      return res;
    },
  } as unknown as ServerResponse;

  try {
    await api(req, res, url, true);
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { ok: false, message: e.message } };
    throw e;
  }
  try {
    return { status, body: text ? (JSON.parse(text) as unknown) : null };
  } catch {
    return { status, body: { ok: false, message: 'That route answered with something that was not JSON.' } };
  }
}

/* --------------------------------------------------------------- static */

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function serveFile(res: ServerResponse, file: string, cache: string): void {
  const ext = path.extname(file).toLowerCase();
  const st = statSync(file);
  res.writeHead(200, {
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': cache,
  });
  createReadStream(file).pipe(res);
}

function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { message: 'Method not allowed.' });
  if (!existsSync(DIST)) return send(res, 503, { message: 'The front end has not been built. Run npm run build.' });
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.resolve(DIST, rel);
  if (rel && file.startsWith(DIST + path.sep) && existsSync(file) && statSync(file).isFile()) {
    const hashed = rel.startsWith('assets/');
    return serveFile(res, file, hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
  }
  return serveFile(res, path.join(DIST, 'index.html'), 'no-cache');
}

/** VFARM_CONFIDENCE_SCORING_V0: every commercial card's stored score brought in line (confidenceScore.ts). */
async function runConfidenceBackfill(via: 'boot' | 'route') {
  const r = await confidenceScore.backfill({
    rows: async () => (await query<{ id: string; fields: Record<string, unknown> }>('SELECT id::text AS id, fields FROM engine_commercial_cards ORDER BY id')).rows,
    patch: (id, patch) => mirror.patchFields('commercial', id, patch, 'engine'),
  });
  await mirror.logWrite({ endpoint: via === 'boot' ? 'boot' : '/api/engine/confidence/backfill', kind: 'commercial', method: 'CONFIDENCE', key_label: null, outcome: r.updated ? 'updated' : 'unchanged', detail: `${confidenceScore.RULE.version}: ${r.checked} checked, ${r.updated} updated, ${r.unchanged} unchanged; High ${r.bands.High}, Medium ${r.bands.Medium}, Low ${r.bands.Low}${r.failed.length ? `; ${r.failed.length} failed: ${r.failed.map((f) => `${f.id} (${f.error})`).join('; ').slice(0, 600)}` : ''}` });
  return r;
}

/* ----------------------------------------------------------------- boot */

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  /*
   * A private tool (27 Sep 2026): search engines stay out, no other site can
   * frame it, HTTPS only, and no browser feature it does not use. The
   * microphone stays allowed for this origin, for Ask Bays' voice input.
   */
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), microphone=(self)');

  /**
   * Every request, into the MCP server's in-memory ring, so `search_logs` can
   * answer "what has this process been serving" without somebody opening
   * Render.
   *
   * **The path is redacted for /mcp.** The MCP secret is a path segment, so
   * logging the pathname verbatim would put the credential into a buffer a
   * tool reads back — which is the one thing this must not do. Render's own
   * request log already carries it, and that is a separate problem noted in
   * the README; this buffer will not add a second copy.
   */
  const startedAtMs = Date.now();
  res.on('finish', () => {
    const shown = url.pathname === '/mcp' || url.pathname.startsWith('/mcp/') ? '/mcp/<secret>' : url.pathname;
    mcpLogs.recordRequest(req.method ?? 'GET', shown, res.statusCode, Date.now() - startedAtMs);
  });
  /**
   * The MCP server, for an external Claude client (2026-09-18). Ahead of
   * /api and of the SPA fallback, and it never touches either: a request that
   * is not exactly /mcp/<MCP_SECRET> gets the same 404 an unknown route gets.
   */
  if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) {
    handleMcp(req, res, url, { dispatch: dispatchApi, startedAt: STARTED_AT }).catch((e: unknown) => {
      console.error('[mcp] unhandled', e);
      return send(res, 500, { ok: false, message: 'The server hit an error handling that request.' });
    });
    return;
  }
  /**
   * The buyer's Intake-2 page (14 Oct 2026). Public by necessity, like the
   * Early Access form: a buyer has no login. The link itself is the lock, and a
   * link that opens nothing gets the same page whatever the reason.
   */
  /** Where Stripe's hosted Checkout sends a buyer back (17 Oct 2026). Says nothing about any payment. */
  if (url.pathname === '/checkout/done' || url.pathname === '/checkout/cancelled') {
    const body = url.pathname === '/checkout/done' ? stripeLedger.donePage() : stripeLedger.cancelledPage();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  /**
   * The buyer's Stage 3 proposal page (17 Oct 2026). Public by necessity, like Form 2: the link
   * is the lock. GET shows it; POST is one of its three plain HTML forms (accept, question,
   * call). A link that opens nothing gets the same "not valid" page whatever the reason.
   */
  const propPage = url.pathname.match(/^\/proposal\/([A-Za-z0-9_-]{1,80})\/?$/);
  if (propPage) {
    const html = (status: number, body: string) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const token = propPage[1];
    const run = async () => {
      if (req.method === 'POST') {
        const raw = (await readRaw(req, 16 * 1024)).toString('utf8');
        const form = new URLSearchParams(raw);
        const r = await proposal.act(token, form.get('action'), form.get('text')).catch((e: unknown) => {
          if (e instanceof proposal.ProposalError) return { flash: e.message };
          throw e;
        });
        if (!r) return html(404, proposal.notValid());
        const pg = await proposal.page(token, r.flash);
        return pg ? html(200, pg) : html(404, proposal.notValid());
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, message: 'Method not allowed.' });
      const pg = await proposal.page(token);
      return pg ? html(200, pg) : html(404, proposal.notValid());
    };
    run().catch((e: unknown) => {
      console.error('[proposal] page', e);
      html(500, proposal.notValid());
    });
    return;
  }
  /** The buyer's Stage 4 agreement page (28 Nov 2026). Public by necessity, like the proposal: the link is the lock. */
  const agrPage = url.pathname.match(/^\/agreement\/([A-Za-z0-9_-]{1,80})\/?$/);
  if (agrPage) {
    const html = (status: number, body: string) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const token = agrPage[1];
    const run = async () => {
      if (req.method === 'POST') {
        const form = new URLSearchParams((await readRaw(req, 16 * 1024)).toString('utf8'));
        const r = await agreement.sign(token, { name: form.get('name'), title: form.get('title'), organisation: form.get('organisation'), agree: form.get('agree') }).catch((e: unknown) => {
          if (e instanceof agreement.AgreementError) return { flash: e.message, signed: false };
          throw e;
        });
        if (!r) return html(404, agreement.notValid());
        const pg = await agreement.page(token, r.flash);
        return pg ? html(200, pg) : html(404, agreement.notValid());
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, message: 'Method not allowed.' });
      const pg = await agreement.page(token);
      return pg ? html(200, pg) : html(404, agreement.notValid());
    };
    run().catch((e: unknown) => {
      console.error('[agreement] page', e);
      html(500, agreement.notValid());
    });
    return;
  }
  /** A pilot buyer's own updates page (22 Dec 2026): yes or stop. Public by necessity; the link is the lock, and only a POST changes anything. */
  const updatesPage = url.pathname.match(/^\/updates\/([A-Za-z0-9_-]{1,80})\/?$/);
  if (updatesPage) {
    const html = (status: number, body: string) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const run = async () => {
      let flash: string | null = null;
      if (req.method === 'POST') {
        const form = new URLSearchParams((await readRaw(req, 4 * 1024)).toString('utf8'));
        flash = await pilotStream.act(updatesPage[1], form.get('action'), form.get('app'));
        if (flash === null) return html(404, pilotStream.notValid());
      } else if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, message: 'Method not allowed.' });
      const pg = await pilotStream.page(updatesPage[1], flash);
      return pg ? html(200, pg) : html(404, pilotStream.notValid());
    };
    run().catch((e: unknown) => {
      if (e instanceof pilotStream.PilotError) return send(res, e.status, { ok: false, message: e.message });
      console.error('[pilot-stream] page', e);
      html(500, pilotStream.notValid());
    });
    return;
  }
  const intakePage = url.pathname.match(/^\/intake\/([A-Za-z0-9_-]{1,80})\/?$/);
  if (intakePage) {
    const html = (status: number, body: string) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { ok: false, message: 'Method not allowed.' });
      return;
    }
    intake2
      .isValid(intakePage[1])
      .then((ok) => (ok ? html(200, intake2Page.formPage()) : html(404, intake2Page.notValidPage())))
      .catch((e: unknown) => {
        console.error('[intake-2] page', e);
        html(500, intake2Page.notValidPage());
      });
    return;
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    changeContext.run(requestChangeContext(req, url), () => api(req, res, url)).catch((e: unknown) => {
      if (e instanceof HttpError) return send(res, e.status, { ok: false, message: e.message });
      console.error(e);
      return send(res, 500, { ok: false, message: 'The server hit an error handling that request.' });
    });
    return;
  }
  serveStatic(req, res, url);
});

/**
 * Nothing is served until Postgres answers and the migrations have run.
 *
 * The order matters and the first step is the point of it: `assertDatabase`
 * exits the process if DATABASE_URL is missing or the database is
 * unreachable. There is deliberately no fallback store — a server that
 * started anyway would accept writes it could not keep and show figures it
 * could not stand behind, which is exactly how data goes missing without
 * anyone noticing.
 */
async function boot(): Promise<void> {
  // First, so the boot lines below are in the buffer too: which credentials are
  // configured is exactly what somebody asks search_logs about later.
  mcpLogs.install();
  const db = await assertDatabase();
  const m = await migrate();
  await store.initStore();
  await agreements.importSeed().then((n) => n && console.log(`  agreements: ${n} carried in`)).catch((e) => console.error('[agreements] seed not carried in:', e));
  // Idempotent: a row that already exists is left exactly as it is, edits and
  // soft deletes included. See registry.seedRegistry.
  const seeded = await registry.seedRegistry();

  /**
   * The pay ledger brought into line once per boot (2026-09-23), in the
   * background so it never delays serving. The sync runs on every log write;
   * this catches anything written while the process was down, and it is the
   * same idempotent pass as POST /api/engine/pay/reconcile. Its counts go to
   * engine_writes like the route's, so the first run is on the record.
   */
  // One working day is one Codex entry (sameDay.ts, 14 Nov 2026): every day from the cutover worked out again first,
  // so the pay reconcile reads the day fields as they now stand. A second boot changes nothing.
  void sameDay
    .backfill((fn) => withTransaction(fn), paySync.syncPayFromCodex)
    .then((d) => {
      console.log(`  same-day: ${d.days} day(s) with logs from ${sameDay.CUTOVER}, ${d.changed} log(s) regrouped`);
      return mirror.logWrite({ endpoint: 'boot', kind: 'codex', method: 'SAME_DAY', key_label: null, outcome: d.changed ? 'updated' : 'unchanged', detail: `same-day regroup: ${d.days} day(s), ${d.changed} log(s) changed` });
    })
    .catch((e: unknown) => console.error(`  same-day: boot regroup failed: ${e instanceof Error ? e.message : String(e)}`))
    .then(() => paySync.reconcile())
    .then((r) => {
      console.log(`  pay:      reconciled at boot — ${r.checked} checked, ${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged, ${r.statements_closed} statement(s) closed${r.failed.length ? `, ${r.failed.length} FAILED` : ''} (${r.ms}ms)`);
      return mirror.logWrite({
        endpoint: 'boot',
        kind: 'pay_sessions',
        method: 'RECONCILE',
        key_label: null,
        outcome: r.created || r.updated || r.statements_closed ? 'updated' : 'unchanged',
        detail: `reconcile: ${r.checked} checked, ${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged, ${r.statements_closed} statement(s) closed${r.failed.length ? `, ${r.failed.length} failed: ${r.failed.map((f) => `${f.codex_entry_id} (${f.reason})`).join('; ').slice(0, 800)}` : ''}`,
        ms: r.ms,
      });
    })
    .catch((e: unknown) => console.error(`  pay:      boot reconcile failed: ${e instanceof Error ? e.message : String(e)}`));

  // VFARM_CONFIDENCE_SCORING_V0 backfill once per boot (28 Nov 2026, confidenceScore.ts).
  void mediaPosts.retagWaiting()
    .then(async (r) => {
      console.log(`  media: ${r.checked} draft(s) checked for tagged /vfarm links at boot, ${r.retagged} retagged`);
      await mirror.logWrite({ endpoint: 'boot', kind: 'media_posts', method: 'RETAG', key_label: null, outcome: r.retagged ? 'updated' : 'unchanged', detail: `${r.checked} checked, ${r.retagged} retagged: ${r.posts.map((x) => `${x.post_id} (${x.platforms.join(', ')})`).join('; ')}`.slice(0, 600) });
    })
    .catch((e: unknown) => console.error(`  media: boot retag failed: ${e instanceof Error ? e.message : String(e)}`));
  void runConfidenceBackfill('boot')
    .then((r) => console.log(`  confidence: ${r.checked} card(s) scored at boot, ${r.updated} updated, ${r.unchanged} unchanged (High ${r.bands.High}, Medium ${r.bands.Medium}, Low ${r.bands.Low})${r.failed.length ? `, ${r.failed.length} FAILED` : ''}`))
    .catch((e: unknown) => console.error(`  confidence: boot backfill failed: ${e instanceof Error ? e.message : String(e)}`));
  // The Builder trail with the Genie Builder Phase 1 rules (2 Dec 2026, builderTrail.rerun) over every Codex log from
  // 1 Dec 2026, once per boot: idempotent, it writes only a log whose trail changed, and never changes pay.
  void builderTrailBoot.rerun()
    .then(async (r) => {
      console.log(`  builder trail: ${r.checked} log(s) checked at boot, ${r.changed} changed, ${r.violations.length} violation(s)`);
      await mirror.logWrite({ endpoint: 'boot', kind: 'codex', method: 'BUILDER_TRAIL', key_label: null, outcome: r.changed ? 'updated' : 'unchanged', detail: `Builder trail (Phase 1): ${r.checked} checked, ${r.changed} changed; ${Object.entries(r.by_state).map(([k, v]) => `${k} ${v}`).join(', ')}; violations: ${r.violations.map((v) => v.id).join(', ') || 'none'}`.slice(0, 900) });
    })
    .catch((e: unknown) => console.error(`  builder trail: boot rerun failed: ${e instanceof Error ? e.message : String(e)}`));

  // The start-a-build gate's upkeep (3 Dec 2026): North Star on the gates made before it existed, once per boot and
  // idempotent; then, hourly, a nudge for every in-scope gate chosen over a day ago with no used / not used answer.
  void buildGateUpkeep.backfillNorthStar()
    .then(async (r) => {
      console.log(`  build gate: North Star filled on ${r.filled.length} older gate(s)`);
      if (r.filled.length) await mirror.logWrite({ endpoint: 'boot', kind: 'build_gates', method: 'NORTH_STAR_BACKFILL', key_label: null, outcome: 'updated', detail: `North Star added after the build on ${r.filled.map((g) => `${g.gate_id} (aligned ${String(g.aligned)})`).join(', ')}`.slice(0, 600) });
    })
    .catch((e: unknown) => console.error(`  build gate: North Star backfill failed: ${e instanceof Error ? e.message : String(e)}`));
  {
    const tick = () => {
      gateTimers.beat('build gate open nudge');
      const loopRow = async (loopId: string) => (await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`, [loopId])).rows[0] ?? null;
      const wctx = { endpoint: 'build-gate', method: 'PATCH', key_label: 'build gate used inference', t0: Date.now() };
      void buildGateUpkeep.recordUsedInferences({
        prMerged: async (url) => {
          const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
          if (!m) return false;
          const r = await serviceReads.read('github', `/repos/${m[1]}/pulls/${m[2]}`);
          return r.ok === true && /"merged_at":\s*"\d{4}-/.test(String(r.text ?? ''));
        },
        readLoop: async (loopId) => { const r = await loopRow(loopId); return r ? { row_id: r.id, fields: r.fields } : null; },
        patchLoop: async (rowId, loopId, fields) => { await engineWriteMod.patchRecord('loops', rowId, fields, wctx, loopId); },
        findCodex: async ({ requester, pr, loopId, gateId }) => {
          const r = await query<{ id: string; natural_id: string }>(
            `SELECT id, natural_id FROM engine_codex_submissions WHERE ($1::text IS NULL OR fields->>'Builder User ID' = $1) AND (strpos(fields::text, $2) > 0 OR strpos(fields::text, $3) > 0 OR strpos(fields::text, $4) > 0) ORDER BY updated_at DESC LIMIT 2`,
            [requester, pr, loopId, gateId]);
          return r.rows.length === 1 ? { row_id: r.rows[0].id, natural_id: r.rows[0].natural_id } : null;
        },
        patchCodex: async (rowId, naturalId, fields) => { await engineWriteMod.patchRecord('codex', rowId, fields, wctx, naturalId); },
      }).then((r) => { if (r.written.length) console.log(`  build gate: used inferred on ${r.written.map((w) => `${w.gate_id}->${w.loop_id}`).join(', ')}`); })
        .catch((e: unknown) => console.error(`  build gate: used inference failed: ${e instanceof Error ? e.message : String(e)}`));
      // The DM is Genie's, never Bays' (Jason, 1 Jan 2027). A post Genie cannot make gives the claim back and is logged.
      void buildGateUpkeep.nudgeOpenGates(async (u, t, bl) => { const p = await postAsGenie(u, t, bl ?? []); return p.ok ? { ok: true, detail: `genie ${p.ts}` } : { ok: false, detail: p.error }; }, GATE_FORMER, undefined, async (loopId, gateId, to) => {
        const row = (await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`, [loopId])).rows[0];
        if (!row) return false;
        const log = Array.isArray(row.fields.decision_log) ? (row.fields.decision_log as unknown[]) : row.fields.decision_log ? [row.fields.decision_log] : [];
        const line = buildUsedRule.loopLine({ date: new Date().toISOString().slice(0, 10), gate_id: gateId, lead: to ? `<@${to}>` : 'Lane lead', link: `https://dashboard.bhanetwork.org/genie?tab=builder&gate=${gateId}` });
        await engineWriteMod.patchRecord('loops', row.id, { decision_log: [...log, line] }, { endpoint: 'build-gate', method: 'PATCH', key_label: 'build gate used check', t0: Date.now() }, loopId);
        return true;
      }, async (loopId) => { const r = await loopRow(loopId); const u = String(r?.fields.used_status ?? ''); return Boolean(u) && u !== 'UNKNOWN'; }, async (loopId) => { const r = await loopRow(loopId); return String(r?.fields['Assignee Slack User ID'] ?? '') || null; })
        .then((r) => { if (r.sent.length || r.failed.length) console.log(`  build gate: ${r.open} open past ${buildGateUpkeep.RULE.open_nudge_hours}h, nudged ${r.sent.join(', ') || 'none'}${r.failed.length ? `, not sent: ${r.failed.map((f) => `${f.gate_id} (${f.detail})`).join('; ')}` : ''}`); })
        .catch((e: unknown) => console.error(`  build gate: open nudge failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    setTimeout(tick, 180_000).unref();
    gateTimers.every(tick, 60 * 60_000).unref();
  }

  {
    const tick = () => {
      gateTimers.beat('big media sweep');
      void bigMedia.sweep()
        .then((r) => { if (r.expired.length || r.failed.length) console.log(`  big media: expired ${r.expired.length}, failed ${r.failed.length}`); })
        .catch((e: unknown) => console.error(`  big media: sweep failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    setTimeout(tick, 240_000).unref();
    gateTimers.every(tick, 6 * 60 * 60_000).unref();
  }

  // 27 Dec 2026 (SH-1): replay writes held while the intent check could not reach a model.
  {
    const tick = () => {
      gateTimers.beat('held write sweep');
      void writeReplay.sweep(heldWriteReplayer())
        .then((r) => { if (r.length) console.log(`  held writes: ${r.map((x) => `${x.retry_id} ${x.outcome}`).join(', ')}`); })
        .catch((e: unknown) => console.error(`  held write sweep failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    setTimeout(tick, 120_000).unref();
    gateTimers.every(tick, 60_000).unref();
  }

  // 11 Dec 2026 (VR1E): the nudge-lane retry sweep. A scheduled check, not a promise: it replays only saved records.
  {
    const tick = () => {
      gateTimers.beat('nudge retry sweep');
      void nudgeRetry.sweep(nudgeRealReplayer())
        .then((r) => { if (r.length) console.log(`  nudge retry: ${r.map((x) => `${x.retry_id} ${x.outcome}`).join(', ')}`); })
        .catch((e: unknown) => console.error(`  nudge retry sweep failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    setTimeout(tick, 90_000).unref();
    gateTimers.every(tick, 60_000).unref();
  }

  // 12 Dec 2026 (Destiny; Jason, C0ASMPYQLG3 1797023319.782829, the nudge lane is Destiny's inside a safe envelope): the
  // hourly nudge sweep. Reminders at 24 and 72 hours and the escalation at 168, in the send window, at most 5 DMs a pass,
  // never to Jegan or Kavin or about H9KF or L4WA. NUDGE_SWEEP=off stops it, =dry only plans. See nudgeSweep.SCHEDULE.
  {
    const tick = () => {
      gateTimers.beat('nudge sweep');
      void nudgeSweepJob.scheduledPass()
        .then((r) => { if (r.ran && (r.result.sent.length || r.result.failed.length || r.result.held_by_guardrail.length)) console.log(`  nudge sweep${r.dry_run ? ' (dry)' : ''}: sent ${r.result.sent.map((x) => `${x.nudge_id} ${x.step}`).join(', ') || 'none'}; failed ${r.result.failed.length}; held ${r.result.held_by_guardrail.length}`); })
        .catch((e: unknown) => console.error(`  nudge sweep failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    setTimeout(tick, 240_000).unref();
    gateTimers.every(tick, nudgeSweepJob.SCHEDULE.every_minutes * 60_000).unref();
    console.log(`  nudge sweep: every ${nudgeSweepJob.SCHEDULE.every_minutes} minutes, ${nudgeSweepJob.SCHEDULE.window_utc[0]}:00 to ${nudgeSweepJob.SCHEDULE.window_utc[1]}:00 UTC, at most ${nudgeSweepJob.SCHEDULE.max_per_pass} DMs a pass, mode ${process.env.NUDGE_SWEEP || 'on'}`);
  }

  server.listen(PORT, () => {
    console.log(`BHA engine dashboard on http://localhost:${PORT}`);
    console.log(`  database: postgres ${db.server_version} at ${db.host}:${db.port}/${db.database}${db.internal ? ' (internal network, no TLS)' : ' (TLS)'}`);
    console.log(`  schema:   ${m.applied.length ? `applied ${m.applied.length} migration(s): ${m.applied.join(', ')}` : `up to date (${MIGRATION_COUNT} migration(s))`}`);
    const newRows = Object.values(seeded).reduce((n, c) => n + c, 0);
    console.log(`  registry: ${newRows ? `seeded ${newRows} row(s): ${registry.KIND_LIST.filter((k) => seeded[k]).map((k) => `${k} ${seeded[k]}`).join(', ')}` : 'already populated'}`);
    console.log(`  agreements: ${agreements.keyConfigured() ? 'AGREEMENTS_KEY set' : 'NOT configured, set AGREEMENTS_KEY'}`);
    console.log(`  sign-in:  ${authConfigured() ? 'configured' : 'NOT configured — set AUTH_PASSWORD_HASH'}`);
    console.log(`  sessions: ${sessionSecretConfigured ? 'SESSION_SECRET set' : 'random key this boot (sessions end on restart)'}`);
    // Say where the URL came from, not just what it is. The line printed the
    // retired host for as long as it was wrong and read exactly like a
    // configured one, because a URL on its own cannot tell you nobody chose it.
    console.log(`  inbound:  ${INBOUND_KEY ? 'DASHBOARD_INBOUND_KEY set' : 'NOT configured — set DASHBOARD_INBOUND_KEY so the engine can write'}`);
    /**
     * The write-back first, because when it is off nothing below it applies
     * (2026-09-21). Off is the default and is not a warning: the workspace is
     * over its monthly API cap and these tables are the record. The line says
     * which state the server is in either way, because a server that silently
     * stopped writing to Airtable is exactly the kind of quiet this dashboard
     * exists to remove.
     */
    if (airtableRetired()) {
      console.log(`  airtable: RETIRED (${RETIRED_VAR}) — nothing here reads or writes Airtable. The resync and final-import routes answer 410 and Engine health reports it as retired rather than probing it.`);
    } else {
      console.log(
        airtableWritebackEnabled()
          ? `  airtable write-back: ON (${WRITEBACK_VAR}) — loop and Codex edits made here are also sent to Airtable.`
          : `  airtable write-back: off — ${WRITEBACK_VAR} is not set, so loop and Codex edits are saved to this database only. The resync buttons still read Airtable.`,
      );
    }
    // Said loudly and by name. Without the token a loop edited here never
    // reaches Airtable, and the 08:00 digest reads Airtable — so this is a line
    // worth reading on every boot, not a quiet default. Skipped entirely once
    // Airtable is retired: a token that is not used is not news.
    if (!airtableRetired()) console.log(
      airtableConfigured()
        ? `  airtable: loops ${LOOPS_BASE_ID ? `${LOOPS_BASE_ID} (${OPEN_LOOPS_BASE_VAR})` : `NOT SET — ${OPEN_LOOPS_BASE_VAR} is missing, so no loop edited here will reach Airtable`} · submissions ${SUBMISSIONS_BASE_ID} ${SUBMISSIONS_BASE_FROM_ENV ? `(${SUBMISSIONS_BASE_VAR})` : '(default)'}`
        : '  airtable: NOT configured — AIRTABLE_TOKEN is not set on this server. Loop and Codex edits made here will NOT reach Airtable.',
    );
    // Rows are read straight out of the engine tables, so there is nothing to
    // load at boot. What does run is the ledger catch-up: any status that
    // changed in the database while this process was not running has to be
    // written down, because nothing upstream keeps that history.
    console.log(
      n8nConfigured()
        ? `  n8n:      ${n8nBase()} (${N8N_API_VAR} set) \u2014 executions polled every ${Math.round(executions.POLL_EVERY_MS / 1000)}s, one row per execution`
        : `  n8n:      NOT configured \u2014 ${N8N_API_VAR} is not set, so no execution is ever read and the Executions page says so rather than reading zero.`,
    );
    // n8n's own MCP server, read for one thing: an agent's config, which the
    // public API cannot give (11 Oct 2026). Unset, the inventory still takes a
    // get_agent result handed to it; it just cannot fetch one itself.
    console.log(
      n8nMcpConfigured()
        ? `  n8n mcp:  ${n8nMcpUrl()} (${N8N_MCP_VAR} set) \u2014 record_agent_inventory reads an agent's config from n8n itself`
        : `  n8n mcp:  NOT configured \u2014 ${N8N_MCP_VAR} is not set, so record_agent_inventory cannot read an agent from n8n and must be handed the get_agent result.`,
    );
    /**
     * Named lane by lane, because a missing key is not a quiet default here:
     * the lane simply never gets asked, and an unasked lane looks exactly like
     * a healthy one on any page that does not say otherwise.
     */
    // Said by name, like every other credential line: with MCP_SECRET unset the
    // endpoint answers 404 to everything, which is indistinguishable from it
    // not being deployed at all.
    console.log(
      mcpConfigured()
        ? `  mcp:      ${mcpMountPath()} — read-only tools over streamable HTTP, ${MCP_SECRET_VAR} set`
        : `  mcp:      NOT configured — ${MCP_SECRET_VAR} is not set, so /mcp/* answers 404 to everything.`,
    );
    console.log(
      MCP_ONE_URL
        ? `  mcp:      ONE URL — ${MCP_WRITE_TOKEN_VAR} equals ${MCP_SECRET_VAR}, so /mcp/<${MCP_SECRET_VAR}> is the write connection: every read tool plus create, update, archive and delete behind the Tools Router guards`
        : mcpWriteConfigured()
          ? `  mcp:      /mcp/<${MCP_WRITE_TOKEN_VAR}> — the write connection: every read tool plus create, update, archive and delete behind the Tools Router guards`
          : `  mcp:      write connection OFF — ${MCP_WRITE_TOKEN_VAR} is not set, so no MCP client can write.`,
    );
    // Agent-scoped read-only secrets (2026-09-28) — checked before the write
    // token, so a caller holding one can never reach a write tool even where
    // MCP_ONE_URL is true. Named by name, on the same rule as every other
    // credential line here.
    // One token per agent (2026-09-28, plan step 1.4): each names its agent on
    // engine_mcp_writes and is held to its own tool list on the server.
    {
      const agents = agentTokensConfigured();
      console.log(
        agents.length
          ? `  mcp:      agent tokens — ${agents.join('; ')}. Path /mcp/<token> or Bearer on /mcp/agent.`
          : `  mcp:      no agent tokens set (READONLY_SECRETS_NORTH_STAR, MCP_AGENT_TOKEN_RESEARCH_TWIN, MCP_AGENT_TOKEN_BAYS, READONLY_SECRETS_GENIE) — every agent connects on the shared secret and writes carry no agent name.`,
      );
    }
    // The Slack and Google credentials the file and Doc tools need (2026-09-24).
    console.log(
      slack.slackConfigured()
        ? `  slack:    ${slack.SLACK_TOKEN_VAR} set — read_slack_file and the domain-guard DM work`
        : `  slack:    ${slack.SLACK_TOKEN_VAR} NOT set — read_slack_file answers not_configured and a refused grant_drive_access cannot DM Destiny`,
    );
    console.log(
      slack.northStarToken()
        ? `  slack:    ${slack.NS_TOKEN_VAR} set — read_slack and read_open_loops read Slack as North Star`
        : `  slack:    ${slack.NS_TOKEN_VAR} NOT set — read_slack answers not_configured and read_open_loops labels from work logs alone`,
    );
    console.log(
      slack.researchTwinToken()
        ? `  slack:    ${slack.RT_TOKEN_VAR} set — create_client_report_doc posts the weekly report as Research Twin`
        : `  slack:    ${slack.RT_TOKEN_VAR} NOT set — create_client_report_doc builds the report and answers not_configured instead of uploading it`,
    );
    console.log(
      patternDraft.draftConfigured()
        ? `  draft:    a model credential is set; "Draft full pattern" uses Anthropic first and OpenRouter as backup with ${patternDraft.DRAFT_MODEL}`
        : `  draft:    ${patternDraft.ANTHROPIC_KEY_VAR} and ${patternDraft.OPENROUTER_KEY_VAR} NOT set; "Draft full pattern" answers not_configured`,
    );
    console.log(
      bharag.ingestConfigured('research_twin')
        ? `  bharag:   ${bharag.INGEST_KEY_VARS.research_twin} set — update_watched_client_question ingests each answer into Research Twin's workspace`
        : `  bharag:   ${bharag.INGEST_KEY_VARS.research_twin} NOT set — update_watched_client_question writes the row and says ingested_to_bharag:false`,
    );
    console.log(
      google.googleMode()
        ? `  google:   ${google.googleMode() === 'oauth' ? 'OAuth refresh token' : 'service account'} — share_doc, grant_drive_access, create_doc and pattern Docs work`
        : `  google:   NOT configured — ${google.notConfiguredMessage()}`,
    );
    {
      const sc = stripeLedger.configured();
      console.log(`  cst farm status: /api/public/cst-farm-status — live ${process.env.CST_FARM_STATUS_KEY ? 'on' : 'off (CST_FARM_STATUS_KEY not set)'}, preview ${process.env.CST_FARM_STATUS_PREVIEW_KEY ? 'on' : 'off (CST_FARM_STATUS_PREVIEW_KEY not set)'}`);
      console.log(`  cst help: /api/public/cst-help — live ${process.env.CST_HELP_KEY ? 'on' : 'off (CST_HELP_KEY not set)'}, preview ${process.env.CST_HELP_PREVIEW_KEY ? 'on' : 'off (CST_HELP_PREVIEW_KEY not set)'}`);
      console.log(`  stripe: webhook /api/public/stripe/webhook — sandbox ${sc.test ? 'on' : `off (${stripeLedger.SECRET_VARS.test} not set)`}, live ${sc.live ? 'on' : `off (${stripeLedger.SECRET_VARS.live} not set)`}`);
    }
    console.log(
      intake2.configured()
        ? '  intake-2: links on — /intake/<token> is public; the Stage 2 move emails the invite through n8n vFarm — Intake-2 Invite'
        : `  intake-2: ${intake2.SECRET_VAR} NOT set — no Intake-2 link can be made, and the Stage 2 move says so`,
    );
    /**
     * The one public write route, said out loud at boot.
     *
     * Three things are worth a line each: notifications being off means leads
     * arrive silently and are only seen by somebody opening the page; a salt
     * that is not set means the stored digests do not compare across a restart;
     * and the origin list decides whose browser can post at all.
     */
    console.log(
      earlyAccess.notifyConfigured()
        ? `  early access: notifying #vfarm-early-access via ${earlyAccess.NOTIFY_URL_VAR}`
        : `  early access: notifications OFF — ${earlyAccess.NOTIFY_URL_VAR} is not set, so a lead is stored and nothing is announced. The endpoint still works.`,
    );
    console.log(
      `                origins ${earlyAccess.ALLOWED_ORIGINS.join(', ')} ${earlyAccess.ORIGINS_FROM_ENV ? `(${earlyAccess.ALLOWED_ORIGINS_VAR})` : '(built-in default)'}`,
    );
    if (!earlyAccess.SALT_FROM_ENV) {
      console.log(`                ${earlyAccess.SALT_VAR} is not set — a random salt was generated for this process, so stored ip_hash values will not compare across a restart.`);
    }
    const laneKeys = bharag.configuredLanes();
    console.log(
      laneKeys.length === Object.keys(bharag.LANE_KEY_VARS).length
        ? `  incidents: ${bharag.BHARAG_URL} — all ${laneKeys.length} lanes keyed`
        : laneKeys.length
          ? `  incidents: ${bharag.BHARAG_URL} — ${laneKeys.join(', ')} keyed; NOT keyed: ${Object.entries(bharag.LANE_KEY_VARS).filter(([k]) => !laneKeys.includes(k)).map(([, v]) => v).join(', ')}. An unkeyed lane is never read and Engine health says so rather than showing it healthy.`
          : `  incidents: NOT configured — none of ${Object.values(bharag.LANE_KEY_VARS).join(', ')} is set, so no incident is ever read and Engine health says so rather than reading zero.`,
    );
    // Rows are read straight out of the engine tables, so there is nothing to
    // load at boot. What does run is the ledger catch-up: any status that
    // changed in the database while this process was not running has to be
    // written down, because nothing upstream keeps that history.
    console.log(recovery.describe());
    void catchUp();
    executions.startPolling();
    recovery.startWatching();
    dataGovernance.startRetention();
    monitoringTwin.startWatching();
    qualityAlert.startWatching();
    engineEvents.startSweeping();
    doctrineGap.startWatching();
    approvals.startSweeping();
    typedApproval.startSweeping();
    vfarmGateAuto.startSweeping();
    pastDueMiss.startSweeping();
    logstream.startSweeping();
    researchSignals.startSweeping();
    // Every lead held gets its VFARM_LEAD_CAPTURED event, once (ZX0W). Not awaited: the dedupe key makes a repeat a no-op.
    vfarmCustomerEvents
      .backfillLeads()
      .then((n) => n && console.log(`[vfarm-customers] ${n} lead event(s) written for leads already held`))
      .catch((e) => console.error(`[vfarm-customers] lead backfill failed: ${(e as Error).message}`));
    creditOut.startWatching();
    bharagDbWatch.startWatching();
    apifyUsage.startWatching();
    genieSkipWarn.startWatching();
    rssReports.startWatching();
    modelSpend.startReading();
    publishGate.startSweeping();
    skillWatch.startSweeping();
    // A draft eval left running by the last process is not resumed (13 Oct 2026).
    void draftEval.markInterrupted().then((n) => { if (n) console.log(`[draft-eval] ${n} run(s) left running by the last process marked interrupted`); }).catch((e) => console.error(`[draft-eval] interrupted runs not marked: ${(e as Error).message}`));
    draftEval.startSweeping();
    decisionWatch.startSweeping();
    mediaCardMiss.startSweeping();
    watchLessons.startSweeping();
    patternCapture.startSweeping();
    codexGap.startSweeping();
    proofWatch.startSweeping();
    p1Failure.startSweeping();
    p1Debrief.startSweeping();
    p1CoverageSweep.startSweeping();
    codexAlerting.startSweeping();
    watchPenalty.startSweeping();
    changeAnnounce.startSweeping();
    blockerAlerts.startSweeping();
    drainNudge.startSweeping();
    cab02Guard.startSweeping();
    eodReport.startSweeping();
  heldPayWatch.startSweeping();
    payHold.startSweeping();
    postingGuard.startSweeping();
    orderWatch.startSweeping();
    intentHeal.startSweeping();
    incidentVerify.startSweeping();
    loopConvergence.startSweeping();
    coolerSweep.startSweeping();
    stage1Digest.startSweeping();
    loopClosure.startSweeping();
    p1Request.startSweeping();
    safetyBarShadow.startSweeping();
    builderHarness.startSweeping();
    gbChecks.startSweeping();
    p1NudgeFlow.startSweeping();
    debrief.startScan(openImprovementTask);
    closedEvidence.startSweeping();
    patternTrust.startSweeping();
    genieApprovals.startSweeping();
    // 22 Nov 2026: changes Genie made before the build record kept itself current go onto their builds once.
    genieBuilder.backfillActions()
      .then((r) => { if (r.linked || r.unlinked) console.log(`[genie-builder] backfill: ${r.linked} change(s) added to their builds, ${r.unlinked} fit no build`); })
      .catch((e) => console.error(`[genie-builder] backfill failed: ${e instanceof Error ? e.message : String(e)}`));
    renewalReminder.startSweeping();
    codeCheckWatch.startSweeping();
    slackApps.startReading();
    sopCheck.startSweeping();
    approvedGaps.startSweeping();
    watchSupervisor.startSweeping();
    intake2.startSweeping();
    pilotStream.startSweeping();
    p1Guards.startSweeping();
    guardWatch.startSweeping();
    // The code review record posts of the last two days, redrawn in the current card (codeReview.ts, 14 Nov 2026).
    void codeReview.redrawRecent(2).catch((e) => console.error(`[code-review] boot redraw failed: ${e instanceof Error ? e.message : String(e)}`));
    void layer0Notice.sweepRecent().then((r) => { if (r.checked) console.log(`[layer0-notice] boot sweep: ${r.checked} completed log(s) checked, ${r.deleted} notice(s) deleted, ${r.failed} failed`); }).catch((e) => console.error(`[layer0-notice] boot sweep failed: ${e instanceof Error ? e.message : String(e)}`));
    void agentInventory.rederiveStored().then((r) => { if (r.changed) console.log(`[agent-inventory] ${r.changed} of ${r.rows} rows re-derived from their stored config (the derivation changed; n8n was not re-read)`); });
    health.startLedgerPolling();
  });
}

/**
 * Brings the status ledger up to date and takes the day's observations.
 *
 * Both used to hang off a successful resync. With the sync gone they run once
 * a boot: reconcile writes down statuses that changed while this process was
 * not looking, and the observations are the two figures whose trends need a
 * history nothing else keeps. Never throws — neither is a reason not to serve.
 */
async function catchUp(): Promise<void> {
  try {
    const results = await store.reconcile();
    const noticed = results.filter((r) => r.first_seen || r.changed);
    console.log(
      noticed.length
        ? `  ledger:   ${noticed.map((r) => `${r.kind} ${r.first_seen} first seen, ${r.changed} changed`).join(' · ')}`
        : `  ledger:   up to date (${results.reduce((n, r) => n + r.rows, 0)} rows)`,
    );
    await store.recordObservations();
  } catch (e) {
    console.error('the status ledger could not be brought up to date', e);
  }
}

// Render sends SIGTERM on deploy and on spin-down; drain the pool so an
// in-flight transaction is not cut mid-statement.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    // A draft eval dies with this process, so it says so before the pool closes (3 Nov 2026).
    void draftEval
      .interruptActive()
      .catch((e) => console.error(`[draft-eval] runs not marked at shutdown: ${(e as Error).message}`))
      .finally(() => server.close(() => void closePool().finally(() => process.exit(0))));
  });
}

void boot().catch((e: unknown) => {
  // assertDatabase and migrate report their own failures and exit; anything
  // reaching here is unexpected, and still not a reason to serve.
  console.error('');
  console.error('FATAL: the server could not start.');
  console.error(`  ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  if (!DATABASE_URL) console.error('  DATABASE_URL is not set.');
  console.error('');
  process.exit(1);
});
