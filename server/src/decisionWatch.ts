/**
 * Decision Watch (2026-10-11, Destiny — LOOP-1791743584778-5YQA, backlog task
 * TASK-1791743558788-FJOO; Jason, 11 Oct, #bha-coordination: "I want that
 * solved as infra, not as vibes"). The spec is docs/design/decision-watch-v0.md.
 *
 * Bays only speaks when something calls it, so a decision put to a person in a
 * thread and then left unanswered had nothing that came back to it. A watch is
 * the record of one such decision: what was asked, where, who owes the answer,
 * which SOP and North Star position it ties to, and how long to wait.
 *
 * A sweep every five minutes walks the watches that are still open:
 *
 *   1. The linked loop or backlog task is read from this database. Closed or
 *      done closes the watch (`moved`); a change to the row is movement and
 *      restarts the wait.
 *   2. The thread is read from Slack. Any message from a person, the owner's
 *      included, restarts the wait. **A reply never closes a watch** (26 Oct
 *      2026, Destiny, after DW-1792763652540-L0KS closed on Jegan's promise to
 *      run tests nobody had run): a watch closes when what was owed is shown
 *      done, with proof, through `close_decision_watch`, when its linked loop
 *      or task closes, or when the owner says to close it (their message is the
 *      proof). A snooze pauses it and never closes it. Bot posts, this module's
 *      own reminders included, are never movement.
 *   3. Quiet past the wait: one reminder, as Bays, in the thread (a DM to the
 *      owner where the watch has no thread), naming the decision, the SOP and
 *      North Star reference, the owner and the next logged step.
 *   4. After the last reminder and one more quiet wait: one escalation naming
 *      Jason and Destiny, and the watch stops (`escalated`).
 *
 * **It never reminds on a thread it could not read.** Quiet and unread look
 * the same from here and only one of them is a reason to nudge a person, so
 * an unread thread keeps its watch open with the reason, is tried again every
 * pass, and is written to `engine_events` once a day.
 *
 * The numbers are `RULE` and nowhere else. All it can do is post a Slack
 * message and change its own rows: it closes no loop and edits no record.
 *
 * **PX07 is its first standing use** (`autoCapital`): every open CAPITAL-lane
 * loop and backlog task with an owner this engine can name gets one watch,
 * once, under the SOP "CAPITAL Lane Live-Client Ownership & Escalation". The
 * wait starts when the watch is made, never from the row's old date, so
 * switching this on reminds nobody about the past.
 */
import * as engineEvents from './engineEvents';
import { addedField, fieldLimit, tooLongMessage } from './watchText';
import { query, withTransaction, type Queryable } from './pg';
import * as quota from './quota';
import * as slack from './slack';
import * as genieSlack from './genieSlack';
import * as timers from './timers';
import { isFormerBuilder } from './sources';
import * as watchPenalty from './watchPenalty';
import * as watchLessons from './watchLessons';
import * as cp from './watchCheckpoints';
import * as engineWrite from './engineWrite';
import { appendTo } from './mcp/writeTools';

export const RULE = {
  wait_hours: 24,
  min_wait_hours: 1,
  max_wait_hours: 168,
  max_reminders: 3,
  /** Reminders and escalations posted per UTC day, across every watch. */
  daily_cap: 12,
  /** A watched thread is re-read at most this often while it is not yet due. */
  recheck_minutes: 30,
  tick_seconds: 300,
  /** Watches looked at in one pass, oldest check first. */
  per_pass: 40,
  /** Longest a watch can be snoozed, from now (18 Oct 2026, Destiny). */
  max_snooze_days: 14,
  /**
   * One reminder per person per this many hours, across all their watches (22 Oct 2026, Jason in
   * #workflow-logs-destiny 1792680780.486439): two watches on one person must never both nudge them
   * back to back. The second waits and goes on a later pass.
   */
  owner_gap_hours: 12,
  /**
   * The in-thread reminders slow down (30 Oct 2026, Jason's reminder contract in #workflow-logs-destiny
   * 1793376980.352649): reminder 1 after the watch's own wait (24 hours by default), reminder 2 after
   * 72 hours quiet, reminder 3 after 7 days quiet. The escalation after the third still waits the
   * watch's own wait. They are an audit trail in each thread; the combined DM below is the reminder.
   */
  thread_step_hours: [24, 72, 168],
  /** One combined DM per person per this many hours, listing every open watch they hold (30 Oct 2026). */
  digest_gap_hours: 12,
  /** Watches named in one DM; the rest are counted and linked. */
  digest_max_listed: 25,
} as const;

/** Where a person sees all their watches. */
const WATCHES_PAGE = `${(process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/$/, '')}/bays?tab=decision-watch`;

/** Destiny and Jason: who an escalation names, and who may close anybody's watch. */
export const APPROVERS = ['U0A9V97949F', 'U0AEW3TBYH1'] as const;
const CAPITAL_SOP = 'SOP -- CAPITAL Lane Live-Client Ownership & Escalation (BHARAG 8caa5d47-3d6c-43da-8a79-67f823ca87a4)';

/** `escalating` is held for the moment an escalation is being posted, and by nothing else. */
export type WatchStatus = 'watching' | 'escalating' | 'answered' | 'moved' | 'escalated' | 'cancelled';
export const OPEN_STATUS: WatchStatus = 'watching';

export interface WatchRow {
  id: string;
  watch_id: string;
  decision: string;
  owner_user_id: string;
  owner_name: string | null;
  lane: string | null;
  sop_refs: string | null;
  ns_refs: string | null;
  next_step: string | null;
  channel_id: string | null;
  thread_ts: string | null;
  thread_link: string | null;
  record_kind: string | null;
  record_id: string | null;
  status: WatchStatus;
  close_reason: string | null;
  closed_by: string | null;
  closed_at: Date | null;
  wait_minutes: number;
  max_reminders: number;
  reminders_sent: number;
  quiet_since: Date;
  last_reminder_at: Date | null;
  last_reminder_ts: string | null;
  last_checked_at: Date | null;
  last_error: string | null;
  created_at: Date;
  created_by: string | null;
  created_via: string | null;
  auto_key: string | null;
  record_hash: string | null;
  fixture: boolean;
  /**
   * Kept as history. Until 26 Oct 2026 true meant the owner's first reply closed the watch; since then
   * no reply closes a watch, every row is false, and nothing reads it to decide (migration 96).
   */
  close_on_reply: boolean;
  /** No reminder or escalation is posted before this; the watch stays open and replies still count (18 Oct 2026, migration 82). */
  snoozed_until: Date | null;
  snoozed_by: string | null;
  /**
   * The proof a behaviour watch closes on, as the person who set it wrote it (28 Nov 2026, Jason's SOP
   * 88f178e6: behaviour watches gated on proof are not cancelled silently; migration 165). While set, only
   * proof_gate_by may close the watch, cancelled or answered, and a linked record closing does not move it.
   */
  proof_gate: string | null;
  proof_gate_by: string | null;
  proof_gate_at: Date | null;
  /**
   * The upstream item this watch waits on (6 Dec 2026, Destiny; LOOP-1796135243687-XC83, Jason in D0ADPRRQW5C
   * 1796133129.574059): a DW-, LOOP- or TASK- id. While it is open no reminder or escalation is posted and the
   * owner is not counted as able to act; when it closes the watch is released and its full wait starts again
   * from then. Its thread is still read and a reply still counts (migration 231).
   */
  waits_on: string | null;
  waits_on_by: string | null;
  waits_on_at: Date | null;
  /**
   * An owner message at or before this is not an answer. Set when a snooze is asked for: the
   * owner asking Bays "snooze this" in the thread is a message from the owner, and on a
   * single-part watch it would otherwise close the watch it asked to pause (18 Oct 2026).
   */
  owner_seen_until: Date | null;
  /** Dated checkpoints (31 Dec 2026, BKZY). Set, they replace the wait-based reminders and the escalation. */
  checkpoints?: cp.Checkpoint[] | null;
  history: Array<{ at: string; what: string; post?: string }>;
}

const newId = (now = Date.now()) => `DW-${now}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'X')}`;
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const hoursWords = (minutes: number) => {
  if (minutes < 90) return `${Math.max(1, Math.round(minutes))} minutes`;
  const h = Math.round(minutes / 60);
  return h % 24 === 0 && h >= 24 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${h} hours`;
};

/**
 * When the wait is counted from: the last movement, or the end of a snooze if that is later. A snooze
 * that ends gives the owner a fresh full wait rather than a reminder the moment it lifts (22 Oct 2026,
 * Jason: an unsnoozed watch fired at once on top of a new one for the same person).
 */
export function waitFrom(w: Pick<WatchRow, 'quiet_since'> & { snoozed_until?: Date | null }, quietSince: Date = new Date(w.quiet_since)): Date {
  const end = w.snoozed_until ? new Date(w.snoozed_until).getTime() : 0;
  return new Date(Math.max(quietSince.getTime(), end));
}

/**
 * How long this watch waits before its next post (30 Oct 2026): the first reminder after its own wait,
 * the second after 72 hours quiet, the third after 7 days quiet (RULE.thread_step_hours), never shorter
 * than its own wait; an escalation after its own wait, as before.
 */
export function stepWaitMinutes(w: Pick<WatchRow, 'wait_minutes' | 'reminders_sent' | 'max_reminders'>): number {
  if (w.reminders_sent <= 0 || w.reminders_sent >= w.max_reminders) return w.wait_minutes;
  const steps = RULE.thread_step_hours;
  return Math.max(w.wait_minutes, steps[Math.min(w.reminders_sent, steps.length - 1)] * 60);
}

/** What a watch with checkpoints shows when none is left to post: it is never due again. */
const NEVER = new Date('9999-01-01T00:00:00Z');

export function dueAt(w: Pick<WatchRow, 'quiet_since' | 'wait_minutes' | 'reminders_sent' | 'max_reminders'> & { snoozed_until?: Date | null; checkpoints?: cp.Checkpoint[] | null }): Date {
  if (cp.replacesReminders(w.checkpoints)) return cp.nextStep(w.checkpoints as cp.Checkpoint[])?.at ?? NEVER;
  return new Date(waitFrom(w).getTime() + stepWaitMinutes(w) * 60_000);
}

/** A Slack permalink for a thread, built here so a row never depends on one being handed in. */
export function permalink(channel: string, ts: string): string {
  return `https://bayshorizonnetwork.slack.com/archives/${channel}/p${ts.replace('.', '')}`;
}

