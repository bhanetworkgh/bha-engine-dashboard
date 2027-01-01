/**
 * The engine-doctrine posting guard (31 Dec 2026, Destiny; Jason in C0C24D5PZQE 1798623819.582959, replies of
 * 17:51, 18:00 and 18:08 CET; Genie's design in the same thread).
 *
 * A person's message in a watched channel that defines or changes engine behaviour, or gives an ON/OFF control, is
 * meant to open with @Genie. When it does not, this writes one append-only ENGINE_POSTING_VIOLATION, posts one
 * reminder in the thread with the doctrine lines and the message link, and keeps those lines for Genie to read
 * (read_posting_violations). No penalty and no pay effect.
 *
 * The classifier is rules in code, not a model: it can be read, tested and argued with. Every stored message has one
 * routing decision: wake (clear instruction), hold (unsure, left for a person) or silent (a quote, a report).
 * Waking Genie is behind POSTING_GUARD_WAKE=on and is off until Jason has reviewed the first logs.
 */
import * as engineEvents from './engineEvents';
import { postAsGenie } from './genieSlack';
import { query } from './pg';
import * as slack from './slack';
import * as timers from './timers';

export const GENIE_ID = 'U0ADAEB9JTH';
export const VIOLATION = 'ENGINE_POSTING_VIOLATION';
export const REVIEW = 'REVIEW_NEEDED';
export const NOT_FLAGGED = 'NOT_FLAGGED';
const MIGRATION_ID = 274;

export const RULE = {
  channels: ['C0ASMPYQLG3', 'C0C24D5PZQE'],
  every_minutes: 2,
  /** A reply is found when its thread started this many days back. */
  thread_lookback_days: 30,
  max_pages: 15,
  span_chars: 900,
} as const;

export const channels = (): string[] => (process.env.POSTING_GUARD_CHANNELS?.trim() || RULE.channels.join(',')).split(',').map((c) => c.trim()).filter(Boolean);
export const wakeOn = (): boolean => process.env.POSTING_GUARD_WAKE?.trim().toLowerCase() === 'on';

/* ------------------------------------------------------------------ the classifier (pure) */

