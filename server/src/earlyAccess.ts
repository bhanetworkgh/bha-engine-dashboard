/**
 * **SUPERSEDED (2026-09-23, Destiny): the public route below is kept but no
 * longer used by the site.** Every Early Access lead now arrives through
 * Hardik's Google Form A — directly, or from bhanetwork.org/vfarm, which
 * submits into Form A — and his n8n tracker pushes each one to
 * `POST /api/engine/vfarm-leads` (`storeFormA`, at the foot of this file),
 * behind the engine's service key, with every answer. The public route is
 * origin-checked for browsers, so n8n cannot call it, and it stores only name,
 * email and organisation. It stays because removing a public endpoint a stale
 * page might still post to would turn a lead into an error; nothing current
 * posts to it. The description below is of that route.
 *
 * The receiving end of the vFarm Early Access funnel (2026-09-20, on Destiny's
 * instruction).
 *
 * The static site at bhanetwork.org posts an expression of interest here, this
 * server stores it, and the Early Access tab on /vfarm is where somebody reads
 * and annotates it. Three things about that shape are deliberate:
 *
 * **This is the only public write route in the application.** Everything else
 * under /api is behind the session cookie or the engine's service key. A route
 * a stranger can POST to is a liability worth naming rather than burying, so
 * the whole of it lives in this one file: what it accepts, what it refuses,
 * how often, and what it is allowed to say back.
 *
 * **It records an expression of interest and nothing else.** There is no
 * subscriber, payment, entitlement, reservation or delivery state here, and
 * the response says `{ ok: true }` and stops. Somebody filling in a form has
 * not bought anything, reserved anything or joined anything, and neither the
 * stored row nor the reply may imply that they have.
 *
 * **It never answers with data.** Not the stored row, not a count, not whether
 * the address was already on file. A public endpoint that confirms "you are
 * already on the list" is an address oracle; the repeat is recorded and shown
 * on the dashboard, where the audience is the six people who should see it.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { query, withTransaction } from './pg';
import * as leadFlow from './leadFlow';
import * as produceSplit from './produceSplit';
import { arrivalLabel, readArrival as readArrivalBlock, type Arrival } from './arrivalSource';
import * as engineEvents from './engineEvents';
import * as events from './events';
import * as vfarmCustomerEvents from './vfarmCustomerEvents';
import { offersByLead } from './vfarmGates';
import { FORM_A_QUESTIONS, questionsFor } from '../../src/data/formA';
import type { Intake2Invite, Intake2Stored } from '../../src/data/intake2';
import * as intake2 from './intake2';
import * as chargeGate from './chargeGate';
import * as proposalMod from './proposal';
import * as agreementMod from './agreement';
import { CLOSE_REASONS, type LeadActivity } from '../../src/data/leadPipeline';

/* ------------------------------------------------------------------ config */

/**
 * The apex and the www host are the front door. The onrender.com host is the
 * same static site on its Render address, which is what serves it before DNS
 * cuts over and what stays reachable if the apex is ever pointed elsewhere —
 * without it, a form on that host is refused with "Origin not allowed."
 */
const DEFAULT_ORIGINS = [
  'https://bhanetwork.org',
  'https://www.bhanetwork.org',
  'https://bhanetwork-site.onrender.com',
  'http://localhost:5173',
];

export const ALLOWED_ORIGINS_VAR = 'EARLY_ACCESS_ALLOWED_ORIGINS';

/** The origins the browser form may be served from. Comma-separated, trimmed. */
export const ALLOWED_ORIGINS: string[] = (process.env.EARLY_ACCESS_ALLOWED_ORIGINS?.trim()
  ? process.env.EARLY_ACCESS_ALLOWED_ORIGINS.split(',')
  : DEFAULT_ORIGINS
)
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

export const ORIGINS_FROM_ENV = Boolean(process.env.EARLY_ACCESS_ALLOWED_ORIGINS?.trim());

export const NOTIFY_URL_VAR = 'EARLY_ACCESS_NOTIFY_URL';
export const NOTIFY_URL = process.env.EARLY_ACCESS_NOTIFY_URL?.trim() || null;

export const SALT_VAR = 'IP_HASH_SALT';

/**
 * The salt for the address digest.
 *
 * Unset, a random one is generated for this process rather than falling back to
 * no salt: an unsalted SHA-256 of an IPv4 address is reversible by anyone with
 * an afternoon and four billion guesses, so "salted" with an empty string would
 * be the kind of security that reads as security and is not. The cost of the
 * random one is that hashes do not compare across a restart — the rate limiter
 * is in-process anyway, so only the stored column loses meaning, and the boot
 * line says so.
 */
const SALT = process.env.IP_HASH_SALT?.trim() || randomBytes(32).toString('hex');
export const SALT_FROM_ENV = Boolean(process.env.IP_HASH_SALT?.trim());

export function notifyConfigured(): boolean {
  return Boolean(NOTIFY_URL);
}

/* ------------------------------------------------------------------- CORS */

export function originAllowed(origin: string | undefined): boolean {
  if (!origin) return false;
  return ALLOWED_ORIGINS.includes(origin.replace(/\/+$/, ''));
}

export function originOf(req: IncomingMessage): string | undefined {
  const o = req.headers.origin;
  return Array.isArray(o) ? o[0] : o;
}

/**
 * The CORS headers for this one route.
 *
 * The origin is echoed only when it is on the list — never `*`. A wildcard here
 * would be harmless in itself, since the endpoint returns nothing worth
 * reading, but it would also make the allow-list decorative.
 */
export function corsHeaders(origin: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
  };
  if (origin && originAllowed(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

/* ------------------------------------------------------------ the address */

export function clientIp(req: IncomingMessage): string {
  // Render terminates TLS in front of this process, so the socket address is
  // its router. x-forwarded-for's first entry is the caller.
  const fwd = req.headers['x-forwarded-for'];
  const first = Array.isArray(fwd) ? fwd[0] : fwd?.split(',')[0];
  return (first ?? req.socket.remoteAddress ?? 'unknown').trim();
}

/** A salted digest of the address. The address itself is never stored or logged. */
export function hashIp(ip: string): string {
  return createHash('sha256').update(`${SALT}:${ip}`).digest('hex');
}

/* ------------------------------------------------------------ rate limits */

/**
 * Five in ten minutes and twenty in a day, per address, held in this process.
 *
 * In-process is the right size for this: the volume is a handful a day, and a
 * shared counter in Postgres would mean a write on every refused request, which
 * is the thing a flood is trying to make us do. Render runs one instance, and
 * even with two the worst case is double the allowance rather than none.
 */
const SHORT_WINDOW_MS = 10 * 60 * 1000;
const SHORT_LIMIT = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_LIMIT = 20;

const hits = new Map<string, number[]>();

/** Keeps the map from growing without bound when a lot of addresses are seen once. */
function sweep(now: number): void {
  if (hits.size < 5000) return;
  for (const [key, times] of hits) {
    const live = times.filter((t) => now - t < DAY_MS);
    if (live.length) hits.set(key, live);
    else hits.delete(key);
  }
}

export interface RateVerdict {
  ok: boolean;
  /** Which limit refused it, for the log. Never sent to the caller. */
  reason?: string;
  retry_after_seconds?: number;
}

export function checkRate(ipHash: string, now = Date.now()): RateVerdict {
  sweep(now);
  const times = (hits.get(ipHash) ?? []).filter((t) => now - t < DAY_MS);
  const recent = times.filter((t) => now - t < SHORT_WINDOW_MS);

  if (recent.length >= SHORT_LIMIT) {
    const oldest = Math.min(...recent);
    return { ok: false, reason: `${SHORT_LIMIT} in ${SHORT_WINDOW_MS / 60000} minutes`, retry_after_seconds: Math.max(1, Math.ceil((SHORT_WINDOW_MS - (now - oldest)) / 1000)) };
  }
  if (times.length >= DAY_LIMIT) {
    const oldest = Math.min(...times);
    return { ok: false, reason: `${DAY_LIMIT} in a day`, retry_after_seconds: Math.max(1, Math.ceil((DAY_MS - (now - oldest)) / 1000)) };
  }
  hits.set(ipHash, [...times, now]);
  return { ok: true };
}

/** For the tests, and for nothing else. */
export function resetRates(): void {
  hits.clear();
}

/* ------------------------------------------------------------ validation */

export class SubmissionError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'SubmissionError';
  }
}