/** `…/archives/C…/p1791733223226019` (with or without `?thread_ts=`) to its channel and the thread's root ts. */
export function parseThreadLink(link: string): { channel: string; ts: string } | null {
  try {
    const u = new URL(link.trim().replace(/^<|>$/g, '').split('|')[0]);
    const m = u.pathname.match(/\/archives\/([CGD][A-Z0-9]+)\/p(\d{16})/);
    if (!m) return null;
    const root = u.searchParams.get('thread_ts');
    return { channel: m[1], ts: root && /^\d+\.\d+$/.test(root) ? root : `${m[2].slice(0, -6)}.${m[2].slice(-6)}` };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ open */

export interface OpenInput {
  decision: string;
  owner_user_id: string;
  owner_name?: string | null;
  lane?: string | null;
  sop_refs?: string | null;
  ns_refs?: string | null;
  next_step?: string | null;
  channel_id?: string | null;
  thread_ts?: string | null;
  record_kind?: 'loops' | 'lane_backlog' | null;
  record_id?: string | null;
  wait_minutes?: number;
  created_by?: string | null;
  created_via?: string | null;
  auto_key?: string | null;
  fixture?: boolean;
  /** Ignored since 26 Oct 2026: no reply closes a watch. Kept so an older caller is not refused. */
  close_on_reply?: boolean;
}

/** Another open watch on the same person, so the caller can see an ask that is already being watched elsewhere. */
export interface OtherWatch { watch_id: string; decision: string; thread_link: string | null; record_id: string | null; snoozed_until: string | null }
export type OpenResult = { ok: true; created: boolean; watch: WatchRow; others: OtherWatch[]; penalty_warning?: { posted: boolean; link?: string; error?: string } | null } | { ok: false; reason: string; message: string };

/** The owner's other open watches, newest first (22 Oct 2026: two watches on Kaiqi for one ask, in two threads). */
export async function otherOpen(owner: string, except: string): Promise<OtherWatch[]> {
  const r = await query<WatchRow>(
    `SELECT * FROM engine_decision_watches WHERE owner_user_id = $1 AND watch_id <> $2 AND status = 'watching' AND fixture = false ORDER BY created_at DESC LIMIT 10`,
    [owner, except],
  );
  return r.rows.map((x) => ({ watch_id: x.watch_id, decision: clip(x.decision, 240), thread_link: x.thread_link, record_id: x.record_id, snoozed_until: iso(x.snoozed_until) }));
}

async function ownerName(userId: string): Promise<string | null> {
  const r = await query<{ name: string | null }>(`SELECT fields->>'name' AS name FROM engine_builder_profiles WHERE natural_id = $1 LIMIT 1`, [userId]).catch(() => ({ rows: [] as Array<{ name: string | null }> }));
  return r.rows[0]?.name ?? null;
}

/**
 * The linked record as it is now. `hash` is of its fields: `updated_at` is set
 * on every write, changed or not, so a repeated post from n8n would otherwise
 * read as movement and a watch would never come due.
 */
async function recordState(kind: string, id: string): Promise<{ found: boolean; done: boolean; hash: string | null; label: string }> {
  if (kind === 'loops') {
    const r = await query<{ status: string | null; hash: string }>(
      `SELECT fields->>'Status' AS status, md5(fields::text) AS hash FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`,
      [id],
    );
    const row = r.rows[0];
    return { found: Boolean(row), done: row?.status === 'Closed', hash: row?.hash ?? null, label: `loop ${id}` };
  }
  const r = await query<{ status: string | null; hash: string }>(
    `SELECT fields->>'status' AS status, md5(fields::text) AS hash FROM engine_lane_backlog WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`,
    [id],
  );
  const row = r.rows[0];
  const st = (row?.status ?? '').toLowerCase();
  return { found: Boolean(row), done: st === 'false' || st === 'done' || st === 'closed', hash: row?.hash ?? null, label: `backlog task ${id}` };
}

/**
 * The other loops and tasks a watch's condition names, besides the one it is linked to (30 Dec 2026).
 * DW-1798572878569-GRLG waited on WH6L and WRDW both closed, was linked to WH6L, and closed as moved when
 * WH6L closed with WRDW still Open. Full ids only, read from the decision (the condition), never the next step.
 */
export function alsoNamed(w: { decision: string; record_id: string | null }): string[] {
  const ids = (w.decision ?? '').match(/\b(?:LOOP|TASK)-\d{10,}-[A-Z0-9]{4}\b/g) ?? [];
  return [...new Set(ids)].filter((id) => id !== w.record_id);
}

/** The named ones still open: a watch never closes with its linked record while any is. */
async function stillOpen(ids: string[]): Promise<string[]> {
  const open: string[] = [];
  for (const id of ids) {
    const st = await recordState(id.startsWith('LOOP-') ? 'loops' : 'lane_backlog', id);
    if (st.found && !st.done) open.push(id);
  }
  return open;
}

/**
 * Opens a watch. A second ask for the same thread, owner and linked record while
 * the first is still open answers the first (`created: false`): Jason's messages
 * routinely reach Bays twice, once in the thread and once in a DM.
 * 19 Nov 2026 (INC-BAYS.AGENT-117): the linked record is part of the key. One
 * message from Jason asked for two loops with a watch on each, in one thread, on
 * one owner; the second watch was answered with the first (a different loop) and
 * never made. A watch with no linked record keys on '' as before.
 */
/**
 * The open evidence loops of a decision watch (SOP 5a501f7c, 2 Dec 2026): loops still Open or In Progress whose Parent
 * field names the watch, one row per loop_id (the newest, as countOpenLoops reads them). open_decision_watch uses it to
 * turn a DW- id passed as record_id into the loop that tracks it.
 */
export async function evidenceLoopsFor(watchId: string): Promise<string[]> {
  const r = await query<{ id: string }>(
    `SELECT id FROM (
       SELECT DISTINCT ON (COALESCE(fields->>'loop_id', natural_id)) COALESCE(fields->>'loop_id', natural_id) AS id, fields->>'Status' AS status
         FROM engine_loops WHERE upper(trim(fields->>'Parent')) = upper(trim($1))
        ORDER BY COALESCE(fields->>'loop_id', natural_id), updated_at DESC NULLS LAST) x
      WHERE status IN ('Open', 'In Progress') ORDER BY id`,
    [watchId],
  );
  return r.rows.map((x) => x.id);
}

export async function open(input: OpenInput): Promise<OpenResult> {
  const decision = input.decision.trim();
  if (decision.length < 8) return { ok: false, reason: 'decision_required', message: 'Say what is being waited on, in a sentence.' };
  if (!/^[UW][A-Z0-9]{6,}$/.test(input.owner_user_id)) return { ok: false, reason: 'owner_required', message: `"${input.owner_user_id}" is not a Slack user id (U…). A watch needs the person who owes the answer.` };
  if (isFormerBuilder(input.owner_user_id)) return { ok: false, reason: 'owner_former', message: `<@${input.owner_user_id}> has left BHA, so nothing can be waited on from them. Open the watch on whoever owns the work now (their lane went to Destiny).` };
  const hasThread = Boolean(input.channel_id && input.thread_ts);
  const hasRecord = Boolean(input.record_kind && input.record_id);
  if (!hasThread && !hasRecord) return { ok: false, reason: 'nothing_to_watch', message: 'A watch needs a Slack thread, a loop or a backlog task to watch.' };
  let recordHash: string | null = null;
  if (hasRecord) {
    const st = await recordState(input.record_kind as string, input.record_id as string);
    recordHash = st.hash;
    if (!st.found) return { ok: false, reason: 'record_not_found', message: `No ${st.label} is held, so there is nothing to watch.` };
    if (st.done) return { ok: false, reason: 'record_already_done', message: `The ${st.label} is already closed, so there is nothing to wait for.` };
  }
  const wait = Math.round(input.wait_minutes ?? RULE.wait_hours * 60);
  const floor = input.fixture ? 1 : RULE.min_wait_hours * 60;
  if (!(wait >= floor && wait <= RULE.max_wait_hours * 60)) {
    return { ok: false, reason: 'bad_wait', message: `The wait must be between ${RULE.min_wait_hours} and ${RULE.max_wait_hours} hours.` };
  }

  if (hasThread) {
    const held = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE channel_id = $1 AND thread_ts = $2 AND owner_user_id = $3 AND COALESCE(record_id, '') = $4 AND status = 'watching' LIMIT 1`, [input.channel_id, input.thread_ts, input.owner_user_id, hasRecord ? input.record_id : '']);
    if (held.rows[0]) return { ok: true, created: false, watch: held.rows[0], others: await otherOpen(input.owner_user_id, held.rows[0].watch_id) };
  }
  const id = newId();
  const name = input.owner_name ?? (await ownerName(input.owner_user_id));
  const r = await query<WatchRow>(
    `INSERT INTO engine_decision_watches
       (watch_id, decision, owner_user_id, owner_name, lane, sop_refs, ns_refs, next_step, channel_id, thread_ts, thread_link,
        record_kind, record_id, wait_minutes, max_reminders, created_by, created_via, auto_key, fixture, history, record_hash, close_on_reply)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [
      id,
      clip(decision, 1500),
      input.owner_user_id,
      name,
      input.lane?.trim() || null,
      input.sop_refs?.trim() || null,
      input.ns_refs?.trim() || null,
      input.next_step?.trim() || null,
      hasThread ? input.channel_id : null,
      hasThread ? input.thread_ts : null,
      hasThread ? permalink(input.channel_id as string, input.thread_ts as string) : null,
      hasRecord ? input.record_kind : null,
      hasRecord ? input.record_id : null,
      wait,
      RULE.max_reminders,
      input.created_by ?? null,
      input.created_via ?? null,
      input.auto_key ?? null,
      input.fixture === true,
      JSON.stringify([{ at: new Date().toISOString(), what: `opened${input.created_via ? ` through ${input.created_via}` : ''}` }]),
      recordHash,
      false,
    ],
  );
  if (!r.rows[0]) {
    // The unique index refused it: the same thread, owner and record, or the same auto key, landed a moment ago.
    const again = input.auto_key
      ? await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE auto_key = $1 LIMIT 1`, [input.auto_key])
      : await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE channel_id = $1 AND thread_ts = $2 AND owner_user_id = $3 AND COALESCE(record_id, '') = $4 AND status = 'watching' LIMIT 1`, [input.channel_id, input.thread_ts, input.owner_user_id, hasRecord ? input.record_id : '']);
    if (again.rows[0]) return { ok: true, created: false, watch: again.rows[0], others: await otherOpen(input.owner_user_id, again.rows[0].watch_id) };
    return { ok: false, reason: 'not_recorded', message: 'The watch could not be recorded.' };
  }
  const w = r.rows[0];
  await event('decision_watch_opened', w, `dw:${w.watch_id}:opened`, { owner: w.owner_user_id, wait_minutes: w.wait_minutes, via: w.created_via });
  return { ok: true, created: true, watch: w, others: await otherOpen(w.owner_user_id, w.watch_id), penalty_warning: await openWarning(w) };
}

/**
 * The pay penalty warning on watch open (3 Dec 2026): an in-scope watch, with the rule on, gets one note
 * in its thread (or its owner's DM when it has no thread) as soon as it is opened, like its reminders.
 * Never able to undo the open: a note Slack refuses is kept on the watch's history and in the answer.
 */
async function openWarning(w: WatchRow): Promise<{ posted: boolean; link?: string; error?: string } | null> {
  if (w.fixture) return null;
  try {
    const warning = await watchPenalty.warningFor(w);
    if (!warning) return null;
    // One warning per person per thread a day: two watches opened on one message put two identical notes under it
    // (31 Dec 2026, DW-1798717718647-LFZR and DW-1798717722527-BBPO, four seconds apart).
    if (w.thread_ts && w.channel_id) {
      const said = await query<{ watch_id: string }>(
        `SELECT watch_id FROM engine_decision_watches, jsonb_array_elements(history) h
          WHERE channel_id = $1 AND thread_ts = $2 AND owner_user_id = $3 AND watch_id <> $4
            AND h->>'what' LIKE 'pay penalty warning posted%' AND (h->>'at')::timestamptz > now() - interval '24 hours' LIMIT 1`,
        [w.channel_id, w.thread_ts, w.owner_user_id, w.watch_id],
      );
      if (said.rows[0]) {
        await query(`UPDATE engine_decision_watches SET history = history || $2::jsonb WHERE watch_id = $1`, [w.watch_id, JSON.stringify([{ at: new Date().toISOString(), what: `pay penalty warning not repeated: already in this thread for ${said.rows[0].watch_id}` }])]);
        return { posted: false };
      }
    }
    const text = watchPenalty.openWarningText(w.owner_user_id, w.watch_id, warning);
    const p = w.thread_ts && w.channel_id ? await post(w.channel_id, text, w.thread_ts, w.owner_user_id) : await post(w.owner_user_id, text, null);
    const now = new Date();
    if (!p.ok) {
      await query(`UPDATE engine_decision_watches SET history = history || $2::jsonb WHERE watch_id = $1`, [w.watch_id, JSON.stringify([{ at: now.toISOString(), what: `pay penalty warning not posted: ${clip(p.error, 300)}` }])]);
      return { posted: false, error: p.error };
    }
    const link = permalink(p.channel, p.ts);
    await query(`UPDATE engine_decision_watches SET history = history || $2::jsonb WHERE watch_id = $1`, [w.watch_id, JSON.stringify([{ at: now.toISOString(), what: `pay penalty warning posted as ${p.as} (${link})`, post: 'true' }])]);
    await fallbackEvent(w, 'open warning', p, now);
    await event('decision_watch_penalty_warned', w, `dw:${w.watch_id}:penalty-warned`, { link, posted_as: p.as });
    return { posted: true, link };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[decision-watch] pay penalty warning for ${w.watch_id} failed: ${error}`);
    return { posted: false, error };
  }
}

async function event(type: string, w: WatchRow, dedupe: string, detail: Record<string, unknown>): Promise<void> {
  if (w.fixture) return;
  await engineEvents
    .record({ event_type: type, subject_id: w.watch_id, lane: w.lane ?? 'BAYS', actor: 'decision watch', source_ref: w.thread_link ?? (w.record_id ? `${w.record_kind} ${w.record_id}` : null), detail: { decision: clip(w.decision, 300), ...detail }, dedupe_key: dedupe })
    .catch((e) => console.error(`[decision-watch] event ${type} for ${w.watch_id} not recorded: ${e instanceof Error ? e.message : String(e)}`));
}

/* ----------------------------------------------------------------- close */

async function settle(w: WatchRow, status: WatchStatus, reason: string, by: string | null, now: Date, from: WatchStatus = 'watching'): Promise<void> {
  if (await writeClose({ query }, w, status, reason, by, now, from)) await closeEvent(w, status, reason, by);
}

/** The close itself, on the pool or on a transaction's client. True when the watch was still at `from`. */
async function writeClose(db: Queryable, w: WatchRow, status: WatchStatus, reason: string, by: string | null, now: Date, from: WatchStatus): Promise<boolean> {
  const r = await db.query(
    `UPDATE engine_decision_watches
        SET status = $2, close_reason = $3, closed_by = $4, closed_at = $5, last_error = NULL,
            history = history || $6::jsonb
      WHERE watch_id = $1 AND status = $7`,
    [w.watch_id, status, clip(reason, 600), by, now.toISOString(), JSON.stringify([{ at: now.toISOString(), what: `${status}${from === 'escalated' ? ' after escalation' : ''}: ${clip(reason, 300)}` }]), from],
  );
  return Boolean(r.rowCount);
}

async function closeEvent(w: WatchRow, status: WatchStatus, reason: string, by: string | null): Promise<void> {
  await event(status === 'escalated' ? 'decision_watch_escalated' : 'decision_watch_closed', w, `dw:${w.watch_id}:${status}`, { status, reason: clip(reason, 300), by });
}

export type CloseResult = { ok: true; watch_id: string; status: WatchStatus } | { ok: false; reason: string; message: string };

/**
 * What counts as proof for a close (26 Oct 2026, Destiny: "it has to be closed on proof"): a link to
 * where it was shown done or where the owner said to close it (a Slack message, a PR, a dashboard
 * page), or the id of the record that settles it (a loop, a task, another watch it was folded into, an
 * incident, an evidence record, a file record, a milestone, an SOP). A sentence alone is not proof. EV- was
 * missing until 30 Dec 2026, and six closes of a watch with its evidence record named were refused that day.
 */
export const PROOF_RE = /https?:\/\/\S+|\b(?:LOOP|TASK|DW|INC|REP|CODEX|CAND|BP|EV|MS|FA)-[A-Z0-9.-]+\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
export function hasProof(proof: string | null | undefined): boolean {
  return typeof proof === 'string' && PROOF_RE.test(proof);
}

/** A close that says it is folding this watch into another, so another has to carry the ask on. */
const DUPLICATE_RE = /\bduplicat|\bfold|\bsupersed|\bmerged\b|\bsame ask\b/i;
const WATCH_ID_RE = /\bDW-\d{10,}-[A-Z0-9]{4}\b/gi;

/**
 * Which watches a close leaves to carry the ask on (29 Dec 2026, Jason: "one watch, never zero"). Null when the close
 * is not a duplicate close. A DW- id in the proof is the survivor (close_decision_watch's "folded into"); otherwise the
 * ones a duplicate or fold reason names. Empty means it says it is a duplicate and names no survivor. Pure.
 */
export function survivorsNamed(watchId: string, status: 'answered' | 'cancelled', reason: string, proof?: string | null): string[] | null {
  const ids = (text: string) => [...new Set((text.match(WATCH_ID_RE) ?? []).map((id) => id.toUpperCase()))].filter((id) => id !== watchId.toUpperCase());
  const inProof = ids(proof ?? '');
  if (status === 'cancelled' && inProof.length) return inProof;
  if (!DUPLICATE_RE.test(reason)) return null;
  const named = inProof.length ? inProof : ids(reason);
  // "fold" and "merged" also describe work, not watches: only the word duplicate is refused when no watch is named.
  return named.length || /\bduplicat/i.test(reason) ? named : null;
}

/** Why a duplicate close may not run, or null when a named survivor is open. Pure. */
export function survivorRefusal(watchId: string, named: string[], rows: Array<{ watch_id: string; status: string }>): { ok: false; reason: string; message: string } | null {
  if (!named.length) return { ok: false, reason: 'survivor_required', message: `${watchId} was not closed: a duplicate is closed only into a watch that stays open. Name that watch's full id (DW-…) as proof.` };
  if (named.some((id) => rows.some((r) => r.watch_id === id && r.status === 'watching'))) return null;
  const found = named.map((id) => `${id} is ${rows.find((r) => r.watch_id === id)?.status ?? 'not on record'}`).join('; ');
  return { ok: false, reason: 'survivor_not_open', message: `${watchId} was not closed: ${found}, so closing it would leave no open watch on the ask. Keep ${watchId} open, or name an open watch that carries it.` };
}

/** The same check without closing or locking, for a dry run. */
export async function duplicateGap(watchId: string, status: 'answered' | 'cancelled', reason: string, proof?: string | null): Promise<{ ok: false; reason: string; message: string } | null> {
  const named = survivorsNamed(watchId, status, reason, proof);
  if (!named) return null;
  const r = await query<{ watch_id: string; status: string }>(`SELECT watch_id, status FROM engine_decision_watches WHERE watch_id = ANY($1)`, [named]);
  return survivorRefusal(watchId, named, r.rows);
}

/**
 * A duplicate close: the survivor and the watch being closed are locked together, in id order, and the survivor is
 * read under that lock. Two closes naming each other therefore run one after the other, and the second is refused
 * (YBTK and 4Q6V, 29 Dec 2026, were each closed as a duplicate of the other).
 */
async function settleDuplicate(w: WatchRow, named: string[], status: WatchStatus, reason: string, by: string, now: Date): Promise<{ ok: false; reason: string; message: string } | null> {
  const refused = await withTransaction(async (db) => {
    const locked = await db.query<{ watch_id: string; status: string }>(
      `SELECT watch_id, status FROM engine_decision_watches WHERE watch_id = ANY($1) ORDER BY watch_id FOR UPDATE`,
      [[w.watch_id, ...named]],
    );
    const gap = survivorRefusal(w.watch_id, named, locked.rows);
    if (gap) return gap;
    if (await writeClose(db, w, status, reason, by, now, w.status)) return null;
    return { ok: false as const, reason: 'changed', message: `${w.watch_id} changed just now; read it again.` };
  });
  if (!refused) await closeEvent(w, status, reason, by);
  return refused;
}

/**
 * A person, or Bays for a person, closing a watch. The requester, the owner, Destiny or Jason may, and
 * only with proof: a link or record id showing it was settled, or showing the owner asked for it closed.
 */
export async function close(watchId: string, by: string, status: 'answered' | 'cancelled', reason: string, now = new Date(), proof?: string | null): Promise<CloseResult> {
  const evidence = (proof ?? '').trim() || reason;
  if (!hasProof(evidence)) {
    return { ok: false, reason: 'proof_required', message: `${watchId} is closed only on proof: pass proof as a link to where it was shown done or where the owner said to close it (a Slack message, a PR, a dashboard page), or the id of the record that settles it (LOOP-…, TASK-…, the DW-… it was folded into). A promise to do it is not proof; leave the watch open, or snooze it to the date it is due.` };
  }
  const found = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE watch_id = $1`, [watchId]);
  const w = found.rows[0];
  if (!w) return { ok: false, reason: 'not_found', message: `No watch has the id "${watchId}". Use list_decision_watches to find it.` };
  const blocked = closableFrom(w.status, by);
  if (blocked) return { ok: false, reason: blocked.reason, message: `${watchId} ${blocked.message}` };
  const may = by === w.created_by || by === w.owner_user_id || (APPROVERS as readonly string[]).includes(by);
  if (!may) return { ok: false, reason: 'not_permitted', message: `${watchId} can be closed by the person who asked for it, by its owner <@${w.owner_user_id}>, or by Destiny or Jason.` };
  const gated = gateRefusal(w, by);
  if (gated) return gated;
  const why = proof && !reason.includes(proof.trim()) ? `${reason} Proof: ${proof.trim()}` : reason;
  const named = survivorsNamed(watchId, status, reason, proof);
  if (named) {
    const refused = await settleDuplicate(w, named, status, why, by, now);
    if (refused) return refused;
  } else await settle(w, status, why, by, now, w.status);
  return { ok: true, watch_id: watchId, status };
}

/**
 * Which watches a close may act on (4 Dec 2026, Destiny: DW-1795199802687-ISHV was met after it
 * escalated, Jason ruled it closed, and nobody could close it). An open watch closes as before. An
 * escalated watch has gone to Jason and Destiny, so only they close it, on proof, once they have ruled;
 * its close is dated and kept after the escalation in its history. Anything else is already settled.
 * Pure, so the rule is tested without a database.
 */
export function closableFrom(status: WatchStatus, by: string): { reason: string; message: string } | null {
  if (status === 'watching') return null;
  if (status === 'escalated') {
    if ((APPROVERS as readonly string[]).includes(by)) return null;
    return { reason: 'escalated_needs_ruling', message: 'escalated to Jason and Destiny, so only they close it, once they have ruled. Ask one of them; they close it with the same proof.' };
  }
  return { reason: 'already_closed', message: `is already ${status}.` };
}

/** SOP 88f178e6 (Jason, 27 Nov 2026): the SOP a proof-gated watch's refusals name. */
export const PROOF_GATE_SOP = 'SOP -- Behaviour watches gated on proof are not cancelled silently (BHARAG 88f178e6-4a72-4de2-a7bc-f4d803702067)';

/**
 * A watch whose proof_gate is set closes only by the person who set the gate (28 Nov 2026). QW8M was
 * cancelled as "no longer needed" on its owner's word while Jason had set what it closed on; the owner
 * asking is not enough when someone else set the bar. Pure, so the rule is tested without a database.
 */
export function gateRefusal(w: Pick<WatchRow, 'watch_id' | 'proof_gate' | 'proof_gate_by'>, by: string): { ok: false; reason: string; message: string } | null {
  if (!w.proof_gate || !w.proof_gate_by || by === w.proof_gate_by) return null;
  return {
    ok: false,
    reason: 'proof_gated',
    message: `${w.watch_id} is gated on proof set by <@${w.proof_gate_by}>, so only they can close it, on that proof: "${clip(w.proof_gate, 400)}". Post the proof in its thread and ask them to close it; it is not cancelled or closed on anyone else's word (${PROOF_GATE_SOP}).`,
  };
}

/**
 * Opens a closed watch again (26 Oct 2026, Destiny): for a watch that was closed before what it waited on
 * was done. Same id, same thread, same owner; the reminders count from nothing again and the wait starts
 * now. The old close stays in its history. Destiny or Jason only.
 */
export type ReopenResult = { ok: true; watch: WatchRow } | { ok: false; reason: string; message: string };
export async function reopen(watchId: string, by: string, reason: string, now = new Date()): Promise<ReopenResult> {
  if (!(APPROVERS as readonly string[]).includes(by)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason can reopen a watch.' };
  if (reason.trim().length < 3) return { ok: false, reason: 'reason_required', message: 'Say why it is being reopened.' };
  const found = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE watch_id = $1`, [watchId]);
  const w = found.rows[0];
  if (!w) return { ok: false, reason: 'not_found', message: `No watch has the id "${watchId}". Use list_decision_watches to find it.` };
  if (w.status === 'watching') return { ok: false, reason: 'already_open', message: `${watchId} is already open.` };
  if (w.thread_ts) {
    const held = await query<{ watch_id: string }>(`SELECT watch_id FROM engine_decision_watches WHERE channel_id = $1 AND thread_ts = $2 AND owner_user_id = $3 AND COALESCE(record_id, '') = COALESCE($5::text, '') AND status = 'watching' AND watch_id <> $4 LIMIT 1`, [w.channel_id, w.thread_ts, w.owner_user_id, watchId, w.record_id]);
    if (held.rows[0]) return { ok: false, reason: 'another_open', message: `${held.rows[0].watch_id} is already open on this thread for the same person and record. Add to that one with update_decision_watch rather than keeping two.` };
  }
  const line = `reopened by ${by}: ${clip(reason, 300)} (was ${w.status}${w.close_reason ? `: ${clip(w.close_reason, 200)}` : ''})`;
  const r = await query<WatchRow>(
    `UPDATE engine_decision_watches
        SET status = 'watching', close_reason = NULL, closed_by = NULL, closed_at = NULL, last_error = NULL,
            reminders_sent = 0, last_reminder_at = NULL, quiet_since = $2, close_on_reply = false,
            history = history || $3::jsonb
      WHERE watch_id = $1 AND status <> 'watching'
      RETURNING *`,
    [watchId, now.toISOString(), JSON.stringify([{ at: now.toISOString(), what: line }])],
  );
  if (!r.rows[0]) return { ok: false, reason: 'already_open', message: `${watchId} was reopened by someone else just now.` };
  await event('decision_watch_reopened', r.rows[0], `dw:${watchId}:reopened:${now.getTime()}`, { by, reason: clip(reason, 300), was: w.status });
  return { ok: true, watch: r.rows[0] };
}

/* -------------------------------------------------------------- reassign */

/**
 * Hands a watch to a new owner (28 Nov 2026, Jason in C0ASMPYQLG3 1795642017.292079: a watch owned by someone who
 * has left must move to an active owner and count under them). Destiny or Jason only, and only from an owner who
 * has left BHA (`FORMER_BUILDERS`): moving a live person's watch is a different decision, theirs to make. The new
 * owner must be active and have a Builder Profile or be an approver. Same id, thread, record and history; the old
 * owner is a history line and a `decision_watch_reassigned` event. An open watch gets the full wait again under its
 * new owner (reminders from nothing); a closed one keeps its status, so one that breaks the closure SOP now breaks it
 * under someone who can fix it.
 */
export type ReassignResult = { ok: true; watch: WatchRow; from: string; to: string } | { ok: false; reason: string; message: string; held?: string };

/**
 * The open watch the new owner already holds in the same slot (29 Nov 2026, Destiny). One open
 * watch per thread, owner and linked record is the table's own rule (migration 142), so a
 * leaver's open watch cannot be handed to someone who already holds one there: on 29 Nov
 * handing Hardik's 36 over threw on the fifth such watch and left the audit line saying "error"
 * with eleven already moved. Pure: the caller folds the leaver's ask into the watch named here.
 * A closed watch, or one with no thread, never collides.
 */
export function heldSlot(
  w: Pick<WatchRow, 'watch_id' | 'status' | 'channel_id' | 'thread_ts' | 'record_id'>,
  to: string,
  others: Array<Pick<WatchRow, 'watch_id' | 'status' | 'channel_id' | 'thread_ts' | 'record_id' | 'owner_user_id'>>,
): string | null {
  if (w.status !== 'watching' || !w.thread_ts) return null;
  const hit = others.find((o) => o.watch_id !== w.watch_id && o.status === 'watching' && o.owner_user_id === to
    && o.channel_id === w.channel_id && o.thread_ts === w.thread_ts && (o.record_id ?? '') === (w.record_id ?? ''));
  return hit ? hit.watch_id : null;
}
const heldMessage = (watchId: string, to: string, held: string): string =>
  `${watchId} was not handed over: <@${to}> already holds an open watch on the same thread and record (${held}), and a person holds one open watch per thread and record. Add what ${watchId} asks to ${held} with update_decision_watch, then close ${watchId} as folded into it (close_decision_watch, outcome cancelled, proof ${held}).`;

export async function reassign(watchId: string, to: string, by: string, reason: string, now = new Date()): Promise<ReassignResult> {
  if (!(APPROVERS as readonly string[]).includes(by)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason can hand a watch to someone else.' };
  if (reason.trim().length < 3) return { ok: false, reason: 'reason_required', message: 'Say why it is being handed over.' };
  if (!/^[UW][A-Z0-9]{6,}$/.test(to)) return { ok: false, reason: 'owner_required', message: `"${to}" is not a Slack user id (U…).` };
  if (isFormerBuilder(to)) return { ok: false, reason: 'owner_former', message: `<@${to}> has left BHA too; hand it to someone active.` };
  const found = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE watch_id = $1`, [watchId]);
  const w = found.rows[0];
  if (!w) return { ok: false, reason: 'not_found', message: `No watch has the id "${watchId}". Use list_decision_watches to find it.` };
  if (!isFormerBuilder(w.owner_user_id)) return { ok: false, reason: 'owner_active', message: `${watchId} is owned by ${w.owner_name ?? w.owner_user_id}, who is still at BHA. Only a leaver's watches are handed over here.` };
  const name = await ownerName(to);
  if (!name && !(APPROVERS as readonly string[]).includes(to)) return { ok: false, reason: 'no_profile', message: `<@${to}> has no Builder Profile, so a watch cannot wait on them.` };
  const toName = name ?? (to === 'U0A9V97949F' ? 'Jason Bays' : 'Destiny Arupi');
  const open = w.status === 'watching';
  if (open && w.thread_ts) {
    const same = await query<WatchRow>(
      `SELECT watch_id, status, channel_id, thread_ts, record_id, owner_user_id FROM engine_decision_watches
        WHERE status = 'watching' AND owner_user_id = $1 AND channel_id = $2 AND thread_ts = $3`,
      [to, w.channel_id, w.thread_ts],
    );
    const held = heldSlot(w, to, same.rows);
    if (held) return { ok: false, reason: 'new_owner_holds_one', message: heldMessage(watchId, to, held), held };
  }
  const line = `handed from ${w.owner_name ?? w.owner_user_id} (left BHA) to ${toName} by ${by}: ${clip(reason, 300)}`;
  let r: { rows: WatchRow[] };
  try {
    r = await query<WatchRow>(
      `UPDATE engine_decision_watches
          SET owner_user_id = $2, owner_name = $3,
              reminders_sent = CASE WHEN status = 'watching' THEN 0 ELSE reminders_sent END,
              last_reminder_at = CASE WHEN status = 'watching' THEN NULL ELSE last_reminder_at END,
              quiet_since = CASE WHEN status = 'watching' THEN $4::timestamptz ELSE quiet_since END,
              history = history || $5::jsonb
        WHERE watch_id = $1 AND owner_user_id = $6
        RETURNING *`,
      [watchId, to, toName, now.toISOString(), JSON.stringify([{ at: now.toISOString(), what: line }]), w.owner_user_id],
    );
  } catch (e) {
    // The same rule, lost to a race: the new owner opened a watch in that slot between the read and the write.
    if ((e as { code?: string }).code === '23505') return { ok: false, reason: 'new_owner_holds_one', message: `${watchId} was not handed over: <@${to}> already holds an open watch on the same thread and record. Fold ${watchId} into it and close ${watchId} with that watch's id as proof.` };
    throw e;
  }
  if (!r.rows[0]) return { ok: false, reason: 'changed', message: `${watchId} changed owner just now; read it again.` };
  await event('decision_watch_reassigned', r.rows[0], `dw:${watchId}:reassigned:${to}`, { by, from: w.owner_user_id, from_name: w.owner_name, to, to_name: toName, reason: clip(reason, 300), was_open: open });
  return { ok: true, watch: r.rows[0], from: w.owner_user_id, to };
}

/* ---------------------------------------------------------------- update */

export const UPDATABLE = ['sop_refs', 'ns_refs', 'next_step'] as const;
export type Updatable = (typeof UPDATABLE)[number] | 'decision';
/** The longest decision text a rewrite may set (4 Dec 2026). */
export const DECISION_MAX = 3000;
export type UpdateResult =
  | { ok: true; watch: WatchRow; changed: Array<{ field: Updatable; from: string | null; to: string | null }>; flipped?: boolean; unlinked?: string | null; gate?: string | null; owner?: string; dated?: boolean }
  | { ok: false; reason: string; message: string };

/**
 * Sets or adds to the references on a watch that is still open (2026-10-11,
 * Jason, #bha-coordination 1791746835.121559: an SOP written after a watch was
 * opened could not be attached to it, so its reminders could only say "this is
 * quiet"). Three fields and no others: what is being waited on, who owes it and
 * where are what the watch *is*, and changing those is a new watch. `append`
 * adds to what is held instead of replacing it. Every change is a dated line in
 * the watch's history and one `decision_watch_updated` event with both values.
 *
 * `unlinkRecord` takes the linked loop or task off the watch (3 Nov 2026, Jason on
 * DW-1793619895309-KUQN: it must not close when LOOP-1791317275796-MPMD closes,
 * and no tool could say so). Destiny or Jason only, because it removes a way a
 * watch closes. The record's changes stop restarting the wait and its close stops
 * closing the watch, so it then closes on proof alone. Refused on a watch with no
 * thread: the record would be the only thing it could read.
 */
export async function update(watchId: string, by: string, changes: Partial<Record<Updatable, string | null>>, opts: { append?: boolean; replace?: boolean; closeOnReply?: boolean; unlinkRecord?: boolean; proofGate?: string | null; decision?: string; ownerUserId?: string; checkpoints?: unknown; checkpointMet?: { key: string; proof: string }; linkRecord?: { kind: 'loops' | 'lane_backlog'; id: string } } = {}, now = new Date()): Promise<UpdateResult> {
  const found = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE watch_id = $1`, [watchId]);
  const w = found.rows[0];
  if (!w) return { ok: false, reason: 'not_found', message: `No watch has the id "${watchId}". Use list_decision_watches to find it.` };
  // An escalated watch's record can be brought up to date by Destiny or Jason (5 Dec 2026, Jason in C0ASMPYQLG3
  // 1796436047.423069: 7YMB still showed the 3DBC call as open after he ruled GO). Only the decision, next step and
  // references, as a dated history line; it stays escalated and no reminder restarts.
  const dated = opts.checkpoints !== undefined || opts.checkpointMet !== undefined || opts.linkRecord !== undefined;
  const escalatedFix = w.status === 'escalated' && (APPROVERS as readonly string[]).includes(by) && !dated && !opts.unlinkRecord && opts.proofGate === undefined && opts.closeOnReply === undefined && opts.ownerUserId === undefined;
  if (w.status !== 'watching' && !escalatedFix) return { ok: false, reason: 'already_closed', message: `${watchId} is ${w.status}, so its reminders are over and there is nothing to attach a reference to.${w.status === 'escalated' ? ' Destiny or Jason can still correct its decision, next step and references.' : ''}` };
  const may = by === w.created_by || by === w.owner_user_id || (APPROVERS as readonly string[]).includes(by);
  if (!may) return { ok: false, reason: 'not_permitted', message: `${watchId} can be changed by the person who asked for it, by its owner <@${w.owner_user_id}>, or by Destiny or Jason.` };
  if (opts.unlinkRecord && !(APPROVERS as readonly string[]).includes(by)) return { ok: false, reason: 'not_permitted', message: `Only Destiny or Jason can take the linked record off ${watchId}, because that removes a way it closes.` };
  if (opts.unlinkRecord && w.record_id && !w.thread_ts) return { ok: false, reason: 'no_thread', message: `${watchId} has no thread, so its linked ${w.record_id} is the only thing it can read. Open a watch on a thread instead.` };
  const unlinked = opts.unlinkRecord && w.record_id ? w.record_id : null;
  // Checkpoints and linking (31 Dec 2026, BKZY closure bar): dates and the record a watch is judged on are
  // Destiny's or Jason's to set. A checkpoint is marked met with proof by them or the owner.
  let checkpointsTo: cp.Checkpoint[] | null | undefined;
  let linkTo: { kind: 'loops' | 'lane_backlog'; id: string; hash: string | null } | null = null;
  if ((opts.checkpoints !== undefined || opts.linkRecord) && !(APPROVERS as readonly string[]).includes(by)) return { ok: false, reason: 'not_permitted', message: `Only Destiny or Jason set a watch's checkpoints or link a record to it.` };
  if (opts.checkpoints !== undefined) {
    const parsed = cp.parse(opts.checkpoints, w.checkpoints ?? null);
    if (!parsed.ok) return { ok: false, reason: 'bad_checkpoints', message: parsed.message };
    checkpointsTo = parsed.checkpoints.length ? parsed.checkpoints : null;
  }
  if (opts.checkpointMet) {
    const { key, proof } = opts.checkpointMet;
    const held = checkpointsTo ?? w.checkpoints ?? [];
    if (!held.some((c) => c.key === key)) return { ok: false, reason: 'no_such_checkpoint', message: `${watchId} has no checkpoint "${key}".` };
    if (!hasProof(proof)) return { ok: false, reason: 'proof_required', message: 'A checkpoint is met only on proof: a link to where it was shown, or the id of the record that settles it.' };
    checkpointsTo = held.map((c) => (c.key === key ? { ...c, judged_at: now.toISOString(), outcome: 'met' as const, note: proof } : c));
  }
  if (opts.linkRecord) {
    const { kind, id } = opts.linkRecord;
    if (w.record_id && w.record_id !== id) return { ok: false, reason: 'already_linked', message: `${watchId} is linked to ${w.record_id}. Take it off with unlink_record first.` };
    if (!w.record_id) {
      const st = await recordState(kind, id);
      if (!st.found) return { ok: false, reason: 'record_not_found', message: `No ${kind === 'loops' ? 'loop' : 'backlog task'} ${id} is held.` };
      if (st.done) return { ok: false, reason: 'record_closed', message: `${id} is closed, so linking it would close the watch at once.` };
      linkTo = { kind, id, hash: st.hash };
    }
  }
  // The decision text rewritten in place (4 Dec 2026, Jason on PP66 / DW-1793423107291-J0LZ: a new branch
  // of the same decision belongs in the watch that already holds it, not in next_step or a second watch).
  // Destiny or Jason only, always a whole replacement, never cleared: the owner and the thread still cannot change.
  let decisionTo: string | null = null;
  if (opts.decision !== undefined) {
    if (!(APPROVERS as readonly string[]).includes(by)) return { ok: false, reason: 'not_permitted', message: `Only Destiny or Jason can rewrite what ${watchId} is waiting on.` };
    const to = opts.decision.trim();
    if (to.length < 8) return { ok: false, reason: 'decision_required', message: 'Say what is being waited on, in a sentence.' };
    if (to.length > DECISION_MAX) return { ok: false, reason: 'too_long', message: `The decision text is ${to.length} characters; ${DECISION_MAX} at most. Put the literal next action in next_step.` };
    if (to !== w.decision) decisionTo = to;
  }
  // Owner_Correction (20 Dec 2026, Jason in C0ASMPYQLG3 1797785861.572699, Genie Builder V1.5 Test B): a watch whose owner is
  // not the person who closes it is handed to the closer in place, keeping its id, thread and history, so the wait, the
  // reminders and the score land on the right person. Destiny or Jason only, an active builder, and never onto a person
  // who already holds an open watch on the same thread and record (the rule reassign_decision_watches keeps).
  let ownerTo: { id: string; name: string | null } | null = null;
  if (opts.ownerUserId !== undefined) {
    if (!(APPROVERS as readonly string[]).includes(by)) return { ok: false, reason: 'not_permitted', message: `Only Destiny or Jason can change who owns ${watchId}.` };
    const to = opts.ownerUserId.trim();
    if (!/^[UW][A-Z0-9]{6,}$/.test(to)) return { ok: false, reason: 'owner_required', message: `"${to}" is not a Slack user id (U…).` };
    if (isFormerBuilder(to)) return { ok: false, reason: 'owner_former', message: `<@${to}> has left BHA, so nothing can be waited on from them.` };
    if (to !== w.owner_user_id) {
      if (w.thread_ts || w.record_id) {
        const held = await query<{ watch_id: string }>(`SELECT watch_id FROM engine_decision_watches WHERE owner_user_id = $1 AND COALESCE(channel_id,'') = COALESCE($2::text,'') AND COALESCE(thread_ts,'') = COALESCE($3::text,'') AND COALESCE(record_id,'') = COALESCE($4::text,'') AND status = 'watching' AND watch_id <> $5 LIMIT 1`, [to, w.channel_id, w.thread_ts, w.record_id, watchId]);
        if (held.rows[0]) return { ok: false, reason: 'new_owner_holds_one', message: `<@${to}> already holds ${held.rows[0].watch_id} on the same thread and record. Add what ${watchId} asks to that one and close ${watchId} as folded into it.` };
      }
      ownerTo = { id: to, name: await ownerName(to) };
    }
  }
  // The proof gate (28 Nov 2026): set by Destiny or Jason; once set, changed or lifted only by whoever set it.
  let gate: { to: string | null } | null = null;
  if (opts.proofGate !== undefined) {
    const to = typeof opts.proofGate === 'string' ? opts.proofGate.trim() || null : null;
    if (!(APPROVERS as readonly string[]).includes(by)) return { ok: false, reason: 'not_permitted', message: `Only Destiny or Jason can set the proof a watch closes on.` };
    if (w.proof_gate && w.proof_gate_by && w.proof_gate_by !== by) return { ok: false, reason: 'proof_gated', message: `${watchId}'s proof gate was set by <@${w.proof_gate_by}>; only they can change or lift it (${PROOF_GATE_SOP}).` };
    if (to && to.length < 10) return { ok: false, reason: 'proof_gate_too_short', message: 'Say what proof the watch closes on, in a sentence.' };
    if (to !== (w.proof_gate ?? null)) gate = { to };
  }
  const changed: Array<{ field: Updatable; from: string | null; to: string | null }> = [];
  for (const field of UPDATABLE) {
    if (!(field in changes)) continue;
    const given = changes[field];
    const from = w[field] ?? null;
    let to = typeof given === 'string' ? given.trim() || null : null;
    // Adds by default (14 Oct 2026): a replace dropped Jason's three-point next step on DW-1791901078077-O0B8.
    // Only `replace: true`, or an empty string to clear a field, takes what is held away.
    const append = opts.replace !== true && opts.append !== false;
    const adding = Boolean(to && append && from);
    if (to && append && from) to = addedField(field, from, to, now);
    // 17 Nov 2026 (3ZQV, INC-BAYS.AGENT-105/106): 6,000 for next_step, and a full one is never rewritten shorter by an agent.
    if (to && to.length > fieldLimit(field)) return { ok: false, reason: 'too_long', message: tooLongMessage(field, to.length, adding) };
    if (to !== from) changed.push({ field, from, to });
  }
  // close_on_reply is history since 26 Oct 2026: no reply closes a watch, so there is nothing to flip.
  const flip = false;
  if (decisionTo !== null) changed.unshift({ field: 'decision' as Updatable, from: w.decision, to: decisionTo });
  if (!changed.length && !flip && !unlinked && !gate && !ownerTo && checkpointsTo === undefined && !linkTo) return { ok: true, watch: w, changed, flipped: false, unlinked: null };
  const next = Object.fromEntries(changed.map((c) => [c.field, c.to])) as Partial<Record<Updatable, string | null>>;
  const lines = changed.map((c) =>
    c.from && c.to && c.to.startsWith(c.from)
      ? `${c.field} added to: "${clip(c.to.slice(c.from.length).replace(/^(\n|; )/, ''), 200)}"`
      : `${c.field} ${c.from ? 'changed' : 'set'}${c.to ? ` to "${clip(c.to, 200)}"` : ' to nothing'}`,
  );
  if (flip) lines.push(opts.closeOnReply ? 'a reply from the owner now closes it' : 'more than one part: a reply from the owner no longer closes it');
  if (gate) lines.push(gate.to ? `gated on proof: only ${by} closes it, on "${clip(gate.to, 300)}"` : 'proof gate lifted');
  if (checkpointsTo !== undefined) lines.push(opts.checkpointMet ? `checkpoint ${opts.checkpointMet.key} met: ${clip(opts.checkpointMet.proof, 200)}` : checkpointsTo ? `checkpoints set: ${checkpointsTo.map((c) => `${c.key} ${c.due_at}`).join(', ')}` : 'checkpoints cleared: back to the wait-based reminders');
  if (linkTo) lines.push(`linked to ${linkTo.kind === 'loops' ? 'loop' : 'backlog task'} ${linkTo.id}`);
  if (ownerTo) lines.push(`owner changed from <@${w.owner_user_id}> to <@${ownerTo.id}> (Owner_Correction)`);
  if (unlinked) lines.push(`no longer linked to ${w.record_kind === 'loops' ? 'loop' : 'backlog task'} ${unlinked}: it closes on proof alone`);
  const line = lines.join('; ');
  const r = await query<WatchRow>(
    `UPDATE engine_decision_watches
        SET sop_refs = CASE WHEN $2::boolean THEN $3 ELSE sop_refs END,
            ns_refs = CASE WHEN $4::boolean THEN $5 ELSE ns_refs END,
            next_step = CASE WHEN $6::boolean THEN $7 ELSE next_step END,
            close_on_reply = CASE WHEN $9::boolean THEN $10 ELSE close_on_reply END,
            record_kind = CASE WHEN $11::boolean THEN NULL ELSE record_kind END,
            record_id = CASE WHEN $11::boolean THEN NULL ELSE record_id END,
            record_hash = CASE WHEN $11::boolean THEN NULL ELSE record_hash END,
            proof_gate = CASE WHEN $12::boolean THEN $13 ELSE proof_gate END,
            proof_gate_by = CASE WHEN $12::boolean THEN (CASE WHEN $13::text IS NULL THEN NULL ELSE $14 END) ELSE proof_gate_by END,
            proof_gate_at = CASE WHEN $12::boolean THEN (CASE WHEN $13::text IS NULL THEN NULL ELSE $15::timestamptz END) ELSE proof_gate_at END,
            decision = COALESCE($16::text, decision),
            owner_user_id = COALESCE($18::text, owner_user_id),
            owner_name = CASE WHEN $18::text IS NOT NULL THEN $19 ELSE owner_name END,
            checkpoints = CASE WHEN $20::boolean THEN $21::jsonb ELSE checkpoints END,
            history = history || $8::jsonb
      WHERE watch_id = $1 AND status = $17
      RETURNING *`,
    [watchId, 'sop_refs' in next, next.sop_refs ?? null, 'ns_refs' in next, next.ns_refs ?? null, 'next_step' in next, next.next_step ?? null, JSON.stringify([{ at: now.toISOString(), what: `updated by ${by}${w.status === 'escalated' ? ' (record corrected after escalation; no reminder restarts)' : ''}: ${line}` }]), flip, opts.closeOnReply === true, Boolean(unlinked), Boolean(gate), gate?.to ?? null, by, now.toISOString(), decisionTo, w.status, ownerTo?.id ?? null, ownerTo?.name ?? null, checkpointsTo !== undefined, checkpointsTo ? JSON.stringify(checkpointsTo) : null],
  );
  if (!r.rows[0]) return { ok: false, reason: 'already_closed', message: `${watchId} closed while it was being changed. Nothing was changed.` };
  if (linkTo) {
    const linked = await query<WatchRow>(`UPDATE engine_decision_watches SET record_kind = $2, record_id = $3, record_hash = $4 WHERE watch_id = $1 RETURNING *`, [watchId, linkTo.kind, linkTo.id, linkTo.hash]);
    r.rows[0] = linked.rows[0];
  }
  // Not deduped: every change is its own event.
  await event('decision_watch_updated', r.rows[0], `dw:${watchId}:updated:${now.getTime()}:${Math.random().toString(36).slice(2, 8)}`, { by, changes: changed, ...(flip ? { close_on_reply: opts.closeOnReply } : {}), ...(unlinked ? { unlinked_record: unlinked } : {}), ...(gate ? { proof_gate: gate.to, proof_gate_by: gate.to ? by : null } : {}), ...(ownerTo ? { owner_from: w.owner_user_id, owner_to: ownerTo.id } : {}), ...(checkpointsTo !== undefined ? { checkpoints: checkpointsTo } : {}), ...(linkTo ? { linked_record: linkTo.id } : {}) });
  return { ok: true, watch: r.rows[0], changed, flipped: flip, unlinked, gate: gate ? gate.to : undefined, owner: ownerTo?.id, dated: checkpointsTo !== undefined || !!linkTo };
}

/* ---------------------------------------------------------------- snooze */

export type SnoozeResult =
  | { ok: true; watch: WatchRow; snoozed_until: Date | null; changed: boolean }
  | { ok: false; reason: string; message: string };

const dayWords = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/**
 * Pauses a watch's reminders until a date (18 Oct 2026, Destiny — Kaiqi in
 * #workflow-logs-kaiqi asked not to be reminded while heads-down on 31 Oct, and
 * the only way Bays had was to cancel the watch and open a new one with a
 * longer wait, which lost its history and filed real work as "cancelled").
 * The watch stays open: the thread is still read, the owner's reply still
 * closes it, and a linked record closing still moves it. Nothing is posted
 * before `until`; after it the full wait starts again from the snooze's end (waitFrom), and
 * ending a snooze early restarts the wait from now, so lifting a pause never reminds at once
 * (22 Oct 2026; before this, a watch already quiet past its wait reminded on the very next
 * pass, which is how an unsnoozed watch nudged Kaiqi on top of a new one). At most `RULE.max_snooze_days`
 * from now. `until` null ends a snooze early. The owner, whoever asked for the
 * watch, Destiny or Jason may.
 */
export async function snooze(watchId: string, by: string, until: Date | null, reason: string | null, now = new Date()): Promise<SnoozeResult> {
  const found = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE watch_id = $1`, [watchId]);
  const w = found.rows[0];
  if (!w) return { ok: false, reason: 'not_found', message: `No watch has the id "${watchId}". Use list_decision_watches to find it.` };
  if (w.status !== 'watching') return { ok: false, reason: 'already_closed', message: `${watchId} is ${w.status}, so it posts nothing and there is nothing to snooze.` };
  const may = by === w.created_by || by === w.owner_user_id || (APPROVERS as readonly string[]).includes(by);
  if (!may) return { ok: false, reason: 'not_permitted', message: `${watchId} can be snoozed by its owner <@${w.owner_user_id}>, by the person who asked for it, or by Destiny or Jason.` };
  const latest = new Date(now.getTime() + RULE.max_snooze_days * 86_400_000);
  if (until) {
    if (Number.isNaN(until.getTime())) return { ok: false, reason: 'bad_until', message: 'The snooze date could not be read.' };
    if (until.getTime() <= now.getTime()) return { ok: false, reason: 'not_in_future', message: `${dayWords(until)} has already passed. Give a date after now.` };
    if (until.getTime() > latest.getTime()) return { ok: false, reason: 'too_long', message: `A watch can be snoozed for at most ${RULE.max_snooze_days} days, so the latest date now is ${dayWords(latest)}.` };
  }
  const was = w.snoozed_until && new Date(w.snoozed_until).getTime() > now.getTime() ? new Date(w.snoozed_until) : null;
  if (!until && !was) return { ok: true, watch: w, snoozed_until: null, changed: false };
  if (until && was && was.getTime() === until.getTime()) return { ok: true, watch: w, snoozed_until: until, changed: false };
  const why = reason?.trim() ? `: ${clip(reason.trim(), 300)}` : '';
  const line = until ? `snoozed by ${by} until ${dayWords(until)}${was ? ` (was ${dayWords(was)})` : ''}${why}` : `snooze ended early by ${by}${why}; the wait starts again from now`;
  // Ending a snooze early restarts the wait from now, as a snooze running out does (see waitFrom):
  // lifting a pause never fires a reminder on the spot.
  const r = await query<WatchRow>(
    `UPDATE engine_decision_watches
        SET snoozed_until = $2, snoozed_by = $3, history = history || $4::jsonb, owner_seen_until = $5,
            quiet_since = CASE WHEN $2::timestamptz IS NULL THEN GREATEST(quiet_since, $5::timestamptz) ELSE quiet_since END,
            last_error = CASE WHEN last_error LIKE 'held:%' THEN NULL ELSE last_error END
      WHERE watch_id = $1 AND status = 'watching'
      RETURNING *`,
    [watchId, until ? until.toISOString() : null, until ? by : null, JSON.stringify([{ at: now.toISOString(), what: line }]), now.toISOString()],
  );
  if (!r.rows[0]) return { ok: false, reason: 'already_closed', message: `${watchId} closed while it was being snoozed. Nothing was changed.` };
  await event(until ? 'decision_watch_snoozed' : 'decision_watch_unsnoozed', r.rows[0], `dw:${watchId}:snooze:${now.getTime()}`, { by, until: until ? until.toISOString() : null, was: was ? was.toISOString() : null, reason: reason?.trim() || null });
  return { ok: true, watch: r.rows[0], snoozed_until: until, changed: true };
}

/** True while a snooze is still running. */
export function snoozedAt(w: Pick<WatchRow, 'snoozed_until'>, now: Date): boolean {
  return Boolean(w.snoozed_until && new Date(w.snoozed_until).getTime() > now.getTime());
}

/* --------------------------------------------------------- upstream wait */

/** An upstream id a watch may wait on: another watch, a loop or a backlog task. */
export const UPSTREAM_RE = /^(DW|LOOP|TASK)-\d{10,}-[A-Z0-9]{4}$/;

/** The upstream item as it is now: found, and still open. */
export async function upstreamState(id: string): Promise<{ found: boolean; open: boolean; label: string }> {
  const up = id.trim().toUpperCase();
  if (up.startsWith('DW-')) {
    const r = await query<{ status: string }>(`SELECT status FROM engine_decision_watches WHERE watch_id = $1`, [up]);
    const st = r.rows[0]?.status;
    return { found: Boolean(st), open: st === 'watching' || st === 'escalating', label: `watch ${up}` };
  }
  const st = await recordState(up.startsWith('LOOP-') ? 'loops' : 'lane_backlog', up);
  return { found: st.found, open: st.found && !st.done, label: st.label };
}

export type UpstreamResult =
  | { ok: true; watch: WatchRow; waits_on: string | null; changed: boolean; upstream_label?: string }
  | { ok: false; reason: string; message: string };

/**
 * Sets or clears the one upstream item a watch waits on (6 Dec 2026, Destiny; LOOP-1796135243687-XC83).
 * Before it, an owner waiting on someone else's work was reminded as if they could act, and the wait lived
 * only in free text. While the upstream is open nothing is posted for this watch; when it closes, the sweep
 * releases the watch and the full wait starts again from then, so the owner is never reminded the moment
 * the upstream lands. Clearing it by hand also restarts the wait from now. The owner, whoever asked for the
 * watch, Destiny or Jason may set it. A watch cannot wait on itself, on an item that is not found or already
 * closed, or on a watch that waits on it.
 */
export async function setUpstream(watchId: string, by: string, upstream: string | null, reason: string | null, now = new Date()): Promise<UpstreamResult> {
  const found = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE watch_id = $1`, [watchId]);
  const w = found.rows[0];
  if (!w) return { ok: false, reason: 'not_found', message: `No watch has the id "${watchId}". Use list_decision_watches to find it.` };
  if (w.status !== 'watching') return { ok: false, reason: 'already_closed', message: `${watchId} is ${w.status}, so it posts nothing and has nothing to wait on.` };
  const may = by === w.created_by || by === w.owner_user_id || (APPROVERS as readonly string[]).includes(by);
  if (!may) return { ok: false, reason: 'not_permitted', message: `${watchId}'s upstream can be set by its owner <@${w.owner_user_id}>, by the person who asked for it, or by Destiny or Jason.` };
  const why = reason?.trim() ? `: ${clip(reason.trim(), 300)}` : '';
  let line: string;
  let label: string | undefined;
  if (upstream) {
    const up = upstream.trim().toUpperCase();
    if (!UPSTREAM_RE.test(up)) return { ok: false, reason: 'bad_upstream', message: `"${upstream}" is not a watch, loop or task id (DW-…, LOOP-…, TASK-…).` };
    if (up === w.watch_id) return { ok: false, reason: 'self', message: `${watchId} cannot wait on itself.` };
    if (w.waits_on === up) return { ok: true, watch: w, waits_on: up, changed: false };
    const st = await upstreamState(up);
    if (!st.found) return { ok: false, reason: 'upstream_not_found', message: `${up} is not held on the dashboard, so the watch would wait on nothing.` };
    if (!st.open) return { ok: false, reason: 'upstream_closed', message: `${st.label} is already closed: there is nothing upstream to wait on, so the owner can act now.` };
    if (up.startsWith('DW-')) {
      const back = await query<{ waits_on: string | null }>(`SELECT waits_on FROM engine_decision_watches WHERE watch_id = $1`, [up]);
      if (back.rows[0]?.waits_on === w.watch_id) return { ok: false, reason: 'cycle', message: `${up} already waits on ${watchId}; two watches waiting on each other would never remind anyone.` };
    }
    label = st.label;
    line = `set to wait on ${st.label} by ${by}${w.waits_on ? ` (was ${w.waits_on})` : ''}${why}; no reminder goes while it is open`;
  } else {
    if (!w.waits_on) return { ok: true, watch: w, waits_on: null, changed: false };
    line = `upstream wait on ${w.waits_on} cleared by ${by}${why}; the full wait starts again from now`;
  }
  const r = await query<WatchRow>(
    `UPDATE engine_decision_watches
        SET waits_on = $2, waits_on_by = $3, waits_on_at = $4, history = history || $5::jsonb,
            quiet_since = CASE WHEN $2::text IS NULL THEN GREATEST(quiet_since, $6::timestamptz) ELSE quiet_since END,
            last_error = CASE WHEN last_error LIKE 'held:%' THEN NULL ELSE last_error END
      WHERE watch_id = $1 AND status = 'watching'
      RETURNING *`,
    [watchId, upstream ? upstream.trim().toUpperCase() : null, upstream ? by : null, upstream ? now.toISOString() : null, JSON.stringify([{ at: now.toISOString(), what: line }]), now.toISOString()],
  );
  if (!r.rows[0]) return { ok: false, reason: 'already_closed', message: `${watchId} closed while it was being changed. Nothing was changed.` };
  await event(upstream ? 'decision_watch_upstream_set' : 'decision_watch_upstream_cleared', r.rows[0], `dw:${watchId}:upstream:${now.getTime()}`, { by, waits_on: upstream ? upstream.trim().toUpperCase() : null, was: w.waits_on, reason: reason?.trim() || null });
  return { ok: true, watch: r.rows[0], waits_on: r.rows[0].waits_on, changed: true, upstream_label: label };
}

