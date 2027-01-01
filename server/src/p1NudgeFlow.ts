/**
 * The five-step nudge, huddle and escalation pattern for P1 and waterfall loops (23 Dec 2026, Destiny; Jason in
 * C0BN30RU3UK 1798048451.086529: "Approve the 5-step pattern as the default engine behavior for P1 and
 * waterfall-relevant loops", SOP e8688a56; Genie Builder gate BG-1798048788112-G02O, loop LOOP-1796999749131-8KZ0).
 * Genie does the chasing by default; Destiny and Jason step in when it misses something or is ignored.
 *
 *   1+2 open      once a weekday, what the close check (loopClosure.ts) found missing, and every P1 loop past its due
 *                 date, goes to the loop's owner as ONE DM as Genie, with a need-by and one line of why.
 *   3   huddle    need-by passed and the owner has not moved: one offer of a 15 to 30 minute huddle, in the thread.
 *                 One offer per person a day, whatever number of nudges it covers. Nothing is booked without a yes.
 *   4   escalate  the offer sat a full day unanswered: one DM to Jason with the P1 or waterfall reason.
 *   5   close     loopClosure.ts, unchanged: only on "close <last four>".
 *
 * An offer to an owner who did write or change the loop after the ask says when, never "I see nothing new" (31 Dec
 * 2026, Destiny: Jegan had answered all three XE9Z asks two days before being told nothing had arrived).
 *
 * MOVED means the owner wrote in the nudge's thread, changed one of its loops, or an outcome is on the nudge. A thread
 * that cannot be read holds the nudge; it is never read as silence.
 *
 * A LATER DATE REPLACES AN OLDER ONE (29 Dec 2026, Destiny — one combined chase quoted need-bys that had already been
 * re-agreed, listed Kavin's loop as Jegan's, and would have sent them to Jason). For each loop on a nudge: a person's
 * newer nudge to the same recipient with a later need-by carries the chase and this one drops that loop; a loop whose
 * Due Date was moved later after the nudge went out is chased no earlier than that date. The engine's own opening DM
 * sets no agreed date, so it replaces nothing.
 *
 * It takes over a nudge from the 24/72/168 hour cadence (nudgeSweep.ts) by setting `flow`, so no nudge gets both. SOP
 * e8688a56 is the newer ruling for this scope, so the older "never automatic to Jegan or Kavin" does not hold these
 * steps. What still holds: the engine never opens a nudge of its own about H9KF or L4WA. It only follows one a person
 * asked for.
 *
 * Off switch: P1_NUDGE_FLOW=off. P1_NUDGE_FLOW=dry plans, sends nothing and writes nothing.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as timers from './timers';
import { postAsGenie } from './genieSlack';
import * as slack from './slack';
import { isP1 } from './buildRecordGates';
import { isFormerBuilder } from './sources';
import { parseThreadLink, permalink } from './decisionWatch';
import { dedupeKey } from './nudges';
import { GUARDRAIL } from './nudgeSweep';
import { NAMES } from './intentCheck';

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const clip = (s: string, n: number): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const HOUR = 3_600_000;
const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';

export const RULE = Object.freeze({
  every_minutes: 60,
  /** Posts only on weekdays, between these UTC hours. */
  window_utc: [6, 17] as readonly [number, number],
  /** At most this many posts in one pass; the rest wait for the next hour. */
  max_per_pass: 5,
  /** A need-by the engine sets: this hour UTC on the next weekday. */
  need_by_hour_utc: 12,
  /** How long an offer waits for an answer, and how long a sign of movement buys. A weekend is not counted. */
  answer_hours: 24,
  /** The daily opening DM runs from this hour, after the close check's own 09:00 pass. */
  open_hour_utc: 10,
  /** A loop already nudged to this person inside this many hours is not opened again. */
  covered_hours: 72,
  /** Loops named in one opening DM. The rest are counted in it. */
  max_items: 5,
  /** The nudges Jason called the first test (sent 17:49 UTC) are the first this follows. Older ones keep the old cadence. */
  since: '2026-12-23T17:49:00Z',
  fallback_channel: 'C0CJUTHBBH8',
  /** Days nothing is sent, counted like a weekend (Destiny, 24 Dec 2026: Christmas Day). Adding one is an edit here and a BUILD_LOG line. */
  off_days: ['2026-12-25'] as readonly string[],
});

const offDay = (d: Date): boolean => RULE.off_days.includes(d.toISOString().slice(0, 10));
const weekend = (d: Date): boolean => d.getUTCDay() === 0 || d.getUTCDay() === 6 || offDay(d);
const pastWeekend = (d: Date): Date => { const x = new Date(d); while (weekend(x)) x.setUTCDate(x.getUTCDate() + 1); return x; };

/** 12:00 UTC on the next weekday. Pure. */
export function nextNeedBy(now: Date): Date {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(RULE.need_by_hour_utc, 0, 0, 0);
  return pastWeekend(d);
}

/** A day later, moved past the weekend. Pure. */
export const plusAnswerTime = (from: Date): Date => pastWeekend(new Date(from.getTime() + RULE.answer_hours * HOUR));