/**
 * Plausible, not correct. The only way to know an address works is to send to
 * it, which this endpoint does not do, so this rejects what is obviously not an
 * address and accepts the rest — one @, something either side, a dot in the
 * domain, no spaces.
 */
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

const MAX_NAME = 200;
const MAX_EMAIL = 320;
const MAX_ORG = 200;
/** Enough for a real value, short enough that nobody stores a document in one. */
const MAX_TAG = 200;

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return t.slice(0, max);
}

export interface Submission {
  full_name: string;
  email: string;
  organization_name: string | null;
  source_surface: string;
  source_page: string | null;
  source_campaign: string | null;
  page_contract_version: string | null;
  mechanics_contract_version: string | null;
  claim_state: string | null;
  submitted_at: string | null;
  /**
   * Attribution, exactly as the page captured it.
   *
   * Stored as '' where the URL did not carry a value, never as null and never
   * inferred: an empty string says "the link did not say", which is a fact,
   * and a guess would look like evidence.
   */
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  asset_id: string;
  source_channel: string;
  landing_variant: string;
  contract_version: string;
}

/** A tag as given, clipped, or '' — never null, so "absent" stays one value. */
function tag(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, MAX_TAG) : '';
}

/**
 * Reads the body the site sends and refuses anything else.
 *
 * Unknown fields are ignored rather than rejected: the site and this server
 * deploy separately, so a field added there before it is read here must not
 * start failing every submission. The three that matter are checked strictly;
 * everything else is provenance and is stored as given, clipped.
 */
export function readSubmission(body: Record<string, unknown>): Submission {
  const full_name = text(body.full_name, MAX_NAME);
  if (!full_name) throw new SubmissionError(400, 'A name is required.');
  if (typeof body.full_name === 'string' && body.full_name.trim().length > MAX_NAME) {
    throw new SubmissionError(400, `A name can be at most ${MAX_NAME} characters.`);
  }

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!rawEmail) throw new SubmissionError(400, 'An email address is required.');
  if (rawEmail.length > MAX_EMAIL) throw new SubmissionError(400, `An email address can be at most ${MAX_EMAIL} characters.`);
  if (!EMAIL.test(rawEmail)) throw new SubmissionError(400, 'That does not look like an email address.');

  if (typeof body.organization_name === 'string' && body.organization_name.trim().length > MAX_ORG) {
    throw new SubmissionError(400, `An organisation name can be at most ${MAX_ORG} characters.`);
  }

  const submitted = text(body.submitted_at, 40);
  return {
    full_name,
    email: rawEmail,
    organization_name: text(body.organization_name, MAX_ORG),
    // The site always sends one; a submission that does not say where it came
    // from is still a real person, so it is recorded as unstated rather than
    // refused.
    source_surface: text(body.source_surface, MAX_TAG) ?? 'unstated',
    source_page: text(body.source_page, MAX_TAG),
    source_campaign: text(body.source_campaign, MAX_TAG),
    page_contract_version: text(body.page_contract_version, MAX_TAG),
    mechanics_contract_version: text(body.mechanics_contract_version, MAX_TAG),
    claim_state: text(body.claim_state, MAX_TAG),
    submitted_at: submitted && !Number.isNaN(Date.parse(submitted)) ? new Date(submitted).toISOString() : null,
    utm_source: tag(body.utm_source),
    utm_medium: tag(body.utm_medium),
    utm_campaign: tag(body.utm_campaign),
    asset_id: tag(body.asset_id),
    source_channel: tag(body.source_channel),
    landing_variant: tag(body.landing_variant),
    contract_version: tag(body.contract_version),
  };
}

/* ---------------------------------------------------------------- the write */

export interface Stored {
  id: string;
  created_at: string;
  is_repeat_email: boolean;
}

export async function store(s: Submission, ipHash: string, userAgent: string | null): Promise<Stored> {
  // Asked before the insert, so "repeat" means an address that was already on
  // file when this one arrived rather than one that counts itself.
  const seen = await query<{ n: string }>('SELECT count(*)::text AS n FROM engine_vfarm_leads WHERE email = $1', [s.email]);
  const isRepeat = Number(seen.rows[0]?.n ?? 0) > 0;

  const r = await query<{ id: string; created_at: string }>(
    `INSERT INTO engine_vfarm_leads
       (full_name, email, organization_name, source_surface, source_page, source_campaign,
        page_contract_version, mechanics_contract_version, claim_state, submitted_at, user_agent, ip_hash,
        utm_source, utm_medium, utm_campaign, asset_id, source_channel, landing_variant, contract_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     RETURNING id, created_at`,
    [
      s.full_name,
      s.email,
      s.organization_name,
      s.source_surface,
      s.source_page,
      s.source_campaign,
      s.page_contract_version,
      s.mechanics_contract_version,
      s.claim_state,
      s.submitted_at,
      userAgent,
      ipHash,
      s.utm_source,
      s.utm_medium,
      s.utm_campaign,
      s.asset_id,
      s.source_channel,
      s.landing_variant,
      s.contract_version,
    ],
  );
  const row = r.rows[0];
  events.changed('vfarm_leads', row.id);
  return { id: row.id, created_at: new Date(row.created_at).toISOString(), is_repeat_email: isRepeat };
}

/* -------------------------------------------------------- the Slack hop */

/** Five seconds. The caller is already gone; this is a ceiling on a stuck socket. */
const NOTIFY_TIMEOUT_MS = 5000;

/**
 * Tells the team a lead arrived, through the n8n webhook that posts into
 * #vfarm-early-access.
 *
 * **Never awaited by the request.** The lead is already stored by the time this
 * runs, and a Slack outage is not a reason to fail a submission or to keep
 * somebody's browser waiting — so a failure is logged, `notified_at` stays
 * null, and the row is on the dashboard either way. The null is the useful
 * part: it says this one was never announced, which is exactly what somebody
 * needs to know when they are wondering why they did not see it.
 *
 * No Slack token lives in this repo and nothing here calls Slack directly. The
 * webhook holds that credential, the same way ENGINE_HEAL_URL does.
 */