/** The sweep's release: the upstream closed (or is gone), so the watch acts again, a full wait from now. */
async function releaseUpstream(w: WatchRow, label: string, found: boolean, now: Date): Promise<void> {
  const what = `${label} ${found ? 'closed' : 'is no longer held'}, so this watch is released and the full wait starts again from now`;
  await query(
    `UPDATE engine_decision_watches
        SET waits_on = NULL, waits_on_by = NULL, waits_on_at = NULL, quiet_since = GREATEST(quiet_since, $2::timestamptz),
            last_checked_at = $2, history = history || $3::jsonb
      WHERE watch_id = $1 AND status = 'watching' AND waits_on IS NOT NULL`,
    [w.watch_id, now.toISOString(), JSON.stringify([{ at: now.toISOString(), what }])],
  );
  await event('decision_watch_upstream_released', w, `dw:${w.watch_id}:upstream_released:${w.waits_on}`, { waits_on: w.waits_on, found });
}

/* ------------------------------------------------------------ Slack side */

interface Msg {
  user?: string;
  bot_id?: string;
  subtype?: string;
  ts?: string;
  text?: string;
}

type ThreadRead = { ok: true; messages: Msg[]; read_as: string } | { ok: false; error: string };

const SCOPE_ERRORS = new Set(['missing_scope', 'not_in_channel', 'channel_not_found', 'not_allowed_token_type']);

