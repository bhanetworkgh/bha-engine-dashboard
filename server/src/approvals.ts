/**
 * Human approval for the actions an agent must not take on its own
 * (2026-10-04, Destiny — LOOP-1790969736142-8185). Three at first; a fourth,
 * `unshare_doc`, from 2026-10-10: it only closes a public link, but one rule
 * for every sharing change is easier to hold than a rule with an exception.
 *
 * `share_doc`, `grant_drive_access` and `delete_record` were gated by n8n's own
 * tool approval, which works by suspending the agent and waiting. Bays runs
 * inside a workflow (`Bays — Agent Delivery`), and n8n cannot suspend there:
 * the call died with "Agent execution suspended waiting for tool approval.
 * Suspend/resume is not supported in workflow execution context" (execution
 * 24683, 2 Oct). Nobody was ever asked, so the action could never go through.
 *
 * So the gate lives here, where the three actions already live:
 *
 *   1. An **agent** calls one of the three. Every check the tool already makes
 *      runs first, so a refusal is still an immediate refusal with no card.
 *   2. Nothing is done. A row is stored in `engine_approvals` and an
 *      Approve / Deny card is posted in Slack as Bays.
 *   3. The agent is answered `awaiting_approval` straight away, so it can say
 *      so plainly instead of hanging.
 *   4. A click reaches n8n's `Bays — Front Door` (Slack-signed), which posts
 *      it to `POST /api/engine/approvals/decide`. **Only Destiny or Jason may
 *      decide**, checked here, on the Slack id Slack itself signed.
 *   5. Approve runs the tool's own handler, in process, with the arguments
 *      stored at request time. Deny, or 24 hours with no answer, does nothing
 *      and says so on the card.
 *
 * **Only an agent token is gated.** The shared connector (Destiny through
 * Claude) and the page are already a person acting; gating them would be
 * asking a person to approve themselves.
 *
 * No silent failures: a card Slack refuses is `approval_card_not_posted` and
 * nothing is left pending behind it; an approved action that then fails is
 * written on the card in words and answered `raise: true`, which the n8n
 * workflow turns into an incident.
 */
import * as changeContext from './changeContext';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { query } from './pg';
import * as slack from './slack';
import * as quota from './quota';
import * as engineEvents from './engineEvents';
import { callerStore, currentAgent } from './mcp/caller';
import * as timers from './timers';
import * as approvalDoctrine from './approvalDoctrine';

/** Destiny and Jason. The only two people whose click decides anything. */
export const APPROVERS: ReadonlyArray<string> = ['U0AEW3TBYH1', 'U0A9V97949F'];
export const GATED_TOOLS: ReadonlyArray<string> = ['share_doc', 'unshare_doc', 'grant_drive_access', 'delete_record', 'move_buyer_to_form_2', 'send_pilot_touch'];
/**
 * Whose card always goes to the engine alerts channel, never the thread it was asked in (2 Nov 2026,
 * Destiny): a buyer moving stage is a second check against a mistake, kept where the approvers look
 * for engine actions. The thread is still told the outcome (tellOrigin).
 */
export const ALERTS_ONLY_TOOLS: ReadonlyArray<string> = ['move_buyer_to_form_2'];
/**
 * Gated only for some calls (2026-10-10): `send_nudge` and `post_file` go
 * straight through to a person with a Builder Profile, which is every DM Bays
 * sends day to day, and wait on the same card when the person is anyone else.
 * Kept apart from GATED_TOOLS so the inventory never counts them as always
 * behind approval.
 */
export const DESTINATION_GATED_TOOLS: ReadonlyArray<string> = ['send_nudge', 'post_file', 'post_channel_message'];

/**
 * The writes held only when they touch a protected record (30 Nov 2026, protectedRecords.ts). Kept
 * apart from GATED_TOOLS for the same reason as the destination list: they are not always held.
 * Approving one runs the tool's own handler, as every approved request does.
 */
export const PROTECTED_GATED_TOOLS: ReadonlyArray<string> = ['update_record', 'archive_record', 'write_commercial_card_fields', 'compute_lane_state'];
export const TTL_HOURS = 24;
export const ACTION_APPROVE = 'engine_approval_approve';
export const ACTION_DENY = 'engine_approval_deny';
const SWEEP_MS = 5 * 60_000;
const WORKSPACE = (process.env.SLACK_WORKSPACE_URL || 'https://bayshorizonnetwork.slack.com').replace(/\/+$/, '');

/* ------------------------------------------------------- who is running */

interface ApprovedRun {
  approval_id: string;
  approver: string;
}
const approvedRun = new AsyncLocalStorage<ApprovedRun>();

/** Set while an approved request's handler runs, so the gate lets it through once. */
export function currentApproval(): ApprovedRun | null {
  return approvedRun.getStore() ?? null;
}

/** True when the caller is an agent and no person has approved this call. */
export function needsApproval(): boolean {
  return currentAgent() !== null && currentApproval() === null;
}

/**
 * Narrower approvers for one tool (22 Dec 2026, Jason in C0AFR4BH9UH 1797967748.754029: he approves the exact text of a
 * pilot stream's first four sends). Checked before the click is claimed, so the wrong person's click leaves the card open.
 */
type ApproverRule = (args: Record<string, unknown>) => Promise<ReadonlyArray<string>>;
const approverRules = new Map<string, ApproverRule>();
export function setApproverRule(tool: string, fn: ApproverRule): void {
  approverRules.set(tool, fn);
}
export async function approversFor(tool: string, args: Record<string, unknown>): Promise<ReadonlyArray<string>> {
  const rule = approverRules.get(tool);
  return rule ? (await rule(args)).filter((x) => APPROVERS.includes(x)) : APPROVERS;
}

/**
 * How an approved request is run: the tool's own handler. Registered by
 * `mcp/tools.ts`, which is the only place that holds the catalogue, so this
 * file does not import the tools that import it.
 */