/** A need-by given as a bare date is the end of that day. Pure. */
export function needByOf(due: string | Date): Date {
  const d = new Date(due);
  return d.getTime() % (24 * HOUR) === 0 ? new Date(d.getTime() + 24 * HOUR - 60_000) : d;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const when = (d: Date): string => `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;

/** Why a loop is in SOP e8688a56's scope, or null when it is not. Pure. */
export function scopeWhy(fields: Obj): string | null {
  const tags = `${Array.isArray(fields.tags) ? fields.tags.join(' ') : str(fields.tags)} ${(str(fields.What).match(/\[[A-Z0-9_ -]+\]/g) ?? []).join(' ')} ${str(fields.lane_tag)}`;
  if (fields.waterfall === true || /^(true|yes)$/i.test(str(fields.waterfall)) || /\bWATERFALL\b/.test(tags)) return 'it is marked as part of the waterfall path';
  if (isP1(fields) || /\bP1(_PAY)?\b/.test(tags)) return 'it is a P1 loop';
  if (str(fields.lane_tag).toUpperCase() === 'VFARM_HARDWARE') return 'it is vFarm hardware, which P1 runs on';
  return null;
}

const tail = (id: string): string => id.split('-').pop() ?? id;
const loopUrl = (id: string): string => `${(process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/+$/, '')}/open-loops/${id}`;
const link = (id: string): string => `<${loopUrl(id)}|${tail(id)}>`;
const ownerOf = (f: Obj): string => str(f.working_builder).trim() || str(f['Assignee Slack User ID']).trim();
/** Someone who can be asked: on the roster, not a bot, still with BHA. */
export const askable = (id: string): boolean => /^[UW][A-Z0-9]{6,}$/.test(id) && !!NAMES[id] && !/\(the bot\)/.test(NAMES[id]) && !isFormerBuilder(id);

export const WHY_P1 = 'P1 has no slack, and the integrations and the close check cannot run on a loop until its proof is on record.';

export interface FlowNudge {
  nudge_id: string; recipient_slack_id: string; loop_ids: string[]; checklist: string; due_date: string | Date; sent_at: string | Date; thread_link: string | null;
  outcome: string | null; outcome_at: string | Date | null; snoozed_until: string | Date | null; escalated_at: string | Date | null; flow: string | null;
  huddle_at: string | Date | null; huddle_channel: string | null; huddle_root: string | null; huddle_link: string | null; answered_at: string | Date | null;
}

export type Step = 'huddle' | 'escalate' | 'answered' | null;

/** What a nudge is owed now. `moved` is the owner's newest sign of movement since it was sent, or null. Pure. */
export function stepOf(n: Pick<FlowNudge, 'recipient_slack_id' | 'due_date' | 'snoozed_until' | 'escalated_at' | 'huddle_at' | 'answered_at'>, moved: Date | null, now: Date): Step {
  if (n.escalated_at || n.answered_at || !askable(n.recipient_slack_id)) return null;
  if (n.snoozed_until && new Date(n.snoozed_until) > now) return null;
  if (n.huddle_at) {
    const offered = new Date(n.huddle_at);
    if (moved && moved > offered) return 'answered';
    return n.recipient_slack_id !== JASON && now >= plusAnswerTime(offered) ? 'escalate' : null;
  }
  const due = needByOf(n.due_date);
  const from = moved ? new Date(Math.max(due.getTime(), plusAnswerTime(moved).getTime())) : due;
  return now >= from ? 'huddle' : null;
}

/** A reply longer than this is a status post: only the word "huddle" in it asks for one. */
const SHORT_REPLY = 200;

/** Whether a reply to the offer asks for the huddle, so a person is told rather than nobody. Pure. */
export const wantsHuddle = (text: string): boolean => {
  if (/\b(no need|not needed|don'?t need|no huddle|without a huddle)\b/i.test(text)) return false;
  if (/\bhuddle\b/i.test(text)) return true;
  // "Destiny's call" or a clock time inside a long post is not a yes (three wrong lines, 30 Dec to 1 Jan).
  if (text.replace(/<[^>]*>/g, '').trim().length > SHORT_REPLY) return false;
  return /\b(call|meet)\b/i.test(text) || /^\W*(?:<@\w+>\W*)*(yes|yep|yeah|sure|ok|okay)\b/i.test(text) || /\b\d{1,2}([:.]\d\d)?\s?(am|pm|utc|ist|wat)\b/i.test(text);
};

export interface AskRow { nudge_id: string; recipient_slack_id: string; loop_ids: string[]; due_date: string | Date; sent_at: string | Date; sent_by: string | null }

/** The person's newer ask that now carries this loop's chase, or null. Pure. */
export function replacedBy(n: Omit<AskRow, 'sent_by' | 'loop_ids'>, loopId: string, asks: AskRow[]): string | null {
  const due = needByOf(n.due_date);
  const sent = new Date(n.sent_at);
  return asks.find((a) => a.nudge_id !== n.nudge_id && a.sent_by !== 'p1-nudge-flow' && a.recipient_slack_id === n.recipient_slack_id
    && a.loop_ids.includes(loopId) && new Date(a.sent_at) > sent && needByOf(a.due_date) > due)?.nudge_id ?? null;
}

/* ------------------------------------------------------------------ words */

export interface LoopFact { loop_id: string; status: string; what: string; why: string | null; missing: string[]; owner: string }

/** A loop that is someone else's says so, so the person asked is not read as its owner. */
const whose = (l: LoopFact, to: string): string => (l.owner && l.owner !== to && NAMES[l.owner] ? ` (${NAMES[l.owner]}'s loop)` : '');
const loopLine = (l: LoopFact, to: string): string => `• ${link(l.loop_id)}${whose(l, to)}: ${l.missing.length ? l.missing.slice(0, 3).map((m) => clip(m, 170)).join('; ') : clip(l.what, 130)}`;

export function openingText(to: string, items: LoopFact[], more: number, needBy: Date): string {
  return [
    `Hi <@${to}>, ${items.length === 1 ? 'one P1 item needs' : `${items.length} P1 items need`} you by *${when(needBy)}*:`,
    ...items.map((l) => loopLine(l, to)),
    ...(more ? [`${more} more of yours ${more === 1 ? 'is' : 'are'} late and will come after these.`] : []),
    `Why: ${WHY_P1}`,
    'Put the proof on the loop, or a new date and what is blocking it. If that time cannot work, tell me one that can.',
  ].join('\n');
}

export function huddleText(to: string, asks: Array<{ checklist: string; due_date: string | Date; loops: LoopFact[]; heard?: Date | null }>, answerBy: Date): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  // Each ask stands under its own need-by: one date read over a list of loops is read as the date for all of them.
  const inOrder = [...asks].sort((a, b) => needByOf(a.due_date).getTime() - needByOf(b.due_date).getTime());
  for (const a of inOrder) {
    lines.push('', `*Need-by ${when(needByOf(a.due_date))}:* "${clip(a.checklist, 140)}"`);
    if (a.heard) lines.push(`You last wrote here or changed the loop on ${when(a.heard)}; no outcome is recorded on this ask.`);
    for (const l of a.loops) {
      if (seen.has(l.loop_id)) continue;
      seen.add(l.loop_id);
      lines.push(loopLine(l, to));
    }
  }
  return [
    `<@${to}> the need-by has passed on ${asks.length === 1 ? 'this ask' : 'these asks'} ${!asks.some((a) => a.heard) ? 'and I see nothing new' : asks.length === 1 ? 'and nothing on record closes it' : 'and nothing on record closes them'}.`,
    ...lines,
    '',
    `Why: ${WHY_P1}`,
    `Would a 15 to 30 minute huddle clear it? Reply here with a time that suits you, or with what moved or what is blocking it. Nothing is booked without your yes. If I hear nothing by ${when(answerBy)}, I will tell Jason.`,
  ].join('\n');
}

export function escalationText(items: Array<{ nudge: FlowNudge; loops: LoopFact[] }>): string {
  const lines: string[] = [`${items.length === 1 ? 'One P1 ask has' : `${items.length} P1 asks have`} gone past the need-by and the huddle offer with no answer.`];
  for (const { nudge: n, loops } of items) {
    lines.push('', `*<@${n.recipient_slack_id}>*: "${clip(n.checklist, 160)}", need-by ${when(needByOf(n.due_date))}. Huddle offered ${when(new Date(n.huddle_at as string))}${n.huddle_link ? ` (<${n.huddle_link}|the offer>)` : ''}.`);
    for (const l of loops.slice(0, 6)) lines.push(`${loopLine(l, n.recipient_slack_id)}. On the path because ${l.why ?? 'it was asked for with a P1 loop'}.`);
  }
  lines.push('', 'A word from you to them, or a new date, is what is left. Nothing else has been changed.');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ reads and posts */

export interface Said { ts: string; user: string; text: string }
export interface Outside {
  now: () => Date;
  post: (channel: string, text: string, threadTs?: string) => Promise<{ ok: true; ts: string; channel?: string } | { ok: false; error: string }>;
  /** What a person wrote in a thread after a moment, or null when no bot can read it. */
  said: (channel: string, root: string, user: string, after: Date) => Promise<Said[] | null>;
}

const live: Outside = {
  now: () => new Date(),
  post: (channel, text, threadTs) => {
    const blocks: unknown[] = [];
    let part = '';
    for (const l of text.split('\n')) { if (part && part.length + l.length > 2800) { blocks.push({ type: 'section', text: { type: 'mrkdwn', text: part } }); part = ''; } part += (part ? '\n' : '') + l; }
    if (part.trim()) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: part } });
    return postAsGenie(channel, text, blocks, undefined, { guarded: true, ...(threadTs ? { thread_ts: threadTs } : {}) });
  },
  said: async (channel, root, user, after) => {
    for (const token of [undefined, slack.northStarToken() ?? undefined]) {
      if (!token && !slack.slackConfigured()) continue;
      const out: Said[] = [];
      let cursor = '';
      let ok = true;
      for (let page = 0; page < 6; page++) {
        const r = await slack.botCall('conversations.replies', { channel, ts: root, oldest: String(after.getTime() / 1000), limit: 200, ...(cursor ? { cursor } : {}) }, 'form', token);
        if (!r.ok) { ok = false; break; }
        for (const m of (r.messages as Obj[]) ?? []) if (str(m.user) === user && !m.bot_id && Number(m.ts) * 1000 > after.getTime()) out.push({ ts: str(m.ts), user, text: str(m.text) });
        cursor = str((r.response_metadata as Obj | undefined)?.next_cursor);
        if (!cursor) break;
      }
      if (ok) return out;
    }
    return null;
  },
};