const PAGES = 5;

/** Every reply after `oldest` under one message, following Slack's cursor. As one token. */
async function replies(channel: string, threadTs: string, oldest: string, token?: string | null): Promise<{ ok: true; messages: Msg[] } | { ok: false; error: string }> {
  const messages: Msg[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const r = await slack.botCall('conversations.replies', { channel, ts: threadTs, oldest, limit: 200, cursor }, 'form', token);
    if (!r.ok) return { ok: false, error: String(r.error) };
    messages.push(...((r.messages as Msg[]) ?? []));
    cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined;
    if (!cursor) return { ok: true, messages };
  }
  // More than a thousand replies since the watch opened: say so; never read a partial thread as a quiet one.
  return { ok: false, error: `more than ${PAGES * 200} replies to read` };
}

/** Replies after `oldest` under one message. Bays' own token first, North Star's where Bays cannot read the place. */
export async function readSince(channel: string, threadTs: string, oldest: string): Promise<ThreadRead> {
  const tried: string[] = [];
  if (slack.slackConfigured()) {
    const r = await replies(channel, threadTs, oldest);
    if (r.ok) return { ok: true, messages: r.messages, read_as: 'Bays' };
    tried.push(`Bays: ${r.error}`);
    if (!SCOPE_ERRORS.has(r.error)) return { ok: false, error: `conversations.replies as Bays: ${r.error}` };
  } else tried.push(`Bays: ${slack.SLACK_TOKEN_VAR} is not set`);
  const ns = slack.northStarToken();
  if (ns) {
    const r = await replies(channel, threadTs, oldest, ns);
    if (r.ok) return { ok: true, messages: r.messages, read_as: 'North Star' };
    tried.push(`North Star: ${r.error}`);
  } else tried.push(`North Star: ${slack.NS_TOKEN_VAR} is not set`);
  return { ok: false, error: `conversations.replies could not read ${channel} thread ${threadTs} (${tried.join('; ')})` };
}