export async function notify(lead: Stored, s: Submission): Promise<void> {
  if (!NOTIFY_URL) return;
  const body = {
    event: 'vfarm_early_access_lead',
    lead_id: lead.id,
    full_name: s.full_name,
    email: s.email,
    organization_name: s.organization_name,
    source_page: s.source_page,
    source_campaign: s.source_campaign,
    utm_source: s.utm_source,
    utm_medium: s.utm_medium,
    utm_campaign: s.utm_campaign,
    asset_id: s.asset_id,
    source_channel: s.source_channel,
    landing_variant: s.landing_variant,
    contract_version: s.contract_version,
    is_repeat_email: lead.is_repeat_email,
    created_at: lead.created_at,
  };
  const t0 = Date.now();
  try {
    const res = await fetch(NOTIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[early-access] the notification for ${lead.id} was refused: ${res.status} ${res.statusText}. The lead is stored; notified_at stays null.`);
      return;
    }
    await query('UPDATE engine_vfarm_leads SET notified_at = now() WHERE id = $1', [lead.id]);
    events.changed('vfarm_leads', lead.id);
    console.log(`[early-access] notified for ${lead.id} in ${Date.now() - t0}ms`);
  } catch (e) {
    console.error(`[early-access] the notification for ${lead.id} could not be sent: ${e instanceof Error ? e.message : String(e)}. The lead is stored; notified_at stays null.`);
  }
}

/* ------------------------------------------------------------- the read */

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'archived'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export function isStatus(v: string): v is LeadStatus {
  return (LEAD_STATUSES as readonly string[]).includes(v);
}

export interface Lead {
  id: string;
  full_name: string;
  email: string;
  organization_name: string | null;
  source_surface: string;
  source_page: string | null;
  source_campaign: string | null;
  page_contract_version: string | null;
  mechanics_contract_version: string | null;
  claim_state: string | null;
  status: string;
  notes: string | null;
  notified_at: string | null;
  submitted_at: string | null;
  created_at: string;
  user_agent: string | null;
  /** Attribution as captured. Null only on rows written before it was stored. */
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  asset_id: string | null;
  source_channel: string | null;
  landing_variant: string | null;
  contract_version: string | null;
  /** Everything Form A asked and the tracker's ids; null on a lead from the old public route. */
  form_a: FormAStored | null;
  /** True where this address was already on an earlier row. Computed, never stored. */
  is_repeat_email: boolean;
  /** 1 = Form A, interest only; 2 = serious buyer, in the follow-up path (2026-10-03). */
  stage: number;
  stage_changed_at: string | null;
  /** Every move, oldest first, never rewritten. */
  stage_history: StageMove[];
  /** The 5-rack pilot offers this lead is tied to (2026-10-09, 7S0O). Internal: never sent to the person who signed up. */
  pilot_offers: { id: string; status: string }[];
  /** Intake-2's answers, once the buyer sent them (14 Oct 2026). */
  intake_2: (Intake2Stored & { notified?: { at: string; channel: string; ts: string | null; error: string | null } | null }) | null;
  intake_2_completed_at: string | null;
  /** The invite and every email sent for it; never the link's hash. */
  intake_2_invite: Omit<Intake2Invite, 'token_sha256'> | null;
  /** Stage 3's proposal (17 Oct 2026), never its link's hash. */
  proposal: ReturnType<typeof proposalMod.forPage>;
  /** Test or real, and whether a real proposal can be made now (29 Oct 2026). */
  proposal_rule: proposalMod.ProposalRule;
  /** Stage 4's agreement (28 Nov 2026), never its text or its link's hash. */
  agreement: ReturnType<typeof agreementMod.forPage>;
  /** Test or real, and whether a real agreement can be made now. */
  agreement_rule: agreementMod.AgreementRule;
  /** What Stripe said about this lead's payment (17 Oct 2026, stripeLedger). */
  stripe_payment: Record<string, unknown> | null;
  /** The CRM (15 Oct 2026): what happens next and by when, a close with a reason, and the timeline. */
  next_step: string | null;
  next_step_due: string | null;
  closed_at: string | null;
  closed_reason: string | null;
  closed_note: string | null;
  activity: LeadActivity[];
}

export interface StageMove {
  from: number;
  to: number;
  at: string;
  by: string;
  reason: string | null;
  /** 'buyer' (17 Oct 2026): the buyer accepted their proposal, which moves Stage 3 to 4. */
  via: 'page' | 'engine' | 'buyer';
  /**
   * Set only on a move into Stage 5 on a test-mode payment (23 Oct 2026, Jason, SOP c14e9e54):
   * allowed for a team lead alone, and it grants nothing.
   */
  test_payment?: { mode: 'test'; team_test: true; grants: 'nothing' };
}

/**
 * The five stages of buyer flow v2 (17 Oct 2026, Jason; SOP 09cb58a7): 1 interest, 2 site
 * specification, 3 proposal, 4 agreement and Stripe deposit, 5 customer. Migration 81 renamed
 * 3 from the "paying" placeholder; no lead was in it.
 */
export const LEAD_STAGES = [1, 2, 3, 4, 5] as const;

export interface LeadsData {
  leads: Lead[];
  summary: {
    total: number;
    last_7_days: number;
    last_30_days: number;
    by_status: Record<string, number>;
    by_stage: Record<string, number>;
  };
}

/**
 * Every column but `ip_hash`, newest first, with the repeat flag computed.
 *
 * `ip_hash` has no way onto the page: it is a rate-limiting artefact, it says
 * nothing a reader can act on, and a column nobody needs is a column that ends
 * up somewhere it should not be.
 */
export async function leads(): Promise<LeadsData> {
  const r = await query<Omit<Lead, 'stage_changed_at' | 'pilot_offers' | 'produce_split' | 'intake_2_completed_at' | 'intake_2_invite' | 'closed_at' | 'next_step_due' | 'proposal' | 'agreement'> & { proposal: proposalMod.Proposal | null; agreement: agreementMod.Agreement | null; closed_at: Date | null; next_step_due: string | Date | null; created_at: Date; notified_at: Date | null; submitted_at: Date | null; stage_changed_at: Date | null; intake_2_completed_at: Date | null; intake_2_invite: Omit<Intake2Invite, 'link'> | null; seq: string }>(
    `SELECT id, full_name, email, organization_name, source_surface, source_page, source_campaign,
            page_contract_version, mechanics_contract_version, claim_state, status, notes,
            notified_at, submitted_at, created_at, user_agent,
            utm_source, utm_medium, utm_campaign, asset_id, source_channel,
            landing_variant, contract_version, form_a, stage, stage_changed_at, stage_history,
            intake_2, intake_2_completed_at, intake_2_invite, proposal, agreement, stripe_payment,
            pilot_flag, next_step, to_char(next_step_due, 'YYYY-MM-DD') AS next_step_due, closed_at, closed_reason, closed_note, activity,
            row_number() OVER (PARTITION BY email ORDER BY created_at, id) AS seq
       FROM engine_vfarm_leads
      ORDER BY created_at DESC, id DESC`,
  );

  const iso = (d: Date | string | null): string | null => (d ? new Date(d).toISOString() : null);
  const tied = await offersByLead();
  const gate = await proposalMod.currentOffer();
  const gateFull = await proposalMod.currentOfferFull();
  const splits = await produceSplit.all();
  const rows: Lead[] = r.rows.map((row) => ({
    ...row,
    pilot_offers: tied.get(String(row.id)) ?? [],
    produce_split: splits.get(String(row.id)) ?? null,
    created_at: iso(row.created_at) as string,
    notified_at: iso(row.notified_at),
    submitted_at: iso(row.submitted_at),
    stage_changed_at: iso(row.stage_changed_at),
    stage_history: Array.isArray(row.stage_history) ? row.stage_history : [],
    intake_2_completed_at: iso(row.intake_2_completed_at),
    intake_2_invite: intake2.forPage(row.intake_2_invite),
    proposal: proposalMod.forPage(row.proposal),
    proposal_rule: proposalMod.rule(row.email, gate.offer, gate.unread),
    agreement: agreementMod.forPage(row.agreement),
    agreement_rule: agreementMod.rule(row.email, gateFull.offer, gateFull.unread),
    next_step_due: row.next_step_due ? String(row.next_step_due) : null,
    closed_at: iso(row.closed_at),
    activity: Array.isArray(row.activity) ? row.activity : [],
    // Row one of an address is the first time it was seen; anything after is a repeat.
    is_repeat_email: Number(row.seq) > 1,
  }));

  const now = Date.now();
  const since = (days: number) => rows.filter((l) => now - Date.parse(l.created_at) < days * DAY_MS).length;
  const by_status: Record<string, number> = {};
  for (const s of LEAD_STATUSES) by_status[s] = 0;
  for (const l of rows) by_status[l.status] = (by_status[l.status] ?? 0) + 1;
  const by_stage: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  for (const l of rows) by_stage[String(l.stage)] = (by_stage[String(l.stage)] ?? 0) + 1;

  return { leads: rows, summary: { total: rows.length, last_7_days: since(7), last_30_days: since(30), by_status, by_stage } };
}

/**
 * Move a lead between Stage 1 and Stage 2 (2026-10-03, Destiny — VFIG).
 * Nothing on the row is rewritten but `stage`: its Form A answers stay, and
 * the move is appended to `stage_history` with who, when, why and through
 * which door. A move to the stage it is already in is refused rather than
 * logged as a move that did not happen. Found by the row id, or by Form A's
 * `buyer_intake_id`, which is what the Stage 2 path will hold.
 */
/**
 * A lead the BHA team made with its own address: a test of the flow, never a buyer. The same
 * rule leadFlow.read uses for `team_test`, so the gate and the read cannot disagree.
 */
export const TEAM_TEST_SQL = `lower(COALESCE(email, form_a->>'email', '')) LIKE '%@bhanetwork.org'`;

/**
 * What Stage 5 needs from the payment (23 Oct 2026, Jason; SOP c14e9e54). A real buyer
 * needs a live, paid Stripe payment: a test-mode charge never makes anyone a customer. A team
 * test lead may move on a paid test-mode payment, and that move grants nothing. Pure.
 */
export function stage5Payment(state: string | null, mode: string | null, teamTest: boolean, canChargeLive = false): { ok: true } | { ok: false; message: string } {
  if (state !== 'paid') return { ok: false, message: 'Stage 5 is a customer: the agreement and the payment both in. No paid Stripe payment is recorded on this lead.' };
  // Jason, 23 Oct: real Stage 5 needs can_charge_live (Hardik's green pass on a bundle and Jason's offer_approved) as well as a live payment.
  if (mode === 'live') return canChargeLive ? { ok: true } : { ok: false, message: 'The offer is not approved for live charging yet. The acceptance bundle and/or Jason\'s offer_approved event do not exist, so a real buyer cannot reach Stage 5 (read_charge_gate says why).' };
  if (mode === 'test' && teamTest) return { ok: true };
  return { ok: false, message: `Stage 5 needs a live Stripe payment. This lead's payment is ${mode === 'test' ? 'a test-mode payment' : `in mode "${mode ?? 'unknown'}"`}, and only a team test lead (an @bhanetwork.org address) may move on one.` };
}

export async function moveStage(
  key: { id?: string; buyer_intake_id?: string },
  to: number,
  by: string,
  reason: string | null,
  via: 'page' | 'engine',
): Promise<Lead & { intake_2_invite_result?: intake2.InviteOutcome }> {
  if (!(LEAD_STAGES as readonly number[]).includes(to)) throw new SubmissionError(422, `"${to}" is not a stage. A lead is in stage 1 (interest), 2 (site specification), 3 (proposal), 4 (agreement and deposit) or 5 (customer).`);
  const who = by.trim().slice(0, 120);
  if (!who) throw new SubmissionError(422, 'Say who is moving the lead (by).');
  const why = reason && reason.trim() ? reason.trim().slice(0, 1000) : null;
  const where = key.id ? `id = $1` : `form_a->>'buyer_intake_id' = $1`;
  const val = key.id ?? key.buyer_intake_id;
  if (!val) throw new SubmissionError(422, 'Name the lead by id or buyer_intake_id.');
  const cur = await query<{ id: string; buyer: string | null; stage: number; intake_2_completed_at: Date | null; closed_at: Date | null; accepted: string | null; paid: string | null; pay_mode: string | null; team_test: boolean; agreement: agreementMod.Agreement | null; campaign: string | null }>(
    `SELECT id, form_a->>'buyer_intake_id' AS buyer, stage, intake_2_completed_at, closed_at, proposal->>'accepted_at' AS accepted, stripe_payment->>'state' AS paid, agreement, source_campaign AS campaign,
            stripe_payment->>'mode' AS pay_mode, ${TEAM_TEST_SQL} AS team_test
       FROM engine_vfarm_leads WHERE ${where}`,
    [val],
  );
  if (!cur.rows.length) throw new SubmissionError(404, `No lead with that ${key.id ? 'id' : 'buyer_intake_id'}.`);
  if (cur.rows.length > 1) throw new SubmissionError(409, `More than one lead carries that buyer_intake_id: ${cur.rows.map((r) => r.id).join(', ')}.`);
  const row = cur.rows[0];
  if (row.closed_at) throw new SubmissionError(409, 'That lead is closed. Reopen it before moving it.');
  if (row.stage === to) throw new SubmissionError(409, `That lead is already in stage ${to}.`);
  // The gates of buyer flow v2 (17 Oct 2026). Moving back is always allowed; moving on needs
  // what the stage is for. 3 is the proposal: Form 2 in, and a person moves it once the five
  // checks clear. 4 only by an accepted proposal (the buyer's Accept moves it itself). 5 only
  // with a signed agreement (28 Nov 2026, agreement.ts) and a paid Stripe payment on the lead.
  if (to > row.stage) {
    if (to >= 3 && !row.intake_2_completed_at) throw new SubmissionError(409, 'Stage 3 is the proposal, for a buyer whose site specification (Form 2) is in and whose five checks have cleared. This lead has not sent Form 2 yet.');
    if (to >= 4 && !row.accepted) throw new SubmissionError(409, 'Stage 4 is for a buyer who accepted their proposal. This lead has not accepted one.');
    if (to >= 5) {
      const signed = agreementMod.stage5Agreement(row.agreement, row.team_test === true);
      if (!signed.ok) throw new SubmissionError(409, signed.message);
    }
    if (to >= 5 && row.paid !== 'paid') throw new SubmissionError(409, 'Stage 5 is a customer: the agreement and the payment both in. No paid Stripe payment is recorded on this lead.');
    let canCharge = false;
    if (to >= 5 && row.pay_mode === 'live') {
      try {
        canCharge = (await chargeGate.status('vfarm_stripe_live')).can_charge_live;
      } catch {
        canCharge = false; // a gate that cannot be read is "no"
      }
    }
    const stage5 = stage5Payment(row.paid, row.pay_mode, row.team_test === true, canCharge);
    if (to >= 5 && !stage5.ok) throw new SubmissionError(409, stage5.message);
  }
  const testPayment = to >= 5 && to > row.stage && row.pay_mode === 'test';
  const move: StageMove = {
    from: row.stage, to, at: new Date().toISOString(), by: who, via,
    reason: testPayment ? `${why ? `${why} · ` : ''}Team test lead on a test-mode payment: grants no entitlement or reservation.` : why,
    ...(testPayment ? { test_payment: { mode: 'test' as const, team_test: true as const, grants: 'nothing' as const } } : {}),
  };
  // The row and its event in one transaction (18 Oct 2026, Engine Surfaces Contract): a move
  // other surfaces cannot see is the gap the contract named.
  await withTransaction(async (db) => {
    await db.query(
      `UPDATE engine_vfarm_leads SET stage = $2, stage_changed_at = now(), stage_history = stage_history || $3::jsonb WHERE id = $1`,
      [row.id, to, JSON.stringify([move])],
    );
    await leadFlow.recordStageMove(db, { lead_id: String(row.id), buyer_intake_id: row.buyer, from: row.stage, to, at: move.at, by: who, via, reason: move.reason, test_payment: testPayment });
    // Reaching Stage 5 makes the buyer a subscriber (28 Nov 2026, 08KI): one VFARM_SUBSCRIBER_STATE_CHANGED,
    // pending, because active needs the hardware's config_hash and cad_revision, which only commissioning gives.
    if (to === 5 && row.stage < 5) {
      const subId = agreementMod.subscriberIdFor(row.buyer ?? String(row.id));
      await engineEvents.record(
        {
          event_type: 'VFARM_SUBSCRIBER_STATE_CHANGED', at: move.at, subject_id: subId, lane: 'CAPITAL', actor: who,
          source_ref: `https://dashboard.bhanetwork.org/vfarm?tab=early-access&lead=${row.id}`,
          detail: { subscriber_id: subId, new_state: 'pending', subscription_lane: 'vfarm_pilot_site', buyer_intake_id: row.buyer, source_campaign: row.campaign ?? null, reason: 'Reached Stage 5: agreement signed and deposit paid. Active once commissioned.', changed_by: who, agreement_id: row.agreement?.agreement_id ?? null, test: row.team_test === true },
          dedupe_key: `VFARM_SUBSCRIBER_STATE_CHANGED:${subId}:pending`,
        },
        db,
      );
    }
  });
  events.changed('vfarm_leads', row.id);
  // Stage 2 is Intake-2's trigger (Hardik's contract, 13 Oct). The invite never undoes the move:
  // a refusal or a failed email is the outcome, stored on the lead and returned beside it.
  let invite: intake2.InviteOutcome | null = null;
  if (to === 2 && row.stage === 1) {
    try {
      invite = await intake2.issueInvite(row.id, { by: who });
    } catch (e) {
      invite = { ok: false, reason: e instanceof intake2.Intake2Error ? e.reason : 'error', message: e instanceof Error ? e.message : String(e) };
      console.error(`[intake-2] invite on stage move for ${row.id}: ${invite.message}`);
    }
  }
  const all = await leads();
  const updated = all.leads.find((l) => l.id === row.id);
  if (!updated) throw new SubmissionError(404, 'No lead with that id.');
  return invite ? { ...updated, intake_2_invite_result: invite } : updated;
}

/**
 * The only thing about a lead this dashboard may change: what somebody did
 * about it, and what they wrote down.
 *
 * Nothing else is editable and nothing else should be. The rest of the row is
 * what a person told the site about themselves, and a record you can quietly
 * rewrite is not a record.
 */
export async function patch(id: string, changes: { status?: string; notes?: string | null }): Promise<Lead> {
  const sets: string[] = [];
  const values: unknown[] = [];

  if (changes.status !== undefined) {
    if (!isStatus(changes.status)) {
      throw new SubmissionError(422, `"${changes.status}" is not a status a lead can be in. One of: ${LEAD_STATUSES.join(', ')}.`);
    }
    values.push(changes.status);
    sets.push(`status = $${values.length}`);
  }
  if (changes.notes !== undefined) {
    const n = typeof changes.notes === 'string' ? changes.notes.slice(0, 4000) : null;
    values.push(n && n.trim() ? n : null);
    sets.push(`notes = $${values.length}`);
  }
  if (!sets.length) throw new SubmissionError(400, 'Send a status, or notes, or both. Nothing else about a lead is editable.');

  values.push(id);
  const r = await query<{ id: string }>(`UPDATE engine_vfarm_leads SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING id`, values);
  if (!r.rows.length) throw new SubmissionError(404, 'No lead with that id.');
  events.changed('vfarm_leads', id);

  const all = await leads();
  const updated = all.leads.find((l) => l.id === id);
  if (!updated) throw new SubmissionError(404, 'No lead with that id.');
  return updated;
}

/* ---------------------------------------------------- the engine route */

/**
 * What Form A leads are stored as (2026-09-23, Destiny): every answer keyed by
 * its question text exactly as Form A words it, and the tracker's identifiers,
 * all as the tracker sent them.
 */
export interface FormAStored {
  answers: Record<string, unknown>;
  early_access_lead_id: string | null;
  buyer_intake_id: string;
  correlation_id: string | null;
  source_campaign: string | null;
  submitted_at: string | null;
  /**
   * Every later Form A from the same email (29 Oct 2026, Jason: "we should also have a
   * duplication blocker"). The lead keeps its first answers here and each repeat is kept whole
   * beside them, oldest first; a repeat never makes a second lead.
   */
  resubmissions?: FormAResubmission[];
}

/** One later Form A from an email already held, stored as it was sent. */
export interface FormAResubmission {
  buyer_intake_id: string;
  early_access_lead_id: string | null;
  correlation_id: string | null;
  submitted_at: string | null;
  received_at: string;
  name: string;
  organisation: string | null;
  answers: Record<string, unknown>;
}

export interface FormAWrite {
  id: string;
  buyer_intake_id: string;
  inserted: boolean;
  /**
   * `merged` when this email was already a lead: the sign-up went onto that lead and no new lead
   * was made. `inserted` and `updated` are the same submission's first and repeat posts.
   */
  stored: 'inserted' | 'updated' | 'merged';
  /** The lead a repeat sign-up was added to, and when that lead first came in. */
  merged_into: { id: string; first_signed_up: string } | null;
  answers: number;
  /** Keys sent that are not one of Form A's 23 questions — stored anyway, and shown. */
  unexpected_questions: string[];
  /** Form A questions the body did not carry. Usually a key typed differently. */
  missing_questions: string[];
  /** Top-level fields this route does not read. */
  ignored_fields: string[];
}

const ENGINE_FIELDS = ['name', 'email', 'organisation', 'organization', 'answers', 'early_access_lead_id', 'buyer_intake_id', 'correlation_id', 'source_campaign', 'submitted_at', 'source_surface'];

/**
 * Where a lead was written from (2 Dec 2026, Destiny — Form A retired per his 16 Nov decision,
 * C0ASMPYQLG3 1794832065.523199): the /vfarm website form posts straight here through n8n's
 * Website Intake as `website`; Hardik's old tracker posted `form_a`, and anything else, or nothing,
 * stays `form_a` so the leads already held read the same.
 */
export const LEAD_SURFACES = ['form_a', 'website'] as const;
export function leadSurface(v: unknown): (typeof LEAD_SURFACES)[number] {
  return typeof v === 'string' && (LEAD_SURFACES as readonly string[]).includes(v.trim()) ? (v.trim() as (typeof LEAD_SURFACES)[number]) : 'form_a';
}

function opt(v: unknown, max: number): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t ? t.slice(0, max) : null;
}

/**
 * The timeline line for a repeat sign-up: when, and every answer that differs from the first
 * Form A, so a person reading the lead sees what changed without opening two records. Pure.
 */
export function resubmitText(first: Record<string, unknown>, again: FormAResubmission): string {
  const v = (x: unknown) => (x === null || x === undefined ? '' : typeof x === 'string' ? x.trim() : JSON.stringify(x));
  const clip = (x: string) => (x.length > 120 ? `${x.slice(0, 119)}…` : x || '(blank)');
  const keys = [...new Set([...FORM_A_QUESTIONS, ...Object.keys(again.answers)])].filter((k) => k in again.answers || k in first);
  const changed = keys.filter((k) => v(first[k]) !== v(again.answers[k]));
  const head = `Filled in Form A again${again.submitted_at ? ` (${again.submitted_at})` : ''}, as ${again.name}${again.organisation ? `, ${again.organisation}` : ''}.`;
  if (!changed.length) return `${head} Same answers as before.`;
  const lines = changed.slice(0, 12).map((k) => `${k.trim()}: ${clip(v(first[k]))} → ${clip(v(again.answers[k]))}`);
  const more = changed.length > 12 ? `\n…and ${changed.length - 12} more.` : '';
  return `${head} Changed:\n${lines.join('\n')}${more}`;
}

/**
 * POST /api/engine/vfarm-leads — one Form A lead from Hardik's n8n tracker.
 *
 * **Superseding the public route**, which is kept but no longer used by the
 * site: that one is origin-checked for browsers, so n8n cannot call it, and it
 * stores three fields, so it would lose twenty of the answers. This one is
 * behind the engine's service key like every other engine write.
 *
 * **It never announces anything.** The tracker posts the Slack alert itself;
 * a second announcement from here would be the same lead twice. `notified_at`
 * is left null on these rows, and the page does not read that as "missed",
 * because for a Form A lead the announcement is not this server's to make.
 *
 * **An upsert on buyer_intake_id**, which the tracker derives from the email
 * and the Form A timestamp: the same submission posted twice updates one row.
 * An update replaces the answers and the identifiers — the newer post is the
 * newer statement of the same submission — and never touches `status` or
 * `notes`, which are this dashboard's own.
 */
export async function storeFormA(body: Record<string, unknown>): Promise<FormAWrite> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SubmissionError(400, 'Send one lead as a JSON object.');
  const rawAnswers = body.answers;
  if (rawAnswers !== undefined && (rawAnswers === null || typeof rawAnswers !== 'object' || Array.isArray(rawAnswers))) {
    throw new SubmissionError(422, 'answers must be an object keyed by Form A question text, e.g. { "Country": "Ghana" }.');
  }
  const answers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((rawAnswers ?? {}) as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' && !v.trim()) continue;
    answers[k.slice(0, 500)] = typeof v === 'string' ? v.slice(0, 8000) : v;
  }

  const buyer = opt(body.buyer_intake_id, 200);
  if (!buyer) throw new SubmissionError(422, 'buyer_intake_id is required: it is the key a repeat of the same submission is matched on.');

  // The columns: from the top level, falling back to the answer that asked for it.
  const name = opt(body.name, 200) ?? opt(answers['Full name'], 200);
  const email = (opt(body.email, 320) ?? opt(answers['Email address'], 320))?.toLowerCase() ?? null;
  const org = opt(body.organisation ?? body.organization, 300) ?? opt(answers['Organization / household name'], 300);
  if (!name) throw new SubmissionError(422, 'name is required (or answers["Full name"]).');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SubmissionError(422, 'email is required and must look like an address (or answers["Email address"]).');

  const submitted = opt(body.submitted_at, 100);
  const surface = leadSurface(body.source_surface);
  const stored: FormAStored = {
    answers,
    early_access_lead_id: opt(body.early_access_lead_id, 200),
    buyer_intake_id: buyer,
    correlation_id: opt(body.correlation_id, 200),
    source_campaign: opt(body.source_campaign, 200),
    submitted_at: submitted,
  };
  // The column takes a time only where the value is one unambiguously; the
  // blob keeps whatever was sent, Google Forms' "9/23/2026 14:05:09" included.
  const submittedAt = submitted && /^\d{4}-\d{2}-\d{2}T/.test(submitted) && Number.isFinite(Date.parse(submitted)) ? new Date(submitted).toISOString() : null;

  // Email is the one thing that says two sign-ups are the same person (29 Oct 2026, Destiny: two
  // people share a name, never an email). Serialised per email so two posts cannot both insert.
  const out = await withTransaction(async (db) => {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext('vfarm_lead_email:' || $1))`, [email]);
    const own = await db.query(`SELECT 1 FROM engine_vfarm_leads WHERE form_a->>'buyer_intake_id' = $1`, [buyer]);
    if (!own.rows.length) {
      const prev = await db.query<{ id: string; form_a: FormAStored | null; created_at: Date }>(
        // Only an OPEN lead takes a repeat (one open lead per email). A closed lead is finished: a person who signs up
        // again after it was closed is a new lead, not a line on a lead nobody is working (10 Dec 2026: a real test
        // sign-up merged into a lead closed weeks earlier and no new lead, alert or Stage 2 path existed).
        `SELECT id::text AS id, form_a, created_at FROM engine_vfarm_leads WHERE lower(email) = $1 AND closed_at IS NULL ORDER BY created_at, id LIMIT 1 FOR UPDATE`,
        [email],
      );
      if (prev.rows.length) {
        const row = prev.rows[0];
        const entry: FormAResubmission = {
          buyer_intake_id: buyer,
          early_access_lead_id: stored.early_access_lead_id,
          correlation_id: stored.correlation_id,
          submitted_at: submitted,
          received_at: new Date().toISOString(),
          name,
          organisation: org,
          answers,
        };
        const subs = Array.isArray(row.form_a?.resubmissions) ? row.form_a!.resubmissions! : [];
        const seen = subs.findIndex((x) => x.buyer_intake_id === buyer);
        if (seen >= 0) {
          // The same repeat posted again: the newer post replaces it, and the timeline already has its line.
          subs[seen] = { ...entry, received_at: subs[seen].received_at };
          await db.query(`UPDATE engine_vfarm_leads SET form_a = jsonb_set(form_a, '{resubmissions}', $2::jsonb) WHERE id::text = $1`, [row.id, JSON.stringify(subs)]);
        } else {
          const a: LeadActivity = { at: entry.received_at, by: 'the buyer (Form A again)', kind: 'resubmitted', text: resubmitText(row.form_a?.answers ?? {}, entry) };
          // A lead from the old public route has no Form A: this one becomes its Form A.
          const formA = row.form_a ? { ...row.form_a, resubmissions: [...subs, entry] } : stored;
          await db.query(`UPDATE engine_vfarm_leads SET form_a = $2::jsonb, activity = activity || $3::jsonb WHERE id::text = $1`, [row.id, JSON.stringify(formA), JSON.stringify([a])]);
        }
        return { id: row.id, inserted: false, merged_into: { id: row.id, first_signed_up: new Date(row.created_at).toISOString() } };
      }
    }
    const r = await db.query<{ id: string; inserted: boolean }>(
      `INSERT INTO engine_vfarm_leads (full_name, email, organization_name, source_surface, source_campaign, submitted_at, form_a)
       VALUES ($1, $2, $3, $7, $4, $5, $6::jsonb)
       ON CONFLICT ((form_a->>'buyer_intake_id')) WHERE form_a ? 'buyer_intake_id'
       DO UPDATE SET full_name = EXCLUDED.full_name,
                     email = EXCLUDED.email,
                     organization_name = EXCLUDED.organization_name,
                     source_campaign = EXCLUDED.source_campaign,
                     submitted_at = EXCLUDED.submitted_at,
                     form_a = EXCLUDED.form_a || jsonb_build_object('resubmissions', COALESCE(engine_vfarm_leads.form_a->'resubmissions', '[]'::jsonb))
       RETURNING id, (xmax = 0) AS inserted`,
      [name, email, org, stored.source_campaign, submittedAt, JSON.stringify(stored), surface],
    );
    // The link the signup came from, if the website intake has already posted it (10 Nov 2026).
    await applyAttribution(db as unknown as { query: typeof query }, email);
    await applyArrival(db as unknown as { query: typeof query }, email);
    return { id: r.rows[0].id, inserted: r.rows[0].inserted, merged_into: null };
  });

  events.changed('vfarm_leads', out.id);
  // The lead's event (ZX0W), for a new lead only: a repeat sign-up is the same lead, not a second one.
  // Never able to fail the lead: a lead nobody could tag is still a lead, and the boot backfill
  // writes the event the next time the process starts.
  if (!out.merged_into) {
    await vfarmCustomerEvents
      .recordLead({ id: out.id, buyer_intake_id: buyer, early_access_lead_id: stored.early_access_lead_id, correlation_id: stored.correlation_id, source_campaign: stored.source_campaign, source_surface: surface, at: submittedAt })
      .catch((e) => console.error(`[vfarm-customers] lead event not recorded for ${buyer}: ${(e as Error).message}`));
  }
  // A website lead is asked four questions, a Form A lead 24: judge each against its own form.
  const asked = questionsFor(surface);
  const known = new Set(FORM_A_QUESTIONS);
  return {
    id: out.id,
    buyer_intake_id: buyer,
    inserted: out.inserted,
    stored: out.merged_into ? 'merged' : out.inserted ? 'inserted' : 'updated',
    merged_into: out.merged_into,
    answers: Object.keys(answers).length,
    unexpected_questions: Object.keys(answers).filter((k) => !known.has(k)),
    missing_questions: asked.filter((q) => !(q in answers)),
    ignored_fields: Object.keys(body).filter((k) => !ENGINE_FIELDS.includes(k)),
  };
}


/* ------------------------------------------------- attribution (10 Nov 2026) */

/**
 * Where a lead came from, for the paid test (10 Nov 2026, Destiny — Jason's paid-test gate,
 * #bha-media-twin 1794229934.460279: "UTM/basic attribution in place").
 *
 * The /vfarm form sends its `utm_*` tags, but it posts to n8n's `vFarm Early Access — Website
 * Intake`, which submits into Google Form A, and Form A has no question for them: the tags
 * were dropped there, so no lead has ever carried one. The intake workflow now posts them here
 * once Google has accepted the signup, keyed by email, and they are copied onto the lead:
 * at once when the lead is already held, or when Hardik's tracker posts it (storeFormA).
 *
 * Copied only when the tags say something and the lead has none yet, so a lead's first link
 * stays its source and nothing is ever guessed. Within `ATTRIBUTION_WINDOW_H` of the signup.
 */
export const ATTRIBUTION_WINDOW_H = 48;
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

export interface Attribution { email: string; utm: Record<string, string>; page: string | null; at: string; arrival: Arrival | null }

export function readAttribution(body: Record<string, unknown>): Attribution {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !EMAIL.test(email)) throw new SubmissionError(422, 'email is required and must look like an address.');
  const raw = body.utm && typeof body.utm === 'object' && !Array.isArray(body.utm) ? (body.utm as Record<string, unknown>) : {};
  const utm: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.startsWith('utm_') || typeof v !== 'string' || !v.trim()) continue;
    utm[k.slice(0, 40)] = v.trim().slice(0, MAX_TAG);
  }
  const at = typeof body.at === 'string' && Number.isFinite(Date.parse(body.at)) ? new Date(body.at).toISOString() : new Date().toISOString();
  // 30 Nov 2026: where the visitor arrived from, as the browser reported it. Null when the site sent none.
  return { email, utm, page: text(body.page, MAX_TAG), at, arrival: readArrivalBlock(body.arrival) };
}

/**
 * The signup's arrival label (30 Nov 2026, Destiny). Every lead gets one, from the newest website
 * attribution for its email: `tagged:<source>` when the link carried tags, else where the browser
 * said it came from (arrivalSource.ts). Written once, on a lead with none, into `arrival` and, where
 * empty, `source_channel`; a later visit never rewrites it. A signup the site sent no arrival for
 * gets `not_recorded`, never `direct`: no referrer and an old site build are different facts.
 */
async function applyArrival(db: { query: typeof query }, email: string): Promise<{ lead_id: string; label: string } | null> {
  const a = await db.query<{ utm: Record<string, string>; arrival: Arrival | null; page: string | null; at: Date }>(
    `SELECT utm, arrival, page, at FROM engine_vfarm_lead_attribution
      WHERE email = $1 AND at > now() - make_interval(hours => $2)
      ORDER BY at DESC, id DESC LIMIT 1`,
    [email, ATTRIBUTION_WINDOW_H],
  );
  if (!a.rows.length) return null;
  const { utm, arrival, page, at } = a.rows[0];
  const label = arrivalLabel(utm, arrival);
  const block = {
    label,
    referrer: arrival?.referrer || null,
    referrer_kind: arrival?.referrer_kind ?? null,
    landing_page: arrival?.landing_page ?? null,
    form_page: page,
    visit_at: at instanceof Date ? at.toISOString() : at,
    source: 'website intake (vFarm Early Access — Website Intake)',
  };
  const r = await db.query<{ id: string }>(
    `UPDATE engine_vfarm_leads
        SET arrival = $2::jsonb,
            source_channel = COALESCE(NULLIF(source_channel, ''), $3)
      WHERE id = (SELECT id FROM engine_vfarm_leads WHERE lower(email) = $1
                   AND created_at > now() - make_interval(hours => $4)
                   ORDER BY created_at, id LIMIT 1)
        AND arrival IS NULL
      RETURNING id::text AS id`,
    [email, JSON.stringify(block), label, ATTRIBUTION_WINDOW_H],
  );
  return r.rows.length ? { lead_id: r.rows[0].id, label } : null;
}

/** Copies the newest attribution for this email onto a lead that has none yet. Returns true when it did. */
async function applyAttribution(db: { query: typeof query }, email: string): Promise<{ lead_id: string; utm: Record<string, string> } | null> {
  const a = await db.query<{ utm: Record<string, string>; page: string | null; at: Date }>(
    `SELECT utm, page, at FROM engine_vfarm_lead_attribution
      WHERE email = $1 AND utm <> '{}'::jsonb AND at > now() - make_interval(hours => $2)
      ORDER BY at DESC LIMIT 1`,
    [email, ATTRIBUTION_WINDOW_H],
  );
  if (!a.rows.length) return null;
  const { utm, page } = a.rows[0];
  const r = await db.query<{ id: string }>(
    `UPDATE engine_vfarm_leads
        SET utm_source = $2, utm_medium = $3, utm_campaign = $4,
            source_page = COALESCE(source_page, $5),
            form_a = CASE WHEN form_a IS NULL THEN form_a ELSE form_a || jsonb_build_object('utm', $6::jsonb) END
      WHERE id = (SELECT id FROM engine_vfarm_leads WHERE lower(email) = $1
                   AND created_at > now() - make_interval(hours => $7)
                   ORDER BY created_at, id LIMIT 1)
        AND COALESCE(utm_source, '') = '' AND COALESCE(utm_medium, '') = '' AND COALESCE(utm_campaign, '') = ''
      RETURNING id::text AS id`,
    [email, utm.utm_source ?? '', utm.utm_medium ?? '', utm.utm_campaign ?? '', page, JSON.stringify(utm), ATTRIBUTION_WINDOW_H],
  );
  return r.rows.length ? { lead_id: r.rows[0].id, utm } : null;
}

export async function storeAttribution(a: Attribution): Promise<{ stored: true; applied_to: string | null; utm_keys: string[]; label: string; label_applied_to: string | null }> {
  const out = await withTransaction(async (db) => {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext('vfarm_lead_email:' || $1))`, [a.email]);
    await db.query(
      `INSERT INTO engine_vfarm_lead_attribution (email, utm, page, at, arrival) VALUES ($1, $2::jsonb, $3, $4, $5::jsonb)`,
      [a.email, JSON.stringify(a.utm), a.page, a.at, a.arrival ? JSON.stringify(a.arrival) : null],
    );
    const tags = await applyAttribution(db as unknown as { query: typeof query }, a.email);
    const label = await applyArrival(db as unknown as { query: typeof query }, a.email);
    return { tags, label };
  });
  const changed = out.tags?.lead_id ?? out.label?.lead_id;
  if (changed) events.changed('vfarm_leads', changed);
  return {
    stored: true,
    applied_to: out.tags?.lead_id ?? null,
    utm_keys: Object.keys(a.utm).filter((k) => (UTM_KEYS as readonly string[]).includes(k) || k.startsWith('utm_')),
    label: arrivalLabel(a.utm, a.arrival),
    label_applied_to: out.label?.lead_id ?? null,
  };
}