async function loopRows(ids: string[]): Promise<Map<string, Obj>> {
  if (!ids.length) return new Map();
  const r = await query<{ natural_id: string; fields: Obj }>(`SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id = ANY($1) ORDER BY natural_id, updated_at DESC`, [ids]);
  return new Map(r.rows.map((x) => [x.natural_id, x.fields]));
}

/** What the newest finished close check said is missing, per loop. */
async function lastGaps(now: Date): Promise<{ day: string; gaps: Map<string, string[]> }> {
  const r = await query<{ day: string; detail: Obj }>(`SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, detail FROM engine_events WHERE event_type = 'loop_closure_pass' AND detail->>'state' = 'finished' AND at <= $1 ORDER BY at DESC LIMIT 1`, [now]);
  const rows = (r.rows[0]?.detail.not_ready as Array<{ loop_id: string; missing: string[] }> | undefined) ?? [];
  return { day: r.rows[0]?.day ?? '', gaps: new Map(rows.map((x) => [x.loop_id, x.missing])) };
}

const factOf = (id: string, f: Obj | undefined, gaps: Map<string, string[]>): LoopFact => ({ loop_id: id, status: str(f?.Status), what: str(f?.What), why: f ? scopeWhy(f) : null, missing: gaps.get(id) ?? [], owner: f ? ownerOf(f) : '' });
const isOpen = (f: Obj | undefined): boolean => ['open', 'in progress'].includes(str(f?.Status).toLowerCase());