/** Slack's answers that mean the message is not there, as opposed to "not allowed to look". */
const GONE_ERRORS = new Set(['thread_not_found', 'message_not_found']);

export type ThreadCheck =
  | { ok: true; root: string; checked: boolean; read_as: 'Bays' | 'North Star' | null }
  | { ok: false; reason: 'thread_not_found' | 'thread_not_readable' | 'thread_check_failed'; message: string };

/**
 * Every threaded watch is checked at open (14 Oct 2026, Destiny). On 14 Oct
 * DW-1791991788784-OSK0 was opened on a ts no message in #bha-coordination
 * carries: it could never read its thread (`thread_not_found` on every sweep),
 * so it could never see the owner answer and would have reminded and escalated
 * regardless, and the duplicate check, which matches on the thread, missed
 * that it was the same ask as DW-1791991978962-19QD a minute later. So:
 *  - a reply's ts becomes its thread's root, whichever way the place was given,
 *    so the watch reads the whole thread and a second ask matches the first;
 *  - a ts Slack says is not there is refused (`thread_not_found`);
 *  - a place neither Bays nor North Star can read is refused
 *    (`thread_not_readable`): a watch that cannot see replies only nags;
 *  - any other Slack answer is refused (`thread_check_failed`), to try again.
 * With no Slack token configured nothing can be checked and the ts is kept as
 * given (`checked: false`); the sweep already says why it cannot read.
 */
export async function checkThread(channel: string, ts: string): Promise<ThreadCheck> {
  const tokens: Array<{ token: string | undefined; as: 'Bays' | 'North Star' }> = [];
  if (slack.slackConfigured()) tokens.push({ token: undefined, as: 'Bays' });
  const ns = slack.northStarToken();
  if (ns) tokens.push({ token: ns, as: 'North Star' });
  if (!tokens.length) return { ok: true, root: ts, checked: false, read_as: null };
  const tried: string[] = [];
  for (const t of tokens) {
    const r = await slack.botCall('conversations.replies', { channel, ts, limit: 1 }, 'form', t.token);
    if (r.ok) {
      const first = ((r.messages as Array<{ ts?: string; thread_ts?: string }>) ?? [])[0];
      if (!first) return { ok: false, reason: 'thread_not_found', message: `Slack has no message ${ts} in ${channel}. Pass the link of the message the ask was made in (Copy link in Slack), not an id from somewhere else.` };
      const root = first.thread_ts && /^\d+\.\d+$/.test(first.thread_ts) ? first.thread_ts : ts;
      return { ok: true, root, checked: true, read_as: t.as };
    }
    const error = String(r.error);
    if (GONE_ERRORS.has(error)) return { ok: false, reason: 'thread_not_found', message: `Slack has no message ${ts} in ${channel} (${error}). Pass the link of the message the ask was made in (Copy link in Slack), not an id from somewhere else.` };
    tried.push(`${t.as}: ${error}`);
    if (!SCOPE_ERRORS.has(error)) return { ok: false, reason: 'thread_check_failed', message: `Could not check ${channel} thread ${ts} (${tried.join('; ')}). Nothing was opened; try again.` };
  }
  return { ok: false, reason: 'thread_not_readable', message: `Neither Bays nor North Star can read ${channel} (${tried.join('; ')}), so a watch there could never see a reply. Add Bays to the channel, or watch the loop or task instead (record_id, no thread).` };
}

/** The thread's root for a ts, or the ts as given where it cannot be read. Kept for callers that only want the root. */
export async function resolveRoot(channel: string, ts: string): Promise<string> {
  const c = await checkThread(channel, ts);
  return c.ok ? c.root : ts;
}

const mention = (id: string) => `<@${id}>`;

/* ------------------------------------------------------ proof goes on the record */

const DASHBOARD = (process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/$/, '');

/**
 * The record a watch's proof belongs on (2 Dec 2026, Jason on DW-1795199802687-ISHV, SOP abc2b16d): a Codex
 * entry the watch names (a CODEX- id, else a submission id), else the loop or backlog task it tracks. Read from
 * the watch's own words, never guessed: a watch that names none answers null.
 */
export function proofRecordOf(w: Pick<WatchRow, 'decision' | 'next_step' | 'record_id' | 'record_kind'>): { kind: 'codex' | 'loops' | 'lane_backlog'; id: string; label: string; url: string } | null {
  const words = `${w.decision ?? ''}\n${w.next_step ?? ''}`;
  const codex = words.match(/\bCODEX-[A-Za-z0-9-]*[A-Za-z0-9]/);
  if (codex) return { kind: 'codex', id: codex[0], label: `Codex entry \`${codex[0]}\``, url: `${DASHBOARD}/codex/${encodeURIComponent(codex[0])}` };
  const sub = words.match(/\bU[A-Z0-9]{8,12}_\d{13}\b/);
  if (sub) return { kind: 'codex', id: sub[0], label: `the Codex entry for submission \`${sub[0]}\``, url: `${DASHBOARD}/codex/${encodeURIComponent(sub[0])}` };
  if (w.record_id && w.record_kind === 'loops') return { kind: 'loops', id: w.record_id, label: `loop \`${w.record_id}\``, url: `${DASHBOARD}/open-loops/${encodeURIComponent(w.record_id)}` };
  if (w.record_id) return { kind: 'lane_backlog', id: w.record_id, label: `backlog task \`${w.record_id}\``, url: `${DASHBOARD}/bays?tab=decision-watch` };
  return null;
}

/** A builder reply the watch Supervisor reads and writes onto the log: it starts "proof type:" or "evidence:". */
export function isSupervisorReply(text: string): boolean {
  return /^\s*\*?(proof[ _-]?type|evidence)\*?\s*[:=-]/i.test(String(text ?? '').replace(/<@[A-Z0-9]+>/g, '').trim());
}

/** A reply that reads like proof pasted into Slack: a proof type, commits, an evidence list, test output. */
export function looksLikeProof(text: string | undefined | null): boolean {
  const t = String(text ?? '');
  if (t.length < 20) return false;
  // A reply in the Supervisor's own form is written onto the record by watchSupervisor.ts (2 Dec 2026), so Genie
  // does not answer it with "Slack does not count": that would contradict the Supervisor recording it.
  if (isSupervisorReply(t)) return false;
  return /\bproof[ _-]?type\b|\blive_natural\b|\btest_forced\b|\bevidence\s*:|\bcommit\s+[0-9a-f]{7,40}\b|\b(flash|test)\s+(verified|output|passed)\b/i.test(t);
}

type ProofPointerWatch = Pick<WatchRow, 'owner_user_id' | 'decision' | 'next_step' | 'record_id' | 'record_kind' | 'watch_id'>;

function proofWhere(w: ProofPointerWatch): string {
  const target = proofRecordOf(w);
  return target
    ? target.kind === 'codex'
      ? `Put it on ${target.label} (<${target.url}|open it>): reply in this thread with a message starting \`proof type:\` (test_forced or live_natural and one line on what proves it), and one starting \`evidence:\` with the commit, PR, EV- record or file links. The watch Supervisor writes both onto that Codex entry as your answer and checks every link.`
      : `Put it on ${target.label}: <${target.url}|open it> and add these links there.`
    : 'Put it on the record it belongs to (its Codex entry, loop, or an evidence document) and add these links there.';
}

/**
 * What Genie says when a builder posts proof in a watch thread: Slack alone does not count, and where it goes.
 * One watch: the original text. Several watches of the same owner on the same thread (13 Dec 2026: three watches
 * on one #bha-coordination thread gave three near-identical replies to one message): ONE message that names each.
 */
export function proofPointerText(w: ProofPointerWatch | ProofPointerWatch[]): string {
  const list = Array.isArray(w) ? w : [w];
  const first = list[0];
  if (list.length === 1) {
    return [
      `${mention(first.owner_user_id)}, thanks, this is the right shape of evidence. Slack alone does not count as proof (SOP: Slack Alone Never Counts as Proof), so the watch stays open for now.`,
      proofWhere(first),
      `Then post that record's link here and \`${first.watch_id}\` can close.`,
    ].join('\n');
  }
  return [
    `${mention(first.owner_user_id)}, thanks, this is the right shape of evidence. Slack alone does not count as proof (SOP: Slack Alone Never Counts as Proof), so these ${list.length} watches stay open for now.`,
    ...list.map((x) => `• \`${x.watch_id}\`: ${proofWhere(x)} Then post that record's link here and it can close.`),
  ].join('\n');
}

export function reminderText(w: WatchRow, n: number, now: Date, penaltyWarning: string | null = null, lesson: string[] = []): string {
  const quiet = hoursWords((now.getTime() - new Date(w.quiet_since).getTime()) / 60_000);
  const lines = [
    `${w.fixture ? 'TEST. ' : ''}:eyes: *Decision Watch* ${mention(w.owner_user_id)}, this is still waiting on you:`,
    `> ${clip(w.decision, 600).replace(/\n+/g, '\n> ')}`,
  ];
  if (w.sop_refs) lines.push(`*SOP:* ${w.sop_refs}`);
  if (w.ns_refs) lines.push(`*North Star:* ${w.ns_refs}`);
  if (w.record_id) lines.push(`*Tracked as:* ${w.record_kind === 'loops' ? 'loop' : 'backlog task'} \`${w.record_id}\``);
  lines.push(`*Next logged step:* ${w.next_step || 'reply here with the decision, or say what is blocking it.'}`);
  // 19 Oct 2026 (LOOP-1792136810976-BBGL): the closing line says what really closes this watch. Since
  // 26 Oct 2026 no reply closes one: it closes on proof that it was done, or when the owner says close it.
  const where = w.thread_ts ? 'in this thread' : 'in a thread on this message';
  // 2 Dec 2026 (Jason, SOP abc2b16d "Slack Alone Never Counts as Proof"): the line used to say "post the link
  // or result here", which told builders the thread was the proof. The evidence goes on the record itself.
  const target = proofRecordOf(w);
  const onRecord = target ? `on ${target.label} (<${target.url}|open it>)` : 'on the record it belongs to (its Codex entry, loop or evidence document)';
  const closes = `A reply from you ${where} restarts the wait. Slack alone does not count as proof: the watch closes once what is owed is shown done ${onRecord} and its link is posted here${w.record_id ? ', or the tracked item closes' : ''}, or if you say it should be closed. Waiting on a date? Ask Bays to snooze it until then.`;
  // 30 Oct 2026 (Jason's reminder contract): the post says why it was picked and that the full list goes by DM.
  const step = RULE.thread_step_hours[Math.min(n - 1, RULE.thread_step_hours.length - 1)];
  const picked = `Posted under the 24-hour / 72-hour / 7-day rule: reminder ${n} of ${w.max_reminders}, after ${n === 1 ? 'the first quiet wait' : `${step === 168 ? '7 days' : `${step} hours`} quiet`}, longest-waiting first. One reminder per person per ${RULE.owner_gap_hours} hours across all their watches; the full list of what you are holding comes by DM.`;
  // 3 Dec 2026 (Jason, D0AF0DG8ZPY 1796170692.647259): from reminder 2 the post says why this class of watch
  // matters to the engine and what escalating it costs, with the owner's own past reason (watchLessons).
  lines.push(...lesson);
  lines.push(`_Reminder ${n} of ${w.max_reminders}. No movement for ${quiet}. ${closes} (\`${w.watch_id}\`)_`);
  if (penaltyWarning) lines.push(`:warning: *Pay penalty:* ${penaltyWarning} Post evidence, or a blocker with what it waits on, who, and a new date, here before it escalates.`);
  lines.push(`_${picked}_`);
  return lines.join('\n');
}

type ReminderHook = (w: WatchRow) => void;
const reminderHooks = new Set<ReminderHook>();
/** Told of every reminder this engine posts (the cooler sweep runs on its own, EX0F). Returns the unsubscribe. */
export function onReminder(fn: ReminderHook): () => void {
  reminderHooks.add(fn);
  return () => {
    reminderHooks.delete(fn);
  };
}

export function escalationText(w: WatchRow, penaltyWarning: string | null = null): string {
  const where = w.thread_link ? '' : w.record_id ? ` (${w.record_kind === 'loops' ? 'loop' : 'backlog task'} \`${w.record_id}\`)` : '';
  return [
    `${w.fixture ? 'TEST. ' : ''}:rotating_light: *Decision Watch, escalated* ${APPROVERS.map(mention).join(' ')}`,
    `${w.max_reminders} reminders went to ${mention(w.owner_user_id)} and nothing has moved${where}:`,
    `> ${clip(w.decision, 600).replace(/\n+/g, '\n> ')}`,
    ...(w.sop_refs ? [`*SOP:* ${w.sop_refs}`] : []),
    ...(w.ns_refs ? [`*North Star:* ${w.ns_refs}`] : []),
    `*Lane owner:* ${mention(w.owner_user_id)}${w.lane ? ` (${w.lane})` : ''}. *Next logged step:* ${w.next_step || 'a decision, or a named blocker.'}`,
    ...(penaltyWarning ? ['_This watch is under the Decision Watch pay rule: within 10 minutes the engine checks whether a clean response was posted and whether work was logged meanwhile, and says here if a penalty applies._'] : []),
    // 3 Dec 2026 (Jason): an escalation is a training event. The owner's first reply is read for why it was missed.
    ...(w.thread_ts && !w.fixture ? [`_${watchLessons.askLine(w.owner_user_id)}_`] : []),
    `_This watch (\`${w.watch_id}\`) has stopped reminding. Nothing more will be posted about it except one note once you say why it was missed._`,
  ].join('\n');
}

type Posted = { ok: true; ts: string; channel: string; as: 'Genie' | 'Bays'; genie_error?: string } | { ok: false; error: string };

/**
 * Every reminder, escalation and combined DM is posted as Genie (23 Nov 2026, Destiny: "let's use Genie's
 * Slack id for sending the reminders"). Genie posts through its own post-card route, marked guarded: the
 * destination is the watch's own thread or its owner's DM, chosen here in code. Where Genie cannot post
 * (unreachable, refused, not in the channel), Bays posts it instead and the reason is kept, so a reminder is
 * never lost and the fallback is never silent: one `decision_watch_genie_fallback` event a day per watch, and
 * the history line says who posted it. Bays still reads the threads and handles snoozes and closes.
 */