type Executor = (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
let executor: Executor | null = null;
export function setExecutor(fn: Executor): void {
  executor = fn;
}

/* ----------------------------------------------------------------- rows */

export interface ApprovalRow {
  id: string;
  approval_id: string;
  tool: string;
  arguments: Record<string, unknown>;
  summary: string;
  target: string | null;
  agent: string | null;
  requester_user_id: string | null;
  origin_channel: string | null;
  origin_thread_ts: string | null;
  card_channel: string | null;
  card_ts: string | null;
  card_thread_ts: string | null;
  card_error: string | null;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'card_failed';
  decided_by: string | null;
  decided_at: string | null;
  executed_at: string | null;
  result_ok: boolean | null;
  result: Record<string, unknown> | null;
  created_at: string;
  expires_at: string;
  /** 30 Nov 2026: a change to a protected record (protectedRecords.ts) needs a written why to approve. */
  requires_why: boolean;
  decision_why: string | null;
}

const COLS = `id::text, approval_id, tool, arguments, summary, target, agent, requester_user_id, origin_channel, origin_thread_ts,
              card_channel, card_ts, card_thread_ts, card_error, status, decided_by, decided_at, executed_at, result_ok, result, created_at, expires_at,
              requires_why, decision_why`;

/** The shortest why an approval of a protected-record change takes. */
export const MIN_WHY = 10;
/** The longest why the box takes: Slack's own ceiling for one box (9 Dec 2026, was 1,000). */
export const MAX_WHY = 3000;

/** The longest request a card shows. Nobody approves words they were not shown, so a longer one is not asked at all. */
export const MAX_SUMMARY = 12000;
const whyNoun = (tool: string) => (approvalDoctrine.WHY_TOOLS.includes(tool) ? 'a protected action' : 'a protected record');

async function byId(approvalId: string): Promise<ApprovalRow | null> {
  const r = await query<ApprovalRow>(`SELECT ${COLS} FROM engine_approvals WHERE approval_id = $1`, [approvalId]);
  return r.rows[0] ?? null;
}

/** The newest requests, for a reader. */
export async function list(limit = 50): Promise<ApprovalRow[]> {
  const r = await query<ApprovalRow>(`SELECT ${COLS} FROM engine_approvals ORDER BY id DESC LIMIT $1`, [Math.max(1, Math.min(200, limit))]);
  return r.rows;
}

function mintId(): string {
  return `APR-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'X')}`;
}

/** The call, less the parts that say where to ask and whether to act. */
function canonical(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(args).sort()) {
    if (k === 'dry_run' || k === 'channel_id' || k === 'thread_ts') continue;
    out[k] = args[k];
  }
  return out;
}

function digestOf(tool: string, args: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify({ tool, args: canonical(args) })).digest('hex');
}

const clean = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const isChannel = (v: string | null): v is string => v !== null && /^[CGD][A-Z0-9]{6,}$/.test(v);
const isTs = (v: string | null): v is string => v !== null && /^\d{9,11}\.\d{1,6}$/.test(v);

function permalink(channel: string, ts: string, threadTs: string | null): string {
  const base = `${WORKSPACE}/archives/${channel}/p${ts.replace('.', '')}`;
  return threadTs && threadTs !== ts ? `${base}?thread_ts=${threadTs}&cid=${channel}` : base;
}