/** The loop's new Due Date, when it was moved later after a moment; else null. */
async function movedDue(id: string, f: Obj | undefined, after: Date): Promise<Date | null> {
  const now = str(f?.['Due Date']).trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(now)) return null;
  // The oldest version kept after the nudge went out is the date as it stood when it was sent.
  const r = await query<{ was: string | null }>(`SELECT before_fields->>'Due Date' AS was FROM engine_record_history WHERE table_name = 'engine_loops' AND natural_id = $1 AND 'Due Date' = ANY(changed_keys) AND changed_at > $2 ORDER BY changed_at, id LIMIT 1`, [id, after]);
  if (!r.rows.length) return null;
  const was = str(r.rows[0].was);
  return !was || now.slice(0, 10) > was.slice(0, 10) ? needByOf(now.slice(0, 10)) : null;
}

/** The owner's newest change to any of these loops since a moment. */
async function changedAt(user: string, ids: string[], after: Date): Promise<Date | null> {
  const r = await query<{ at: Date | null }>(`SELECT max(changed_at) AS at FROM engine_record_history WHERE table_name = 'engine_loops' AND natural_id = ANY($1) AND actor = $2 AND changed_at > $3`, [ids, user, after]);
  return r.rows[0]?.at ? new Date(r.rows[0].at) : null;
}

/** Newest sign of movement by the owner since the nudge went out. `unread` names a thread nobody could read. */
async function movement(n: FlowNudge, out: Outside): Promise<{ moved: Date | null; reply: (Said & { channel: string }) | null; unread: string | null }> {
  const sent = new Date(n.sent_at);
  const changed = await changedAt(n.recipient_slack_id, n.loop_ids, sent);
  let moved = changed;
  const later = (d: Date) => { if (!moved || d > moved) moved = d; };
  if (n.outcome && n.outcome_at) later(new Date(n.outcome_at));
  const places = new Map<string, { channel: string; ts: string }>();
  const own = parseThreadLink(str(n.thread_link));
  if (own && !own.channel.startsWith('D')) places.set(`${own.channel}:${own.ts}`, own);
  if (n.huddle_channel && n.huddle_root) places.set(`${n.huddle_channel}:${n.huddle_root}`, { channel: n.huddle_channel, ts: n.huddle_root });
  let reply: (Said & { channel: string }) | null = null;
  let unread: string | null = null;
  for (const p of places.values()) {
    const said = await out.said(p.channel, p.ts, n.recipient_slack_id, sent);
    if (said === null) { unread = permalink(p.channel, p.ts); continue; }
    for (const m of said) { later(new Date(Number(m.ts) * 1000)); if (!reply || Number(m.ts) > Number(reply.ts)) reply = { ...m, channel: p.channel }; }
  }
  return { moved, reply, unread };
}

/* ------------------------------------------------------------------ the pass */

export interface PassResult {
  dry_run: boolean; at: string;
  followed: number;
  opened: Array<{ to: string; loop_ids: string[]; need_by: string; nudge_id?: string; text: string }>;
  offered: Array<{ to: string; nudge_ids: string[]; link?: string; text: string }>;
  escalated: Array<{ nudge_ids: string[]; text: string }>;
  answered: string[];
  closed: string[];
  held: Array<{ nudge_id: string; why: string }>;
  failed: Array<{ step: string; to: string; error: string }>;
}