async function postAsBays(channel: string, text: string, threadTs: string | null): Promise<Posted> {
  if (!slack.slackConfigured()) return { ok: false, error: `${slack.SLACK_TOKEN_VAR} is not set` };
  const r = await slack.botCall('chat.postMessage', { channel, text, thread_ts: threadTs ?? undefined, unfurl_links: false, unfurl_media: false });
  return r.ok && typeof r.ts === 'string' ? { ok: true, ts: r.ts, channel: typeof r.channel === 'string' ? r.channel : channel, as: 'Bays' } : { ok: false, error: `chat.postMessage: ${String(r.error ?? 'unknown error')}` };
}

/**
 * A watch opened in someone's DM with Bays (a D… channel) cannot be posted in by Genie: Slack answers
 * channel_not_found, because that conversation is between the person and Bays (23 Nov 2026,
 * DW-1793467464831-9SQH). So Genie sends it to the owner's own DM with Genie, with a link to the thread,
 * and Bays posts in the thread only if that fails too.
 */
export function dmThreadNote(channel: string, threadTs: string): string {
  return `\n\n_This watch lives in <${permalink(channel, threadTs)}|your DM with Bays>. Reply there, so the watch sees it._`;
}

async function post(channel: string, text: string, threadTs: string | null, owner?: string): Promise<Posted> {
  const viaOwner = Boolean(owner && threadTs && /^D/.test(channel));
  const g = viaOwner
    ? await genieSlack.postAsGenie(owner as string, text + dmThreadNote(channel, threadTs as string), [], undefined, { guarded: true })
    : await genieSlack.postAsGenie(channel, text, [], undefined, { ...(threadTs ? { thread_ts: threadTs } : {}), guarded: true });
  if (g.ok) return { ok: true, ts: g.ts, channel: g.channel ?? (viaOwner ? (owner as string) : channel), as: 'Genie' };
  const b = await postAsBays(channel, text, threadTs);
  if (!b.ok) return { ok: false, error: `as Genie: ${g.error}; as Bays: ${b.error}` };
  console.error(`[decision-watch] Genie could not post in ${channel}, Bays posted it instead: ${g.error}`);
  return { ...b, genie_error: g.error };
}

async function fallbackEvent(w: WatchRow, what: string, p: Posted, now: Date): Promise<void> {
  if (!p.ok || p.as !== 'Bays' || !p.genie_error) return;
  await event('decision_watch_genie_fallback', w, `dw:${w.watch_id}:genie-fallback:${now.toISOString().slice(0, 10)}`, { what, channel: p.channel, genie_error: clip(p.genie_error, 300) });
}

/** The newest reminder any other real watch on this person posted, open or closed. */
async function lastOwnerReminder(owner: string, except: string): Promise<{ watch_id: string; at: Date } | null> {
  const r = await query<{ watch_id: string; last_reminder_at: Date }>(
    `SELECT watch_id, last_reminder_at FROM engine_decision_watches
      WHERE owner_user_id = $1 AND watch_id <> $2 AND fixture = false AND last_reminder_at IS NOT NULL
      ORDER BY last_reminder_at DESC LIMIT 1`,
    [owner, except],
  );
  return r.rows[0] ? { watch_id: r.rows[0].watch_id, at: new Date(r.rows[0].last_reminder_at) } : null;
}

/**
 * The order today's remaining posts go in (30 Oct 2026, Destiny): every open, unsnoozed, real watch whose
 * wait has run out, longest overdue first. A reminder is queued only for a person nobody has reminded in
 * RULE.owner_gap_hours, and only their longest-overdue watch; an escalation is never held by that gap and
 * always queued. The due time is the sweep's own: the later of the last movement and a snooze's end, plus
 * the wait. Pure SQL over the rows, so it reads no thread: a watch whose thread moved since is let go by
 * the sweep when it reads it, and its place goes to the next pass.
 */
export async function postQueue(now: Date): Promise<{ watch_id: string; owner_user_id: string; due_at: Date; escalation: boolean }[]> {
  const r = await query<{ watch_id: string; owner_user_id: string; due_at: Date; escalation: boolean }>(
    `WITH d AS (
       SELECT watch_id, owner_user_id, reminders_sent >= max_reminders AS escalation,
              GREATEST(quiet_since, COALESCE(snoozed_until, quiet_since)) + make_interval(mins => CASE
                WHEN reminders_sent <= 0 OR reminders_sent >= max_reminders THEN wait_minutes
                WHEN reminders_sent = 1 THEN GREATEST(wait_minutes, $3::int * 60)
                ELSE GREATEST(wait_minutes, $4::int * 60) END) AS due_at
         FROM engine_decision_watches
        WHERE status = 'watching' AND NOT fixture AND waits_on IS NULL AND (checkpoints IS NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(checkpoints) c WHERE c->>'keeps_reminders' IS DISTINCT FROM 'true')) AND (snoozed_until IS NULL OR snoozed_until <= $1::timestamptz)),
     due AS (SELECT * FROM d WHERE due_at <= $1::timestamptz),
     gap AS (SELECT DISTINCT owner_user_id FROM engine_decision_watches
              WHERE NOT fixture AND last_reminder_at > $1::timestamptz - make_interval(hours => $2::int)
                AND last_reminder_at <= $1::timestamptz),
     rem AS (SELECT DISTINCT ON (owner_user_id) * FROM due
              WHERE NOT escalation AND owner_user_id NOT IN (SELECT owner_user_id FROM gap)
              ORDER BY owner_user_id, due_at, watch_id)
     SELECT watch_id, owner_user_id, due_at, escalation FROM (SELECT * FROM rem UNION ALL SELECT * FROM due WHERE escalation) q
      ORDER BY due_at, watch_id`,
    [now.toISOString(), RULE.owner_gap_hours, RULE.thread_step_hours[1], RULE.thread_step_hours[2]],
  );
  return r.rows;
}

async function postedToday(now: Date): Promise<number> {
  const r = await query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM engine_decision_watches w, jsonb_array_elements(w.history) h
      WHERE NOT w.fixture AND h->>'post' = 'true' AND h->>'at' >= $1`,
    [`${now.toISOString().slice(0, 10)}T00:00:00.000Z`],
  );
  return Number(r.rows[0]?.n ?? 0);
}

/* --------------------------------------------------------- combined DM */

/**
 * One DM per person, at most once per RULE.digest_gap_hours, listing every open watch they hold (30 Oct
 * 2026, Jason's reminder contract in #workflow-logs-destiny 1793376980.352649: "the combined per-person
 * reminder as the primary channel"). It goes only to a person with at least one watch past its first wait;
 * it lists all their open watches, the overdue ones first and the longest-waiting first within each. Built
 * in code from the rows, never by the agent. The in-thread reminders above stay as the audit trail.
 */
export interface DigestItem {
  watch_id: string;
  thread_link: string | null;
  record: string | null;
  owed: string;
  waiting_minutes: number;
  overdue: boolean;
  snoozed_until: string | null;
  /** The upstream item it waits on, if any (XC83): shown instead of a waiting age. */
  waits_on?: string | null;
  /** Under the Decision Watch pay rule (23 Nov 2026): set by the sweep, never by digestItems. */
  pay_penalty?: boolean;
}

/** The one line of what is owed: the newest line of the next step, else the ask itself. */
export function owedLine(w: Pick<WatchRow, 'next_step' | 'decision'>): string {
  const lines = (w.next_step ?? '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const pick = (lines.length ? lines[lines.length - 1] : w.decision).replace(/^Update \d{4}-\d{2}-\d{2}[^:]*:\s*/i, '').replace(/\s+/g, ' ');
  return clip(pick, 180);
}

export function digestItems(rows: WatchRow[], now: Date): DigestItem[] {
  return rows
    .map((w) => {
      const from = waitFrom(w);
      const snoozed = snoozedAt(w, now);
      return {
        watch_id: w.watch_id,
        thread_link: w.thread_link,
        record: w.record_id ? `${w.record_kind === 'loops' ? 'loop' : 'task'} ${w.record_id}` : null,
        owed: owedLine(w),
        waiting_minutes: Math.max(0, (now.getTime() - new Date(w.quiet_since).getTime()) / 60_000),
        overdue: w.checkpoints && cp.replacesReminders(w.checkpoints)
          ? w.checkpoints.some((c) => c.outcome === 'missed' || (!c.judged_at && Date.parse(c.due_at) <= now.getTime()))
          : !snoozed && !w.waits_on && from.getTime() + w.wait_minutes * 60_000 <= now.getTime(),
        snoozed_until: snoozed ? new Date(w.snoozed_until as Date).toISOString().slice(0, 10) : null,
        waits_on: w.waits_on ?? null,
      };
    })
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.waiting_minutes - a.waiting_minutes || a.watch_id.localeCompare(b.watch_id));
}

export function digestText(ownerId: string, items: DigestItem[], opts: { test?: boolean } = {}): string {
  const overdue = items.filter((i) => i.overdue).length;
  const listed = items.slice(0, RULE.digest_max_listed);
  const line = (i: DigestItem, k: number) => {
    const where = i.thread_link ? `<${i.thread_link}|thread>` : i.record ? i.record : 'no thread';
    // Days from two days up, so a reader sees "4 days", not "100 hours".
    const age = i.waiting_minutes >= 48 * 60 ? `${Math.round(i.waiting_minutes / 1440)} days` : hoursWords(i.waiting_minutes);
    const state = i.snoozed_until ? `snoozed until ${i.snoozed_until}` : i.waits_on ? `waits on ${i.waits_on}` : `${i.overdue ? 'waiting' : 'quiet'} ${age}`;
    return `${k}. \`${i.watch_id}\` · ${where} · ${state}${i.pay_penalty ? ' · :warning: pay penalty if it escalates' : ''}\n      ${i.owed}`;
  };
  const out = [
    `${opts.test ? 'TEST. ' : ''}:eyes: *Decision Watch* ${mention(ownerId)}, you have *${items.length} open ${items.length === 1 ? 'ask' : 'asks'}*, ${overdue} past ${overdue === 1 ? 'its' : 'their'} first wait.`,
    'Longest waiting first. Each one closes once what is owed is shown done in its own thread (post the link or result there).',
    '',
  ];
  let k = 1;
  const due = listed.filter((i) => i.overdue);
  const rest = listed.filter((i) => !i.overdue);
  if (due.length) out.push('*Waiting on you*', ...due.map((i) => line(i, k++)));
  if (rest.length) out.push('', '*Open, not due yet*', ...rest.map((i) => line(i, k++)));
  if (items.length > listed.length) out.push('', `_and ${items.length - listed.length} more: <${WATCHES_PAGE}|all your watches>_`);
  out.push('', `_One summary per ${RULE.digest_gap_hours} hours. Reminders in the threads now come at 24 hours, 72 hours and 7 days. Waiting on a date? Ask Bays to snooze that watch._`);
  return out.join('\n');
}

export interface DigestResult {
  owners_due: number;
  sent: Array<{ owner: string; open: number; overdue: number; ts?: string }>;
  held_gap: Array<{ owner: string; last_sent_at: string }>;
  failed: Array<{ owner: string; error: string }>;
  would?: Array<{ owner: string; open: number; overdue: number; action: string }>;
  preview?: string;
}

async function lastDigest(owner: string): Promise<Date | null> {
  const r = await query<{ at: Date }>(
    `SELECT max(at) AS at FROM engine_events WHERE event_type = 'decision_watch_digest_sent' AND subject_id = $1`,
    [owner],
  );
  return r.rows[0]?.at ? new Date(r.rows[0].at) : null;
}

/**
 * The digest pass. `dry` sends nothing and says who would get one. `only` narrows to one person, and with
 * `force` sends theirs now whatever the gap (a person testing their own list); the claim is still written.
 */
export async function digestSweep(now = new Date(), opts: { dry?: boolean; only?: string; force?: boolean } = {}): Promise<DigestResult> {
  const out: DigestResult = { owners_due: 0, sent: [], held_gap: [], failed: [], ...(opts.dry ? { would: [] } : {}) };
  const rows = await query<WatchRow>(
    `SELECT * FROM engine_decision_watches WHERE status = 'watching' AND NOT fixture AND ($1::text IS NULL OR owner_user_id = $1) ORDER BY owner_user_id, quiet_since`,
    [opts.only ?? null],
  );
  const byOwner = new Map<string, WatchRow[]>();
  for (const w of rows.rows) byOwner.set(w.owner_user_id, [...(byOwner.get(w.owner_user_id) ?? []), w]);
  const gapMs = RULE.digest_gap_hours * 3_600_000;
  for (const [owner, ws] of byOwner) {
    const items = digestItems(ws, now);
    const overdue = items.filter((i) => i.overdue).length;
    if (!overdue && !opts.force) continue;
    out.owners_due++;
    const last = await lastDigest(owner);
    if (!opts.force && last && now.getTime() - last.getTime() < gapMs) {
      out.held_gap.push({ owner, last_sent_at: last.toISOString() });
      out.would?.push({ owner, open: items.length, overdue, action: `held: last summary ${last.toISOString()}` });
      continue;
    }
    for (const it of items) {
      const w = ws.find((x) => x.watch_id === it.watch_id);
      if (w && (await watchPenalty.warningFor(w))) it.pay_penalty = true;
    }
    const text = digestText(owner, items);
    if (opts.dry) {
      out.would?.push({ owner, open: items.length, overdue, action: 'send the combined DM' });
      if (opts.only) out.preview = text;
      continue;
    }
    // The claim comes first, so the timer and a person (or two instances in a deploy) send one DM, not two.
    const window = Math.floor(now.getTime() / gapMs);
    const claim = await engineEvents.record({
      event_type: 'decision_watch_digest_sent',
      subject_id: owner,
      lane: 'BAYS',
      actor: 'decision-watch',
      detail: { open: items.length, overdue, watch_ids: items.map((i) => i.watch_id), forced: Boolean(opts.force) },
      dedupe_key: `dw-digest:${owner}:${window}${opts.force ? `:forced:${now.getTime()}` : ''}`,
    });
    if (!claim.recorded) continue;
    // As Genie (23 Nov 2026); Bays only where Genie cannot, and the reason rides on the event.
    const g = await genieSlack.postAsGenie(owner, text, [], undefined, { guarded: true });
    const r: { ok: boolean; detail: string; ts?: string; as?: 'Genie' | 'Bays'; genie_error?: string } = g.ok
      ? { ok: true, detail: `sent to ${owner} as Genie`, ts: g.ts, as: 'Genie' }
      : { ...(await slack.dm(owner, text)), as: 'Bays', genie_error: g.error };
    if (r.ok && r.genie_error) console.error(`[decision-watch] Genie could not DM ${owner}, Bays sent the summary instead: ${r.genie_error}`);
    if (!r.ok) {
      // Nothing went out, so the claim is given back and the next pass tries again; the failure is kept.
      await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]);
      out.failed.push({ owner, error: r.genie_error ? `as Genie: ${r.genie_error}; as Bays: ${r.detail}` : r.detail });
      await engineEvents
        .record({ event_type: 'decision_watch_digest_failed', subject_id: owner, lane: 'BAYS', actor: 'decision-watch', detail: { error: r.detail }, dedupe_key: `dw-digest-failed:${owner}:${now.toISOString().slice(0, 10)}` })
        .catch(() => undefined);
      console.error(`[decision-watch] combined DM to ${owner} not sent: ${r.detail}`);
      continue;
    }
    if (r.ts) await query(`UPDATE engine_events SET source_ref = $2, detail = detail || $3::jsonb WHERE id = $1`, [claim.id, r.ts, JSON.stringify({ posted_as: r.as, ...(r.genie_error ? { genie_error: r.genie_error.slice(0, 300) } : {}) })]);
    out.sent.push({ owner, open: items.length, overdue, ts: r.ts });
  }
  return out;
}

/* ----------------------------------------------------------------- sweep */

export interface SweepResult {
  looked_at: number;
  opened_auto: number;
  closed: string[];
  reminded: string[];
  escalated: string[];
  held_cap: string[];
  unread: string[];
  failed: string[];
  /** Due, but held because the same person was reminded by another watch inside RULE.owner_gap_hours. */
  held_owner: string[];
  would?: Array<{ watch_id: string; action: string }>;
}

async function note(w: WatchRow, patch: { quiet_since?: Date; last_error?: string | null; checked?: Date; history?: string; record_hash?: string }): Promise<void> {
  await query(
    `UPDATE engine_decision_watches
        SET quiet_since = GREATEST(quiet_since, COALESCE($2::timestamptz, quiet_since)),
            record_hash = COALESCE($8, record_hash),
            last_error = CASE WHEN $3::boolean THEN $4 ELSE last_error END,
            last_checked_at = COALESCE($5::timestamptz, last_checked_at),
            history = CASE WHEN $6::text IS NULL THEN history ELSE history || jsonb_build_array(jsonb_build_object('at', $7::text, 'what', $6::text)) END
      WHERE watch_id = $1 AND status = 'watching'`,
    [w.watch_id, patch.quiet_since ? patch.quiet_since.toISOString() : null, patch.last_error !== undefined, patch.last_error ?? null, patch.checked ? patch.checked.toISOString() : null, patch.history ?? null, new Date().toISOString(), patch.record_hash ?? null],
  );
}

/**
 * PX07: one watch per open CAPITAL-lane loop or backlog task with a nameable
 * owner. Keyed on the record, so a record is watched once and never again.
 */
