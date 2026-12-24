/**
 * Decision Watch lessons: an escalation is a training event, not only a penalty (3 Dec 2026, Destiny —
 * Jason in DM D0AF0DG8ZPY 1796170692.647259; LOOP-1796240725185-Z2Z5).
 *
 * Three parts, and the pay penalty (watchPenalty.ts) is not touched by any of them:
 *  1. Why it was missed. A watch that reached its last reminder and escalated asks its owner, in the
 *     escalation post, to start the reply with why it was missed. The sweep here reads the owner's first
 *     reply after the escalation and stores it once (engine_watch_miss_reasons) in one of five categories:
 *     forgot, didnt_see, unclear, blocked, other. The words are kept as written. One confirmation is posted
 *     in the thread as Genie, and one `decision_watch_miss_reason` event is written.
 *  2. Why this class of watch matters. One note per class (engine_watch_class_notes): why answering it
 *     helps the engine and what ignoring it costs. Written by Destiny or Jason (set_watch_lesson); every
 *     change keeps the text it replaced in `history`. A class is the watch's lane group (watchClassify).
 *  3. Reuse. Reminder 2 and 3 of a watch carry its class note, and the owner's own past reason for that
 *     class when there is one, so the nudge says what is at stake for the engine, not "still waiting".
 *     North Star and Genie read the same notes and reasons with read_watch_lessons.
 *
 * Categorising is keyword matching on the owner's own words (`categorize`, pure): a reason it cannot place
 * is `other`, never guessed into a category. An old reply (over RULE.ack_within_days) is stored without a
 * thread post, so turning this on does not post into stale threads.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as timers from './timers';
import * as slack from './slack';
import * as genieSlack from './genieSlack';
import { laneGroup, laneOf as classifyLane, UNROUTED } from './watchClassify';
import { ADMIN_IDS } from './writeGuards';

export const RULE = {
  /** Escalations older than this are not read for a reason. */
  window_days: 30,
  /** A reason given more than this after the escalation is stored, but no confirmation is posted. */
  ack_within_days: 3,
  /** Threads read per pass. */
  per_pass: 20,
  tick_minutes: 10,
  /** Reminders from this number on carry the class note. */
  from_reminder: 2,
  /**
   * Only escalations posted after the ask went live are read (3 Dec 2026). An older escalation never asked why it
   * was missed, so the owner's next reply there is a status update, not a reason: the first pass stored nine such
   * replies as "other" and migration 186 removed them.
   */
  capture_from: '2026-12-03T09:28:00Z',
} as const;

export const CATEGORIES = ['forgot', 'didnt_see', 'unclear', 'blocked', 'other'] as const;
export type MissCategory = (typeof CATEGORIES)[number];
export const CATEGORY_WORDS: Record<MissCategory, string> = { forgot: 'forgot', didnt_see: "didn't see it", unclear: 'unclear', blocked: 'blocked', other: 'other' };

export const CLASSES = ['vFarm', 'CST', 'Engine', 'Media', 'Capital', 'General'] as const;

