/**
 * North Star's three code tools, ported from `North Star — Tools Router`
 * (`G6Myypk64kpcaVhz`) so the Router can retire (2026-09-24, Destiny).
 *
 *   read_slack             — the `RS -` nodes
 *   read_open_loops        — the `ROL -` nodes
 *   get_priority_evidence  — the `PE -` nodes
 *
 * **Ported as written.** The limits, labels, clip lengths and sort orders below
 * are the Code nodes' own, several of them tuned on the 22 Sep out-of-memory
 * crash (seven North Star runs reading Slack at 08:00 at once): a 7-day window
 * at most, 50 messages a channel, 25 threads, 50 replies a thread, 60,000
 * characters out. They are not improved here, and every comment that says
 * "the source" means the node it names.
 *
 * The n8n nodes read the engine through `GET /api/engine/:kind`; these read the
 * same rows through the function that route calls, `mirror.lookup`, with the
 * same limits and orders, so a row reaches North Star in the shape it always
 * did. Slack is read as **North Star's own bot** (`SLACK_NORTH_STAR_BOT_TOKEN`),
 * never as Bays.
 *
 * All three are reads, registered with the read tools, and each call is logged
 * to `engine_writes` as `read` like `find_records`.
 */
import * as mirror from '../mirror';
import * as pg from '../pg';
import * as slack from '../slack';
import type { ToolAnnotations, ToolDefinition, ToolDeps } from './tools';

const READS_WORLD: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const READS_DB: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** The BHA roster, verbatim from RS - Build Digest and ROL - Label Loops. */
export const PEOPLE: Record<string, string> = {
  U0A9V97949F: 'Jason Bays',
  U0AEW3TBYH1: 'Destiny Arupi',
  U0AD1V1D65N: 'Kaiqi Yang',
  U0AF011R821: 'Jegan',
  U0AC6RFNP3P: 'Ahad',
  U0BKT6MAW2Y: 'Hardik Bhatt',
  U0BNQGG020Y: 'Kavin',
};

/* The source's caps (RS - Collect Messages, RS - Build Digest, the HTTP nodes). */
const HISTORY_LIMIT = 50;
const MAX_THREADS = 25;
/** A keyword search reads more of each channel and more threads (16 Nov 2026): its answer is filtered, so the wider read costs reads, not answer size. */
const HISTORY_LIMIT_SEARCH = 200;
/** Pages of 200 a keyword read narrowed to one channel or one day may follow (24 Nov 2026): one page left #bha-coordination's 19 Nov post out of reach five days later. */
const HISTORY_PAGES_NARROW = 5;
/** The terms a search matches. Over months, each comma-separated entry is one phrase ("Process Twin"), else every word. */
const searchWords = (keywords: unknown, phrases: boolean): string[] =>
  String(keywords ?? '').toLowerCase().split(phrases ? /,/ : /[\s,]+/).map((w) => w.trim()).filter((w) => w.length > 2);
/** How far back since_days may reach (31 Dec 2026: Genie answered "not on record" about work posted in July). */
const SINCE_DAYS_MAX = 200;
/** How many days back on_date may reach. */
const ON_DATE_MAX_DAYS = 60;
const MAX_THREADS_SEARCH = 60;
const REPLIES_LIMIT = 50;
const REPLIES_LIMIT_SEARCH = 200;
const SLACK_CHARS = 60_000;
/** read_slack's default row count when neither since_hours nor slack_channel narrows it (2026-09-24). */
const DEFAULT_MESSAGES = 40;
const BOT_CLIP = 300;
const PERSON_CLIP = 1_200;
const BATCH = 10;
const BATCH_PAUSE_MS = 1_500;
const SKIP = ['channel_join', 'channel_leave', 'channel_topic', 'channel_purpose', 'channel_name'];
const LINK_BASE = 'https://bayshorizonnetwork.slack.com/archives/';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/*
 * The output budget (2026-09-24, Destiny). The first cut answered in 66–84 KB,
 * and the n8n Agent's MCP client did not get a usable answer out of that: on
 * one question it called get_priority_evidence six times and read_open_loops
 * five in seventy seconds, and read_slack until Slack rate-limited the bot.
 * Every answer is now held to `max_chars` of JSON — 20,000 by default, 40,000
 * at most — by dropping list items from the end of the longest list, and a cut
 * answer says so in `truncated` and in one sentence telling the caller not to
 * ask the same thing again. `result_chars` is the size actually returned.
 */
export const MAX_CHARS_DEFAULT = 20_000;
export const MAX_CHARS_CAP = 40_000;
/** Above the fixed part of any answer (the notes, lanes_seen, the counts), so a budget can always be met. */
const MAX_CHARS_FLOOR = 5_000;

const MAX_CHARS_ARG = {
  max_chars: { type: 'number', description: `Largest answer, in characters of JSON. Default ${MAX_CHARS_DEFAULT.toLocaleString('en-GB')}, at most ${MAX_CHARS_CAP.toLocaleString('en-GB')}.` },
};

function maxCharsOf(args: Record<string, unknown>): number {
  const n = Number(args.max_chars);
  if (args.max_chars === undefined || !Number.isFinite(n) || n <= 0) return MAX_CHARS_DEFAULT;
  return Math.min(Math.max(Math.trunc(n), MAX_CHARS_FLOOR), MAX_CHARS_CAP);
}

const size = (v: unknown) => JSON.stringify(v).length;

/**
 * Holds `out` to `max` characters by popping from whichever named list is
 * largest, then stamps truncated, the note and result_chars. `already` is a
 * reason the answer was short before the budget (a row cap), so the note names
 * it too.
 */
function fitToBudget(out: Record<string, unknown>, lists: string[], max: number, narrow: string, already: string | null): Record<string, unknown> {
  let cut = false;
  // Stamp, measure, and pop until it fits: the note and the size fields are
  // part of the answer, so they are measured with it rather than added after.
  for (;;) {
    const reasons = [cut ? `capped at ${max.toLocaleString('en-GB')} chars` : null, already].filter(Boolean);
    out.max_chars = max;
    if (reasons.length) {
      out.truncated = true;
      out.note = `${reasons.join('; ')} — do not call again with the same arguments; narrow with ${narrow}.`;
    }
    out.result_chars = 0;
    out.result_chars = size(out);
    out.result_chars = size(out);
    if (Number(out.result_chars) <= max) return out;
    const biggest = lists.map((k) => out[k] as unknown[]).filter((l) => Array.isArray(l) && l.length).sort((a, b) => size(b) - size(a))[0];
    if (!biggest) return out;
    biggest.pop();
    cut = true;
  }
}

/**
 * One Slack read, waiting out a 429 **once** (2026-09-24). Slack's Retry-After
 * is honoured up to 30 seconds; longer, or a second 429, is thrown for the
 * caller to turn into ok:false rate_limited — never partial data that looks
 * complete.
 */
