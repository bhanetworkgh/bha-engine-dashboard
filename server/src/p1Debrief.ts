/**
 * The missed P1 debrief detector (30 Dec 2026, Destiny; LOOP-1798495018243-LRS9, spec EV-1798532796200-2YVX; SOP
 * 0b2bb4c3 sections 6 and 7, Jason, 28 Dec 2026).
 *
 * After 00:30 UTC it judges the UTC day before: which watched loops had their owner or date moved, and whether a
 * person posted a debrief that day, in a shared channel, with all five fields and naming the loop. A moved loop with
 * none gets one "P1 debrief missing" line on its decision_log. The end of day report says what was found.
 *
 * It never writes a miss on a partial read: if any channel cannot be read, or a read is cut short, the day is "could
 * not check", said once in the engine alerts channel, and tried again. A day with nothing moved needs no Slack read.
 */
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import { appendTo } from './mcp/writeTools';
import { parseThreadRef, PEOPLE } from './mcp/northStarTools';
import { query } from './pg';
import * as slack from './slack';
import * as timers from './timers';

type Row = Record<string, unknown>;

/** The watched loops (SOP section 6's areas that have loop ids). Changing this list is a logged change. */
export const WATCHED: ReadonlyArray<{ loop: string; area: string }> = [
  { loop: 'LOOP-1797968491655-MX6S', area: 'safety' },
  { loop: 'LOOP-1795726507423-940Q', area: 'safety' },
  { loop: 'LOOP-1798115749370-PKU3', area: 'Stage 1' },
  { loop: 'LOOP-1797278233274-IIPH', area: 'WOW media' },
  { loop: 'LOOP-1796418519785-ZCHA', area: 'WOW media' },
  { loop: 'LOOP-1794976138115-3SOV', area: 'buyer flow' },
  { loop: 'LOOP-1796999749131-8KZ0', area: "Jason's attach list" },
  { loop: 'LOOP-1797709337408-W7H3', area: 'buyer flow' },
];

export const RULE = {
  sop: '0b2bb4c3',
  /** The first full day under the rule. Nothing is judged for a miss before it. */
  since: '2026-12-29',
  /** The day is judged from this many minutes past midnight UTC. */
  after_minutes: 30,
  every_minutes: 10,
  /** A debrief posted as a reply is found when its thread started this many days back, or is the loop's own source thread. */
  thread_lookback_days: 30,
  max_pages: 50,
} as const;

const DAY = 86_400_000;
const CTX = { endpoint: 'timer:p1_debrief', method: 'TIMER', key_label: 'in-process' };

export const dayStart = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);
export const dayBefore = (now: Date): string => new Date(now.getTime() - DAY).toISOString().slice(0, 10);
export function isDay(day: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(dayStart(day)) && new Date(dayStart(day)).toISOString().startsWith(day);
}
const short = (loop: string) => loop.slice(-4);
const nameOf = (v: string) => PEOPLE[v] ?? v;

/* ------------------------------------------------------------------ what moved */

/** One change to a watched value, oldest first. */
export interface Change { loop: string; field: string; from: unknown; to: unknown }
export interface Moved { loop: string; moves: string[] }

const val = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v.trim() : JSON.stringify(v));

/** A milestone target as words: a date, or a window. */
export function targetWords(t: unknown): string {
  if (!t || typeof t !== 'object') return val(t);
  const o = t as Row;
  return o.kind === 'window' ? `${val(o.from)} to ${val(o.to)}` : val(o.date);
}

/**
 * Pure. The loops whose owner or date is different at the end of the day from what it was at its start. `changes` are
 * in the order they happened; a value changed and changed back is not a move.
 */