const COLS = `nudge_id, recipient_slack_id, loop_ids, checklist, due_date, sent_at, thread_link, outcome, outcome_at, snoozed_until, escalated_at, flow, huddle_at, huddle_channel, huddle_root, huddle_link, answered_at`;

/** Steps 3 and 4 over the nudges already out. */
async function follow(res: PassResult, out: Outside, budget: { left: number }): Promise<void> {
  const now = out.now();
  const rows = (await query<FlowNudge>(`SELECT ${COLS} FROM engine_nudges WHERE status <> 'closed' AND due_date IS NOT NULL AND sent_at >= $1 AND escalated_at IS NULL ORDER BY due_date`, [RULE.since])).rows;
  const loops = await loopRows([...new Set(rows.flatMap((n) => n.loop_ids))]);
  const { gaps } = await lastGaps(now);
  const asks = (await query<AskRow>(`SELECT nudge_id, recipient_slack_id, loop_ids, due_date, sent_at, sent_by FROM engine_nudges WHERE due_date IS NOT NULL AND sent_at >= $1 AND loop_ids IS NOT NULL`, [RULE.since])).rows;
  // Which of a nudge's loops it still chases, filled as each nudge is read.
  const live = new Map<string, string[]>();
  const facts = (n: FlowNudge) => (live.get(n.nudge_id) ?? n.loop_ids).filter((id) => isOpen(loops.get(id))).map((id) => factOf(id, loops.get(id), gaps));
  const offers = new Map<string, FlowNudge[]>();
  const up: FlowNudge[] = [];
  // The owner's newest sign of movement per nudge, so an offer never says "nothing new" after they answered.
  const heard = new Map<string, Date>();
  for (const n of rows) {
    const held = n.loop_ids.map((id) => loops.get(id)).filter((f): f is Obj => !!f);
    if (!held.some((f) => scopeWhy(f))) continue;
    res.followed += 1;
    if (!res.dry_run && n.flow !== 'p1_waterfall') await query(`UPDATE engine_nudges SET flow = 'p1_waterfall' WHERE nudge_id = $1`, [n.nudge_id]);
    if (held.length === n.loop_ids.length && held.every((f) => str(f.Status).toLowerCase() === 'closed')) {
      if (!res.dry_run) await query(`UPDATE engine_nudges SET status = 'closed', closed_at = now(), closed_by = 'p1-nudge-flow', close_proof = $2 WHERE nudge_id = $1 AND status <> 'closed'`, [n.nudge_id, `${loopUrl(n.loop_ids[0])} | every loop it names is Closed`]);
      res.closed.push(n.nudge_id);
      continue;
    }
    // A later date replaces this one: per loop, a newer ask carries it, or the loop's own date was moved.
    const open = n.loop_ids.filter((id) => isOpen(loops.get(id)));
    const chased: string[] = [];
    const later: string[] = [];
    let soonest: Date | null = null;
    for (const id of open) {
      const newer = replacedBy(n, id, asks);
      if (newer) { later.push(`${tail(id)} is carried by ${newer}`); continue; }
      const due = await movedDue(id, loops.get(id), new Date(n.sent_at));
      if (due && due > now) { later.push(`${tail(id)} moved to ${str(loops.get(id)?.['Due Date']).slice(0, 10)}`); continue; }
      if (due && due > needByOf(n.due_date) && (!soonest || due < soonest)) soonest = due;
      chased.push(id);
    }
    if (open.length && !chased.length) {
      if (stepOf(n, null, now) !== null) res.held.push({ nudge_id: n.nudge_id, why: `a later date replaces its need-by: ${later.join('; ')}` });
      continue;
    }
    live.set(n.nudge_id, chased);
    // Every loop still chased had its date moved: the need-by is the earliest of the new ones.
    if (soonest && chased.every((id) => str(loops.get(id)?.['Due Date']).slice(0, 10) >= soonest!.toISOString().slice(0, 10))) n.due_date = soonest;
    // Slack is read only for a nudge that could be owed something.
    if (stepOf(n, null, now) === null && !(n.huddle_at && !n.answered_at)) continue;
    const m = await movement(n, out);
    const step = stepOf(n, m.moved, now);
    if (step === 'answered') {
      res.answered.push(n.nudge_id);
      if (res.dry_run) continue;
      const took = await query(`UPDATE engine_nudges SET answered_at = $2 WHERE nudge_id = $1 AND answered_at IS NULL`, [n.nudge_id, m.moved]);
      if (took.rowCount && m.reply && Number(m.reply.ts) * 1000 > new Date(n.huddle_at as string).getTime() && wantsHuddle(m.reply.text)) {
        // One line per reply, however many nudges the offer covered.
        const key = `p1nf:yes:${m.reply.channel}:${m.reply.ts}`;
        const claim = await engineEvents.record({ event_type: 'p1_huddle_wanted', subject_id: n.nudge_id, lane: 'GENIE', actor: n.recipient_slack_id, source_ref: permalink(m.reply.channel, m.reply.ts), dedupe_key: key, detail: { text: clip(m.reply.text, 400) } });
        if (claim.recorded) {
          const said = await out.post(m.reply.channel, `<@${n.recipient_slack_id}> thanks. <@${DESTINY}>, they are up for the huddle: please agree the time here. I have booked nothing.`, n.huddle_root ?? undefined);
          if (!said.ok) { await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]); res.failed.push({ step: 'huddle_yes', to: n.recipient_slack_id, error: said.error }); }
        }
      }
      continue;
    }
    if ((step === 'huddle' || step === 'escalate') && m.unread) { res.held.push({ nudge_id: n.nudge_id, why: `its thread could not be read (${m.unread}), so silence is not claimed` }); continue; }
    if (step === 'huddle' && m.moved) heard.set(n.nudge_id, m.moved);
    if (step === 'huddle') offers.set(n.recipient_slack_id, [...(offers.get(n.recipient_slack_id) ?? []), n]);
    if (step === 'escalate') up.push(n);
  }

  for (const [to, due] of offers) {
    const recent = await query(`SELECT 1 FROM engine_nudges WHERE recipient_slack_id = $1 AND huddle_at > $2 LIMIT 1`, [to, new Date(now.getTime() - RULE.answer_hours * HOUR)]);
    if (recent.rows.length) { for (const n of due) res.held.push({ nudge_id: n.nudge_id, why: 'this person was offered a huddle in the last day' }); continue; }
    if (budget.left <= 0) { for (const n of due) res.held.push({ nudge_id: n.nudge_id, why: 'the cap for this pass is used' }); continue; }
    const seen = new Set<string>();
    const about = due.flatMap(facts).filter((l) => !seen.has(l.loop_id) && seen.add(l.loop_id));
    const text = huddleText(to, due.map((n) => ({ checklist: n.checklist, due_date: n.due_date, loops: facts(n), heard: heard.get(n.nudge_id) })), plusAnswerTime(now));
    const withThread = due.map((n) => parseThreadLink(str(n.thread_link))).filter((p): p is { channel: string; ts: string } => !!p && !p.channel.startsWith('D')).pop();
    if (res.dry_run) { res.offered.push({ to, nudge_ids: due.map((n) => n.nudge_id), text }); budget.left -= 1; continue; }
    // Claimed on the rows before the post, and given back if Slack refuses.
    const took = (await query<{ nudge_id: string }>(`UPDATE engine_nudges SET huddle_at = $2 WHERE nudge_id = ANY($1) AND huddle_at IS NULL AND status <> 'closed' RETURNING nudge_id`, [due.map((n) => n.nudge_id), now])).rows.map((r) => r.nudge_id);
    if (!took.length) continue;
    let channel = withThread?.channel ?? RULE.fallback_channel;
    let root = withThread?.ts;
    let p = await out.post(channel, text, root);
    if (!p.ok && withThread) { channel = RULE.fallback_channel; root = undefined; p = await out.post(channel, text); }
    if (!p.ok) {
      await query(`UPDATE engine_nudges SET huddle_at = NULL WHERE nudge_id = ANY($1)`, [took]);
      res.failed.push({ step: 'huddle', to, error: p.error });
      continue;
    }
    const url = permalink(channel, p.ts);
    await query(`UPDATE engine_nudges SET huddle_channel = $2, huddle_root = $3, huddle_link = $4 WHERE nudge_id = ANY($1)`, [took, channel, root ?? p.ts, url]);
    for (const id of took) await engineEvents.record({ event_type: 'p1_huddle_offered', subject_id: id, lane: 'GENIE', actor: 'p1-nudge-flow', source_ref: url, detail: { to, loop_ids: about.map((l) => l.loop_id) } });
    res.offered.push({ to, nudge_ids: took, link: url, text });
    budget.left -= 1;
  }

  if (up.length) {
    if (budget.left <= 0) { for (const n of up) res.held.push({ nudge_id: n.nudge_id, why: 'the cap for this pass is used' }); return; }
    if (res.dry_run) { res.escalated.push({ nudge_ids: up.map((n) => n.nudge_id), text: escalationText(up.map((n) => ({ nudge: n, loops: facts(n) }))) }); return; }
    const took = new Set((await query<{ nudge_id: string }>(`UPDATE engine_nudges SET escalated_at = $2 WHERE nudge_id = ANY($1) AND escalated_at IS NULL RETURNING nudge_id`, [up.map((n) => n.nudge_id), now])).rows.map((r) => r.nudge_id));
    const mine = up.filter((n) => took.has(n.nudge_id));
    if (!mine.length) return;
    const text = escalationText(mine.map((n) => ({ nudge: n, loops: facts(n) })));
    const p = await out.post(JASON, text);
    if (!p.ok) {
      await query(`UPDATE engine_nudges SET escalated_at = NULL WHERE nudge_id = ANY($1)`, [[...took]]);
      res.failed.push({ step: 'escalate', to: JASON, error: p.error });
      return;
    }
    for (const n of mine) await engineEvents.record({ event_type: 'p1_nudge_escalated', subject_id: n.nudge_id, lane: 'GENIE', actor: 'p1-nudge-flow', source_ref: n.huddle_link, detail: { to: JASON, recipient: n.recipient_slack_id, loop_ids: n.loop_ids, slack_ts: p.ts } });
    res.escalated.push({ nudge_ids: [...took], text });
    budget.left -= 1;
  }
}

