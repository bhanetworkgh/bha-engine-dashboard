/**
 * Order-to-watch (1 Jan 2027, Destiny; Jason accepted the spec in C0ASMPYQLG3 1798813236.724589; Genie Builder
 * gate BG-1798752631764-PSNS). A new post by Jason or Destiny that gives one tagged person a date on a loop adds a
 * dated checkpoint to that loop's open watch, or opens one, sets the loop In Progress and answers in the thread
 * with the watch id. A missing part gets one question and creates nothing.
 *
 * What counts as an order is rules in code, read line by line: a line that tags the owner and carries "by <date>"
 * (the line starts with the tag, says DECISION, or sits under an "Orders" heading) or "New date / New test date /
 * New need-by <date>". Quoted text is never read, and nothing posted before this went live is judged.
 *
 * The checkpoint keeps the normal watch reminders. A reply never closes a watch, and no penalty rule changes here.
 */
import * as decisionWatch from './decisionWatch';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import { postAsGenie } from './genieSlack';
import { query } from './pg';
import * as statusCorrection from './statusCorrection';
import { GENIE_ID, ownWords, pages, permalink } from './postingGuard';
import * as slack from './slack';
import * as timers from './timers';
import { appendTo } from './mcp/writeTools';
import type { Checkpoint } from './watchCheckpoints';

export const RULE = {
  /** #bha-coordination, Kavin's workflow log, #bha-pay-reviews, Jegan's. */
  channels: ['C0ASMPYQLG3', 'C0BN30RU3UK', 'C0C24D5PZQE', 'C0AFEAEHWR2'],
  every_minutes: 2,
  thread_lookback_days: 30,
} as const;

export const channels = (): string[] => (process.env.ORDER_WATCH_CHANNELS?.trim() || RULE.channels.join(',')).split(',').map((c) => c.trim()).filter(Boolean);
const off = (): boolean => process.env.ORDER_WATCH?.trim().toLowerCase() === 'off';

/* ------------------------------------------------------------------ reading an order (pure) */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LEAD = '(new (?:test |need-by )?date(?: is)?:?|new need-by(?: is)?:?|now due(?: by| on)?|by)';
const DAY = '(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\\s+)?';
const DATE = `${DAY}(\\d{1,2})\\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:\\s+(20\\d\\d))?`;
const TIME = '(\\d{1,2}(?:[:.]\\d\\d(?:\\s*[AP]M)?|\\s*[AP]M))';
const ZONE = '(IST|UTC|CET|WAT|ET|Lagos(?: time)?)';
const DATE_THEN_TIME = new RegExp(`\\b${LEAD}\\s+${DATE}(?:,?\\s*(?:at\\s+)?${TIME})?(?:\\s*\\b${ZONE}\\b)?`, 'gi');
const TIME_THEN_DATE = new RegExp(`\\b${LEAD}\\s+${TIME}(?:\\s*\\b${ZONE}\\b)?,?\\s+(?:on\\s+)?${DATE}`, 'gi');

interface Phrase { index: number; end: number; isNew: boolean; day: number; month: number; year: number | null; time: string | null; zone: string | null }

function phrases(line: string): Phrase[] {
  const out: Phrase[] = [];
  const add = (m: RegExpMatchArray, day: string, month: string, year: string | undefined, time: string | undefined, zone: string | undefined) =>
    out.push({ index: m.index as number, end: (m.index as number) + m[0].length, isNew: /^new\b/i.test(m[1]), day: Number(day), month: MONTHS.indexOf(month.slice(0, 3).toLowerCase()), year: year ? Number(year) : null, time: time ?? null, zone: zone ?? null });
  for (const m of line.matchAll(DATE_THEN_TIME)) add(m, m[2], m[3], m[4], m[5], m[6]);
  for (const m of line.matchAll(TIME_THEN_DATE)) add(m, m[4], m[5], m[6], m[2], m[3]);
  out.sort((a, b) => a.index - b.index);
  // "cannot run by Sat 2 Jan. New date: Wed 6 Jan": the new date is the order.
  return out.some((p) => p.isNew) ? out.filter((p) => p.isNew) : out;
}