/**
 * The CRM's four writes (15 Oct 2026, Destiny). Each appends one line to `activity` with who
 * and when, in the same statement that changes the row, so the timeline cannot miss a change.
 * One shared login means `by` is whoever the page says, never checked.
 */
async function one(id: string): Promise<Lead> {
  events.changed('vfarm_leads', id);
  const all = await leads();
  const l = all.leads.find((x) => x.id === id);
  if (!l) throw new SubmissionError(404, 'No lead with that id.');
  return l;
}

const who = (by: string | null | undefined) => (by && by.trim() ? by.trim().slice(0, 120) : 'the dashboard login');

export async function addNote(id: string, text: string, by?: string): Promise<Lead> {
  const t = String(text ?? '').trim().slice(0, 4000);
  if (!t) throw new SubmissionError(422, 'A note needs some text.');
  const a: LeadActivity = { at: new Date().toISOString(), by: who(by), kind: 'note', text: t };
  const r = await query(`UPDATE engine_vfarm_leads SET activity = activity || $2::jsonb WHERE id::text = $1 RETURNING id`, [id, JSON.stringify([a])]);
  if (!r.rows.length) throw new SubmissionError(404, 'No lead with that id.');
  return one(id);
}

/** Sets, changes or clears what happens next. A due date is a calendar day, YYYY-MM-DD. */
export async function setNextStep(id: string, step: string | null, due: string | null, by?: string): Promise<Lead> {
  const t = step && step.trim() ? step.trim().slice(0, 500) : null;
  const d = due && due.trim() ? due.trim() : null;
  if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new SubmissionError(422, 'The due date must be a day, YYYY-MM-DD.');
  if (d && !t) throw new SubmissionError(422, 'A due date needs a next step to go with it.');
  const a: LeadActivity = { at: new Date().toISOString(), by: who(by), kind: 'next_step', text: t, due: d };
  const r = await query(
    `UPDATE engine_vfarm_leads SET next_step = $2, next_step_due = $3::date, activity = activity || $4::jsonb WHERE id::text = $1 RETURNING id`,
    [id, t, d, JSON.stringify([a])],
  );
  if (!r.rows.length) throw new SubmissionError(404, 'No lead with that id.');
  return one(id);
}