/** Steps 1 and 2: one opening DM a person a day, from what the close check found and what is late. */
async function open(res: PassResult, out: Outside, budget: { left: number }): Promise<void> {
  const now = out.now();
  if (now.getUTCHours() < RULE.open_hour_utc) return;
  const today = now.toISOString().slice(0, 10);
  const { day, gaps } = await lastGaps(now);
  const late = (await query<{ natural_id: string }>(
    `WITH l AS (SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id LIKE 'LOOP-%' ORDER BY natural_id, updated_at DESC)
     SELECT natural_id FROM l WHERE fields->>'Status' IN ('Open', 'In Progress') AND fields->>'Due Date' ~ '^\\d{4}-\\d{2}-\\d{2}' AND left(fields->>'Due Date', 10) < $1 ORDER BY left(fields->>'Due Date', 10)`,
    [today],
  )).rows.map((r) => r.natural_id);
  // Yesterday's gaps are not today's: the check runs each weekday at 09:00, and without today's only late loops are raised.
  const found = day === today ? [...gaps.keys()] : [];
  const loops = await loopRows([...new Set([...late, ...found])]);
  const people = new Map<string, LoopFact[]>();
  for (const id of new Set([...late, ...found])) {
    const f = loops.get(id);
    if (!f || !isOpen(f) || GUARDRAIL.loops.includes(id)) continue;
    if (!scopeWhy(f) || (!found.includes(id) && !isP1(f))) continue; // late alone counts only for a P1 loop
    const miss = found.includes(id) ? (gaps.get(id) ?? []) : [];
    const theirs = miss.filter((m) => !/^(no sign-off|decisions still owed)/.test(m));
    // Only the sign-off is left: that is Destiny's to give, not the builder's to chase.
    const to = miss.length && !theirs.length ? DESTINY : ownerOf(f);
    if (!askable(to) || to === JASON) continue;
    const fact = factOf(id, f, new Map([[id, [...(late.includes(id) ? [`due ${str(f['Due Date']).slice(0, 10)}, passed, with no new date`] : []), ...(theirs.length ? theirs : miss)]]]));
    people.set(to, [...(people.get(to) ?? []), fact]);
  }
  for (const [to, all] of people) {
    const since = new Date(now.getTime() - RULE.covered_hours * HOUR);
    const had = (await query<{ loop_ids: string[] }>(`SELECT loop_ids FROM engine_nudges WHERE recipient_slack_id = $1 AND greatest(sent_at, huddle_at, answered_at, escalated_at) > $2`, [to, since])).rows.flatMap((r) => r.loop_ids);
    const fresh: LoopFact[] = [];
    for (const l of all) if (!had.includes(l.loop_id) && !(await changedAt(to, [l.loop_id], new Date(now.getTime() - 48 * HOUR)))) fresh.push(l);
    if (!fresh.length) continue;
    if (budget.left <= 0) { res.held.push({ nudge_id: `open:${to}`, why: 'the cap for this pass is used' }); continue; }
    const take = fresh.slice(0, RULE.max_items);
    const needBy = nextNeedBy(now);
    const text = openingText(to, take, fresh.length - take.length, needBy);
    const ids = take.map((l) => l.loop_id);
    if (res.dry_run) { res.opened.push({ to, loop_ids: ids, need_by: needBy.toISOString(), text }); budget.left -= 1; continue; }
    // One opening a person a day, claimed before the DM and given back if Slack refuses.
    const claim = await engineEvents.record({ event_type: 'p1_nudge_opened', subject_id: to, lane: 'GENIE', actor: 'p1-nudge-flow', dedupe_key: `p1nf:open:${to}:${today}`, detail: { loop_ids: ids, need_by: needBy.toISOString() } });
    if (!claim.recorded) continue;
    const p = await out.post(to, text);
    if (!p.ok) { await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]); res.failed.push({ step: 'open', to, error: p.error }); continue; }
    const checklist = `P1 gaps found ${today}`;
    const id = `NUD-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'X')}`;
    await query(
      `INSERT INTO engine_nudges (nudge_id, recipient_slack_id, owner, loop_ids, checklist, due_date, thread_link, sent_at, status, escalation_target, escalation_after_hours, dedupe_key, slack_ts, slack_channel, sent_by, flow)
       VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,'sent',$8,168,$9,$10,$11,'p1-nudge-flow','p1_waterfall')`,
      [id, to, ids, checklist, needBy, str(loops.get(ids[0])?.['Source Link']) || null, now, JASON, dedupeKey(to, ids, checklist), p.ts, p.channel ?? null],
    );
    res.opened.push({ to, loop_ids: ids, need_by: needBy.toISOString(), nudge_id: id, text });
    budget.left -= 1;
  }
}