const COMPONENT = /\b(pay[\s-]?holds?|writer|evaluators?|guards?|safety rails?|doctrine|close (?:rule|check)s?|closure (?:rule|check|bar)s?|gate (?:check|rule)s?|intent (?:guard|check)|autonomy|SOPs?|engine|posting (?:rule|standard)|routing rules?|dashboard (?:behaviou?r|rule)|(?:all|every|any) (?:P1 )?(?:loops?|watch(?:es)?))\b/i;
const DIRECTIVE = /\b(lock (?:this|in|it)|new (?:rule|doctrine|standard)|from now|going forward|for (?:all )?future|must|never|always|do not|don['’]t|no longer|is now (?:doctrine|the rule)|make (?:it|this) (?:a |the )?rule|change (?:the|how)|should (?:not |never |always )?(?:refuse|block|release|alert|hold|skip|treat|close|post|wake|write)|(?:turn|switch)(?:s|ed|ing)? (?:[\w -]{0,30}?\b)?(?:on|off)|enable|disable)\b/i;
const WEAK = /\b(should|needs? to|will|propose[sd]?)\b/i;
const TOGGLE = /\b[A-Z]{2,}(?: [A-Z]{2,})* (?:WRITER|GUARD|MODE|SWITCH) (?:ON|OFF)\b/;
const REPORT = /\b(was|were|is live|are live|has been|have been|shipped|deployed|merged|already)\b/i;

export interface Message { text?: unknown; user?: unknown; bot_id?: unknown; subtype?: unknown }
export interface Verdict {
  outcome: typeof VIOLATION | typeof REVIEW | typeof NOT_FLAGGED | null;
  decision: 'wake' | 'hold' | 'silent' | null;
  reason: string;
  span: string;
}

const none = (reason: string): Verdict => ({ outcome: null, decision: null, reason, span: '' });
const unescape = (t: string): string => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The message without what it only quotes: code, quoted lines and inline code. */
export function ownWords(text: string): string {
  return unescape(text).replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ').split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
}

/** Genie is primary when it is the first person tagged and the tag sits at the top of the message. */
export function addressedToGenie(text: string): boolean {
  const own = ownWords(text);
  const first = /<@([A-Z0-9]+)(?:\|[^>]*)?>/.exec(own);
  return !!first && first[1] === GENIE_ID && own.slice(0, first.index).trim().length <= 120;
}

export function classify(m: Message): Verdict {
  if (m.bot_id || typeof m.user !== 'string' || !m.user) return none('not_a_person');
  if (m.subtype && !['thread_broadcast', 'file_share'].includes(String(m.subtype))) return none('not_a_message');
  const raw = String(m.text ?? '');
  if (!raw.trim()) return none('empty');
  if (addressedToGenie(raw)) return none('addressed');
  const own = ownWords(raw);
  const sentences = own.split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const clear: string[] = [];
  const unsure: string[] = [];
  for (const s of sentences) {
    const component = COMPONENT.test(s);
    if (TOGGLE.test(s) || (component && DIRECTIVE.test(s))) clear.push(s);
    else if (component && WEAK.test(s) && !REPORT.test(s)) unsure.push(s);
  }
  // "Genie, hold the writer" typed as a name, not a tag: a direct instruction that would not wake it.
  if (/^[\s*_]*genie\s*[,:]\s*\S/i.test(own) && !own.includes(`<@${GENIE_ID}`)) clear.unshift(sentences[0]);
  const span = (lines: string[]) => [...new Set(lines)].join('\n').slice(0, RULE.span_chars);
  if (clear.length) return { outcome: VIOLATION, decision: 'wake', reason: 'clear_instruction_without_genie_first', span: span(clear) };
  if (unsure.length) return { outcome: REVIEW, decision: 'hold', reason: 'may_be_doctrine', span: span(unsure) };
  if (COMPONENT.test(unescape(raw)) || /\bgenie\b/i.test(unescape(raw))) return { outcome: NOT_FLAGGED, decision: 'silent', reason: 'report_quote_or_history', span: '' };
  return none('not_engine_content');
}

export const permalink = (channel: string, ts: string, thread?: string | null): string =>
  `https://bayshorizonnetwork.slack.com/archives/${channel}/p${ts.replace('.', '')}${thread && thread !== ts ? `?thread_ts=${thread}&cid=${channel}` : ''}`;

export function reminderText(author: string, span: string, link: string): string {
  const quoted = span.split('\n').map((l) => `> ${l.replace(/<@([A-Z0-9]+)(\|[^>]*)?>/g, '@$1')}`).join('\n');
  return `<@${author}> posting standard: engine doctrine and control instructions open with <@${GENIE_ID}>. This one did not, so it is logged and kept for Genie, with no penalty:\n${quoted}\n<${link}|The message>`;
}

/* ------------------------------------------------------------------ the sweep */

type Row = Record<string, unknown>;

export interface Deps {
  history: (channel: string, oldest: string) => Promise<{ ok: true; messages: Row[] } | { ok: false; error: string }>;
  replies: (channel: string, thread: string, oldest: string) => Promise<{ ok: true; messages: Row[] } | { ok: false; error: string }>;
  remind: (channel: string, thread: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  wake: (channel: string, thread: string, author: string, question: string) => Promise<{ ok: boolean; error?: string }>;
  now?: () => number;
}

export async function pages(method: string, args: Record<string, unknown>): Promise<{ ok: true; messages: Row[] } | { ok: false; error: string }> {
  const messages: Row[] = [];
  let cursor = '';
  for (let page = 0; page < RULE.max_pages; page++) {
    const r = await slack.botCall(method, { ...args, limit: 200, cursor }, 'form');
    if (!r.ok) return { ok: false, error: `${method}: ${String(r.error)}` };
    messages.push(...((r.messages as Row[] | undefined) ?? []));
    cursor = String((r.response_metadata as Row | undefined)?.next_cursor ?? '');
    if (!cursor) return { ok: true, messages };
  }
  // A short read is never treated as a whole one: the cursor stays where it was.
  return { ok: false, error: `${method}: more than ${RULE.max_pages} pages` };
}

const live: Deps = {
  history: (channel, oldest) => pages('conversations.history', { channel, oldest }),
  replies: (channel, thread, oldest) => pages('conversations.replies', { channel, ts: thread, oldest }),
  remind: async (channel, thread, text) => {
    const r = await slack.botCall('chat.postMessage', { channel, thread_ts: thread, text, unfurl_links: false, unfurl_media: false });
    if (r.ok) return { ok: true };
    const g = await postAsGenie(channel, text, [{ type: 'section', text: { type: 'mrkdwn', text } }], undefined, { thread_ts: thread });
    return g.ok ? { ok: true } : { ok: false, error: `Bays: ${String(r.error)}; ${g.error}` };
  },
  wake: async (channel, thread, author, question) => {
    const key = process.env.DASHBOARD_INBOUND_KEY?.trim();
    if (!key) return { ok: false, error: 'DASHBOARD_INBOUND_KEY is not set' };
    const url = `${(process.env.GENIE_URL || 'https://genie-v3-migration-u82u.onrender.com').replace(/\/+$/, '')}/api/genie/engine-ask`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dashboard-key': key },
        body: JSON.stringify({ body_b64: Buffer.from(JSON.stringify({ channel, thread_ts: thread, asked_by: author, question, from: 'bays', deep: false }), 'utf8').toString('base64') }),
        signal: AbortSignal.timeout(20_000),
      });
      return res.status === 202 ? { ok: true } : { ok: false, error: `Genie answered HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
};

async function getMeta(key: string): Promise<string | null> {
  return (await query<{ value: string }>('SELECT value FROM meta WHERE key = $1', [key])).rows[0]?.value ?? null;
}
async function setMeta(key: string, value: string): Promise<void> {
  await query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
}

/** Nothing posted before the guard existed is judged: no reminder ever lands on history. */
async function liveSince(): Promise<number> {
  const r = await query<{ s: string }>('SELECT extract(epoch FROM applied_at) AS s FROM schema_migrations WHERE id = $1', [MIGRATION_ID]);
  return Number(r.rows[0]?.s ?? Date.now() / 1000);
}

async function handle(deps: Deps, channel: string, m: Row, out: Tally): Promise<void> {
  const v = classify(m);
  if (!v.outcome) return;
  const ts = String(m.ts);
  const thread = String(m.thread_ts ?? m.ts);
  const author = String(m.user);
  const link = permalink(channel, ts, thread);
  const saved = await query(
    `INSERT INTO engine_posting_events (channel, message_ts, thread_ts, author, outcome, routing, reason, span, permalink)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (channel, message_ts) DO NOTHING RETURNING id`,
    [channel, ts, thread, author, v.outcome, v.decision, v.reason, v.span, link]);
  // Held already: one routing decision and one reminder per message.
  if (!saved.rows.length) return;
  if (v.outcome === REVIEW) out.review++;
  if (v.outcome !== VIOLATION) return;
  out.violations++;
  const note = async (type: string, detail: Row) =>
    engineEvents.record({ event_type: type, subject_id: `${channel}/${ts}`, lane: 'GENIE', actor: 'posting_guard', source_ref: link, dedupe_key: `${type}:${channel}:${ts}`, detail });
  const said = await deps.remind(channel, thread, reminderText(author, v.span, link));
  await note(said.ok ? 'posting_guard_reminded' : 'posting_guard_reminder_failed', said.ok ? {} : { error: said.error });
  if (!said.ok) console.error(`[posting-guard] reminder not posted for ${link}: ${said.error}`);
  if (!wakeOn()) return;
  const woke = await deps.wake(channel, thread, author, `Posting guard: this engine instruction was posted without tagging you first (${link}). Take it as read and say in one line what it changes. Do not act on it or write anything.\n\n${v.span}`);
  await note(woke.ok ? 'posting_guard_genie_woken' : 'posting_guard_wake_failed', woke.ok ? {} : { error: woke.error });
  if (!woke.ok) console.error(`[posting-guard] Genie not woken for ${link}: ${woke.error}`);
}

interface Tally { read: number; violations: number; review: number; failed: string[] }

export async function sweep(deps: Deps = live): Promise<Tally> {
  const out: Tally = { read: 0, violations: 0, review: 0, failed: [] };
  const now = (deps.now ?? Date.now)() / 1000;
  const since = await liveSince();
  for (const channel of channels()) {
    const cursor = Number((await getMeta(`posting_guard.cursor.${channel}`)) ?? since);
    const hist = await deps.history(channel, String(Math.min(cursor, now - RULE.thread_lookback_days * 86_400)));
    let error = hist.ok ? '' : hist.error;
    const fresh: Row[] = [];
    if (hist.ok) {
      for (const p of hist.messages) {
        if (Number(p.ts) > cursor) fresh.push(p);
        if (Number(p.latest_reply ?? 0) <= cursor) continue;
        const got = await deps.replies(channel, String(p.ts), String(cursor));
        if (!got.ok) { error = got.error; continue; }
        fresh.push(...got.messages.filter((r) => r.ts !== p.ts && Number(r.ts) > cursor));
      }
    }
    const seen = [...new Map(fresh.map((m) => [String(m.ts), m])).values()].sort((a, b) => Number(a.ts) - Number(b.ts));
    for (const m of seen) await handle(deps, channel, m, out);
    out.read += seen.length;
    if (error) {
      // Nothing is skipped: the cursor waits, and the unique key stops a message being logged twice.
      out.failed.push(`${channel}: ${error}`);
      console.error(`[posting-guard] ${channel} could not be read: ${error}`);
    } else if (seen.length) {
      await setMeta(`posting_guard.cursor.${channel}`, String(seen[seen.length - 1].ts));
    }
    await setMeta(`posting_guard.state.${channel}`, JSON.stringify({ at: new Date(now * 1000).toISOString(), ok: !error, error: error || null }));
  }
  return out;
}

/* ------------------------------------------------------------------ the audit view */

export async function read(limit = 100): Promise<Row> {
  const counts = (await query<Row>(
    `SELECT author, count(*) FILTER (WHERE outcome = $1)::int AS violations, count(*) FILTER (WHERE outcome = $2)::int AS review_needed,
            count(*) FILTER (WHERE outcome = $1 AND at > now() - interval '7 days')::int AS violations_7d
       FROM engine_posting_events WHERE outcome <> $3 GROUP BY author ORDER BY violations DESC, review_needed DESC, author`,
    [VIOLATION, REVIEW, NOT_FLAGGED])).rows;
  const names = new Map((await query<{ id: string; name: string }>(`SELECT fields->>'user_id' AS id, fields->>'name' AS name FROM engine_builder_profiles`)).rows.map((r) => [r.id, r.name]));
  const known: Record<string, string> = { U0AEW3TBYH1: 'Destiny', U0A9V97949F: 'Jason' };
  const nameOf = (id: unknown) => known[String(id)] ?? names.get(String(id)) ?? String(id);
  const events = (await query<Row>(
    `SELECT id::int AS id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, channel, author, outcome, routing, reason, span, permalink
       FROM engine_posting_events WHERE outcome <> $1 ORDER BY id DESC LIMIT $2`, [NOT_FLAGGED, Math.min(Math.max(limit, 1), 200)])).rows;
  const state = [];
  for (const channel of channels()) {
    const s = await getMeta(`posting_guard.state.${channel}`);
    state.push({ channel, ...(s ? (JSON.parse(s) as Row) : { at: null, ok: null, error: null }) });
  }
  const silent = (await query<{ n: number }>('SELECT count(*)::int AS n FROM engine_posting_events WHERE outcome = $1', [NOT_FLAGGED])).rows[0]?.n ?? 0;
  return { wake: wakeOn() ? 'on' : 'off', channels: state, counts: counts.map((c) => ({ ...c, name: nameOf(c.author) })), events: events.map((e) => ({ ...e, name: nameOf(e.author) })), not_flagged: silent };
}

export function startSweeping(): void {
  let running = false;
  timers.every(() => {
    if (running) return;
    running = true;
    timers.beat('posting guard');
    void sweep()
      .catch((e) => console.error(`[posting-guard] sweep failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { running = false; });
  }, RULE.every_minutes * 60_000);
}