/**
 * Closing needs a reason, and Other needs a note (the CRM standard: a lost deal without a
 * reason teaches nothing). Closing stops Intake-2's follow-ups; it keeps everything on the row.
 * The next step is cleared, because a closed lead has none.
 */
export async function close(id: string, reason: string, note: string | null, by?: string): Promise<Lead> {
  const keys = CLOSE_REASONS.map((r) => r.key) as readonly string[];
  if (!keys.includes(reason)) throw new SubmissionError(422, `Say why the lead is closed: one of ${keys.join(', ')}.`);
  const n = note && note.trim() ? note.trim().slice(0, 2000) : null;
  if (reason === 'other' && !n) throw new SubmissionError(422, 'Other needs a note saying why.');
  const a: LeadActivity = { at: new Date().toISOString(), by: who(by), kind: 'closed', text: n, reason };
  const r = await withTransaction(async (db) => {
    const u = await db.query<{ id: string; buyer: string | null; stage: number }>(
      `UPDATE engine_vfarm_leads SET closed_at = now(), closed_reason = $2, closed_note = $3, next_step = NULL, next_step_due = NULL,
              activity = activity || $4::jsonb
        WHERE id::text = $1 AND closed_at IS NULL RETURNING id::text AS id, form_a->>'buyer_intake_id' AS buyer, stage`,
      [id, reason, n, JSON.stringify([a])],
    );
    if (u.rows.length) await leadFlow.recordClosed(db, { lead_id: u.rows[0].id, buyer_intake_id: u.rows[0].buyer, stage: u.rows[0].stage, reason, by: a.by });
    return u;
  });
  if (!r.rows.length) {
    const e = await query(`SELECT 1 FROM engine_vfarm_leads WHERE id::text = $1`, [id]);
    throw new SubmissionError(e.rows.length ? 409 : 404, e.rows.length ? 'That lead is already closed.' : 'No lead with that id.');
  }
  return one(id);
}