export function netMoves(changes: Change[]): Moved[] {
  const net = new Map<string, { loop: string; field: string; from: string; to: string }>();
  for (const c of changes) {
    const key = `${c.loop}|${c.field}`;
    const held = net.get(key);
    if (held) held.to = val(c.to);
    else net.set(key, { loop: c.loop, field: c.field, from: val(c.from), to: val(c.to) });
  }
  const out = new Map<string, string[]>();
  for (const n of net.values()) {
    if (n.from === n.to) continue;
    const who = /owner|Assignee|working_builder/.test(n.field);
    const words = `${n.field} ${n.from ? (who ? nameOf(n.from) : n.from) : 'none'} to ${n.to ? (who ? nameOf(n.to) : n.to) : 'none'}`;
    out.set(n.loop, [...(out.get(n.loop) ?? []), words]);
  }
  return WATCHED.filter((w) => out.has(w.loop)).map((w) => ({ loop: w.loop, moves: out.get(w.loop)! }));
}

const LOOP_FIELDS: Record<string, string> = { 'Assignee Slack User ID': 'Assignee', working_builder: 'working_builder', 'Due Date': 'Due Date' };

async function changesOn(day: string): Promise<Change[]> {
  const from = new Date(dayStart(day)).toISOString();
  const to = new Date(dayStart(day) + DAY).toISOString();
  const loops = WATCHED.map((w) => w.loop);
  const out: Change[] = [];
  const h = await query<{ natural_id: string; changed_keys: string[]; before_fields: Row; after_values: Row | null }>(
    `SELECT natural_id, changed_keys, before_fields, after_values FROM engine_record_history
      WHERE table_name = 'engine_loops' AND op = 'update' AND natural_id = ANY($1::text[]) AND changed_at >= $2 AND changed_at < $3 AND changed_keys && $4::text[]
      ORDER BY changed_at, id`,
    [loops, from, to, Object.keys(LOOP_FIELDS)],
  );
  for (const r of h.rows) {
    for (const k of r.changed_keys.filter((x) => x in LOOP_FIELDS)) out.push({ loop: r.natural_id, field: LOOP_FIELDS[k], from: r.before_fields[k], to: r.after_values?.[k] });
  }
  const m = await query<{ milestone_id: string; linked_loops: string[]; change: string; from_value: unknown; to_value: unknown }>(
    `SELECT h.milestone_id, m.linked_loops, h.change, h.from_value, h.to_value FROM engine_milestone_history h JOIN engine_milestones m USING (milestone_id)
      WHERE h.change IN ('target', 'owner') AND m.linked_loops && $1::text[] AND h.at >= $2 AND h.at < $3 ORDER BY h.id`,
    [loops, from, to],
  );
  for (const r of m.rows) {
    for (const loop of r.linked_loops.filter((l) => loops.includes(l))) {
      const words = r.change === 'target' ? targetWords : (v: unknown) => v;
      out.push({ loop, field: `milestone ${r.milestone_id} ${r.change}`, from: words(r.from_value), to: words(r.to_value) });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ what counts as a debrief */

export interface Message { channel: string; ts: string; user?: string; subtype?: string; text?: string }

const LABELS: ReadonlyArray<[string, string]> = [
  ['Discussed', 'discussed'],
  ['Agreed', 'agreed'],
  ['Owners / Next steps', 'owners\\s*/\\s*next\\s*steps'],
  ['Dates / Deadlines', 'dates\\s*/\\s*deadlines'],
  ['Loop ids', 'loop\\s*ids?'],
];

/** Pure. The labels a message is missing. A label starts its line and is followed by a colon or the line's end. */
export function missingLabels(text: string): string[] {
  return LABELS.filter(([, re]) => !new RegExp(`^[\\s>*_~•\\-–\\d.)(]*${re}[*_~\\s]*?(?::|$)`, 'im').test(text)).map(([name]) => name);
}

export function namesLoop(text: string, loop: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])(?:${loop}|${short(loop)})(?![A-Za-z0-9])`, 'i').test(text);
}

/** Pure. The first message that is a debrief for this loop on this day: a person's, that day, all five fields, naming it. */
export function debriefFor(loop: string, day: string, messages: Message[], people: ReadonlySet<string>): Message | null {
  const from = dayStart(day) / 1000;
  return (
    messages.find((m) => {
      const ts = Number(m.ts);
      const text = String(m.text ?? '');
      return ts >= from && ts < from + DAY / 1000 && !m.channel.startsWith('D') && m.subtype !== 'bot_message' && !!m.user && people.has(m.user) && !missingLabels(text).length && namesLoop(text, loop);
    }) ?? null
  );
}

async function people(): Promise<Set<string>> {
  const r = await query<{ id: string }>(`SELECT fields->>'user_id' AS id FROM engine_builder_profiles WHERE coalesce(fields->>'user_id','') <> ''`);
  return new Set([...Object.keys(PEOPLE), ...r.rows.map((x) => x.id)]);
}

/* ------------------------------------------------------------------ Slack */

export type Reader = (day: string, loops: string[]) => Promise<{ ok: true; messages: Message[]; channels: number } | { ok: false; reason: string }>;

async function call(tok: string, method: string, params: Record<string, string | number | boolean>): Promise<Row> {
  for (let i = 0; ; i++) {
    try {
      const r = await slack.webApi(tok, method, params);
      if (r.ok === false) throw new Error(`${method} refused: ${String(r.error)}`);
      return r;
    } catch (e) {
      if (!(e instanceof slack.SlackRateLimited) || i >= 4 || e.retryAfter > 90) throw e;
      await new Promise((done) => setTimeout(done, e.retryAfter * 1000));
    }
  }
}

/** Every page of a Slack list, or a throw: a list that still has more after max_pages is cut short, never used. */
async function pages(tok: string, method: string, params: Record<string, string | number | boolean>, key: string): Promise<Row[]> {
  const out: Row[] = [];
  let cursor = '';
  for (let i = 0; i < RULE.max_pages; i++) {
    const r = await call(tok, method, cursor ? { ...params, cursor } : params);
    out.push(...((r[key] as Row[]) ?? []));
    cursor = String((r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? '');
    if (!cursor) return out;
  }
  throw new Error(`${method} was cut short after ${RULE.max_pages} pages`);
}

/** Every message of the day in every shared channel North Star's bot is in, never a DM, replies included. */
export const readSlackDay: Reader = async (day, loops) => {
  const tok = slack.northStarToken();
  if (!tok) return { ok: false, reason: `${slack.NS_TOKEN_VAR} is not set, so Slack cannot be read` };
  const from = dayStart(day) / 1000;
  const to = from + DAY / 1000;
  const messages: Message[] = [];
  let where = 'the channel list';
  try {
    const channels = (await pages(tok, 'users.conversations', { types: 'public_channel,private_channel', exclude_archived: true, limit: 200 }, 'channels')).filter((c) => !c.is_im && !c.is_mpim);
    if (!channels.length) return { ok: false, reason: 'the bot is in no channel' };
    const threads = new Map<string, { channel: string; ts: string }>();
    for (const c of channels) {
      const id = String(c.id);
      where = `#${String(c.name ?? id)}`;
      const top = await pages(tok, 'conversations.history', { channel: id, oldest: from - (RULE.thread_lookback_days * DAY) / 1000, latest: to, limit: 200 }, 'messages');
      for (const m of top) {
        if (Number(m.ts) >= from) messages.push({ ...(m as unknown as Message), channel: id });
        if (Number(m.reply_count) > 0 && Number(m.latest_reply) >= from) threads.set(`${id}:${String(m.ts)}`, { channel: id, ts: String(m.ts) });
      }
    }
    // A debrief is often posted in the loop's own thread, which may be older than the lookback.
    const src = await query<{ link: string | null }>(`SELECT fields->>'Source Link' AS link FROM engine_loops WHERE natural_id = ANY($1::text[])`, [loops]);
    const member = new Set(channels.map((c) => String(c.id)));
    for (const s of src.rows) {
      const at = parseThreadRef(s.link);
      if (at && member.has(at.channel)) threads.set(`${at.channel}:${at.ts}`, at);
    }
    for (const t of threads.values()) {
      where = `a thread in ${t.channel}`;
      const replies = await pages(tok, 'conversations.replies', { channel: t.channel, ts: t.ts, oldest: from, latest: to, limit: 200 }, 'messages');
      for (const m of replies) messages.push({ ...(m as unknown as Message), channel: t.channel });
    }
    return { ok: true, messages, channels: channels.length };
  } catch (e) {
    return { ok: false, reason: `${where} could not be read: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
  }
};

/* ------------------------------------------------------------------ one day */

export interface Judged {
  ok: boolean;
  day: string;
  dry_run: boolean;
  moved: Moved[];
  found: Array<{ loop: string; channel: string; ts: string }>;
  missing: Moved[];
  /** Misses written by this pass; a rerun writes none. */
  written: string[];
  channels_read: number;
  already?: boolean;
  reason?: string;
}

export function missLine(runDay: string, day: string, m: Moved): string {
  return `${runDay} (engine): P1 debrief missing for ${day}. ${m.moves.join('; ')}. No shared-channel message that day had all five debrief fields and named this loop (SOP ${RULE.sop} sections 6-7).`;
}

async function writeMiss(day: string, m: Moved, now: Date): Promise<boolean> {
  const key = `p1_debrief_missing:${day}:${m.loop}`;
  const claim = await engineEvents.record({ event_type: 'p1_debrief_missing', subject_id: m.loop, lane: 'ENGINE', actor: 'p1-debrief', detail: { day, moves: m.moves }, dedupe_key: key });
  if (!claim.recorded) return false;
  try {
    const r = await query<{ id: string; fields: Row }>(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [m.loop]);
    const row = r.rows[0];
    if (!row) throw new Error(`${m.loop} is not held`);
    const next = appendTo(row.fields.decision_log, [missLine(now.toISOString().slice(0, 10), day, m)]);
    if (!next.ok) throw new Error(next.message);
    await engineWrite.patchRecord('loops', row.id, { decision_log: next.value }, { ...CTX, t0: Date.now() }, m.loop);
    return true;
  } catch (e) {
    await query(`DELETE FROM engine_events WHERE dedupe_key = $1`, [key]);
    throw e;
  }
}

/** Said once a day in the engine alerts channel. Never throws: the failure it reports must still be returned. */
async function alertUnchecked(day: string, reason: string): Promise<void> {
  try {
    const claim = await engineEvents.record({ event_type: 'p1_debrief_unchecked', subject_id: day, lane: 'ENGINE', actor: 'p1-debrief', detail: { reason }, dedupe_key: `p1_debrief_unchecked:${day}` });
    if (!claim.recorded) return;
    const channel = process.env.QUOTA_ALERT_CHANNEL?.trim();
    const res = channel ? await slack.botCall('chat.postMessage', { channel, text: `P1 debrief check: could not check ${day}. ${reason}. No miss was written. It is tried again every ${RULE.every_minutes} minutes.`, unfurl_links: false }) : { ok: false, error: 'QUOTA_ALERT_CHANNEL is not set' };
    if (!res.ok) console.error(`[p1-debrief] could-not-check alert for ${day} not posted (${res.error}): ${reason}`);
  } catch (e) {
    console.error(`[p1-debrief] could-not-check alert for ${day} failed: ${e instanceof Error ? e.message : String(e)} (${reason})`);
  }
}

/**
 * Judge one UTC day. A dry run reads and lists, and writes nothing at all. A real pass is refused for a day not over or
 * before the rule; once a day is judged it is not judged again.
 */
export async function check(day: string, opts: { dry_run: boolean; now?: Date; reader?: Reader }): Promise<Judged> {
  const now = opts.now ?? new Date();
  const empty: Judged = { ok: false, day, dry_run: opts.dry_run, moved: [], found: [], missing: [], written: [], channels_read: 0 };
  if (!isDay(day)) return { ...empty, reason: 'day must be YYYY-MM-DD' };
  if (!opts.dry_run) {
    if (day < RULE.since) return { ...empty, reason: `nothing is written for a day before ${RULE.since}, when the rule started` };
    if (dayStart(day) + DAY > now.getTime()) return { ...empty, reason: `${day} is not over yet (UTC)` };
    const done = await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [`p1_debrief_checked:${day}`]);
    if (done.rows.length) return { ...empty, ok: true, already: true };
  }
  let out = empty;
  try {
    const moved = netMoves(await changesOn(day));
    out = { ...out, moved };
    if (moved.length) {
      const read = await (opts.reader ?? readSlackDay)(day, moved.map((m) => m.loop));
      if (!read.ok) {
        if (!opts.dry_run) await alertUnchecked(day, read.reason);
        return { ...out, reason: read.reason };
      }
      const who = await people();
      out.channels_read = read.channels;
      for (const m of moved) {
        const d = debriefFor(m.loop, day, read.messages, who);
        if (d) out.found.push({ loop: m.loop, channel: d.channel, ts: d.ts });
        else out.missing.push(m);
      }
    }
    out.ok = true;
    if (opts.dry_run) return out;
    for (const m of out.missing) if (await writeMiss(day, m, now)) out.written.push(m.loop);
    await engineEvents.record({ event_type: 'p1_debrief_checked', subject_id: day, lane: 'ENGINE', actor: 'p1-debrief', detail: { moved: out.moved, found: out.found, missing: out.missing, channels_read: out.channels_read }, dedupe_key: `p1_debrief_checked:${day}` });
    return out;
  } catch (e) {
    const reason = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    console.error(`[p1-debrief] ${day} not judged: ${reason}`);
    if (!opts.dry_run) await alertUnchecked(day, reason);
    return { ...out, ok: false, reason };
  }
}

/* ------------------------------------------------------------------ the daily summary */

/** The end of day report's lines for the day before `now` (UTC), or null before the rule started. */
export async function summary(now = new Date()): Promise<string[] | null> {
  const day = dayBefore(now);
  if (day < RULE.since) return null;
  try {
    const r = await query<{ event_type: string; detail: { missing?: Moved[]; reason?: string } }>(
      `SELECT event_type, detail FROM engine_events WHERE dedupe_key IN ($1, $2)`,
      [`p1_debrief_checked:${day}`, `p1_debrief_unchecked:${day}`],
    );
    return summaryLines(day, r.rows);
  } catch (e) {
    return [`P1 debrief check: could not check ${day}, ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`];
  }
}

/** Pure. A judged day wins over an earlier failed try. */
export function summaryLines(day: string, events: Array<{ event_type: string; detail: { missing?: Moved[]; reason?: string } }>): string[] {
  const done = events.find((e) => e.event_type === 'p1_debrief_checked');
  if (done) {
    const missing = done.detail.missing ?? [];
    if (!missing.length) return [`P1 debrief missing: none (${day} UTC)`];
    return [`P1 debrief missing: ${missing.length} (${day} UTC)`, ...missing.map((m) => `${short(m.loop)}: ${m.moves.join('; ')}`)];
  }
  const failed = events.find((e) => e.event_type === 'p1_debrief_unchecked');
  return [`P1 debrief check: could not check ${day}, ${failed?.detail.reason ?? 'the check has not run'}`];
}

/* ------------------------------------------------------------------ timer */

let started = false;
let busy = false;

export function startSweeping(): void {
  if (started) return;
  started = true;
  const tick = () => {
    timers.beat('p1 debrief check');
    const now = new Date();
    if (busy || now.getTime() - dayStart(now.toISOString().slice(0, 10)) < RULE.after_minutes * 60_000 || dayBefore(now) < RULE.since) return;
    busy = true;
    check(dayBefore(now), { dry_run: false, now })
      .then((r) => { if (!r.already && r.ok) console.log(`[p1-debrief] ${r.day}: ${r.moved.length} moved, ${r.missing.length} missing`); })
      .catch((e) => console.error(`[p1-debrief] pass failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  };
  setTimeout(tick, 120_000).unref();
  timers.every(tick, RULE.every_minutes * 60_000).unref();
}