/** The declared contract of the pass event (SOP f3b947b3, items 7 and 8): a pass that drops one of these throws. */
export const PASS_EVENT_FIELDS = ['window_utc', 'hour_utc', 'kill_switch', 'scope', 'cap', 'opened', 'offered', 'escalated', 'answered', 'closed', 'held', 'failed'] as const;

export function passDetail(r: PassResult, mode: string): Obj {
  const d: Obj = {
    window_utc: `${RULE.window_utc[0]}:00-${RULE.window_utc[1]}:00, weekdays`, hour_utc: new Date(r.at).getUTCHours(), kill_switch: { env: 'P1_NUDGE_FLOW', state: mode },
    scope: { loops: 'P1, P1_PAY, VFARM_HARDWARE, waterfall', people: 'BHA team only', external_clients: false, never_opened_by_the_engine: GUARDRAIL.loops }, cap: RULE.max_per_pass,
    opened: r.opened.map((x) => ({ to: x.to, nudge_id: x.nudge_id, loop_ids: x.loop_ids })), offered: r.offered.map((x) => ({ to: x.to, nudge_ids: x.nudge_ids, link: x.link })), escalated: r.escalated.flatMap((x) => x.nudge_ids),
    answered: r.answered, closed: r.closed, held: r.held, failed: r.failed,
  };
  const bad = PASS_EVENT_FIELDS.filter((f) => d[f] === undefined || d[f] === null);
  if (bad.length) throw new Error(`p1_nudge_flow_pass contract broken: missing ${bad.join(', ')}`);
  return d;
}