function offsetMinutes(zone: string, month: number): number {
  const z = zone.toUpperCase();
  if (z === 'IST') return 330;
  if (z === 'UTC') return 0;
  if (z === 'ET') return month >= 2 && month <= 9 ? -240 : -300;
  return 60;
}

function dueIso(p: Phrase, posted: Date): string | null {
  const t = /^(\d{1,2})(?:[:.](\d\d))?\s*([AP]M)?$/i.exec(p.time ?? '');
  if (!t || !p.zone) return null;
  let hour = Number(t[1]);
  if (t[3]) hour = (hour % 12) + (t[3].toUpperCase() === 'PM' ? 12 : 0);
  let year = p.year ?? posted.getUTCFullYear();
  if (!p.year && Date.UTC(year, p.month, p.day) < posted.getTime() - 180 * 86_400_000) year++;
  return new Date(Date.UTC(year, p.month, p.day, hour, Number(t[2] ?? 0)) - offsetMinutes(p.zone, p.month) * 60_000).toISOString();
}

export interface Order {
  owners: string[];
  /** Loop ids or four-character codes the order names, still to be matched against open loops. */
  refs: string[];
  due_at: string | null;
  /** The date as written, for the reply. */
  said: string;
  missing: string[];
  text: string;
}

/** The sentence of a line that holds the character at `at`. */
function sentenceAt(line: string, at: number): string {
  const ends = [...line.matchAll(/[.!?](?=\s)/g)].map((m) => (m.index as number) + 1);
  return line.slice([...ends].reverse().find((e) => e <= at) ?? 0, ends.find((e) => e > at) ?? line.length);
}

const REF = /\bLOOP-\d{10,}-[A-Z0-9]{4}\b|\b[A-Z0-9]{4}\b/g;
const refsIn = (s: string, known: Set<string>): string[] =>
  [...new Set((s.match(REF) ?? []).map((r) => (r.startsWith('LOOP-') ? r.slice(-4) : r)).filter((r) => known.has(r)))];

/**
 * The orders in one message. `known` is the four-character codes of open loops. A line with two dates and two loops
 * is read as two orders, each loop taken from the words before its own date.
 */