/**
 * Corrects a lead's email (28 Nov 2026, Destiny; Jason in C0ASMPYQLG3 1795849839.141269: Shibu's Pilot 1
 * invites go to one address). A lead's details are what the person told us, so this is the one change to
 * them, and only for a person who says why: the old address is kept on `form_a.email_corrections` and on the
 * timeline, never lost. One open lead per email: an address another open lead holds is refused, naming it.
 * Moves no stage and sends nothing; the next invite goes to the new address.
 */
export async function correctEmail(id: string, email: string, reason: string, by: string): Promise<{ lead: Lead; from: string | null; to: string }> {
  const to = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new SubmissionError(422, 'That is not an email address.');
  const why = String(reason ?? '').trim();
  if (why.length < 3) throw new SubmissionError(422, 'Say why the address is being corrected.');
  const out = await withTransaction(async (db) => {
    const cur = await db.query<{ email: string | null }>(`SELECT email FROM engine_vfarm_leads WHERE id::text = $1 FOR UPDATE`, [id]);
    if (!cur.rows.length) throw new SubmissionError(404, 'No lead with that id.');
    const from = cur.rows[0].email;
    if ((from ?? '').toLowerCase() === to) throw new SubmissionError(409, `The lead already has ${to}.`);
    const other = await db.query<{ buyer: string | null; org: string | null }>(
      `SELECT form_a->>'buyer_intake_id' AS buyer, organization_name AS org FROM engine_vfarm_leads WHERE lower(email) = $1 AND id::text <> $2 AND closed_at IS NULL`,
      [to, id],
    );
    if (other.rows.length) throw new SubmissionError(409, `${to} is already on an open lead (${other.rows.map((r) => `${r.buyer ?? 'no id'}, ${r.org ?? 'no organisation'}`).join('; ')}). Close that lead first: one open lead per email.`);
    const at = new Date().toISOString();
    const a: LeadActivity = { at, by: who(by), kind: 'contact_corrected', text: `Email corrected from ${from ?? '(none)'} to ${to}. ${why}`.slice(0, 2000) };
    await db.query(
      `UPDATE engine_vfarm_leads
          SET email = $2,
              form_a = jsonb_set(COALESCE(form_a, '{}'::jsonb), '{email_corrections}', COALESCE(form_a->'email_corrections', '[]'::jsonb) || $3::jsonb),
              activity = activity || $4::jsonb
        WHERE id::text = $1`,
      [id, to, JSON.stringify([{ at, by: a.by, from, to, reason: why }]), JSON.stringify([a])],
    );
    return from;
  });
  return { lead: await one(id), from: out, to };
}