const RETRY_WAIT_CAP_S = 30;
async function slackCall(tok: string, method: string, params: Record<string, string | number | boolean>): Promise<Record<string, unknown>> {
  try {
    return await slack.webApi(tok, method, params);
  } catch (e) {
    if (!(e instanceof slack.SlackRateLimited) || e.retryAfter > RETRY_WAIT_CAP_S) throw e;
    await sleep(e.retryAfter * 1000);
    return slack.webApi(tok, method, params);
  }
}

function rateLimited(e: slack.SlackRateLimited): Record<string, unknown> {
  return {
    ok: false,
    reason: 'rate_limited',
    step: e.method,
    retry_after: e.retryAfter,
    message: `Slack rate-limited North Star's bot on ${e.method} (retry after ${e.retryAfter}s)${e.retryAfter > RETRY_WAIT_CAP_S ? `, longer than the ${RETRY_WAIT_CAP_S}s this waits` : ', again after one wait and retry'}. Nothing partial is returned — call again after ${e.retryAfter}s, not before.`,
  };
}

/** The HTTP nodes' batching: ten at a time, 1.5 s between batches. */
async function batched<T, R>(items: T[], fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += BATCH) {
    if (i) await sleep(BATCH_PAUSE_MS);
    out.push(...(await Promise.all(items.slice(i, i + BATCH).map(fn))));
  }
  return out;
}

async function logRead(tool: string, kind: string, deps: ToolDeps, detail: string, t0: number): Promise<void> {
  await mirror.logWrite({
    endpoint: `mcp:${tool}`,
    kind,
    method: 'MCP',
    key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET',
    outcome: 'read',
    detail: detail.slice(0, 400),
    ms: Date.now() - t0,
  });
}

/* ================================================================ read_slack */