export async function autoCapital(): Promise<number> {
  let made = 0;
  const tasks = await query<{ natural_id: string; task: string | null; owner: string | null; user_id: string | null }>(
    `SELECT b.natural_id, b.fields->>'task' AS task, b.fields->>'owner' AS owner, p.natural_id AS user_id
       FROM engine_lane_backlog b
       LEFT JOIN engine_builder_profiles p ON lower(p.fields->>'name') = lower(b.fields->>'owner')
      WHERE b.fields->>'lane' = 'CAPITAL' AND lower(coalesce(b.fields->>'status', 'true')) NOT IN ('false', 'done', 'closed')
        AND NOT EXISTS (SELECT 1 FROM engine_decision_watches w WHERE w.auto_key = 'capital:' || b.natural_id)`,
  );
  const loops = await query<{ natural_id: string; task: string | null; owner: string | null; user_id: string | null }>(
    `SELECT DISTINCT ON (l.natural_id) l.natural_id, l.fields->>'What' AS task, NULL::text AS owner, l.fields->>'Assignee Slack User ID' AS user_id
       FROM engine_loops l
      WHERE l.fields->>'lane_tag' = 'CAPITAL' AND l.fields->>'Status' IN ('Open', 'In Progress')
        AND NOT EXISTS (SELECT 1 FROM engine_decision_watches w WHERE w.auto_key = 'capital:' || l.natural_id)
      ORDER BY l.natural_id, l.updated_at DESC`,
  );
  for (const [kind, rows] of [['lane_backlog', tasks.rows], ['loops', loops.rows]] as const) {
    for (const row of rows) {
      if (!row.user_id || !/^[UW][A-Z0-9]{6,}$/.test(row.user_id) || !row.task) continue; // an owner that is not one person is not reminded
      const r = await open({
        decision: clip(row.task, 700),
        owner_user_id: row.user_id,
        owner_name: row.owner,
        lane: 'CAPITAL',
        sop_refs: CAPITAL_SOP,
        next_step: `Log where this stands on the ${kind === 'loops' ? 'loop' : 'task'}, or say what is blocking it.`,
        record_kind: kind,
        record_id: row.natural_id,
        created_via: 'auto: CAPITAL lane (PX07)',
        auto_key: `capital:${row.natural_id}`,
      });
      if (r.ok && r.created) made++;
    }
  }
  return made;
}

/**
 * One pass. `dry` changes nothing and posts nothing: it answers what each open
 * watch would get. `only` narrows the pass to one watch.
 */
export async function sweep(now = new Date(), opts: { dry?: boolean; only?: string } = {}): Promise<SweepResult> {
  const out: SweepResult = { looked_at: 0, opened_auto: 0, closed: [], reminded: [], escalated: [], held_cap: [], unread: [], failed: [], held_owner: [], ...(opts.dry ? { would: [] } : {}) };
  if (!opts.dry && !opts.only) out.opened_auto = await autoCapital().catch((e) => (console.error(`[decision-watch] CAPITAL auto-watch failed: ${e instanceof Error ? e.message : String(e)}`), 0));

  // An escalation that was claimed and never finished (the process stopped mid-post) goes back to
  // watching with the reason, so it is tried again and never sits unseen.
  if (!opts.dry) {
    await query(
      `UPDATE engine_decision_watches SET status = 'watching', last_error = 'an escalation was interrupted before it was recorded; it is being tried again'
        WHERE status = 'escalating' AND (last_checked_at IS NULL OR last_checked_at < $1::timestamptz - interval '10 minutes')`,
      [now.toISOString()],
    );
  }
  let posted = await postedToday(now);
  // The queue (30 Oct 2026, Destiny): which due watches may post today, longest-waiting first, one per
  // person. Before it, the pass posted whichever due watch it happened to reach first, so with far more
  // watches due than posts allowed some got three reminders while others (DW-1792775143788-4KD5, six days)
  // got none. Its first entries are pulled into this pass, so a watch at the front is never left waiting
  // for the rotation to reach it.
  const queue = await postQueue(now);
  const allowed = new Set(queue.slice(0, Math.max(0, RULE.daily_cap - posted)).map((q) => q.watch_id));
  const rows = await query<WatchRow>(
    `SELECT * FROM engine_decision_watches WHERE status = 'watching' AND ($1::text IS NULL OR watch_id = $1)
      ORDER BY (watch_id = ANY($3::text[])) DESC, last_checked_at ASC NULLS FIRST, id ASC LIMIT $2`,
    [opts.only ?? null, RULE.per_pass, [...allowed]],
  );
  // Owners reminded during this pass, so two of their watches due in the same pass do not both post.
  const remindedOwners = new Map<string, { watch_id: string; at: Date }>();
  const would = (w: WatchRow, action: string) => out.would?.push({ watch_id: w.watch_id, action });

  for (const w of rows.rows) {
    out.looked_at++;
    try {
      let quietSince = new Date(w.quiet_since);

      // 1. The linked record, from this database.
      if (w.record_kind && w.record_id) {
        const st = await recordState(w.record_kind, w.record_id);
        // A proof-gated watch does not close with its record (28 Nov 2026): only its gate's setter closes it.
        const waitingOn = (!st.found || st.done) && !w.proof_gate ? await stillOpen(alsoNamed(w)) : [];
        if (waitingOn.length && opts.dry) would(w, `stays open: the ${st.label} is closed, but ${waitingOn.join(', ')} named in the decision is still open`);
        if ((!st.found || st.done) && !w.proof_gate && !waitingOn.length) {
          const why = st.found ? `the ${st.label} was closed` : `the ${st.label} is no longer held`;
          if (opts.dry) would(w, `close as moved: ${why}`);
          else (await settle(w, 'moved', why, null, now), out.closed.push(w.watch_id));
          continue;
        }
        if (st.hash && w.record_hash && st.hash !== w.record_hash) {
          quietSince = now;
          if (!opts.dry) await note(w, { quiet_since: quietSince, record_hash: st.hash, history: `the ${st.label} changed, so the wait starts again` });
        } else if (st.hash && !w.record_hash && !opts.dry) await note(w, { record_hash: st.hash });
      }

      // 2. The thread (or, with no thread, the DM a reminder went to), from Slack.
      const due = quietSince.getTime() + w.wait_minutes * 60_000 <= now.getTime();
      const stale = !w.last_checked_at || now.getTime() - new Date(w.last_checked_at).getTime() >= RULE.recheck_minutes * 60_000;
      // A watch with no thread reads the replies under its own last reminder, in the owner's DM:
      // any message at all in that DM is not an answer to this watch.
      const place = w.thread_ts ? { channel: w.channel_id as string, thread: w.thread_ts } : w.channel_id && w.last_reminder_ts ? { channel: w.channel_id, thread: w.last_reminder_ts } : null;
      let readOk = true;
      if (place && (due || stale)) {
        const oldest = (new Date(w.created_at).getTime() / 1000).toFixed(6);
        const read = await readSince(place.channel, place.thread, oldest);
        if (!read.ok) {
          out.unread.push(w.watch_id);
          if (!opts.dry) {
            await note(w, { last_error: clip(read.error, 500), checked: now });
            await event('decision_watch_unread', w, `dw:${w.watch_id}:unread:${now.toISOString().slice(0, 10)}`, { error: clip(read.error, 300) });
          } else would(w, `the place could not be read (${clip(read.error, 160)})`);
          // A thread that was not read is never reminded on. A watch on a record
          // carries on: the record, read above, is what it is waiting on.
          if (w.thread_ts) continue;
          readOk = false;
        }
        const human = (read.ok ? read.messages : []).filter((m) => m.user && !m.bot_id && (!m.subtype || m.subtype === 'thread_broadcast') && m.ts && Number(m.ts) > Number(oldest));
        // An owner message up to a snooze is the snooze being asked for, never the answer.
        const ownerFloor = w.owner_seen_until ? Math.max(Number(oldest), new Date(w.owner_seen_until).getTime() / 1000) : Number(oldest);
        const fromOwner = human.filter((m) => m.user === w.owner_user_id && Number(m.ts) > ownerFloor).sort((a, b) => Number(b.ts) - Number(a.ts))[0];
        // No reply closes a watch (26 Oct 2026, Destiny; before it, a single-part watch closed on the
        // owner's first reply, and DW-1792763652540-L0KS closed on a promise). The owner's reply is
        // movement: it restarts the wait. A watch closes on proof through close_decision_watch, or when
        // its linked record closes.
        // Whole milliseconds (26 Oct 2026): a Slack ts carries microseconds and quiet_since is stored to the
        // millisecond, so an unfloored ts stayed "newer" than the wait it had already set and the same reply
        // was written into the history on every pass (225 lines on DW-1792759562101-D3Y5).
        const msOf = (ts: unknown) => Math.floor(Number(ts) * 1000);
        const ownerReplyNew = fromOwner && msOf(fromOwner.ts) > quietSince.getTime() ? fromOwner : null;
        const newest = human.map((m) => msOf(m.ts)).sort((a, b) => b - a)[0];
        if (newest && newest > quietSince.getTime()) quietSince = new Date(newest);
        if (ownerReplyNew && opts.dry) would(w, 'the owner replied; a reply never closes a watch, so the wait starts again and it stays open until it is closed on proof');
        // Proof pasted into the thread (2 Dec 2026, Jason on DW-1795199802687-ISHV): it restarts the wait like any
        // reply, and Genie answers once, in the thread, with where it has to go. One answer per reply: the claim
        // is an event keyed on the reply, written first and given back if nothing could post.
        if (ownerReplyNew && looksLikeProof(ownerReplyNew.text) && w.thread_ts && !/^D/.test(place.channel)) {
          if (opts.dry) would(w, 'the owner posted proof in Slack; Genie would answer that it goes on the record, and where');
          else if (!w.fixture) {
            const claim = await engineEvents
              .record({ event_type: 'decision_watch_proof_pointer', subject_id: w.watch_id, lane: w.lane ?? 'BAYS', actor: 'decision watch', source_ref: permalink(place.channel, ownerReplyNew.ts as string), detail: { record: proofRecordOf(w)?.id ?? null }, dedupe_key: `dw:thread:${place.channel}:${place.thread}:proof_pointer:${ownerReplyNew.ts}` })
              .catch((e) => (console.error(`[decision-watch] proof pointer for ${w.watch_id} not claimed: ${e instanceof Error ? e.message : String(e)}`), null));
            if (claim?.recorded) {
              // Every other open watch of this owner on this same thread is answered by the same one message.
              const sibs = await query<WatchRow>(
                `SELECT * FROM engine_decision_watches WHERE status = 'watching' AND fixture = $4 AND channel_id = $1 AND thread_ts = $2 AND owner_user_id = $3 AND watch_id <> $5 ORDER BY id`,
                [place.channel, place.thread, w.owner_user_id, !!w.fixture, w.watch_id],
              ).then((r) => r.rows).catch(() => [] as WatchRow[]);
              const p = await post(place.channel, proofPointerText([w, ...sibs]), place.thread);
              if (!p.ok) {
                await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]);
                console.error(`[decision-watch] proof pointer for ${w.watch_id} not posted: ${p.error}`);
              } else await query(`UPDATE engine_events SET detail = detail || $2::jsonb WHERE id = $1`, [claim.id, JSON.stringify({ posted_ts: p.ts, posted_as: p.as })]);
            }
          }
        }
        if (!opts.dry && readOk) {
          await note(w, {
            quiet_since: quietSince,
            last_error: null,
            checked: now,
            ...(ownerReplyNew ? { history: `${w.owner_name || 'the owner'} replied (${permalink(place.channel, ownerReplyNew.ts as string)}); a reply never closes a watch, so it stays open until it is closed on proof` } : {}),
          });
        }
      } else if (!opts.dry && !place) await note(w, { checked: now });

      // 2b. Dated checkpoints (31 Dec 2026): they replace every wait-based post below, unless an order added them.
      if (w.checkpoints) {
        if (opts.dry) {
          const next = cp.nextStep(w.checkpoints);
          const nowOwed = cp.owed(w.checkpoints, now);
          would(w, nowOwed.length ? nowOwed.map((o) => `checkpoint ${o.checkpoint.key}: ${o.kind === 'remind' ? 'reminder before it is due' : 'judge it, due time passed'}`).join('; ') : next ? `nothing: checkpoint ${next.checkpoint.key} next, ${next.at.toISOString()}` : 'nothing: every checkpoint is judged');
        } else await runCheckpoints(w, now, out);
        if (cp.replacesReminders(w.checkpoints)) continue;
      }

      // 3. Snoozed: the thread was still read above, so a reply still counts, but nothing is posted.
      if (snoozedAt(w, now)) {
        if (opts.dry) would(w, `nothing: snoozed until ${new Date(w.snoozed_until as Date).toISOString()}`);
        continue;
      }

      // 3b. Waiting on upstream work (6 Dec 2026, XC83): nothing is posted while the upstream item is open.
      // When it closes the watch is released and the full wait starts again from then, never a reminder on the spot.
      if (w.waits_on) {
        const up = await upstreamState(w.waits_on);
        if (up.open) {
          if (opts.dry) would(w, `nothing: waits on ${up.label}, still open`);
          continue;
        }
        if (opts.dry) would(w, `release: ${up.label} ${up.found ? 'closed' : 'is no longer held'}; the full wait starts again from now`);
        else await releaseUpstream(w, up.label, up.found, now);
        continue;
      }

      // 4. Quiet past the wait, counted from the later of the last movement and a snooze's end.
      const dueTime = waitFrom(w, quietSince).getTime() + stepWaitMinutes(w) * 60_000;
      if (dueTime > now.getTime()) {
        if (opts.dry) would(w, `nothing: not due until ${new Date(dueTime).toISOString()}`);
        continue;
      }
      const escalate = w.reminders_sent >= w.max_reminders;
      // 5. One reminder per person per RULE.owner_gap_hours, across all their watches: a second
      // watch on the same person waits for a later pass rather than nudging them twice in a row.
      if (!escalate && !w.fixture) {
        const recent = remindedOwners.get(w.owner_user_id) ?? (await lastOwnerReminder(w.owner_user_id, w.watch_id));
        const since = recent ? now.getTime() - recent.at.getTime() : Infinity;
        if (recent && since >= 0 && since < RULE.owner_gap_hours * 3_600_000) {
          out.held_owner.push(w.watch_id);
          const why = `held: ${w.owner_name || 'the owner'} was reminded by ${recent.watch_id} at ${recent.at.toISOString()}; one reminder per person per ${RULE.owner_gap_hours} hours, so this one goes on a later pass`;
          if (opts.dry) would(w, `hold: <@${w.owner_user_id}> was reminded by ${recent.watch_id} at ${recent.at.toISOString()}; one reminder per person per ${RULE.owner_gap_hours} hours`);
          else {
            // Recorded on the row and once a day as an event (30 Oct 2026): a hold that left no trace
            // was a reminder nobody could see was owed.
            await note(w, { last_error: why });
            await event('decision_watch_held', w, `dw:${w.watch_id}:held_owner:${now.toISOString().slice(0, 10)}`, { reason: 'owner_gap', reminded_by: recent.watch_id, at: recent.at.toISOString(), gap_hours: RULE.owner_gap_hours });
          }
          continue;
        }
      }
      if ((posted >= RULE.daily_cap || !allowed.has(w.watch_id)) && !w.fixture) {
        out.held_cap.push(w.watch_id);
        const pos = queue.findIndex((q) => q.watch_id === w.watch_id);
        const why = posted >= RULE.daily_cap
          ? `held: today's ${RULE.daily_cap} Decision Watch posts are used; tried again on the next pass`
          : `held: ${pos >= 0 ? `number ${pos + 1} in the queue` : 'not yet in the queue'}; ${Math.max(0, RULE.daily_cap - posted)} of today's ${RULE.daily_cap} posts are left and go to the watches that have waited longest, one per person`;
        if (opts.dry) would(w, `hold: ${why.slice(6)}`);
        else {
          await note(w, { last_error: why });
          // Once a day per watch: the rate limit doing its job is logged, not only noted on the row.
          await event('decision_watch_held', w, `dw:${w.watch_id}:held:${now.toISOString().slice(0, 10)}`, { reason: posted >= RULE.daily_cap ? 'daily_cap' : 'queued', cap: RULE.daily_cap, posted_today: posted, queue_position: pos >= 0 ? pos + 1 : null });
        }
        continue;
      }
      const live = { ...w, quiet_since: quietSince };
      if (escalate) {
        if (opts.dry) { would(w, 'escalate to Jason and Destiny, then stop'); continue; }
        const target = w.thread_ts ? { channel: w.channel_id as string, thread: w.thread_ts } : { channel: quota.channelId() ?? '', thread: null };
        if (!target.channel) { out.failed.push(w.watch_id); await note(w, { last_error: `escalation not posted: ${quota.CHANNEL_VAR} is not set, and this watch has no thread to escalate in` }); continue; }
        // The claim comes first: whoever moves the row out of 'watching' is the one that posts.
        const claim = await query(`UPDATE engine_decision_watches SET status = 'escalating' WHERE watch_id = $1 AND status = 'watching' AND reminders_sent = $2`, [w.watch_id, w.reminders_sent]);
        if (!claim.rowCount) continue;
        const p = await post(target.channel, escalationText(live, await watchPenalty.warningFor(live)), target.thread, w.owner_user_id);
        await query(`UPDATE engine_decision_watches SET status = 'watching' WHERE watch_id = $1 AND status = 'escalating'`, [w.watch_id]);
        if (!p.ok) { out.failed.push(w.watch_id); await note(w, { last_error: `escalation not posted: ${p.error}` }); continue; }
        await query(`UPDATE engine_decision_watches SET history = history || $2::jsonb WHERE watch_id = $1`, [w.watch_id, JSON.stringify([{ at: now.toISOString(), what: `escalation posted as ${p.as}${p.genie_error ? ` (Genie could not: ${clip(p.genie_error, 200)})` : ''}`, post: 'true' }])]);
        await fallbackEvent(w, 'escalation', p, now);
        await settle(w, 'escalated', `${w.max_reminders} reminders and no movement; escalated to Jason and Destiny (${permalink(p.channel, p.ts)})`, null, now);
        posted++;
        out.escalated.push(w.watch_id);
        continue;
      }
      const n = w.reminders_sent + 1;
      if (opts.dry) { would(w, `post reminder ${n} of ${w.max_reminders}`); continue; }
      // The claim comes first, so two passes (the timer and a person, or two instances during a
      // deploy) cannot both post reminder n: only the one whose UPDATE lands goes on to Slack.
      const claim = await query(
        `UPDATE engine_decision_watches SET reminders_sent = $2, last_reminder_at = $3, quiet_since = $3
          WHERE watch_id = $1 AND status = 'watching' AND reminders_sent = $4`,
        [w.watch_id, n, now.toISOString(), w.reminders_sent],
      );
      if (!claim.rowCount) continue;
      const warn = await watchPenalty.warningFor(live);
      const lesson = w.fixture ? [] : await watchLessons.forReminder(live, n);
      const p = w.thread_ts ? await post(w.channel_id as string, reminderText(live, n, now, warn, lesson), w.thread_ts, w.owner_user_id) : await post(w.owner_user_id, reminderText(live, n, now, warn, lesson), null);
      if (!p.ok) {
        // Nothing went out, so the claim is given back and the next pass tries again.
        await query(
          `UPDATE engine_decision_watches SET reminders_sent = $2, last_reminder_at = $3, quiet_since = $4, last_error = $5 WHERE watch_id = $1 AND reminders_sent = $6`,
          [w.watch_id, w.reminders_sent, iso(w.last_reminder_at), quietSince.toISOString(), `reminder ${n} not posted: ${p.error}`, n],
        );
        out.failed.push(w.watch_id);
        continue;
      }
      await query(
        `UPDATE engine_decision_watches
            SET last_reminder_ts = $2, last_error = NULL, channel_id = COALESCE(channel_id, $3), history = history || $4::jsonb
          WHERE watch_id = $1`,
        [w.watch_id, p.ts, p.channel, JSON.stringify([{ at: now.toISOString(), what: `reminder ${n} of ${w.max_reminders} posted as ${p.as} (${permalink(p.channel, p.ts)})${p.genie_error ? `; Genie could not: ${clip(p.genie_error, 200)}` : ''}`, post: 'true' }])],
      );
      await fallbackEvent(w, `reminder ${n}`, p, now);
      await event('decision_watch_reminded', w, `dw:${w.watch_id}:reminder:${n}`, { reminder: n, of: w.max_reminders, link: permalink(p.channel, p.ts), posted_as: p.as });
      for (const hook of reminderHooks) hook(w);
      remindedOwners.set(w.owner_user_id, { watch_id: w.watch_id, at: now });
      posted++;
      out.reminded.push(w.watch_id);
    } catch (e) {
      out.failed.push(w.watch_id);
      const why = e instanceof Error ? e.message : String(e);
      console.error(`[decision-watch] ${w.watch_id} failed: ${why}`);
      if (!opts.dry) await note(w, { last_error: clip(why, 500) }).catch(() => undefined);
    }
  }
  return out;
}