/** The class a watch's lessons are kept under: its lane group, else General. Pure. */
export function classOf(lane: string | null | undefined): string {
  const g = laneGroup(classifyLane(lane, null));
  return g !== UNROUTED && (CLASSES as readonly string[]).includes(g) ? g : 'General';
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const mention = (id: string) => `<@${id}>`;

/** Slack's mrkdwn and mentions out of a reply, for matching. Pure. */
function plain(text: string): string {
  return text.replace(/<@[A-Z0-9]+>/g, ' ').replace(/<[^>|]+\|([^>]+)>/g, '$1').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * The category of a "why I missed this" reply, from the owner's own words. Pure. An explicit lead word
 * ("forgot:", "blocked -", "didn't see it") wins; then the first category whose words appear; else other.
 */
export function categorize(text: string): MissCategory {
  const t = plain(text).toLowerCase().replace(/[’']/g, "'");
  const tests: [MissCategory, RegExp][] = [
    ['didnt_see', /\b(didn'?t|did not|never) (see|saw|notice|noticed|get|got)\b|\bnot see\b|\bmissed (the|your|this) (message|ping|notification|tag|reminder)|\bnotifications?\b|\bburied\b|\bdidn'?t get (the )?(ping|notification)/],
    ['blocked', /\bblock(ed|er|ing)?\b|\bwaiting (on|for)\b|\bdepend(s|ed|ing)? on\b|\bstuck\b|\bcould ?n'?o?t (do|move|finish|answer|start)[^.]{0,40}\b(until|without|before)\b|\bon hold\b/],
    ['unclear', /\bunclear\b|\bnot clear\b|\bwasn'?t (sure|clear)\b|\bnot sure (what|how|whether|if)\b|\bconfus(ed|ing)\b|\bdidn'?t (understand|know what)\b|\bmisunderst/],
    ['forgot', /\bforg(o|e)t(ten)?\b|\bslipped\b|\bslip(ped)? my mind\b|\blost track\b|\bmy bad\b|\boverlooked\b/],
  ];
  const lead = t.match(/^(?:why[: -]+|reason[: -]+|missed because[: -]*)?\s*(forgot|didn't see( it)?|did not see|unclear|blocked)\b/);
  if (lead) {
    const w = lead[1];
    return w.startsWith('forgot') ? 'forgot' : w.startsWith('unclear') ? 'unclear' : w.startsWith('blocked') ? 'blocked' : 'didnt_see';
  }
  for (const [c, re] of tests) if (re.test(t)) return c;
  return 'other';
}

/** The class notes as seeded (migration 185), in Destiny's words. Kept here so a test can read them. */
export const SEED_NOTES: Record<string, { helps: string; harms: string }> = {
  vFarm: {
    helps: 'Rack and hardware decisions are what the first paid Pilot 1 waits on. An answer lets the gates, the Monitoring Twin and the Income Board move, and the next builder starts from a known state.',
    harms: 'Left unanswered, the Pilot 1 gate stays false, the install date slides, and the engine spends its time reminding instead of building.',
  },
  CST: {
    helps: 'CST decisions become what customers actually hear. An answer turns into the reply the voice and WhatsApp agents give, and keeps the help pages and hand-offs honest.',
    harms: 'Left unanswered, a customer gets no answer or the wrong one, a person has to step in by hand, and CST cannot go live for the pilot.',
  },
  Engine: {
    helps: 'Engine decisions are how Bays, North Star, Research Twin and Genie learn what to do next. An answer becomes a rule the agents reuse, so nobody has to ask the same question twice.',
    harms: 'Left unanswered, the agents keep guessing, the same faults come back, and the engine shows open work that nobody owns.',
  },
  Media: {
    helps: 'Media decisions settle what BHA says in public. An answer lets the Media Twin draft from a claim we can stand behind.',
    harms: 'Left unanswered, drafts stall or wait on claims nobody approved, and the buyers we are trying to reach hear nothing.',
  },
  Capital: {
    helps: 'Capital decisions unblock money: the pilot offer, the charge gate and the buyer flow.',
    harms: 'Left unanswered, nothing can be charged and the first paid pilot waits.',
  },
  General: {
    helps: 'An answer moves the record forward and tells the engine the decision is settled, so the work behind it can carry on.',
    harms: 'Left unanswered, the work behind it stops and the watch keeps pulling attention from everyone in the thread.',
  },
};

export interface ClassNote { class: string; helps: string; harms: string; written_by: string | null; updated_at: string }
export interface MissReason { watch_id: string; owner_user_id: string; class: string; lane: string | null; category: MissCategory; reason_text: string; reply_link: string | null; escalated_at: string | null; answered_at: string; acked: boolean }

export async function notes(): Promise<ClassNote[]> {
  const r = await query<{ class: string; helps: string; harms: string; written_by: string | null; updated_at: Date }>(`SELECT class, helps, harms, written_by, updated_at FROM engine_watch_class_notes ORDER BY class`);
  return r.rows.map((n) => ({ ...n, updated_at: new Date(n.updated_at).toISOString() }));
}

async function noteFor(cls: string): Promise<ClassNote | null> {
  const r = await query<{ class: string; helps: string; harms: string; written_by: string | null; updated_at: Date }>(`SELECT class, helps, harms, written_by, updated_at FROM engine_watch_class_notes WHERE class = $1`, [cls]);
  const n = r.rows[0];
  return n ? { ...n, updated_at: new Date(n.updated_at).toISOString() } : null;
}

/** The lane a watch is judged under: its own, else its linked loop's (the pay penalty's rule). */
async function laneFor(w: { lane: string | null; record_kind: string | null; record_id: string | null }): Promise<string | null> {
  if (w.lane) return w.lane.toUpperCase();
  if (w.record_kind === 'loops' && w.record_id) {
    const r = await query<{ lt: string | null }>(`SELECT fields->>'lane_tag' AS lt FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [w.record_id]);
    return r.rows[0]?.lt ?? null;
  }
  return null;
}

/** The lines a reminder carries from RULE.from_reminder on. Pure. */
export function lessonLines(note: Pick<ClassNote, 'class' | 'helps' | 'harms'> | null, past: Pick<MissReason, 'category' | 'reason_text'> | null): string[] {
  if (!note) return [];
  const lines = [`*Why this matters (${note.class}):* ${note.helps}`, `*If it escalates:* ${note.harms}`];
  if (past) lines.push(`_Last time a ${note.class} watch of yours escalated, you said: ${CATEGORY_WORDS[past.category]} ("${clip(plain(past.reason_text), 140)}")._`);
  return lines;
}

/** The lesson lines for one watch's reminder n, or none. Never throws: a reminder is never held up by this. */
export async function forReminder(w: { owner_user_id: string; lane: string | null; record_kind: string | null; record_id: string | null; fixture?: boolean }, n: number): Promise<string[]> {
  if (n < RULE.from_reminder) return [];
  try {
    const cls = classOf(await laneFor(w));
    const note = await noteFor(cls);
    const p = await query<{ category: MissCategory; reason_text: string }>(
      `SELECT category, reason_text FROM engine_watch_miss_reasons WHERE owner_user_id = $1 AND class = $2 ORDER BY answered_at DESC LIMIT 1`,
      [w.owner_user_id, cls],
    );
    return lessonLines(note, p.rows[0] ?? null);
  } catch (e) {
    console.error(`[watch-lessons] lesson for a reminder not read: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

/** The line the escalation post ends with, asking for the reason. Pure. */
export function askLine(owner: string): string {
  return `${mention(owner)}, when you reply, start with why this was missed (forgot, didn't see it, unclear, or blocked) and one line on what happened. It is kept so the engine and the agents learn from it; it does not change any pay penalty.`;
}

/** The confirmation posted once the reason is stored. Pure. */
export function ackText(owner: string, watchId: string, category: MissCategory, note: Pick<ClassNote, 'class' | 'helps' | 'harms'> | null): string {
  const lines = [`Thanks ${mention(owner)}. Recorded for \`${watchId}\` as *${CATEGORY_WORDS[category]}*. It does not change the pay penalty.`];
  if (note) lines.push(`*Why ${note.class} watches matter:* ${note.helps} ${note.harms}`);
  lines.push('_Genie and North Star use this when a watch like it nears escalation._');
  return lines.join('\n');
}

interface EscalatedRow { watch_id: string; owner_user_id: string; lane: string | null; record_kind: string | null; record_id: string | null; channel_id: string; thread_ts: string; closed_at: Date }

async function postInThread(channel: string, threadTs: string, text: string): Promise<{ ok: true; ts: string; as: string } | { ok: false; error: string }> {
  if (!/^D/.test(channel)) {
    const g = await genieSlack.postAsGenie(channel, text, [], undefined, { thread_ts: threadTs, guarded: true });
    if (g.ok) return { ok: true, ts: g.ts, as: 'Genie' };
    if (!slack.slackConfigured()) return { ok: false, error: `as Genie: ${g.error}` };
  }
  if (!slack.slackConfigured()) return { ok: false, error: `${slack.SLACK_TOKEN_VAR} is not set` };
  const b = await slack.botCall('chat.postMessage', { channel, text, thread_ts: threadTs, unfurl_links: false, unfurl_media: false });
  return b.ok && typeof b.ts === 'string' ? { ok: true, ts: b.ts, as: 'Bays' } : { ok: false, error: `chat.postMessage: ${String(b.error ?? 'unknown error')}` };
}

export interface CaptureResult { looked_at: number; captured: { watch_id: string; category: MissCategory; acked: boolean }[]; no_reply: string[]; unread: { watch_id: string; error: string }[] }

/** One pass: read each recent escalated watch's thread for its owner's first reply, store it once, confirm it. */
export async function capture(now = new Date(), opts: { dry?: boolean; watch_ids?: string[] } = {}): Promise<CaptureResult> {
  const out: CaptureResult = { looked_at: 0, captured: [], no_reply: [], unread: [] };
  const ids = opts.watch_ids?.length ? opts.watch_ids : null;
  const r = await query<EscalatedRow>(
    `SELECT w.watch_id, w.owner_user_id, w.lane, w.record_kind, w.record_id, w.channel_id, w.thread_ts, w.closed_at
       FROM engine_decision_watches w
      WHERE w.status = 'escalated' AND NOT w.fixture AND w.thread_ts IS NOT NULL AND w.channel_id IS NOT NULL AND w.closed_at IS NOT NULL
        AND ($3::text[] IS NOT NULL OR w.closed_at > $1::timestamptz - make_interval(days => $2::int))
        AND w.closed_at >= $5::timestamptz
        AND ($3::text[] IS NULL OR w.watch_id = ANY($3::text[]))
        AND NOT EXISTS (SELECT 1 FROM engine_watch_miss_reasons m WHERE m.watch_id = w.watch_id)
      ORDER BY w.closed_at DESC LIMIT $4`,
    [now.toISOString(), RULE.window_days, ids, RULE.per_pass, RULE.capture_from],
  );
  const { readSince, permalink } = await import('./decisionWatch');
  for (const w of r.rows) {
    out.looked_at++;
    const escalatedAt = new Date(w.closed_at);
    const oldest = (escalatedAt.getTime() / 1000).toFixed(6);
    const read = await readSince(w.channel_id, w.thread_ts, oldest);
    if (!read.ok) { out.unread.push({ watch_id: w.watch_id, error: read.error }); continue; }
    const reply = read.messages
      .filter((m) => m.user === w.owner_user_id && !m.bot_id && !m.subtype && m.ts && Number(m.ts) > Number(oldest) && (m.text ?? '').trim())
      .sort((a, b) => Number(a.ts) - Number(b.ts))[0];
    if (!reply) { out.no_reply.push(w.watch_id); continue; }
    const text = (reply.text ?? '').trim();
    const category = categorize(text);
    const cls = classOf(await laneFor(w));
    const answeredAt = new Date(Number(reply.ts) * 1000);
    const link = permalink(w.channel_id, reply.ts as string);
    const ack = now.getTime() - answeredAt.getTime() <= RULE.ack_within_days * 86_400_000;
    if (opts.dry) { out.captured.push({ watch_id: w.watch_id, category, acked: ack }); continue; }
    const ins = await query(
      `INSERT INTO engine_watch_miss_reasons (watch_id, owner_user_id, class, lane, category, reason_text, reply_ts, reply_link, escalated_at, answered_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (watch_id) DO NOTHING RETURNING watch_id`,
      [w.watch_id, w.owner_user_id, cls, await laneFor(w), category, clip(text, 4000), reply.ts, link, escalatedAt.toISOString(), answeredAt.toISOString()],
    );
    if (!ins.rowCount) continue;
    let acked = false;
    if (ack) {
      const p = await postInThread(w.channel_id, w.thread_ts, ackText(w.owner_user_id, w.watch_id, category, await noteFor(cls)));
      if (p.ok) { acked = true; await query(`UPDATE engine_watch_miss_reasons SET ack_ts = $2, ack_as = $3 WHERE watch_id = $1`, [w.watch_id, p.ts, p.as]); }
      else { await query(`UPDATE engine_watch_miss_reasons SET ack_error = $2 WHERE watch_id = $1`, [w.watch_id, clip(p.error, 500)]); console.error(`[watch-lessons] confirmation for ${w.watch_id} not posted: ${p.error}`); }
    } else await query(`UPDATE engine_watch_miss_reasons SET ack_error = $2 WHERE watch_id = $1`, [w.watch_id, `not posted: the reason was given more than ${RULE.ack_within_days} days after the escalation`]);
    await engineEvents
      .record({ event_type: 'decision_watch_miss_reason', subject_id: w.watch_id, lane: (await laneFor(w)) ?? 'BAYS', actor: 'decision watch', source_ref: link, detail: { owner_user_id: w.owner_user_id, class: cls, category, reason: clip(text, 600), escalated_at: escalatedAt.toISOString(), answered_at: answeredAt.toISOString(), acked }, dedupe_key: `dw:${w.watch_id}:miss_reason` })
      .catch((e) => console.error(`[watch-lessons] event for ${w.watch_id} not recorded: ${e instanceof Error ? e.message : String(e)}`));
    out.captured.push({ watch_id: w.watch_id, category, acked });
  }
  return out;
}

/** What read_watch_lessons answers. */
export async function read(opts: { owner_user_id?: string; watch_id?: string; class?: string; limit?: number } = {}): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(Number(opts.limit) || 30, 1), 200);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.owner_user_id) { params.push(opts.owner_user_id); where.push(`owner_user_id = $${params.length}`); }
  if (opts.watch_id) { params.push(opts.watch_id); where.push(`watch_id = $${params.length}`); }
  if (opts.class) { params.push(opts.class); where.push(`class = $${params.length}`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await query<{ watch_id: string; owner_user_id: string; class: string; lane: string | null; category: MissCategory; reason_text: string; reply_link: string | null; escalated_at: Date | null; answered_at: Date; ack_ts: string | null }>(
    `SELECT watch_id, owner_user_id, class, lane, category, reason_text, reply_link, escalated_at, answered_at, ack_ts FROM engine_watch_miss_reasons ${w} ORDER BY answered_at DESC LIMIT ${limit}`,
    params,
  );
  const counts = await query<{ class: string; category: string; n: string }>(`SELECT class, category, count(*) AS n FROM engine_watch_miss_reasons ${w} GROUP BY 1, 2 ORDER BY 1, 2`, params);
  const byClass: Record<string, Record<string, number>> = {};
  for (const c of counts.rows) (byClass[c.class] ??= {})[c.category] = Number(c.n);
  let lesson: Record<string, unknown> | null = null;
  if (opts.watch_id) {
    const wr = await query<{ owner_user_id: string; lane: string | null; record_kind: string | null; record_id: string | null; reminders_sent: number; max_reminders: number; status: string }>(
      `SELECT owner_user_id, lane, record_kind, record_id, reminders_sent, max_reminders, status FROM engine_decision_watches WHERE watch_id = $1`,
      [opts.watch_id],
    );
    const row = wr.rows[0];
    if (row) {
      const cls = classOf(await laneFor(row));
      lesson = { class: cls, note: await noteFor(cls), reminders_sent: row.reminders_sent, max_reminders: row.max_reminders, status: row.status, near_escalation: row.status === 'watching' && row.reminders_sent >= row.max_reminders - 1 };
    }
  }
  return {
    rule: `A Decision Watch that escalates asks its owner why it was missed (${CATEGORIES.join(', ')}); the first reply after the escalation is stored once, as written. Each class of watch has a note on why answering it helps the engine and what ignoring it costs; reminder ${RULE.from_reminder} onward carries it, with the owner's own past reason for that class. Use the note when a watch nears escalation, in the engine's terms, never as a generic nag. None of this changes the pay penalty.`,
    class_notes: await notes(),
    ...(lesson ? { watch: lesson } : {}),
    counts_by_class: byClass,
    reasons: rows.rows.map(({ ack_ts, ...m }) => ({ ...m, escalated_at: m.escalated_at ? new Date(m.escalated_at).toISOString() : null, answered_at: new Date(m.answered_at).toISOString(), acked: !!ack_ts })),
  };
}

/** Destiny or Jason rewrite one class's note; the old text stays in history. */
export async function setNote(cls: string, helps: string, harms: string, by: string | null): Promise<{ ok: true; class: string; changed: boolean } | { ok: false; reason: string; message: string }> {
  if (!by || !ADMIN_IDS.includes(by)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) write a class note.' };
  const c = CLASSES.find((x) => x.toLowerCase() === String(cls ?? '').trim().toLowerCase());
  if (!c) return { ok: false, reason: 'unknown_class', message: `class is one of ${CLASSES.join(', ')}.` };
  const h = String(helps ?? '').trim();
  const x = String(harms ?? '').trim();
  if (h.length < 20 || x.length < 20 || h.length > 800 || x.length > 800) return { ok: false, reason: 'bad_text', message: 'helps and harms are each 20 to 800 characters.' };
  const r = await query(
    `INSERT INTO engine_watch_class_notes (class, helps, harms, written_by, updated_at) VALUES ($1,$2,$3,$4, now())
     ON CONFLICT (class) DO UPDATE SET helps = EXCLUDED.helps, harms = EXCLUDED.harms, written_by = EXCLUDED.written_by, updated_at = now(),
       history = engine_watch_class_notes.history || jsonb_build_array(jsonb_build_object('at', now(), 'helps', engine_watch_class_notes.helps, 'harms', engine_watch_class_notes.harms, 'written_by', engine_watch_class_notes.written_by))
     WHERE engine_watch_class_notes.helps IS DISTINCT FROM EXCLUDED.helps OR engine_watch_class_notes.harms IS DISTINCT FROM EXCLUDED.harms`,
    [c, h, x, by],
  );
  return { ok: true, class: c, changed: (r.rowCount ?? 0) > 0 };
}

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  // The first pass runs 90 seconds after boot, not after the first 10 minutes: Render redeploys several times a day,
  // and a first tick that waits out the whole interval never comes on a busy deploy day (3 Dec 2026).
  const pass = () => {
    timers.beat('watch lessons');
    if (busy) return;
    busy = true;
    capture()
      .then((c) => { if (c.captured.length || c.unread.length) console.log(`[watch-lessons] ${c.looked_at} escalated watches read: ${c.captured.length} reasons stored, ${c.unread.length} unread`); })
      .catch((e) => console.error(`[watch-lessons] pass failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  };
  setTimeout(pass, 90_000).unref();
  timer = timers.every(pass, RULE.tick_minutes * 60_000);
  timer.unref();
}