function cleanSlackText(t: unknown): string {
  return String(t || '')
    .replace(/<@(U[A-Z0-9]+)(\|[^>]*)?>/g, (_m, id: string) => '@' + (PEOPLE[id] || id))
    .replace(/<#C[A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/<!(channel|here|everyone)>/g, '@$1')
    // Slack escapes these three in message text (23 Nov 2026: "R&amp;D" would be copied into a record as written).
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

interface SlackMsg {
  ts: string;
  user?: string;
  bot_id?: string;
  bot_profile?: { name?: string };
  username?: string;
  text?: string;
  subtype?: string;
  reply_count?: number;
  latest_reply?: string;
  files?: { id?: string; name?: string; title?: string }[];
}

/**
 * The files a message carries, by id and name (24 Nov 2026): Genie could not find the 29-point Grok list Bays
 * attached on 19 Nov, because a read showed the message text and never the file on it. Each id is what
 * read_slack_file (or Genie's slack_file_read) takes.
 */
export function messageFiles(m: { files?: { id?: string; name?: string; title?: string }[] }): { id: string; name: string }[] {
  return (m.files ?? []).filter((f) => f && f.id).map((f) => ({ id: String(f.id), name: String(f.title || f.name || '') }));
}

export interface ReadSlackArgs {
  since_hours?: unknown;
  /** Days back for a keyword search over months (more than 7, at most SINCE_DAYS_MAX). */
  since_days?: unknown;
  /** One UTC day, YYYY-MM-DD: the read covers that day only, up to 60 days back. */
  on_date?: unknown;
  keywords?: unknown;
  slack_channel?: unknown;
  /** How many messages at most; the tool sets 40 when nothing narrows the read. */
  max_messages?: number;
  /** true skips the one-minute cache (NR36, the logged operator override). */
  fresh?: boolean;
}

/* ============================================================ read_slack thread */

/**
 * One thread, whole (23 Nov 2026, Destiny). A search cuts each person's message
 * at 1,200 characters, so Genie could not copy Jason's decision word for word
 * and refused to write it from a fragment. Named by its link (or channel and
 * ts), a thread is read root and every reply, oldest first, each person's
 * message in full. Over the budget, bot posts are cut to 300 characters first,
 * then the oldest replies are left out, and the answer says so; a person's
 * message is never cut.
 */
const THREAD_LIMIT = 500;
const THREAD_BOT_CLIP = 4_000;

export function parseThreadRef(ref: unknown): { channel: string; ts: string } | null {
  const s = String(ref ?? '').trim();
  const link = /archives\/([CGD][A-Z0-9]+)\/p(\d{10})(\d{6})(?:[^#]*?[?&]thread_ts=(\d+\.\d+))?/.exec(s);
  if (link) return { channel: link[1], ts: link[4] ?? `${link[2]}.${link[3]}` };
  const pair = /^([CG][A-Z0-9]+)[\s:/,]+(\d+\.\d+)$/.exec(s);
  return pair ? { channel: pair[1], ts: pair[2] } : null;
}

export async function readSlackThread(ref: unknown, max: number, keywords?: unknown): Promise<Record<string, unknown>> {
  const tok = slack.northStarToken();
  if (!tok) return { ok: false, reason: 'not_configured', message: `${slack.NS_TOKEN_VAR} is not set on this server, so North Star cannot read Slack as itself.` };
  const at = parseThreadRef(ref);
  if (!at) return { ok: false, reason: 'bad_thread', message: 'thread must be a Slack message link (https://….slack.com/archives/C…/p…) or "<channel id> <ts>".' };
  if (at.channel.startsWith('D')) return { ok: false, reason: 'dm_not_read', message: 'read_slack never reads DMs.' };
  let body: Record<string, unknown>;
  try {
    body = await slackCall(tok, 'conversations.replies', { channel: at.channel, ts: at.ts, limit: THREAD_LIMIT });
    // A link to a reply returns only that reply: read from its root.
    const first = ((body.messages as SlackMsg[] & { thread_ts?: string }[]) || [])[0] as (SlackMsg & { thread_ts?: string }) | undefined;
    if (body.ok !== false && first?.thread_ts && first.thread_ts !== at.ts) {
      at.ts = first.thread_ts;
      body = await slackCall(tok, 'conversations.replies', { channel: at.channel, ts: at.ts, limit: THREAD_LIMIT });
    }
  } catch (e) {
    if (e instanceof slack.SlackRateLimited) return rateLimited(e);
    return { ok: false, reason: 'slack_error', step: 'conversations.replies', message: e instanceof Error ? e.message : String(e) };
  }
  if (body.ok === false) {
    const err = String(body.error);
    return { ok: false, reason: err === 'not_in_channel' || err === 'channel_not_found' ? 'not_in_channel' : 'slack_refused', step: 'conversations.replies', message: `Slack refused the thread read: ${err}${err === 'not_in_channel' || err === 'channel_not_found' ? ' (North Star is not in that channel).' : '.'}` };
  }
  const link = (ts: string) => LINK_BASE + at.channel + '/p' + ts.replace('.', '') + (ts !== at.ts ? '?thread_ts=' + at.ts : '');
  let rows = ((body.messages as SlackMsg[]) || [])
    .filter((m) => !(m.subtype && SKIP.includes(m.subtype)))
    .map((m) => {
      const bot = !!m.bot_id;
      const text = cleanSlackText(m.text);
      return { author: bot ? ((m.bot_profile && m.bot_profile.name) || m.username || 'bot') + ' (bot)' : PEOPLE[m.user ?? ''] || m.user || 'unknown', at: new Date(parseFloat(m.ts) * 1000).toISOString(), kind: m.ts === at.ts ? 'message' : 'thread reply', is_bot: bot, text: bot ? text.slice(0, THREAD_BOT_CLIP) : text, chars: text.length, link: link(m.ts), ...(messageFiles(m).length ? { files: messageFiles(m) } : {}) };
    });
  const total = rows.length;
  const q = String(keywords ?? '').trim();
  if (q) {
    const words = q.toLowerCase().split(/[\s,]+/).filter((w) => w.length > 2);
    if (words.length) rows = rows.filter((m, i) => i === 0 || words.some((w) => m.text.toLowerCase().includes(w)));
  }
  const out: Record<string, unknown> = { ok: true, mode: 'thread', channel: at.channel, thread_ts: at.ts, link: link(at.ts), keywords: q || null, messages_in_thread: total, people_whole: true, messages: rows };
  const notes: string[] = [];
  const fits = () => { out.result_chars = 0; out.result_chars = size(out); out.result_chars = size(out); return Number(out.result_chars) <= max; };
  if (!fits()) {
    for (const r of rows) if (r.is_bot && r.text.length > BOT_CLIP) r.text = r.text.slice(0, BOT_CLIP) + '…';
    notes.push(`bot posts cut to ${BOT_CLIP} characters`);
  }
  let dropped = 0;
  while (!fits() && rows.length > 2) { rows.splice(1, 1); dropped += 1; }
  if (dropped) notes.push(`the ${dropped} oldest replies after the first message left out`);
  out.messages_returned = rows.length;
  out.truncated = notes.length > 0;
  out.max_chars = max;
  if (notes.length) out.note = `${notes.join('; ')} to stay within ${max.toLocaleString('en-GB')} characters. People's messages that are shown are whole; pass keywords to keep only the messages you need.`;
  fits();
  return out;
}

/**
 * The Read_Slack branch, end to end. Answers the digest, or `ok:false` with the
 * source's own plain-English reason where RS - Plan Reads threw.
 */
/**
 * The same read asked for again within a minute is answered from the last one
 * (2026-09-24): an agent that re-asks is not a reason to read thirty channels
 * twice and be rate-limited for it. Only ok answers are kept; the answer says
 * it was served from the last read and how old it is.
 */
const SLACK_CACHE_MS = (() => {
  // NORTH_STAR_SLACK_CACHE_SECONDS is optional (the tests set 0); 60 unless set.
  const v = Number(process.env.NORTH_STAR_SLACK_CACHE_SECONDS ?? 60);
  return Number.isFinite(v) && v >= 0 ? v * 1000 : 60_000;
})();
const slackCache = new Map<string, { at: number; out: Record<string, unknown> }>();

export async function readSlack(args: ReadSlackArgs): Promise<Record<string, unknown>> {
  // NR36 (13 Dec 2026): fresh: true skips the one-minute cache (the logged operator override), and every answer
  // says when Slack was read: read_at is the time of the read itself, also on a cached answer (the original's).
  const key = JSON.stringify([args.since_hours ?? null, args.since_days ?? null, args.on_date ?? null, args.keywords ?? null, args.slack_channel ?? null, args.max_messages ?? null]);
  const hit = slackCache.get(key);
  if (!args.fresh && hit && Date.now() - hit.at < SLACK_CACHE_MS) return { ...structuredClone(hit.out), cached: true, cached_seconds_ago: Math.round((Date.now() - hit.at) / 1000) };
  let out: Record<string, unknown>;
  try {
    out = await readSlackUncached(args);
  } catch (e) {
    if (e instanceof slack.SlackRateLimited) return rateLimited(e);
    throw e;
  }
  out = { ...out, read_at: new Date().toISOString(), fresh: args.fresh === true };
  if (out.ok) slackCache.set(key, { at: Date.now(), out: structuredClone(out) });
  return out;
}

async function readSlackUncached(args: ReadSlackArgs): Promise<Record<string, unknown>> {
  const tok = slack.northStarToken();
  if (!tok) return { ok: false, reason: 'not_configured', message: `${slack.NS_TOKEN_VAR} is not set on this server, so North Star cannot read Slack as itself.` };

  /* RS - List Channels */
  let body: Record<string, unknown>;
  try {
    body = await slackCall(tok, 'users.conversations', { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '999' });
  } catch (e) {
    if (e instanceof slack.SlackRateLimited) throw e;
    return { ok: false, reason: 'slack_error', step: 'users.conversations', message: e instanceof Error ? e.message : String(e) };
  }

  /* RS - Plan Reads */
  if (body.ok === false) {
    const hint = body.error === 'missing_scope' ? ' -- the North Star Slack app needs channels:read and groups:read, then a reinstall.' : '';
    return { ok: false, reason: body.error === 'missing_scope' ? 'missing_scope' : 'slack_refused', step: 'users.conversations', message: 'Slack refused users.conversations: ' + String(body.error) + hint };
  }
  let hours = parseInt(String(args.since_hours ?? ''), 10);
  if (!hours || hours < 1) hours = 72;
  if (hours > 168) hours = 168;
  // A long search is for "was this ever built or decided": keywords only, fewer threads by age and more by match.
  const days = Math.min(SINCE_DAYS_MAX, parseInt(String(args.since_days ?? ''), 10) || 0);
  const long = days > 7;
  if (long && !String(args.keywords || '').trim()) return { ok: false, reason: 'keywords_required', message: 'since_days searches months of history, so it needs keywords (every name people use for the thing).' };
  if (long) hours = days * 24;
  let oldest = Math.floor(Date.now() / 1000) - hours * 3600;
  let latest: number | undefined;
  const day = String(args.on_date ?? '').trim();
  if (day) {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(day + 'T00:00:00Z') : NaN;
    if (!Number.isFinite(t)) return { ok: false, reason: 'bad_on_date', message: `on_date must be a day written YYYY-MM-DD (UTC); "${day}" is not one.` };
    if (t > Date.now() || Date.now() - t > ON_DATE_MAX_DAYS * 86_400_000) return { ok: false, reason: 'bad_on_date', message: `on_date must be today or up to ${ON_DATE_MAX_DAYS} days back; "${day}" is not.` };
    oldest = Math.floor(t / 1000);
    latest = oldest + 86_400;
    hours = 24;
  }
  const only = String(args.slack_channel || '').replace(/^#/, '').trim().toLowerCase();
  const chans = ((body.channels as { id: string; name?: string; is_archived?: boolean; is_im?: boolean; is_mpim?: boolean }[]) || [])
    .filter((c) => !c.is_archived && !c.is_im && !c.is_mpim)
    .filter((c) => !only || c.id.toLowerCase() === only || String(c.name || '').toLowerCase() === only);
  if (chans.length === 0) {
    return {
      ok: false,
      reason: 'no_channels',
      message: only ? 'North Star is not a member of a channel matching "' + only + '".' : 'North Star is not a member of any channel, so there is nothing to read.',
    };
  }
  const plans = chans.map((c) => ({ channel_id: c.id, channel_name: c.name ?? c.id, oldest, hours }));
  const searching = String(args.keywords || '').trim().length > 0;
  // A keyword read narrowed to one channel or one day pages back to the window's start (at most
  // HISTORY_PAGES_NARROW pages); every other read keeps the one page tuned on 22 Sep. A channel that
  // still had more is named in channels_capped with how far back it got.
  const pages = searching && (only || day || long) ? HISTORY_PAGES_NARROW : 1;
  const capped: { channel: string; read_back_to: string }[] = [];

  /* RS - Channel History */
  let res: Record<string, unknown>[];
  try {
    res = await batched(plans, async (p) => {
      const base: Record<string, string | number | boolean> = { channel: p.channel_id, oldest: p.oldest, limit: searching ? HISTORY_LIMIT_SEARCH : HISTORY_LIMIT };
      if (latest) base.latest = latest;
      let first: Record<string, unknown> | null = null;
      const msgs: SlackMsg[] = [];
      let cursor = '';
      for (let i = 0; i < pages; i++) {
        let r: Record<string, unknown>;
        try {
          r = await slackCall(tok, 'conversations.history', cursor ? { ...base, cursor } : base);
        } catch (e) {
          // On a long search, a channel Slack slows down on is named as not read to the end, and the rest still answers.
          if (!(long && e instanceof slack.SlackRateLimited)) throw e;
          const reached = msgs[msgs.length - 1];
          capped.push({ channel: '#' + p.channel_name, read_back_to: reached ? new Date(parseFloat(reached.ts) * 1000).toISOString() : 'nothing: Slack rate limit' });
          return { ...(first ?? { ok: true }), messages: msgs };
        }
        if (!first) first = r;
        if (!r || r.ok === false || r.error) return i === 0 ? r : { ...first, messages: msgs };
        msgs.push(...(((r.messages as SlackMsg[]) || [])));
        cursor = String(((r.response_metadata as { next_cursor?: string } | undefined) || {}).next_cursor || '');
        if (!r.has_more || !cursor) return { ...first, messages: msgs };
      }
      const last = msgs[msgs.length - 1];
      if (last) capped.push({ channel: '#' + p.channel_name, read_back_to: new Date(parseFloat(last.ts) * 1000).toISOString() });
      return { ...first, messages: msgs };
    });
  } catch (e) {
    if (e instanceof slack.SlackRateLimited) throw e;
    return { ok: false, reason: 'slack_error', step: 'conversations.history', message: e instanceof Error ? e.message : String(e) };
  }

  /* RS - Collect Messages */
  const parents: { channel_id: string; channel: string; ts: string; user: string; bot: boolean; bot_name: string; text: string; reply_count: number; files: { id: string; name: string }[] }[] = [];
  const threads: { channel_id: string; channel: string; ts: string; oldest: number; latest: number }[] = [];
  const failed: string[] = [];
  res.forEach((r, i) => {
    const p = plans[i];
    if (!r || r.ok === false || r.error) {
      const err = r && (r.error as { message?: string } | string | undefined);
      failed.push((p.channel_name || '?') + ': ' + ((err && (typeof err === 'object' ? err.message || JSON.stringify(err) : err)) || 'no response'));
      return;
    }
    for (const m of (r.messages as SlackMsg[]) || []) {
      if (m.subtype && SKIP.includes(m.subtype)) continue;
      parents.push({ channel_id: p.channel_id, channel: p.channel_name, ts: m.ts, user: m.user || '', bot: !!m.bot_id, bot_name: (m.bot_profile && m.bot_profile.name) || m.username || '', text: String(m.text || '').slice(0, 2000), reply_count: m.reply_count || 0, files: messageFiles(m) });
      if ((m.reply_count || 0) > 0 && parseFloat(m.latest_reply || '0') >= p.oldest) threads.push({ channel_id: p.channel_id, channel: p.channel_name, ts: m.ts, oldest: p.oldest, latest: parseFloat(m.latest_reply || m.ts) });
    }
  });
  // The threads replied to most recently, not the ones started most recently
  // (16 Nov 2026): a decision made today in a thread opened three days ago was
  // never read, so a search for it found nothing. A keyword search reads wider.
  threads.sort((a, b) => b.latest - a.latest);
  if (long) {
    // Months hold more threads than are read: the ones whose first message matches go first.
    const words = searchWords(args.keywords, true);
    const hit = new Set(parents.filter((m) => words.some((w) => m.text.toLowerCase().includes(w))).map((m) => m.channel_id + m.ts));
    threads.sort((a, b) => Number(hit.has(b.channel_id + b.ts)) - Number(hit.has(a.channel_id + a.ts)) || b.latest - a.latest);
  }
  const threadsTotal = threads.length;
  const titems = threads.slice(0, searching ? MAX_THREADS_SEARCH : MAX_THREADS);

  /* RS - Thread Replies (the source's api.test placeholder, when there are no threads, calls nothing here) */
  let reps: Record<string, unknown>[];
  try {
    reps = await batched(titems, (t) => slackCall(tok, 'conversations.replies', { channel: t.channel_id, ts: t.ts, oldest: t.oldest, limit: searching ? REPLIES_LIMIT_SEARCH : REPLIES_LIMIT }));
  } catch (e) {
    if (e instanceof slack.SlackRateLimited) throw e;
    return { ok: false, reason: 'slack_error', step: 'conversations.replies', message: e instanceof Error ? e.message : String(e) };
  }

  /* RS - Build Digest */
  const who = (u: string | undefined, bot: boolean, bn: string | undefined) => (bot ? (bn || 'bot') + ' (bot)' : PEOPLE[u ?? ''] || u || 'unknown');
  const link = (ch: string, ts: string, thr?: string) => LINK_BASE + ch + '/p' + String(ts).replace('.', '') + (thr && thr !== ts ? '?thread_ts=' + thr : '');
  const clean = cleanSlackText;

  const all: { channel: string; author: string; is_bot: boolean; ts: string; kind: string; replies?: number; text: string; link: string; files?: { id: string; name: string }[] }[] = [];
  for (const m of parents) all.push({ channel: m.channel, author: who(m.user, m.bot, m.bot_name), is_bot: m.bot, ts: m.ts, kind: 'message', replies: m.reply_count, text: clean(m.text), link: link(m.channel_id, m.ts), files: m.files });
  titems.forEach((t, i) => {
    const r = reps[i] || {};
    if (r.ok === false || r.error) return;
    for (const m of (r.messages as SlackMsg[]) || []) {
      if (m.ts === t.ts || parseFloat(m.ts) < t.oldest) continue;
      all.push({ channel: t.channel, author: who(m.user, !!m.bot_id, m.bot_profile ? m.bot_profile.name : ''), is_bot: !!m.bot_id, ts: m.ts, kind: 'thread reply', text: clean(String(m.text || '').slice(0, 2000)), link: link(t.channel_id, m.ts, t.ts), files: messageFiles(m) });
    }
  });

  const q = String(args.keywords || '').trim();
  let kept = all;
  if (q) {
    const words = searchWords(q, long);
    if (words.length) kept = all.filter((m) => { const t = (m.text + ' ' + (m.files ?? []).map((f) => f.name).join(' ')).toLowerCase(); return words.some((w) => t.includes(w)); });
  }
  kept.sort((a, b) => parseFloat(b.ts) - parseFloat(a.ts));

  // At most `max_messages` rows (the tool passes 40 unless since_hours or
  // slack_channel narrowed the read), newest first, inside the source's 60,000.
  const maxMessages = typeof args.max_messages === 'number' && args.max_messages > 0 ? args.max_messages : Infinity;
  const out: Record<string, unknown>[] = [];
  let chars = 0;
  for (const m of kept) {
    if (out.length >= maxMessages) break;
    const row: Record<string, unknown> = { channel: '#' + m.channel, author: m.author, at: new Date(parseFloat(m.ts) * 1000).toISOString(), kind: m.kind, text: m.is_bot ? m.text.slice(0, BOT_CLIP) : m.text.slice(0, PERSON_CLIP), link: m.link };
    if (m.replies) row.replies = m.replies;
    if (m.files?.length) row.files = m.files;
    chars += JSON.stringify(row).length;
    if (chars > SLACK_CHARS) break;
    out.push(row);
  }

  return {
    ok: true,
    mode: 'slack',
    window_hours: hours,
    on_date: day || null,
    channels_capped: capped,
    ...(capped.length ? { capped_note: `Some channels had more messages than this read reaches (${capped.map((c) => `${c.channel} back to ${c.read_back_to}`).join('; ')}). Anything older in those channels was not read: narrow with slack_channel or on_date, never say it does not exist.` } : {}),
    keywords: q || null,
    channels_read: plans.length,
    channels_failed: failed,
    threads_expanded: titems.length,
    threads_not_expanded: Math.max(0, threadsTotal - (searching ? MAX_THREADS_SEARCH : MAX_THREADS)),
    messages_matched: kept.length,
    messages_returned: out.length,
    truncated: out.length < kept.length,
    no_data: kept.length === 0,
    messages: out,
  };
}

export const readSlackTool: ToolDefinition = {
  name: 'read_slack',
  description:
    'North Star’s Slack read, as its own bot: every public and private channel it is in (never DMs or group DMs, archived excluded), threads included, newest first. since_hours defaults to 72 and is capped at 168. since_days (with keywords) searches up to 200 days back. keywords keeps messages containing any of the words (over two characters). slack_channel narrows to one channel by name or id. on_date (YYYY-MM-DD, UTC, up to 60 days back) reads that one day only, for a question about something posted on a given date. A keyword read narrowed by slack_channel or on_date pages back through up to 1,000 messages a channel; every other read takes the newest page (200 with keywords), and a channel with more than it reached is named in channels_capped with how far back it got. Caps, as tuned on the 22 Sep out-of-memory crash: 50 messages a channel, the 25 newest threads with replies in the window expanded, 50 replies a thread, 60,000 characters out; bot posts cut to 300 characters, people’s to 1,200 (pass thread to read one thread whole, people’s messages in full). Each item is {channel, author, at, kind (message | thread reply), text, link, files}: files lists each file attached to the message by id and name, and keywords also match the file name; read the contents of a file with read_slack_file (or slack_file_read) and its id. By default the newest 40 messages across channels come back, unless since_hours or slack_channel narrows the read; the answer is held to max_chars (20,000 by default) and a truncated answer says so in note — do not call again with the same arguments. A Slack 429 is waited out once (up to 30s) and retried; still limited, it is ok:false rate_limited with retry_after, never partial data. The same read within a minute is served from the last one (cached: true). Also returns window_hours, channels_read, channels_failed, threads_expanded, threads_not_expanded, messages_matched, messages_returned, truncated, no_data. A missing scope or no channel is ok:false with the reason.',
  inputSchema: {
    type: 'object',
    properties: {
      since_hours: { type: 'number', description: 'How far back. Default 72, at most 168.' },
      since_days: { type: 'number', description: 'Optional, with keywords: search months of history (8 to 200 days), for whether something was ever built, decided or said. Each comma-separated keyword is then matched as a whole phrase. Threads whose first message matches are read first; channels_capped names what was not reached.' },
      on_date: { type: 'string', description: 'Optional. One UTC day, YYYY-MM-DD, up to 60 days back: read only that day (since_hours is ignored). Use it when the question names the day something was posted.' },
      keywords: { type: 'string', description: 'Optional. Any-word match, e.g. "LOOP-" or "vfarm, pilot".' },
      slack_channel: { type: 'string', description: 'Optional. One channel, by name (with or without #) or id.' },
      fresh: { type: 'boolean', description: 'Optional. true skips the one-minute cache and reads Slack again (the logged operator override). Every answer carries read_at, the time Slack was read; a cached answer carries the time of the read it repeats.' },
      thread: { type: 'string', description: 'Optional. One thread, by its Slack link (or "<channel id> <ts>"): read whole, root and every reply oldest first, each person\'s message in full (no 1,200 cut). Use it to quote or copy a message word for word. since_hours and slack_channel are ignored; keywords keeps only matching messages; max_chars defaults to 40,000 here.' },
      ...MAX_CHARS_ARG,
    },
    additionalProperties: false,
  },
  annotations: { ...READS_WORLD, title: 'Read Slack as North Star' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    if (typeof args.thread === 'string' && args.thread.trim()) {
      const tmax = args.max_chars === undefined ? MAX_CHARS_CAP : maxCharsOf(args);
      const th = await readSlackThread(args.thread, tmax, args.keywords);
      await logRead('read_slack', 'slack', deps, th.ok ? `thread ${String(th.channel)} ${String(th.thread_ts)} → ${String(th.messages_returned)} of ${String(th.messages_in_thread)}, ${String(th.result_chars)} chars${th.truncated ? ' (cut)' : ''}` : `refused: ${String(th.reason)} — ${String(th.message)}`, t0);
      return { ...th, read_at: new Date().toISOString() };
    }
    const max = maxCharsOf(args);
    const narrowed = args.since_hours !== undefined || args.since_days !== undefined || (typeof args.on_date === 'string' && args.on_date.trim() !== '') || (typeof args.slack_channel === 'string' && args.slack_channel.trim() !== '');
    const read = await readSlack({ since_hours: args.since_hours, since_days: args.since_days, on_date: args.on_date, keywords: args.keywords, slack_channel: args.slack_channel, max_messages: narrowed ? undefined : DEFAULT_MESSAGES, fresh: args.fresh === true });
    let out = read;
    if (read.ok) {
      const matched = Number(read.messages_matched);
      const capped = !narrowed && matched > DEFAULT_MESSAGES ? `the newest ${DEFAULT_MESSAGES} of ${matched} messages (set since_hours or slack_channel for more)` : read.truncated ? `the source's 60,000-character read cap` : null;
      out = fitToBudget({ ...read, truncated: Boolean(read.truncated) }, ['messages'], max, 'since_hours, slack_channel or keywords', capped);
      out.messages_returned = (out.messages as unknown[]).length;
    }
    await logRead(
      'read_slack',
      'slack',
      deps,
      out.ok
        ? `${String(out.window_hours)}h ${out.keywords ? `"${String(out.keywords)}" ` : ''}→ ${String(out.messages_returned)} of ${String(out.messages_matched)} from ${String(out.channels_read)} channels, ${String(out.result_chars)} chars${out.cached ? ' (cached)' : ''}`
        : `refused: ${String(out.reason)} — ${String(out.message)}`,
      t0,
    );
    return out;
  },
};

/* =========================================================== read_open_loops */

const ID_RE = /LOOP-\d+-[A-Z0-9]{4}/g;
/** One page of the lookup; read_open_loops pages until it has every loop. */
const LOOPS_PAGE = 1_000;
const LOG_ROWS = 60;
/** The compact default (2026-09-24): every count over the whole set, then at most this many loops. */
const LOOPS_RETURNED = 40;
const WHAT_CLIP = 160;

export async function readOpenLoops(args: { builder_id?: unknown; sort?: unknown }): Promise<Record<string, unknown>> {
  const builder = typeof args.builder_id === 'string' ? args.builder_id.trim() : '';
  // 16 Nov 2026 (Destiny, Genie): sort "newest" lists the most recently raised first and skips the
  // seven-day Slack read, which took ~9.6s and timed Genie out; labels then come from work logs and age.
  const newest = args.sort === 'newest';

  /*
   * ROL - Fetch Loops read `limit=1000`, newest first, and nothing past it. On
   * 24 Sep the table held 1,004 rows, so the four oldest were never seen — two
   * of them still Open (Jegan's LOOP-1787828953631-CCTQ and
   * LOOP-1787828951562-TUQ7). Every page is read now (decision 2026-09-24,
   * Destiny), until a short page or the matched count says there are no more.
   */
  const filters: mirror.LookupFilter[] = builder ? [{ op: 'f', name: 'Assignee Slack User ID', value: builder }] : [];
  const lb = { rows: [] as mirror.LookupRow[], count: 0 };
  for (let offset = 0; ; offset += LOOPS_PAGE) {
    const page = await mirror.lookup('loops', { filters, limit: LOOPS_PAGE, order: 'created_desc', offset });
    lb.rows.push(...page.rows);
    lb.count = page.count || lb.count;
    if (page.rows.length < LOOPS_PAGE || lb.rows.length >= lb.count) break;
  }
  const cx = await mirror.lookup('codex', { filters: [], limit: LOG_ROWS, order: 'created_desc' });

  /* ROL - Slack Mentions: this same tool's Slack read, "LOOP-", 168 hours. */
  let sl: Record<string, unknown> = {};
  let slackError: string | null = null;
  try {
    sl = newest ? {} : await readSlack({ keywords: 'LOOP-', since_hours: 168 });
    if (sl.ok === false) {
      slackError = `${String(sl.reason)}: ${String(sl.message)}`;
      sl = {};
    }
  } catch (e) {
    slackError = e instanceof Error ? e.message : String(e);
    sl = {};
  }

  /* ROL - Label Loops */
  const now = Date.now();
  const days = (d: unknown) => { if (!d) return null; const t = new Date(String(d)).getTime(); return isNaN(t) ? null : Math.floor((now - t) / 86400000); };
  const iso = (d: unknown) => { const t = new Date(String(d)).getTime(); return isNaN(t) ? '' : new Date(t).toISOString(); };

  const loops = lb.rows.map((r) => r.fields || {}).filter((f) => String(f.Status || '').toLowerCase() !== 'closed');

  const fromLogs: Record<string, { at: string; how: string; by: unknown; codex: unknown }> = {};
  for (const row of cx.rows) {
    const f = row.fields || {};
    const at = iso(f['Processed At'] || f['Timestamp'] || row.created_time);
    const ids = new Set(JSON.stringify(f).match(ID_RE) || []);
    for (const id of ids) {
      let how = 'mentioned';
      if (String(f['Loops Closed'] || '').includes(id)) how = 'closed';
      else if (String(f['Loops Advanced'] || '').includes(id)) how = 'advanced';
      else if (String(f['Loops Opened'] || '').includes(id)) how = 'opened';
      const prev = fromLogs[id];
      if (!prev || at > prev.at) fromLogs[id] = { at, how, by: f['Builder Name'] || '', codex: f['Codex Entry ID'] || f['Submission ID'] || '' };
    }
  }

  const fromSlack: Record<string, { at: string; by: unknown; channel: unknown; link: unknown }> = {};
  for (const m of (sl.messages as { text?: string; at: string; author: unknown; channel: unknown; link: unknown }[]) || []) {
    for (const id of String(m.text || '').match(ID_RE) || []) {
      if (!fromSlack[id] || m.at > fromSlack[id].at) fromSlack[id] = { at: m.at, by: m.author, channel: m.channel, link: m.link };
    }
  }

  const out = loops.map((f) => {
    const id = String(f.loop_id || '');
    const lg = fromLogs[id] || null;
    const s = fromSlack[id] || null;
    const raisedBy = String(f['Raised By'] || '');
    const byJason = /jason/i.test(raisedBy) || raisedBy.includes('U0A9V97949F');
    const age = days(f['Date Raised']);
    const lastTouch = [lg && lg.at, s && s.at].filter(Boolean).sort().pop() || null;
    const idle = lastTouch ? days(lastTouch) : null;
    let label: string;
    if (lg && lg.how === 'closed') label = 'maybe done';
    else if (idle !== null && idle <= 7) label = 'moving';
    else if (age !== null && age >= 7) label = 'stalled';
    else label = 'new';
    // The newer of the two touches, in one small object: when, where, who, and
    // for a work log what it did to the loop.
    const touch = lg && (!s || lg.at >= s.at) ? { at: lg.at, via: 'work log', by: lg.by, how: lg.how } : s ? { at: s.at, via: 'slack', by: s.by } : null;
    return {
      loop_id: id,
      what: String(f.What || '').slice(0, WHAT_CLIP),
      status: String(f.Status || ''),
      label,
      age_days: age,
      owner: PEOPLE[String(f['Assignee Slack User ID'] ?? '')] || f['Assignee Slack User ID'] || 'unassigned',
      jason_raised: byJason,
      last_touch: touch,
    };
  });

  const RANK: Record<string, number> = { stalled: 0, moving: 1, 'maybe done': 2, new: 3 };
  if (newest) out.sort((a, b) => (a.age_days ?? 1e9) - (b.age_days ?? 1e9));
  else out.sort((a, b) => Number(b.jason_raised) - Number(a.jason_raised) || RANK[a.label] - RANK[b.label] || (b.age_days || 0) - (a.age_days || 0));
  const tally = (get: (l: (typeof out)[number]) => string) => out.reduce<Record<string, number>>((m, l) => { const k = get(l) || '(none)'; m[k] = (m[k] || 0) + 1; return m; }, {});
  const counts = tally((l) => l.label);
  const kept = out.slice(0, LOOPS_RETURNED);

  return {
    ok: true,
    mode: builder ? 'single_builder' : 'global',
    builder_id: builder || null,
    no_data: out.length === 0,
    total_open_loops: out.length,
    counts,
    counts_by_status: tally((l) => l.status),
    counts_by_owner: tally((l) => String(l.owner)),
    jason_raised: out.filter((l) => l.jason_raised).length,
    sorted_by: newest ? 'newest first (by Date Raised); Slack not read' : 'Jason-raised first, then stalled, moving, maybe done, new; oldest first within each',
    slack_checked: sl.mode === 'slack',
    slack_window_hours: (sl.window_hours as number) || null,
    // Not in the source, whose Slack failure stopped the whole run: here a
    // Slack read that fails leaves every label decided on work logs alone, and
    // says so, rather than taking the loops down with it.
    ...(slackError ? { slack_error: slackError, slack_note: 'Slack was not read, so no loop was labelled from a Slack mention — labels here come from work logs and age only.' } : {}),
    loop_rows_read: lb.rows.length,
    work_logs_checked: cx.rows.length,
    returned: kept.length,
    truncated: kept.length < out.length,
    loops: kept,
  };
}

export const readOpenLoopsTool: ToolDefinition = {
  name: 'read_open_loops',
  description:
    'Every loop not Closed, from the engine database (optionally one builder’s, by Slack user id), each labelled moving (a work log or Slack touched it in the last 7 days), stalled (7+ days old, untouched for a week), maybe done (a work log says it was closed but it is not Closed) or new (under a week old). Matching is on the exact loop id, LOOP-<digits>-<4 chars>, against the 60 newest Codex work logs and 7 days of Slack read as North Star. Sorted Jason-raised first, then stalled, moving, maybe done, new; oldest first within each. Every count (by label, status and owner) covers the whole set; at most 40 loops come back, each {loop_id, what (≤160 chars), status, label, age_days, owner, jason_raised, last_touch}, and the answer is held to max_chars (20,000 by default). A truncated answer says so in note — do not call again with the same arguments; narrow with builder_id. Returns total_open_loops, counts, counts_by_status, counts_by_owner, sorted_by, slack_checked, work_logs_checked, loop_rows_read, returned, truncated, loops.',
  inputSchema: {
    type: 'object',
    properties: {
      builder_id: { type: 'string', description: 'Optional. The builder’s Slack user id (Assignee Slack User ID), e.g. U0AEW3TBYH1.' },
      sort: { type: 'string', enum: ['newest'], description: 'Optional. "newest": most recently raised first, and Slack is not read (fast; labels from work logs and age only).' },
      ...MAX_CHARS_ARG,
    },
    additionalProperties: false,
  },
  annotations: { ...READS_WORLD, title: 'Open loops, labelled' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const read = await readOpenLoops(args);
    const total = Number(read.total_open_loops);
    const out = fitToBudget(read, ['loops'], maxCharsOf(args), 'builder_id', read.truncated ? `the first ${LOOPS_RETURNED} of ${total} loops in sort order; every count covers all ${total}` : null);
    out.returned = (out.loops as unknown[]).length;
    await logRead('read_open_loops', 'loops', deps, `${out.builder_id ? `builder ${String(out.builder_id)} ` : ''}→ ${String(out.returned)} of ${String(out.total_open_loops)} ${JSON.stringify(out.counts)} slack_checked=${String(out.slack_checked)}, ${String(out.result_chars)} chars`, t0);
    return out;
  },
};

/* ===================================================== get_priority_evidence */

/**
 * Every lane id a card or a research job carries, read across the whole of both
 * tables rather than the newest 300 the evidence reads — a real lane whose rows
 * are all older than that must not be refused as unknown.
 */
export async function knownLaneIds(): Promise<string[]> {
  const { rows } = await pg.query<{ lane_id: string }>(
    `select lane_id from engine_commercial_cards where lane_id is not null and lane_id <> ''
     union select lane_id from engine_rt_jobs where lane_id is not null and lane_id <> ''
     order by 1`,
  );
  return rows.map((r) => r.lane_id);
}

export async function getPriorityEvidence(args: { lane_id?: unknown }): Promise<Record<string, unknown>> {
  const lane = String(args.lane_id || '').trim();

  // A lane id no card or job carries is refused, never answered (2026-09-28).
  // It used to come back as an ordinary empty answer — "no cards, no jobs" —
  // which reads exactly like a real, quiet lane. North Star's instructions say
  // never to guess one; this is that rule held by the server as well, so a
  // guess fails loudly and names the real ids instead of passing as evidence.
  if (lane) {
    const known = await knownLaneIds();
    if (!known.includes(lane)) {
      // Ranked by how many of the guess's words each real id shares, past the
      // `LANE-<SYSTEM>-` prefix every id carries — matching on that would name
      // every lane in the system as "close". Five at most.
      const lower = lane.toLowerCase();
      const wordsOf = (id: string) => id.toLowerCase().replace(/^lane-[a-z0-9]+-/, '').split(/[-_\s]+/).filter((w) => w.length > 2);
      const guess = wordsOf(lane);
      const close = known
        .map((k) => ({ k, n: k.toLowerCase() === lower ? 99 : wordsOf(k).filter((w) => guess.includes(w)).length }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n || a.k.localeCompare(b.k))
        .slice(0, 5)
        .map((x) => x.k);
      return {
        ok: false,
        error: 'unknown_lane_id',
        lane_id: lane,
        message: `No commercial card or research job carries lane_id "${lane}". Lane ids are exact and case-sensitive; never construct one. Pick one from lanes_seen${close.length ? ' (close matches listed first)' : ''}, or call again with no lane_id for the whole board.`,
        close_matches: close,
        lanes_seen: known,
      };
    }
  }

  /* PE - Fetch Codex, PE - Fetch RT Jobs, PE - Fetch Commercial */
  const cx = (await mirror.lookup('codex', { filters: [], limit: 40, order: 'created_desc' })).rows;
  const rt = (await mirror.lookup('rt-jobs', { filters: [], limit: 300, order: 'created_desc' })).rows;
  const cc = (await mirror.lookup('commercial', { filters: [], limit: 300, order: 'created_desc' })).rows;

  /* PE - Format Evidence */
  const clip = (v: unknown, n: number) => { if (v === null || v === undefined) return ''; const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > n ? s.slice(0, n) + '...' : s; };

  // Compact (2026-09-24): a work log is its summary, at most 400 characters,
  // with who, when, which lanes and which loops; a job and a card are the
  // fields North Star decides on. The source's longer shapes answered in 82 KB.
  const logs = cx.map((r) => { const f = r.fields || {}; return {
    codex_id: f['Codex Entry ID'] || f['Submission ID'] || '',
    builder: f['Builder Name'] || '',
    date: f['Processed At'] || f['Timestamp'] || r.created_time || '',
    summary: clip(f['Summary'] || f['Session Description'], 400),
    lanes_touched: clip(f['Lanes Touched'], 160),
    loops_closed: clip(f['Loops Closed'], 160),
    loops_advanced: clip(f['Loops Advanced'], 160),
    jason_status: f['Jason Status'] || '',
  }; });

  // `r.lane_id` is read first as the source reads it; the lookup row carries no
  // such column, so — as through the HTTP route — the field is what answers.
  const jobs = rt.map((r) => { const f = r.fields || {}; const row = r as mirror.LookupRow & { lane_id?: string | null }; return {
    lane_id: row.lane_id || f['Lane'] || f['lane_id'] || '',
    job_id: f['Job ID'] || r.natural_id || '',
    status: f['Status'] || f['status'] || '',
    question: clip(f['Question'] || f['question'], 200),
    outcome: clip(f['Outcome'] || f['outcome'], 150),
    updated_at: r.updated_at,
  }; });

  const cards = cc.map((r) => { const f = r.fields || {}; return {
    lane_id: f.lane_id || '', card_id: f.card_id || '', title: clip(f.opportunity_title, 120),
    readiness_state: f.readiness_state || '', next_action: clip(f.next_action, 200),
    missing_research_count: f.missing_research_count ?? null, confidence: f.confidence || '',
  }; });

  const forLane = (x: { lane_id: unknown }) => !lane || String(x.lane_id || '') === lane;
  const lanesSeen = [...new Set([...cards.map((c) => c.lane_id), ...jobs.map((j) => j.lane_id)].filter(Boolean).map(String))].sort();
  const laneCards = cards.filter(forLane);
  const laneJobs = jobs.filter(forLane);
  const recentLogs = lane ? logs.slice(0, 15) : logs.slice(0, 25);

  return {
    ok: true,
    mode: lane ? 'single_lane' : 'global',
    lane_id: lane || null,
    no_data: laneCards.length + laneJobs.length === 0 && recentLogs.length === 0,
    source_note: 'Engine database via the dashboard, read live. Work logs are the newest first and are not filtered by lane -- read lanes_touched and lane_states_changed yourself. Research jobs and cards are filtered to lane_id when one was given.',
    lanes_seen: lanesSeen,
    recent_work_logs: recentLogs,
    research_jobs: laneJobs.slice(0, 60),
    research_jobs_total: laneJobs.length,
    commercial_cards: laneCards.slice(0, 40),
    commercial_cards_total: laneCards.length,
  };
}

export const getPriorityEvidenceTool: ToolDefinition = {
  name: 'get_priority_evidence',
  description:
    'What North Star weighs after Slack, from the engine database: the newest Codex work logs (25 with no lane, 15 with one — never lane-filtered; read lanes_touched and lane_states_changed), Research Twin jobs (at most 60, of the newest 300) and commercial cards (at most 40, of the newest 300), the last two filtered to lane_id when one is given. Compact: a work log is its summary (≤400 chars) with builder, date, lanes and loops; a job is {job_id, lane_id, status, question, outcome}; a card is {card_id, lane_id, title, readiness_state, next_action, missing_research_count, confidence}. Held to max_chars (20,000 by default); a truncated answer says so in note — do not call again with the same arguments; narrow with lane_id. Returns mode, lane_id, no_data, source_note, lanes_seen, recent_work_logs, research_jobs + research_jobs_total, commercial_cards + commercial_cards_total.',
  inputSchema: {
    type: 'object',
    properties: {
      lane_id: { type: 'string', description: 'Optional, e.g. LANE-VFARM-ZONE_MONITORING_SAAS. Exact and case-sensitive; take it from lanes_seen. An id no card or job carries is refused with error unknown_lane_id, close_matches and the full lanes_seen — never an empty answer.' },
      ...MAX_CHARS_ARG,
    },
    additionalProperties: false,
  },
  annotations: { ...READS_DB, title: 'North Star’s priority evidence' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const read = await getPriorityEvidence(args);
    if (read.ok === false) {
      await logRead('get_priority_evidence', 'priority_evidence', deps, `refused unknown lane ${String(read.lane_id)} (${(read.close_matches as unknown[]).length} close, ${(read.lanes_seen as unknown[]).length} known)`, t0);
      return read;
    }
    const out = fitToBudget(read, ['recent_work_logs', 'research_jobs', 'commercial_cards'], maxCharsOf(args), 'lane_id', null);
    await logRead('get_priority_evidence', 'priority_evidence', deps, `${out.lane_id ? `lane ${String(out.lane_id)} ` : ''}→ ${(out.recent_work_logs as unknown[]).length} logs, ${(out.research_jobs as unknown[]).length} of ${String(out.research_jobs_total)} jobs, ${(out.commercial_cards as unknown[]).length} of ${String(out.commercial_cards_total)} cards, ${String(out.result_chars)} chars`, t0);
    return out;
  },
};

export const NORTH_STAR_TOOLS: ToolDefinition[] = [readSlackTool, readOpenLoopsTool, getPriorityEvidenceTool];