/** One pass. dry_run reads and plans, and writes and posts nothing. */
export async function pass(o: { dry_run: boolean; mode?: string }, out: Outside = live): Promise<PassResult> {
  const res: PassResult = { dry_run: o.dry_run, at: out.now().toISOString(), followed: 0, opened: [], offered: [], escalated: [], answered: [], closed: [], held: [], failed: [] };
  const budget = { left: RULE.max_per_pass as number };
  await follow(res, out, budget);
  await open(res, out, budget);
  if (!o.dry_run && [res.opened, res.offered, res.escalated, res.answered, res.closed, res.held, res.failed].some((x) => x.length)) {
    await engineEvents.record({ event_type: 'p1_nudge_flow_pass', subject_id: 'p1-nudge-flow', lane: 'GENIE', actor: 'p1-nudge-flow', detail: passDetail(res, o.mode ?? 'on') });
  }
  if (res.failed.length) console.error(`[p1-nudge-flow] not posted: ${res.failed.map((f) => `${f.step} to ${f.to}: ${f.error}`).join(' | ')}`);
  return res;
}

/** The same pass read at another moment, for a dry run only. */
export const plan = (at: Date | null): Promise<PassResult> => pass({ dry_run: true }, at ? { ...live, now: () => at } : live);

export async function lastPasses(): Promise<Obj[]> {
  return (await query<Obj>(`SELECT id, at, detail FROM engine_events WHERE event_type = 'p1_nudge_flow_pass' ORDER BY id DESC LIMIT 5`)).rows;
}

/** Why the timer would not act now, or null. Pure. */
export function idle(mode: string, now: Date): string | null {
  if (/^(off|false|0|no)$/i.test(mode)) return 'P1_NUDGE_FLOW=off';
  if (weekend(now)) return offDay(now) ? 'a day off' : 'weekend';
  const h = now.getUTCHours();
  return h < RULE.window_utc[0] || h >= RULE.window_utc[1] ? 'outside the posting window' : null;
}

export function startSweeping(): void {
  let running = false;
  const tick = async () => {
    timers.beat('p1 nudge flow');
    const mode = (process.env.P1_NUDGE_FLOW || 'on').trim().toLowerCase();
    if (running || idle(mode, new Date())) return;
    running = true;
    try {
      const r = await pass({ dry_run: mode === 'dry', mode });
      if (r.opened.length || r.offered.length || r.escalated.length || r.failed.length) console.log(`[p1-nudge-flow]${r.dry_run ? ' (dry)' : ''} opened ${r.opened.length}, offered ${r.offered.length}, escalated ${r.escalated.length}, failed ${r.failed.length}`);
    } catch (e) {
      console.error(`[p1-nudge-flow] pass failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 270_000).unref?.();
  timers.every(() => void tick(), RULE.every_minutes * 60_000).unref?.();
}

/**
 * Step 2 for a nudge a person asks Genie to send: a nudge on a loop in scope with no due date gets a need-by, written in
 * the DM, instead of going out with none. Returns null when it has one, is out of scope, or asks only Jason.
 */
export async function defaultNeedBy(loopIds: string[], recipients: string[], now = new Date()): Promise<{ due: string; line: string } | null> {
  if (!recipients.some((r) => r !== JASON)) return null;
  const rows = await loopRows(loopIds);
  if (![...rows.values()].some((f) => isOpen(f) && scopeWhy(f))) return null;
  const d = nextNeedBy(now);
  return { due: d.toISOString(), line: `Need by: ${when(d)}. If that cannot work, reply with a time that can.` };
}