/** Opens a closed lead again in the column its stage puts it in. The close stays on the timeline. */
export async function reopen(id: string, by?: string): Promise<Lead> {
  const a: LeadActivity = { at: new Date().toISOString(), by: who(by), kind: 'reopened', text: null };
  const r = await withTransaction(async (db) => {
    const u = await db.query<{ id: string; buyer: string | null; stage: number }>(
      `UPDATE engine_vfarm_leads SET closed_at = NULL, closed_reason = NULL, closed_note = NULL, activity = activity || $2::jsonb
        WHERE id::text = $1 AND closed_at IS NOT NULL RETURNING id::text AS id, form_a->>'buyer_intake_id' AS buyer, stage`,
      [id, JSON.stringify([a])],
    );
    if (u.rows.length) await leadFlow.recordReopened(db, { lead_id: u.rows[0].id, buyer_intake_id: u.rows[0].buyer, stage: u.rows[0].stage, by: a.by, why: null });
    return u;
  });
  if (!r.rows.length) {
    const e = await query(`SELECT 1 FROM engine_vfarm_leads WHERE id::text = $1`, [id]);
    throw new SubmissionError(e.rows.length ? 409 : 404, e.rows.length ? 'That lead is not closed.' : 'No lead with that id.');
  }
  return one(id);
}