export function parseOrders(text: string, author: string, posted: Date, known: Set<string>): Order[] {
  const own = ownWords(text);
  const inMessage = refsIn(own, known);
  const out: Order[] = [];
  let underOrders = false;
  for (const line of own.split('\n')) {
    const bare = line.replace(/^[\s•\-–*_\d.)]+/, '').replace(/[*_]/g, '').trim();
    if (/^orders?:?$/i.test(bare)) { underOrders = true; continue; }
    const found = phrases(line);
    if (!found.length) continue;
    const decision = /\bDECISION\b/.test(line) || /\bnew test date\b/i.test(line);
    const tagged = underOrders || decision || /^<@/.test(bare) || found.some((p) => p.isNew);
    if (!tagged) continue;
    const owners = [...new Set([...line.split(/\bcc\b/i)[0].matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))].filter((id) => id !== GENIE_ID && id !== author);
    // Nobody tagged is only a question where the line plainly is an order.
    if (!owners.length && !decision) continue;
    const lineRefs = refsIn(line, known);
    let from = 0;
    for (const [i, p] of found.entries()) {
      let refs = lineRefs.length ? lineRefs : inMessage;
      if (found.length > 1 && lineRefs.length === found.length) refs = refsIn(line.slice(from, i === found.length - 1 ? undefined : p.end), known);
      // One line naming several loops: the sentence holding the date says which (first real order, 1 Jan).
      if (refs.length > 1) {
        const said = refsIn(sentenceAt(line, p.index), known);
        if (said.length) refs = said;
      }
      from = p.end;
      const due = dueIso(p, posted);
      const missing = [
        ...(owners.length === 1 ? [] : ['one tagged owner']),
        ...(refs.length === 1 ? [] : [refs.length ? `which one loop (it names ${refs.join(', ')})` : 'the loop id']),
        ...(p.time ? [] : ['the time']),
        ...(p.zone ? [] : ['the timezone']),
      ];
      const said = line.slice(p.index, p.end).replace(/^(by|now due(?: by| on)?|new[^0-9A-Z]*)\s*/i, '').trim();
      out.push({ owners, refs, due_at: due, said, missing, text: line.replace(/^[\s•\-–]+/, '').trim().slice(0, 1200) });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ acting on it */

type Row = Record<string, unknown>;

export interface Deps {
  history: (channel: string, oldest: string) => Promise<{ ok: true; messages: Row[] } | { ok: false; error: string }>;
  replies: (channel: string, thread: string, oldest: string) => Promise<{ ok: true; messages: Row[] } | { ok: false; error: string }>;
  say: (channel: string, thread: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  now?: () => number;
}

const live: Deps = {
  history: (channel, oldest) => pages('conversations.history', { channel, oldest }),
  replies: (channel, thread, oldest) => pages('conversations.replies', { channel, ts: thread, oldest }),
  say: async (channel, thread, text) => {
    const g = await postAsGenie(channel, text, [{ type: 'section', text: { type: 'mrkdwn', text } }], undefined, { thread_ts: thread });
    if (g.ok) return { ok: true };
    const r = await slack.botCall('chat.postMessage', { channel, thread_ts: thread, text, unfurl_links: false, unfurl_media: false });
    return r.ok ? { ok: true } : { ok: false, error: `Genie: ${g.error}; Bays: ${String(r.error)}` };
  },
};

async function openLoops(): Promise<Map<string, { id: string; row: string; fields: Row }>> {
  const r = await query<{ id: string; row: string; fields: Row }>(
    `SELECT * FROM (SELECT DISTINCT ON (natural_id) natural_id AS id, id::text AS row, fields FROM engine_loops ORDER BY natural_id, updated_at DESC NULLS LAST) x
      WHERE fields->>'Status' IN ('Open', 'In Progress')`);
  const out = new Map<string, { id: string; row: string; fields: Row }>();
  const twice = new Set<string>();
  for (const l of r.rows) {
    const code = String(l.id).slice(-4);
    if (/^\d+$/.test(code)) continue;
    if (out.has(code)) twice.add(code);
    out.set(code, l);
  }
  // Two open loops ending the same way are never guessed between.
  for (const c of twice) out.delete(c);
  return out;
}

/** The owner's open watches on this loop: linked ones first, else ones whose words name it. */
async function watchesFor(owner: string, loopId: string): Promise<decisionWatch.WatchRow[]> {
  const r = await query<decisionWatch.WatchRow>(`SELECT * FROM engine_decision_watches WHERE status = 'watching' AND NOT fixture AND owner_user_id = $1 ORDER BY created_at DESC`, [owner]);
  const linked = r.rows.filter((w) => w.record_id === loopId);
  if (linked.length) return linked;
  const code = new RegExp(`\\b(${loopId}|${loopId.slice(-4)})\\b`);
  return r.rows.filter((w) => code.test(`${w.decision} ${w.next_step ?? ''}`));
}

export type Done =
  | { kind: 'added' | 'opened'; watch_id: string; loop_id: string; owner: string; said: string; note?: string }
  | { kind: 'held'; watch_id: string; loop_id: string }
  | { kind: 'ask'; question: string }
  | { kind: 'past' }
  | { kind: 'failed'; error: string };

export async function apply(o: Order, where: { channel: string; thread: string; ts: string; author: string }, now: Date, loops: Map<string, { id: string; row: string; fields: Row }>): Promise<Done> {
  const who = o.owners.length === 1 ? `<@${o.owners[0]}>` : 'this';
  if (o.missing.length) return { kind: 'ask', question: `I have not made a watch for ${who} "${o.said}": it is missing ${o.missing.join(' and ')}. Please post the order again with that.` };
  const due = o.due_at as string;
  if (Date.parse(due) <= now.getTime()) return { kind: 'past' };
  const owner = o.owners[0];
  const loop = loops.get(o.refs[0]);
  if (!loop) return { kind: 'ask', question: `I have not made a watch for ${who} "${o.said}": ${o.refs[0]} is not one open loop.` };
  const held = await watchesFor(owner, loop.id);
  if (held.length > 1) return { kind: 'ask', question: `I have not added "${o.said}" for ${who}: ${held.map((w) => w.watch_id).join(' and ')} are both open on ${loop.id.slice(-4)}. Say which one it belongs to.` };
  let watch = held[0];
  let kind: 'added' | 'opened' = 'added';
  if (!watch) {
    const opened = await decisionWatch.open({
      decision: o.text, owner_user_id: owner, lane: String(loop.fields.lane_tag ?? '') || undefined, channel_id: where.channel, thread_ts: where.thread,
      record_kind: 'loops', record_id: loop.id, created_by: where.author, created_via: 'order-to-watch',
    });
    if (!opened.ok) return { kind: 'failed', error: `${opened.reason}: ${opened.message}` };
    watch = opened.watch;
    if (opened.created) kind = 'opened';
  }
  const cps = watch.checkpoints ?? [];
  if (cps.some((c) => Date.parse(c.due_at) === Date.parse(due))) return { kind: 'held', watch_id: watch.watch_id, loop_id: loop.id };
  const key = `o${due.slice(5, 7)}${due.slice(8, 10)}-${due.slice(11, 13)}${due.slice(14, 16)}`;
  const add: Checkpoint = { key, label: o.text.slice(0, 300), due_at: due, check: 'manual', miss_code: 'order_due_missed', keeps_reminders: true };
  // A new date replaces an earlier order's date that has not come yet.
  const keep = cps.filter((c) => c.judged_at || !c.keeps_reminders);
  const updated = await decisionWatch.update(
    watch.watch_id, where.author, { next_step: `Order ${now.toISOString().slice(0, 10)}: by ${o.said}. ${o.text}`.slice(0, 900) },
    { append: true, checkpoints: [...keep, add], linkRecord: watch.record_id ? undefined : { kind: 'loops', id: loop.id } }, now);
  if (!updated.ok) return { kind: 'failed', error: `${updated.reason}: ${updated.message}` };
  let note: string | undefined;
  const line = `${now.toISOString().slice(0, 10)} (engine): order-to-watch: <@${owner}> by ${o.said}, ${watch.watch_id} (${permalink(where.channel, where.ts, where.thread)}).`;
  const log = appendTo(loop.fields.decision_log, [line]);
  try {
    if (!log.ok) throw new Error(log.message);
    await engineWrite.patchRecord('loops', loop.row, { Status: 'In Progress', decision_log: log.value }, { endpoint: 'timer:order_watch', method: 'TIMER', key_label: 'in-process', t0: Date.now() }, loop.id);
    loop.fields = { ...loop.fields, Status: 'In Progress', decision_log: log.value };
  } catch (e) {
    note = `the loop was not updated: ${e instanceof Error ? e.message : String(e)}`;
  }
  return { kind, watch_id: watch.watch_id, loop_id: loop.id, owner, said: o.said, note };
}

export function replyText(done: Done[]): string | null {
  const made = done.filter((d): d is Extract<Done, { kind: 'added' | 'opened' }> => d.kind === 'added' || d.kind === 'opened');
  const lines = made.map((d) => `• ${d.loop_id.slice(-4)}, <@${d.owner}>: *${d.watch_id}* ${d.kind === 'opened' ? 'opened' : 'updated'}, due ${d.said}.${d.note ? ` Note: ${d.note}.` : ''}`);
  if (lines.length) lines.unshift('Order to watch:');
  if (lines.length) lines.push('The normal watch reminders still run. If it is not closed on proof by the due time, one missed-order post goes out and is written on the loop.');
  for (const d of done) {
    if (d.kind === 'ask') lines.push(d.question);
    if (d.kind === 'failed') lines.push(`I could not make a watch for one order here: ${d.error}`);
  }
  return lines.length ? lines.join('\n') : null;
}

/* ------------------------------------------------------------------ the sweep */

interface Tally { read: number; orders: number; asked: number; failed: string[] }

async function getMeta(key: string): Promise<string | null> {
  return (await query<{ value: string }>('SELECT value FROM meta WHERE key = $1', [key])).rows[0]?.value ?? null;
}
async function setMeta(key: string, value: string): Promise<void> {
  await query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
}

async function handle(deps: Deps, channel: string, m: Row, loops: Awaited<ReturnType<typeof openLoops>>, out: Tally): Promise<void> {
  const author = String(m.user ?? '');
  if (m.bot_id || !(decisionWatch.APPROVERS as readonly string[]).includes(author)) return;
  if (m.subtype && !['thread_broadcast', 'file_share'].includes(String(m.subtype))) return;
  const ts = String(m.ts);
  const thread = String(m.thread_ts ?? m.ts);
  const now = new Date((deps.now ?? Date.now)());
  // A correction (gate BG-1798755830789-YPI2) is read on the same pass.
  const fixed = await statusCorrection.handle(deps, { channel, thread, ts, author, now }, String(m.text ?? ''));
  out.failed.push(...fixed.failed);
  const orders = parseOrders(String(m.text ?? ''), author, new Date(Number(ts) * 1000), new Set(loops.keys()));
  if (!orders.length) return;
  const link = permalink(channel, ts, thread);
  // Claimed before anything is written, so one post is acted on once.
  const claim = await engineEvents.record({ event_type: 'order_watch_read', subject_id: `${channel}/${ts}`, lane: 'GENIE', actor: author, source_ref: link, dedupe_key: `order_watch:${channel}:${ts}`, detail: { orders: orders.length } });
  if (!claim.recorded) return;
  const done: Done[] = [];
  for (const o of orders) {
    try {
      done.push(await apply(o, { channel, thread, ts, author }, now, loops));
    } catch (e) {
      done.push({ kind: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  }
  out.orders += done.filter((d) => d.kind === 'added' || d.kind === 'opened').length;
  out.asked += done.filter((d) => d.kind === 'ask').length;
  for (const d of done) if (d.kind === 'failed') out.failed.push(`${link}: ${d.error}`);
  const text = replyText(done);
  const said = text ? await deps.say(channel, thread, text) : { ok: true };
  await engineEvents.record({ event_type: said.ok ? 'order_watch_done' : 'order_watch_reply_failed', subject_id: `${channel}/${ts}`, lane: 'GENIE', actor: 'order_watch', source_ref: link, dedupe_key: `order_watch_done:${channel}:${ts}`, detail: { done, error: said.ok ? null : said.error } });
  if (!said.ok) out.failed.push(`${link}: reply not posted: ${said.error}`);
}

export async function sweep(deps: Deps = live): Promise<Tally> {
  const out: Tally = { read: 0, orders: 0, asked: 0, failed: [] };
  const now = (deps.now ?? Date.now)() / 1000;
  // Nothing posted before the first pass is ever read as an order.
  let since = await getMeta('order_watch.since');
  if (!since) { since = String(now); await setMeta('order_watch.since', since); }
  let loops: Awaited<ReturnType<typeof openLoops>> | null = null;
  for (const channel of channels()) {
    const cursor = Number((await getMeta(`order_watch.cursor.${channel}`)) ?? since);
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
    for (const m of seen) {
      loops ??= await openLoops();
      await handle(deps, channel, m, loops, out);
    }
    out.read += seen.length;
    if (error) out.failed.push(`${channel}: ${error}`);
    else if (seen.length) await setMeta(`order_watch.cursor.${channel}`, String(seen[seen.length - 1].ts));
  }
  for (const f of out.failed) console.error(`[order-watch] ${f}`);
  return out;
}

export function startSweeping(): void {
  let running = false;
  timers.every(() => {
    if (running || off()) return;
    running = true;
    timers.beat('order watch');
    void sweep()
      .catch((e) => console.error(`[order-watch] sweep failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { running = false; });
  }, RULE.every_minutes * 60_000);
}