/**
 * Posts what a watch's checkpoints owe now. Each step is claimed on the row before anything leaves, so two passes
 * never post it twice, and given back when Slack refuses. A miss is written on the linked loop first, once.
 * A snoozed watch, or one waiting on upstream work, gets no reminder; its due times still count.
 */
async function runCheckpoints(w: WatchRow, now: Date, out: SweepResult): Promise<void> {
  let cps = w.checkpoints ?? [];
  const loopId = w.record_kind === 'loops' ? w.record_id : null;
  for (const step of cp.owed(cps, now)) {
    const c = step.checkpoint;
    if (step.kind === 'remind' && (snoozedAt(w, now) || w.waits_on)) continue;
    const row = loopId ? await cp.loopFields(loopId) : null;
    const state = cp.judge(c.check, row?.fields ?? null);
    const change: Partial<cp.Checkpoint> = step.kind === 'remind' ? { reminded_at: now.toISOString() } : { judged_at: now.toISOString(), outcome: state.met ? 'met' : 'missed' };
    const next = cps.map((x) => (x.key === c.key ? { ...x, ...change } : x));
    const claim = await query(`UPDATE engine_decision_watches SET checkpoints = $2::jsonb WHERE watch_id = $1 AND status = 'watching' AND checkpoints = $3::jsonb`, [w.watch_id, JSON.stringify(next), JSON.stringify(cps)]);
    if (!claim.rowCount) return;
    const give = async (why: string) => {
      await query(`UPDATE engine_decision_watches SET checkpoints = $2::jsonb, last_error = $3 WHERE watch_id = $1 AND checkpoints = $4::jsonb`, [w.watch_id, JSON.stringify(cps), clip(why, 500), JSON.stringify(next)]);
      out.failed.push(w.watch_id);
    };
    if (state.met) {
      await note(w, { history: `checkpoint ${c.key} ${step.kind === 'remind' ? 'is already met, so no reminder was sent' : 'was met by its due time'}` });
      cps = next;
      continue;
    }
    let logged: string | null = null;
    if (step.kind === 'judge' && row && loopId) {
      try {
        const tag = `[${w.watch_id} ${c.key}]`;
        if (!JSON.stringify(row.fields.decision_log ?? '').includes(tag)) {
          const added = appendTo(row.fields.decision_log, [cp.missLine(now.toISOString().slice(0, 10), w.watch_id, c, state.missing)]);
          if (!added.ok) throw new Error(added.message);
          await engineWrite.patchRecord('loops', row.id, { decision_log: added.value }, { endpoint: 'timer:decision_watch', method: 'TIMER', key_label: 'in-process', t0: Date.now() }, loopId);
        }
        logged = loopId;
      } catch (e) {
        await give(`checkpoint ${c.key}: the miss was not written on ${loopId}: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }
    const text = step.kind === 'remind' ? cp.reminderText(w.watch_id, w.owner_user_id, c, state.missing) : cp.missText(w.watch_id, w.owner_user_id, c, state.missing, logged);
    const p = w.thread_ts ? await post(w.channel_id as string, text, w.thread_ts, w.owner_user_id) : await post(w.owner_user_id, text, null);
    if (!p.ok) {
      await give(`checkpoint ${c.key} not posted: ${p.error}`);
      return;
    }
    cps = next;
    const what = step.kind === 'remind' ? `checkpoint ${c.key} reminder` : `checkpoint ${c.key} missed (${c.miss_code})`;
    await query(`UPDATE engine_decision_watches SET last_error = NULL, history = history || $2::jsonb WHERE watch_id = $1`, [w.watch_id, JSON.stringify([{ at: now.toISOString(), what: `${what}, posted as ${p.as} (${permalink(p.channel, p.ts)})`, post: 'true' }])]);
    await fallbackEvent(w, what, p, now);
    await event(step.kind === 'remind' ? 'decision_watch_reminded' : 'decision_watch_checkpoint_missed', w, `dw:${w.watch_id}:checkpoint:${c.key}:${step.kind}:${c.due_at}`, { checkpoint: c.key, due_at: c.due_at, miss_code: c.miss_code, link: permalink(p.channel, p.ts), posted_as: p.as, logged_on: logged });
    out.reminded.push(w.watch_id);
  }
}

/* ------------------------------------------------------------------ read */

const lagosTime = (d: Date) =>
  `${d.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} Lagos (${d.toISOString().slice(11, 16)} UTC)`;

/**
 * What moves this watch, in words, built from the row (19 Oct 2026, Destiny). On 18 Oct Bays told
 * Kaiqi a progress note would reset his watch's clock; the watch was on a different thread, so it
 * would not. The list handed Bays a channel id and a ts and left the meaning to it. This sentence
 * is the same rule `sweep` applies and the reminder states, so Bays can quote it instead of guessing.
 */
export function movesText(w: WatchRow, due: Date, now = new Date()): string {
  if (w.status !== 'watching') return `Closed (${w.status}). Nothing moves it any more.`;
  const owner = w.owner_name || `<@${w.owner_user_id}>`;
  const ownerReply = `a reply from ${owner} restarts the wait (no reply closes a watch: it closes only through close_decision_watch with proof that what was owed is done, or a link to ${owner} saying to close it)`;
  const parts: string[] = [];
  if (w.thread_ts && w.thread_link) {
    parts.push(`This watch is on ${w.thread_link}. Only messages in that thread count: ${ownerReply}; a reply from anyone else restarts the wait. A message anywhere else (another thread, a channel, a DM) does not count.`);
  } else {
    parts.push(`This watch has no thread: reminders go to ${owner} by DM, and only a reply in a thread on one of those reminders counts (${ownerReply}).`);
  }
  if (w.record_id) parts.push(w.proof_gate ? `It also restarts when ${w.record_kind === 'loops' ? 'loop' : 'backlog task'} ${w.record_id} changes, but does not close with it.` : `It also restarts when ${w.record_kind === 'loops' ? 'loop' : 'backlog task'} ${w.record_id} changes, and closes when it closes${alsoNamed(w).length ? ` and ${alsoNamed(w).join(', ')} is closed too` : ''}.`);
  if (w.proof_gate) parts.push(`It is gated on proof set by <@${w.proof_gate_by}>: only they close it, on "${clip(w.proof_gate, 300)}". Nobody else's word closes or cancels it, the owner's included.`);
  if (snoozedAt(w, now)) parts.push(`Snoozed until ${dayWords(new Date(w.snoozed_until as Date))}: nothing is posted before then and the full wait starts again from that date, but a reply still counts.`);
  if (w.waits_on) {
    parts.push(`It waits on ${w.waits_on}: nothing is posted while that is open, and when it closes the full wait starts again from then. A reply still counts.`);
    return parts.join(' ');
  }
  if (w.checkpoints) {
    parts.push(cp.words(w.checkpoints));
    return parts.join(' ');
  }
  const next = w.reminders_sent >= w.max_reminders ? 'escalation to Jason and Destiny' : `reminder ${w.reminders_sent + 1} of ${w.max_reminders}`;
  parts.push(due.getTime() <= now.getTime() ? `If nothing moves, ${next} goes on the next pass (within five minutes).` : `If nothing moves, ${next} goes at ${lagosTime(due)}.`);
  return parts.join(' ');
}

/** A watch's last_error is either a real fault, or a "held:" note from the daily pacing, which is not a fault (26 Nov 2026). */
export const heldNote = (e: string | null | undefined): string | null => (e && /^held:/i.test(e.trim()) ? e : null);
export const realProblem = (e: string | null | undefined): string | null => (e && !/^held:/i.test(e.trim()) ? e : null);

export function show(w: WatchRow, now = new Date()) {
  const open = w.status === 'watching';
  const snoozed = open && snoozedAt(w, now);
  // The wait counts from the later of the last movement and a snooze's end, so a snoozed watch acts
  // a full wait after the snooze ends.
  const due = dueAt(w);
  const dated = w.checkpoints ? cp.nextStep(w.checkpoints) : null;
  return {
    watch_id: w.watch_id,
    status: w.status,
    state: !open ? w.status : w.checkpoints ? (w.checkpoints.some((c) => c.outcome === 'missed') ? 'watching, a checkpoint was missed' : 'watching its dated checkpoints') : snoozed ? `snoozed until ${dayWords(new Date(w.snoozed_until as Date))}` : w.waits_on ? `waiting on upstream ${w.waits_on}` : realProblem(w.last_error) ? 'watching, with a problem' : heldNote(w.last_error) ? 'watching, reminder waiting its turn' : w.reminders_sent >= w.max_reminders ? 'last reminder sent, escalates next' : w.reminders_sent ? `reminded ${w.reminders_sent} of ${w.max_reminders}` : 'watching',
    decision: w.decision,
    owner_user_id: w.owner_user_id,
    owner_name: w.owner_name,
    lane: w.lane,
    sop_refs: w.sop_refs,
    ns_refs: w.ns_refs,
    next_step: w.next_step,
    thread_link: w.thread_link,
    record: w.record_id ? { kind: w.record_kind, id: w.record_id } : null,
    wait: hoursWords(w.wait_minutes),
    wait_minutes: w.wait_minutes,
    reminders_sent: w.reminders_sent,
    max_reminders: w.max_reminders,
    quiet_since: iso(w.quiet_since),
    checkpoints: w.checkpoints ?? null,
    next_action_at: !open ? null : w.checkpoints ? (dated ? dated.at.toISOString() : null) : !w.waits_on ? due.toISOString() : null,
    next_action: !open ? null : w.checkpoints ? (dated ? `checkpoint ${dated.checkpoint.key}: ${dated.kind === 'remind' ? 'reminder' : 'judged, posted if missed'}` : 'none: every checkpoint is judged') : w.waits_on ? `none until ${w.waits_on} closes` : w.reminders_sent >= w.max_reminders ? 'escalate to Jason and Destiny' : `reminder ${w.reminders_sent + 1} of ${w.max_reminders}`,
    overdue: open && !w.waits_on && due.getTime() <= now.getTime(),
    how_it_moves: movesText(w, due, now),
    next_action_when: !open || (w.checkpoints && !dated) ? null : w.waits_on && !w.checkpoints ? `when ${w.waits_on} closes` : due.getTime() <= now.getTime() ? 'due now' : `in ${hoursWords((due.getTime() - now.getTime()) / 60_000)}`,
    last_reminder_at: iso(w.last_reminder_at),
    last_checked_at: iso(w.last_checked_at),
    // 26 Nov 2026: a "held:" line is the daily pacing (one reminder per person per 12 hours, 12 posts a day), not a fault.
    problem: realProblem(w.last_error),
    held: heldNote(w.last_error),
    close_reason: w.close_reason,
    closed_by: w.closed_by,
    closed_at: iso(w.closed_at),
    created_at: iso(w.created_at),
    created_by: w.created_by,
    created_via: w.created_via,
    fixture: w.fixture,
    closes_on_owner_reply: false,
    snoozed_until: snoozed ? iso(w.snoozed_until) : null,
    snoozed_by: snoozed ? w.snoozed_by : null,
    proof_gate: w.proof_gate ?? null,
    proof_gate_by: w.proof_gate_by ?? null,
    waits_on: open ? w.waits_on ?? null : null,
    waits_on_by: open && w.waits_on ? w.waits_on_by : null,
    closes_only_by: w.proof_gate ? w.proof_gate_by : null,
    history: w.history ?? [],
  };
}

/** The page's and the tool's read: open watches first (soonest action first), then the closed ones, newest first. */
export async function read(opts: { fixtures?: boolean; limit?: number } = {}) {
  const now = new Date();
  // 26 Nov 2026: was the newest 300 rows, so once 588 watches were held the older open ones were never read (Genie saw
  // 126 of 153 open). Every watch is read; the table is small and the answer is shortened by the callers.
  const r = await query<WatchRow>(`SELECT * FROM engine_decision_watches WHERE ($1::boolean OR NOT fixture) ORDER BY created_at DESC LIMIT $2`, [opts.fixtures === true, opts.limit ?? 20000]);
  const rows = r.rows.map((w) => show(w, now));
  const open = rows.filter((w) => w.status === 'watching').sort((a, b) => String(a.next_action_at).localeCompare(String(b.next_action_at)));
  const closed = rows.filter((w) => w.status !== 'watching').sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)));
  const count = (s: string) => rows.filter((w) => w.status === s).length;
  return {
    rule: {
      wait_hours: RULE.wait_hours,
      max_reminders: RULE.max_reminders,
      daily_cap: RULE.daily_cap,
      in_words: `A watch waits ${RULE.wait_hours} hours for movement (the owner replying, anyone else replying, or the linked loop or task changing). Quiet past that, Bays posts a reminder in the thread, up to ${RULE.max_reminders}. After the last one and another quiet wait, one escalation names Jason and Destiny and the watch stops. At most ${RULE.daily_cap} posts a day across all watches. A thread that could not be read is never reminded on. A watch can be snoozed for up to ${RULE.max_snooze_days} days by its owner, whoever asked for it, Destiny or Jason: it stays open, a reply still counts, and nothing is posted until the date; then the full wait starts again. Each person gets at most one reminder per ${RULE.owner_gap_hours} hours across all their watches.`,
    },
    counts: { watching: open.length, snoozed: open.filter((w) => w.snoozed_until).length, with_a_problem: open.filter((w) => w.problem).length, reminder_waiting_its_turn: open.filter((w) => !w.problem && w.held && !w.snoozed_until).length, answered: count('answered'), moved: count('moved'), escalated: count('escalated'), cancelled: count('cancelled') },
    posted_today: await postedToday(now),
    watches: [...open, ...closed],
  };
}

/* ----------------------------------------------------------------- timer */

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  timer = timers.every(() => {
    timers.beat('decision watch');
    if (busy) return;
    busy = true;
    sweep()
      .then((r) => {
        const did = r.opened_auto + r.closed.length + r.reminded.length + r.escalated.length + r.failed.length;
        if (did) console.log(`[decision-watch] ${r.looked_at} looked at: ${r.opened_auto} opened (CAPITAL), ${r.closed.length} closed, ${r.reminded.length} reminded, ${r.escalated.length} escalated, ${r.failed.length} failed, ${r.unread.length} unread`);
      })
      // The combined DM runs after the threads are read, so it lists what is still open after this pass.
      .then(() => digestSweep())
      .then((d) => {
        if (d.sent.length || d.failed.length) console.log(`[decision-watch] combined DM: ${d.sent.length} sent, ${d.failed.length} failed, ${d.held_gap.length} held by the ${RULE.digest_gap_hours}-hour gap`);
      })
      .catch((e) => console.error(`[decision-watch] sweep failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  }, RULE.tick_seconds * 1000);
  timer.unref();
}