async function event(type: string, row: { approval_id: string; tool: string; agent: string | null }, actor: string | null, detail: Record<string, unknown>): Promise<void> {
  try {
    await engineEvents.record({ event_type: type, subject_id: row.approval_id, lane: row.agent, actor, detail: { tool: row.tool, ...detail }, dedupe_key: `${type}:${row.approval_id}` });
  } catch (e) {
    // The event is a second record of what engine_approvals already holds; it never blocks the gate.
    console.error(`approvals: could not record ${type} for ${row.approval_id}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/* ----------------------------------------------------------------- card */

const mention = (id: string) => `<@${id}>`;

function expiryText(iso: string): string {
  const d = new Date(iso);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/*
 * 28 Oct 2026 (Destiny): the card was one long paragraph with the whole request in bold, so it read
 * as a wall of text. It is now laid out in parts: a headline that says the state at a glance, a
 * two-column box (action, target, who asked, expiry or who decided), what Bays was asked and the
 * reason given as their own short sections, the result once decided, and the ids in a grey footer.
 * Layout only: who may decide, the buttons and the decision itself are unchanged.
 */
const TOOL_LABELS: Record<string, { action: string; target: string }> = {
  delete_record: { action: 'Delete a record', target: 'Record' },
  share_doc: { action: 'Share a doc by link', target: 'Doc' },
  unshare_doc: { action: "Turn off a doc's public link", target: 'Doc' },
  grant_drive_access: { action: 'Grant Drive access', target: 'File' },
  send_nudge: { action: 'Send a DM as Bays', target: 'To' },
  post_file: { action: 'Send a file as Bays', target: 'To' },
  post_channel_message: { action: 'Post a message as Bays', target: 'Where' },
  move_buyer_to_form_2: { action: 'Move a buyer to Form 2 (Stage 1 to 2)', target: 'Buyer' },
  send_pilot_touch: { action: 'Send a pilot update email', target: 'Update' },
  update_record: { action: 'Change a protected record', target: 'Record' },
  archive_record: { action: 'Archive a protected record', target: 'Record' },
  write_commercial_card_fields: { action: 'Add research to a Pilot offer card', target: 'Card' },
  compute_lane_state: { action: "Move a card's pilot state", target: 'Card' },
};

function labelsFor(tool: string): { action: string; target: string } {
  return TOOL_LABELS[tool] ?? { action: tool.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), target: 'Target' };
}

/** Slack ids become mentions; anything else is shown as code. */
function targetText(target: string | null): string {
  if (!target || !target.trim()) return '_not named_';
  return target
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (/^[UW][A-Z0-9]{6,}$/.test(t) ? mention(t) : /^[CGD][A-Z0-9]{6,}$/.test(t) ? `<#${t}>` : `\`${t}\``))
    .join(', ');
}

/** "permanently delete X. Reason given: Y" → what was asked, and the reason, apart. */
export function splitSummary(summary: string): { asked: string; reason: string | null } {
  const m = /^([\s\S]*?)\.?\s*Reason given:\s*([\s\S]*)$/.exec(summary.trim());
  const cap = (t: string) => t.trim().replace(/^./, (c) => c.toUpperCase());
  if (!m) return { asked: cap(summary), reason: null };
  return { asked: cap(m[1]), reason: m[2].trim() ? cap(m[2]) : null };
}

/** Text split between lines so each piece fits one Slack section (3,000 characters). Nothing is dropped. */
export function pieces(text: string, max = 2600): string[] {
  const out: string[] = [];
  let cur = '';
  for (const line of text.split('\n')) {
    for (let rest = line, first = true; first || rest; first = false) {
      const part = rest.slice(0, max);
      rest = rest.slice(max);
      if (cur && cur.length + part.length + 1 > max) {
        out.push(cur);
        cur = part;
      } else cur = cur ? `${cur}\n${part}` : part;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const quoted = (t: string) => t.split('\n').map((l) => `>${l}`).join('\n');

const AGENT_NAMES: Record<string, string> = { bays: 'Bays', genie: 'Genie', north_star: 'North Star', research_twin: 'Research Twin', media_twin: 'Media Twin' };
function agentName(agent: string | null | undefined): string {
  return (agent && AGENT_NAMES[agent]) || 'Bays';
}

function detailBlocks(row: Pick<ApprovalRow, 'summary' | 'tool' | 'target' | 'requester_user_id'> & { agent?: string | null }, fourth: { label: string; value: string }): unknown[] {
  const labels = labelsFor(row.tool);
  const who = row.requester_user_id ? mention(row.requester_user_id) : '_nobody named_';
  const { asked, reason } = splitSummary(row.summary);
  const blocks: unknown[] = [
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Action*\n${labels.action}` },
        { type: 'mrkdwn', text: `*${labels.target}*\n${targetText(row.target)}` },
        { type: 'mrkdwn', text: `*Asked by*\n${who}` },
        { type: 'mrkdwn', text: `*${fourth.label}*\n${fourth.value}` },
      ],
    },
    ...pieces(asked).map((t, i) => ({ type: 'section', text: { type: 'mrkdwn', text: `${i ? '' : `*What ${agentName(row.agent)} was asked to do*\n`}${quoted(t)}` } })),
  ];
  if (reason) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Reason given*\n${quoted(reason)}` } });
  return blocks;
}

function footer(row: Pick<ApprovalRow, 'approval_id' | 'tool'>, extra?: string): unknown {
  return { type: 'context', elements: [{ type: 'mrkdwn', text: `\`${row.approval_id}\` · \`${row.tool}\`${extra ? ` · ${extra}` : ''}` }] };
}

/**
 * The why, typed on the card itself (24 Dec 2026, Jason in C0C36GPEB3L 1798076842.351699). A pop-up lives on a click's
 * trigger id, which Slack ends after three seconds, and on 24 Dec a click took ten to get through a slow database, so no box
 * opened. A box on the card has no clock: Slack sends what was typed with the Approve click. Same block and action ids as
 * the pop-up, so n8n reads both the same way.
 */
export function whyInput(hint = `${MIN_WHY} characters or more. Type it here, then press Approve.`): Record<string, unknown> {
  return {
    type: 'input',
    block_id: 'why',
    optional: true,
    label: { type: 'plain_text', text: 'Why are you approving this?' },
    hint: { type: 'plain_text', text: hint },
    element: { type: 'plain_text_input', action_id: 'why_text', multiline: true, max_length: MAX_WHY },
  };
}

export function cardBlocks(row: Pick<ApprovalRow, 'approval_id' | 'summary' | 'requester_user_id' | 'expires_at' | 'tool' | 'target'> & { agent?: string | null; requires_why?: boolean }, askApprovers: boolean, who: ReadonlyArray<string> = APPROVERS, trouble: string | null = null): unknown[] {
  const approvers = who.map(mention);
  const why = row.requires_why
    ? `\n*This is ${whyNoun(row.tool)}, so approving needs a why.* Type it in the box below, then press Approve. Or reply in this thread: \`approve: <why>\` or \`deny\`.`
    : '';
  return [
    { type: 'section', text: { type: 'mrkdwn', text: `:lock: *Approval needed*${askApprovers ? `\n${approvers.join(' ')}, ${approvers.length === 1 ? 'you need' : 'one of you needs'} to decide this.` : ''}\nNothing has been done yet.${why}` } },
    ...(trouble ? [{ type: 'section', text: { type: 'mrkdwn', text: `:warning: ${trouble}` } }] : []),
    { type: 'divider' },
    ...detailBlocks(row, { label: 'Expires', value: expiryText(row.expires_at) }),
    ...(row.requires_why ? [whyInput()] : []),
    {
      type: 'actions',
      block_id: `approval:${row.approval_id}`,
      elements: [
        { type: 'button', action_id: ACTION_APPROVE, style: 'primary', text: { type: 'plain_text', text: 'Approve' }, value: row.approval_id },
        { type: 'button', action_id: ACTION_DENY, style: 'danger', text: { type: 'plain_text', text: ALERTS_ONLY_TOOLS.includes(row.tool) ? 'Cancel' : 'Deny' }, value: row.approval_id },
      ],
    },
    footer(row, who.length === 1 ? `only ${mention(who[0])} can decide` : 'only Destiny or Jason can decide'),
  ];
}

export function settledBlocks(row: ApprovalRow, headline: string, line: string): unknown[] {
  const decided = row.decided_by ? mention(row.decided_by) : row.status === 'expired' ? '_nobody, it expired_' : '_not recorded_';
  return [
    { type: 'section', text: { type: 'mrkdwn', text: headline } },
    { type: 'divider' },
    ...detailBlocks(row, { label: 'Decided by', value: decided }),
    ...(row.decision_why ? [{ type: 'section', text: { type: 'mrkdwn', text: `*Why it was ${row.status === 'denied' ? 'denied' : 'approved'}*\n${quoted(row.decision_why)}` } }] : []),
    { type: 'section', text: { type: 'mrkdwn', text: `*Result*\n${quoted(line)}` } },
    footer(row),
  ];
}

async function updateCard(row: ApprovalRow, headline: string, line: string): Promise<string | null> {
  if (!row.card_channel || !row.card_ts) return 'the card was never posted';
  const by = row.decided_by ? ` by <@${row.decided_by}>` : '';
  const text = `${headline}${by}: ${line}`.replace(/[*_`]/g, '');
  const r = await slack.botCall('chat.update', { channel: row.card_channel, ts: row.card_ts, text, blocks: settledBlocks(row, headline, line) });
  return r.ok ? null : `Slack refused the card update: ${String(r.error ?? 'unknown error')}`;
}

/** Tells the asker, where they asked, when the card had to live somewhere else. */
async function tellOrigin(row: ApprovalRow, text: string): Promise<string | null> {
  if (!row.origin_channel || row.origin_channel === row.card_channel) return null;
  const r = await slack.botCall('chat.postMessage', { channel: row.origin_channel, thread_ts: row.origin_thread_ts ?? undefined, text, unfurl_links: false, unfurl_media: false });
  return r.ok ? null : `Slack refused the note to where it was asked: ${String(r.error ?? 'unknown error')}`;
}

/* -------------------------------------------------------------- request */

export interface RequestInput {
  tool: string;
  args: Record<string, unknown>;
  /** What would happen, in plain words, finishing "Bays has been asked to …". */
  summary: string;
  target: string | null;
  /** A protected record (protectedRecords.ts): approving needs a written why. */
  requires_why?: boolean;
}

export type RequestResult =
  | { posted: true; already_pending: boolean; row: ApprovalRow; link: string }
  | { posted: false; error: string; approval_id: string | null };

/**
 * Stores the request and posts its card. Never performs the action. A request
 * identical to one still pending answers that one and posts nothing new, so an
 * agent that retries cannot stack cards.
 */
export async function request(input: RequestInput): Promise<RequestResult> {
  const requiresWhy = input.requires_why === true || approvalDoctrine.WHY_TOOLS.includes(input.tool);
  if (input.summary.length > MAX_SUMMARY) return { posted: false, error: `The change is ${input.summary.length} characters, too long to show whole on a card, and nobody approves words they cannot see. Nothing was done: split it into smaller changes.`, approval_id: null };
  const digest = digestOf(input.tool, input.args);
  const agent = currentAgent();
  const requester = clean(input.args.requester_user_id);
  // Genie and Bays pass the thread inside `ask` (30 Nov 2026: a protected-record card went to the alerts
  // channel because only top-level channel_id and thread_ts were read).
  const ask = (input.args.ask && typeof input.args.ask === 'object' ? input.args.ask : {}) as Record<string, unknown>;
  const originChannel = clean(input.args.channel_id) ?? clean(ask.channel_id);
  const originThread = clean(input.args.thread_ts) ?? clean(ask.thread_ts) ?? clean(ask.message_ts);

  const held = await query<ApprovalRow>(`SELECT ${COLS} FROM engine_approvals WHERE args_digest = $1 AND status = 'pending' AND expires_at > now()`, [digest]);
  if (held.rows[0]?.card_channel && held.rows[0].card_ts) {
    const h = held.rows[0];
    return { posted: true, already_pending: true, row: h, link: permalink(h.card_channel as string, h.card_ts as string, h.card_thread_ts) };
  }

  if (!slack.slackConfigured()) return { posted: false, error: `${slack.SLACK_TOKEN_VAR} is not set on this server, so nobody can be asked to approve.`, approval_id: null };

  const approvalId = mintId();
  const insert = () =>
    query<ApprovalRow>(
      `INSERT INTO engine_approvals (approval_id, tool, arguments, args_digest, summary, target, agent, requester_user_id, origin_channel, origin_thread_ts, expires_at, requires_why)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, now() + ($11 || ' hours')::interval, $12)
       ON CONFLICT (args_digest) WHERE status = 'pending' DO NOTHING
       RETURNING ${COLS}`,
      [approvalId, input.tool, JSON.stringify(canonical(input.args)), digest, input.summary, input.target, agent, requester, isChannel(originChannel) ? originChannel : null, isTs(originThread) ? originThread : null, String(TTL_HOURS), requiresWhy],
    );
  let row = (await insert()).rows[0];
  if (!row) {
    // Something still marked pending holds the slot and is not a live request:
    // one past its time, or one whose card never went out because the process
    // stopped between the insert and the post. Settle those, then take the slot.
    await sweepExpired();
    await query(
      `UPDATE engine_approvals SET status = 'card_failed', card_error = 'the card was never posted: the process stopped before Slack was asked'
        WHERE args_digest = $1 AND status = 'pending' AND card_ts IS NULL AND created_at < now() - interval '2 minutes'`,
      [digest],
    );
    row = (await insert()).rows[0];
    if (!row) return { posted: false, error: 'An identical request is being recorded by another call right now. Nothing was done; ask again in a moment.', approval_id: null };
  }

  /**
   * Where the card goes. The thread it was asked in, when that is a channel
   * the approvers can be in; a DM is only used when the asker is an approver,
   * because nobody else can open somebody's DM with Bays. Otherwise the
   * engine alerts channel.
   */
  const alerts = quota.channelId();
  const origin = row.origin_channel;
  const inThread = !ALERTS_ONLY_TOOLS.includes(input.tool) && origin !== null && (origin.startsWith('D') ? requester !== null && APPROVERS.includes(requester) : true);
  const tries: { channel: string; thread: string | null }[] = [];
  if (inThread && origin) tries.push({ channel: origin, thread: row.origin_thread_ts });
  if (alerts && !tries.some((t) => t.channel === alerts)) tries.push({ channel: alerts, thread: null });
  if (!tries.length) {
    await query(`UPDATE engine_approvals SET status = 'card_failed', card_error = $2 WHERE approval_id = $1`, [approvalId, `${quota.CHANNEL_VAR} is not set and the ask named no Slack channel`]);
    return { posted: false, error: `There is nowhere to post the approval card: the ask named no Slack channel and ${quota.CHANNEL_VAR} is not set on this server.`, approval_id: approvalId };
  }

  const deciders = await approversFor(input.tool, input.args);
  const errors: string[] = [];
  for (const t of tries) {
    const ownThread = t.channel === origin && requester !== null && APPROVERS.includes(requester);
    const r = await slack.botCall('chat.postMessage', {
      channel: t.channel,
      thread_ts: t.thread ?? undefined,
      text: `Approval needed: ${agentName(row.agent)} has been asked to ${row.summary.split('\n')[0].slice(0, 1500)}${row.requires_why ? ' Approving needs a why: type it on the card, or reply in its thread with "approve: <why>".' : ''} Only ${deciders.length === 1 ? mention(deciders[0]) : 'Destiny or Jason'} can decide. (${approvalId})`,
      blocks: cardBlocks(row, !ownThread, deciders),
      unfurl_links: false,
      unfurl_media: false,
    });
    if (r.ok && typeof r.ts === 'string') {
      const channel = typeof r.channel === 'string' ? r.channel : t.channel;
      const saved = await query<ApprovalRow>(`UPDATE engine_approvals SET card_channel = $2, card_ts = $3, card_thread_ts = $4, card_error = $5 WHERE approval_id = $1 RETURNING ${COLS}`, [
        approvalId,
        channel,
        r.ts,
        t.thread,
        errors.length ? errors.join(' | ') : null,
      ]);
      const done = saved.rows[0];
      await event('approval_requested', done, requester, { summary: done.summary, target: done.target, card_channel: channel, card_ts: r.ts });
      // Nothing is posted where it was asked at this point: the agent's own
      // reply says it is waiting and links the card. The decision is what the
      // asker would otherwise never hear, so that is what tellOrigin is for.
      return { posted: true, already_pending: false, row: done, link: permalink(channel, r.ts, t.thread) };
    }
    errors.push(`${t.channel}: ${String(r.error ?? 'unknown error')}`);
  }
  const why = `Slack refused the approval card (${errors.join(' | ')})`;
  await query(`UPDATE engine_approvals SET status = 'card_failed', card_error = $2 WHERE approval_id = $1`, [approvalId, why]);
  return { posted: false, error: `${why}. Nothing was done and nobody has been asked.`, approval_id: approvalId };
}

/**
 * What a gated tool answers instead of acting. `awaiting_approval` is an
 * answer, not a failure; `approval_card_not_posted` is a failure and reads
 * like one.
 */
export function pendingAnswer(r: RequestResult): { outcome: string; detail: string; answer: Record<string, unknown> } {
  if (!r.posted) {
    return {
      outcome: 'failed',
      detail: `approval card not posted: ${r.error}`,
      answer: { ok: false, done: false, reason: 'approval_card_not_posted', approval_id: r.approval_id, message: r.error },
    };
  }
  return {
    outcome: 'awaiting_approval',
    detail: `${r.row.approval_id}${r.already_pending ? ' (already pending)' : ''} — card ${r.link}`,
    answer: {
      ok: false,
      done: false,
      reason: 'awaiting_approval',
      approval_id: r.row.approval_id,
      already_pending: r.already_pending,
      approvers: [...APPROVERS],
      card_link: r.link,
      card_channel: r.row.card_channel,
      expires_at: r.row.expires_at,
      message:
        'Nothing has been done yet. This action needs a person: an Approve / Deny card is waiting in Slack (card_link), and only Destiny or Jason can decide. The result is posted on that card. This is an answer, not a tool failure — tell the person it is waiting and link the card, and do not call this again for the same thing.',
    },
  };
}

/* --------------------------------------------------------------- decide */

export interface DecideInput {
  approval_id: string;
  decision: 'approve' | 'deny';
  user_id: string;
  channel_id?: string | null;
  /** Why the approver decided. Required to approve a protected-record change (MIN_WHY characters). */
  why?: string | null;
  /** The click's Slack trigger id: with it, a protected-record Approve opens the why pop-up. */
  trigger_id?: string | null;
}

/** The why pop-up's callback id. Its submission reaches Bays — Front Door as an engine_approval_* action. */
export const WHY_MODAL = 'engine_approval_why';

/**
 * 30 Nov 2026 (Destiny: "it should be a modal popup"). Approve on a protected-record card opens a
 * box asking for the why. Its submission comes back through Bays — Front Door and Approval Decision
 * as decision approve with the why; private_metadata is 'APR-…||channel|card ts', the shape Front
 * Door already splits. A trigger id lives three seconds; a pop-up Slack will not open falls back to
 * the private note.
 */
export async function openWhyModal(row: Pick<ApprovalRow, 'approval_id' | 'summary' | 'card_channel' | 'card_ts'>, triggerId: string, channel: string | null): Promise<{ ok: boolean; error?: string }> {
  const view = {
    type: 'modal',
    callback_id: WHY_MODAL,
    private_metadata: `${row.approval_id}||${channel ?? row.card_channel ?? ''}|${row.card_ts ?? ''}`,
    title: { type: 'plain_text', text: 'Approve, with a why' },
    submit: { type: 'plain_text', text: 'Approve' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      ...pieces(row.summary).map((t, i) => ({ type: 'section', text: { type: 'mrkdwn', text: `${i ? '' : `*${row.approval_id}*\n`}${t}` } })),
      {
        type: 'input',
        block_id: 'why',
        label: { type: 'plain_text', text: 'Why are you approving this?' },
        element: { type: 'plain_text_input', action_id: 'why_text', multiline: true, min_length: MIN_WHY, max_length: MAX_WHY },
      },
    ],
  };
  const r = await slack.botCall('views.open', { trigger_id: triggerId, view });
  return r.ok ? { ok: true } : { ok: false, error: String(r.error ?? 'unknown') };
}

/**
 * A pop-up that did not open (24 Dec 2026, Jason): the card itself says so and how to go on, the private note says only what
 * went wrong, and each failure is one event. Nothing is approved. None of it can fail the click.
 */
async function popupFailed(row: ApprovalRow, deciders: ReadonlyArray<string>, user: string, error: string, ms: number): Promise<void> {
  const secs = (ms / 1000).toFixed(1);
  const cause = error === 'expired_trigger_id' ? `the click took too long to reach Slack again (${secs} s here; Slack allows about 3 in all)` : `Slack answered ${error}`;
  console.error(`approvals: could not open the why pop-up for ${row.approval_id}: ${error} after ${ms}ms`);
  const card = row.card_channel && row.card_ts
    ? await slack.botCall('chat.update', { channel: row.card_channel, ts: row.card_ts, text: `Still waiting: ${row.approval_id}. The why box did not open. Nothing was approved.`, blocks: cardBlocks(row, true, deciders, 'The pop-up for the why did not open, so *nothing was approved*. Type the why in the box on this card and press Approve, or reply in this thread: `approve: <why>` or `deny`.') })
    : { ok: false, error: 'no card' };
  if (!card.ok) console.error(`approvals: ${row.approval_id} card not updated after the pop-up failed: ${String(card.error)}`);
  await ephemeral(row.card_channel, user, row.card_thread_ts, `The why pop-up for \`${row.approval_id}\` did not open: ${cause}. Nothing was approved.${card.ok ? ' The card now shows how to go on.' : ' Type the why in the box on the card and press Approve, or reply in its thread: `approve: <why>` or `deny`.'}`);
  try {
    await engineEvents.record({ event_type: 'approval_popup_failed', subject_id: row.approval_id, lane: 'GENIE', actor: user, source_ref: row.target, detail: { tool: row.tool, error, ms_in_dashboard: ms, fallback: card.ok ? 'card' : 'private_note', card_channel: row.card_channel, card_ts: row.card_ts } });
  } catch (e) {
    console.error(`approvals: could not record the failed pop-up for ${row.approval_id}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface DecideResult {
  status: number;
  body: Record<string, unknown>;
}

async function ephemeral(channel: string | null | undefined, user: string, thread: string | null, text: string): Promise<void> {
  if (!channel) return;
  const r = await slack.botCall('chat.postEphemeral', { channel, user, thread_ts: thread ?? undefined, text });
  if (!r.ok) console.error(`approvals: could not tell ${user} "${text.slice(0, 60)}…": ${String(r.error)}`);
}

/**
 * 7 Dec 2026 (Jason, C0ASMPYQLG3 1796585151.549819; SOP 10bf879b): never "has been emailed". Name the address,
 * the time and the send id; say a send was attempted; say plainly when no new email went out; and for a real
 * buyer ask a person to confirm it arrived, since nothing here can see their inbox.
 */
export function form2Line(result: Record<string, unknown>): string {
  const id = String(result.buyer_intake_id ?? '');
  const d = (result.delivery ?? {}) as Record<string, unknown>;
  const when = typeof d.at === 'string' ? `${d.at.slice(0, 16).replace('T', ' ')} UTC` : 'an unrecorded time';
  const confirm = d.confirm_receipt === true ? ' Not confirmed received: confirm with them that it arrived before telling them to check their email.' : '';
  if (result.form_2_link_sent === true) {
    return `\`${id}\` is in Stage 2. A Form 2 email was attempted to ${String(d.to ?? 'an unrecorded address')} at ${when} by email (${String(d.send_id ?? 'no send id')}).${confirm}`;
  }
  if (d.status === 'NO_NEW_EMAIL') {
    return `\`${id}\` is in Stage 2, but no new email went out: the Form 2 link was already sent to ${String(d.to ?? 'an unrecorded address')} at ${when} (${String(d.send_id ?? 'no send id')}). If they have not got it, resend it.${confirm}`;
  }
  return `\`${id}\` is in Stage 2, but the Form 2 link did not go out: ${String(result.message ?? 'no reason given')}`;
}

export function resultLine(result: Record<string, unknown>): string {
  const link = typeof result.link === 'string' ? ` ${result.link}` : '';
  // 2 Nov 2026: a buyer moved to Form 2. The move can land while the email does not.
  if (result.moved === true) {
    return form2Line(result);
  }
  if (result.ok === true) {
    if (result.deleted === true) return `Deleted \`${String(result.natural_id ?? result.id)}\` (${String(result.kind)}). The whole row is kept in record_deletions.`;
    if (result.public_link_removed === true) return `The public link is off: "anyone with the link" can no longer open it. Everyone it is shared with by name or through the domain keeps their access.${link}`;
    if (typeof result.permission_id === 'string' && typeof result.email === 'string') return `${String(result.email)} now has ${String(result.role)} access.`;
    if (typeof result.permission_id === 'string') return `Anyone with the link can now read it.${link}`;
    if (result.pilot_touch === true) return String(result.message);
    return 'Done.';
  }
  // 18 Oct 2026 (LOOP-1792263523732-LVEA): send_nudge's failures carried their reason in
  // summary and results[].error, not message, so the card said "no reason" over channel_not_found.
  const lines = Array.isArray(result.results) ? (result.results as Array<Record<string, unknown>>).filter((r) => r && r.ok === false && r.error) : [];
  const fromResults = lines.length ? lines.map((r) => `${String(r.recipient ?? r.user_id ?? '')}: ${String(r.error)}`).join('; ') : '';
  return String(result.message ?? result.summary ?? (fromResults || null) ?? result.error ?? result.reason ?? 'it failed, and the tool gave no reason');
}

/**
 * One click. The Slack id must be an approver's; the claim is one statement,
 * so two clicks cannot both win. Approve runs the tool; deny records the no.
 */
export async function decide(input: DecideInput): Promise<DecideResult> {
  const arrived = Date.now();
  const row = await byId(input.approval_id);
  if (!row) return { status: 404, body: { ok: false, reason: 'unknown_approval', raise: false, message: `No approval request is held under ${input.approval_id}.` } };

  const deciders = await approversFor(row.tool, row.arguments);
  if (!deciders.includes(input.user_id)) {
    await query(`UPDATE engine_approvals SET attempts = attempts || $2::jsonb WHERE approval_id = $1`, [row.approval_id, JSON.stringify([{ user_id: input.user_id, decision: input.decision, at: new Date().toISOString(), refused: 'not_an_approver' }])]);
    await ephemeral(input.channel_id ?? row.card_channel, input.user_id, row.card_thread_ts, `Only ${deciders.map(mention).join(' or ')} can decide this one. Nothing was changed.`);
    return { status: 200, body: { ok: false, reason: 'not_an_approver', raise: false, approval_id: row.approval_id, message: `${input.user_id} is not an approver. Nothing was changed.` } };
  }

  const why = typeof input.why === 'string' ? input.why.trim().slice(0, MAX_WHY) : '';
  if (row.requires_why && input.decision === 'approve' && why.length < MIN_WHY && row.status === 'pending') {
    // 30 Nov 2026 (Jason): a change to a protected record is approved only with a written why.
    const trigger = typeof input.trigger_id === 'string' ? input.trigger_id.trim() : '';
    if (trigger) {
      const opened = await openWhyModal(row, trigger, input.channel_id ?? null);
      if (opened.ok) return { status: 200, body: { ok: false, reason: 'why_asked', raise: false, approval_id: row.approval_id, message: 'The why pop-up is open. Nothing was changed yet.' } };
      await popupFailed(row, deciders, input.user_id, opened.error ?? 'unknown', Date.now() - arrived);
      return { status: 200, body: { ok: false, reason: 'why_required', popup_failed: true, raise: false, approval_id: row.approval_id, message: `The why pop-up did not open (${opened.error}). The card now says so and takes the why itself. Nothing was changed.` } };
    }
    await query(`UPDATE engine_approvals SET attempts = attempts || $2::jsonb WHERE approval_id = $1`, [row.approval_id, JSON.stringify([{ user_id: input.user_id, decision: 'approve', at: new Date().toISOString(), refused: 'why_required' }])]);
    await ephemeral(
      input.channel_id ?? row.card_channel,
      input.user_id,
      row.card_thread_ts,
      `This is ${whyNoun(row.tool)}, so approving needs a why of ${MIN_WHY} characters or more. Type it in the box on the card and press Approve again. Nothing was changed.`,
    );
    return { status: 200, body: { ok: false, reason: 'why_required', raise: false, approval_id: row.approval_id, message: `This is ${whyNoun(row.tool)}: approving it needs a why of ${MIN_WHY} characters or more. Nothing was changed.` } };
  }

  const next = input.decision === 'approve' ? 'approved' : 'denied';
  const claim = await query<ApprovalRow>(
    `UPDATE engine_approvals SET status = $2, decided_by = $3, decided_at = now(), decision_why = $4 WHERE approval_id = $1 AND status = 'pending' AND expires_at > now() RETURNING ${COLS}`,
    [row.approval_id, next, input.user_id, why || null],
  );
  const claimed = claim.rows[0];
  if (!claimed) {
    const now = await byId(row.approval_id);
    const state = now?.status === 'pending' ? 'expired' : (now?.status ?? 'gone');
    if (now?.status === 'pending') await sweepExpired();
    await ephemeral(input.channel_id ?? row.card_channel, input.user_id, row.card_thread_ts, `This request was already ${state}${now?.decided_by ? ` by ${mention(now.decided_by)}` : ''}. Nothing was changed.`);
    return { status: 200, body: { ok: false, reason: `already_${state}`, raise: false, approval_id: row.approval_id, decided_by: now?.decided_by ?? null, message: `This request is already ${state}. Nothing was changed.` } };
  }

  const by = mention(input.user_id);
  if (next === 'denied') {
    const line = 'Nothing was done.';
    const cancelled = ALERTS_ONLY_TOOLS.includes(claimed.tool);
    const cardError = await updateCard(claimed, cancelled ? ':no_entry_sign: *Cancelled*' : ':no_entry_sign: *Denied*', line);
    const note = await tellOrigin(claimed, `:no_entry_sign: ${by} ${cancelled ? 'cancelled' : 'said no to'} that request (\`${claimed.approval_id}\`). Nothing was done.`);
    await event('approval_decided', claimed, input.user_id, { decision: 'denied', why: claimed.decision_why });
    const problems = [cardError, note].filter(Boolean);
    return { status: 200, body: { ok: true, decision: 'denied', done: false, raise: problems.length > 0, approval_id: claimed.approval_id, ...(problems.length ? { message: problems.join(' ') } : {}) } };
  }

  // Approved: run the tool's own handler, as the agent that asked, once.
  let result: Record<string, unknown>;
  if (!executor) {
    result = { ok: false, reason: 'no_executor', message: 'The tool catalogue was not loaded, so the approved action could not be run.' };
  } else {
    try {
      const run = executor;
      // 25 Nov 2026 (PT9J): the change is the asker's, carried out by the agent, and its run is this
      // approval, so the change record reads the approver and when they decided from the approval row.
      result = await changeContext.run(
        { actor: claimed.requester_user_id ?? claimed.agent, run_id: `approval:${claimed.approval_id}`, via: `approval:${claimed.tool}`, handler: claimed.agent },
        () => callerStore.run({ agent: claimed.agent }, () => approvedRun.run({ approval_id: claimed.approval_id, approver: input.user_id }, () => run(claimed.tool, { ...claimed.arguments }))),
      );
    } catch (e) {
      result = { ok: false, reason: 'tool_threw', message: e instanceof Error ? e.message : String(e) };
    }
  }
  const ok = result.ok === true;
  const saved = await query<ApprovalRow>(`UPDATE engine_approvals SET executed_at = now(), result_ok = $2, result = $3::jsonb WHERE approval_id = $1 RETURNING ${COLS}`, [claimed.approval_id, ok, JSON.stringify(result)]);
  const done = saved.rows[0] ?? claimed;
  const line = resultLine(result);
  const cardError = await updateCard(done, ok ? ':white_check_mark: *Approved — done*' : ':x: *Approved, but it failed*', ok || result.moved === true ? line : `Nothing was changed: ${line}`);
  const note = await tellOrigin(done, ok ? `:white_check_mark: ${by} approved it (\`${done.approval_id}\`). ${line}` : `:x: ${by} approved it (\`${done.approval_id}\`), but it failed: ${line}`);
  await event('approval_decided', done, input.user_id, { decision: 'approved', result_ok: ok, reason: ok ? null : (result.reason ?? null), why: done.decision_why });
  // Spec 8f363082 (Jason, 24 Dec 2026): the why is kept as doctrine on the record it belongs to.
  const kept = done.requires_why && done.decision_why ? await approvalDoctrine.file({ approval_id: done.approval_id, tool: done.tool, target: done.target, args: done.arguments, why: done.decision_why, by: input.user_id, ok, test: /^\[Test\]/.test(done.summary) }) : null;
  const problems = [ok ? null : `The approved ${done.tool} failed: ${line}`, cardError, note, kept?.problem].filter(Boolean);
  return {
    status: 200,
    body: { ok, decision: 'approved', done: ok, raise: problems.length > 0, approval_id: done.approval_id, tool: done.tool, result, ...(kept ? { why_filed_on: kept.filed_on } : {}), ...(problems.length ? { message: problems.join(' ') } : {}) },
  };
}

/* ---------------------------------------------------------------- sweep */

/** Requests nobody decided in time: marked expired, and the card says so. */
export async function sweepExpired(): Promise<number> {
  const r = await query<ApprovalRow>(`UPDATE engine_approvals SET status = 'expired' WHERE status = 'pending' AND expires_at <= now() RETURNING ${COLS}`);
  for (const row of r.rows) {
    const line = `Nobody decided within ${TTL_HOURS} hours, so nothing was done. Ask again if it is still needed.`;
    const cardError = await updateCard(row, ':hourglass: *Expired*', line);
    if (cardError) console.error(`approvals: ${row.approval_id} expired: ${cardError}`);
    const note = await tellOrigin(row, `:hourglass: That request (\`${row.approval_id}\`) expired: ${line}`);
    if (note) console.error(`approvals: ${row.approval_id} expired: ${note}`);
    await event('approval_expired', row, null, {});
  }
  return r.rows.length;
}

/**
 * The why, read from the card's thread (30 Nov 2026). A protected-record card is approved by an
 * approver replying "approve: <why>" in its thread, because a Slack button carries no text. The
 * first approver reply after the card that says approve (with a why long enough) or deny decides it,
 * through decide(), whose one-statement claim means a reply read twice decides once.
 */
export function readDecision(text: string): { decision: 'approve' | 'deny'; why: string } | null {
  const m = /^\s*(approve|approved|deny|denied)\b[\s:,.\-–—]*([\s\S]*)$/i.exec(text.replace(/<@[A-Z0-9]+>/g, '').trim());
  if (!m) return null;
  return { decision: /^approv/i.test(m[1]) ? 'approve' : 'deny', why: m[2].trim() };
}

export async function sweepWhy(): Promise<number> {
  const r = await query<ApprovalRow>(`SELECT ${COLS} FROM engine_approvals WHERE status = 'pending' AND requires_why AND card_ts IS NOT NULL AND expires_at > now() ORDER BY id LIMIT 20`);
  let decided = 0;
  for (const row of r.rows) {
    const thread = row.card_thread_ts ?? row.card_ts!;
    const res = await slack.botCall('conversations.replies', { channel: row.card_channel, ts: thread, oldest: row.card_ts, limit: 200 }, 'form');
    if (!res.ok) {
      console.error(`approvals: could not read the thread of ${row.approval_id}: ${String(res.error)}`);
      continue;
    }
    const msgs = (Array.isArray(res.messages) ? (res.messages as Array<Record<string, unknown>>) : []).filter((m) => typeof m.ts === 'string' && Number(m.ts) > Number(row.card_ts) && !m.bot_id && APPROVERS.includes(String(m.user ?? '')));
    for (const m of msgs) {
      const d = readDecision(String(m.text ?? ''));
      if (!d) continue;
      if (d.decision === 'approve' && d.why.length < MIN_WHY) continue;
      const out = await decide({ approval_id: row.approval_id, decision: d.decision, user_id: String(m.user), channel_id: row.card_channel, why: d.why });
      if (out.body.ok === true || String(out.body.reason ?? '').startsWith('already_')) decided++;
      break;
    }
  }
  return decided;
}

let timer: NodeJS.Timeout | null = null;
let whyTimer: NodeJS.Timeout | null = null;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    sweepExpired().catch((e) => console.error(`approvals: sweep failed: ${e instanceof Error ? e.message : String(e)}`));
  };
  whyTimer = timers.every(() => {
    timers.beat('approvals why');
    sweepWhy().catch((e) => console.error(`approvals: why sweep failed: ${e instanceof Error ? e.message : String(e)}`));
  }, 60_000);
  whyTimer.unref();
  timer = timers.every(() => (timers.beat('approvals sweep'), tick()), SWEEP_MS);
  timer.unref();
  setTimeout(tick, 90_000).unref();
}
