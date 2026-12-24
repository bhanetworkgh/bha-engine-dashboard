/**
 * The missing Codex log check (2026-10-22, Destiny — DW-1792516757092-9EP8; Jason, 20 Oct:
 * "a standing, durable mechanism so builders don't miss logging Codex entries", after Kavin's
 * log for 20 Oct never arrived because the submission broke and nothing said so).
 *
 * Every hour: a builder who logs regularly (a submission on RULE.regular_days or more of the last
 * RULE.lookback_days days) and whose newest submission is older than RULE.gap_hours gets one DM
 * as Bays. A submission is anything that reached the engine: a row in a builder table or a
 * Layer 0 hold (a parked log is a log that was sent). The gap is measured in hours, not by
 * calendar day, because the builders are in four time zones and a "today" in Lagos is not theirs.
 *
 * One DM per gap: the claim is an engine event whose dedupe key is the builder and the time of
 * their newest log, written before the DM is sent. A second instance, or the next hour, finds the
 * key held and sends nothing. A DM Slack refuses gives the claim back (the event is deleted) and
 * is tried again on the next pass, and says so in the log. When the builder logs again, the key
 * changes and the next gap can be flagged.
 *
 * Destiny gets one line per flag, so a person sees it and nobody has to notice an absence.
 * It sends DMs and writes events; it changes no log, loop or pay row.
 */
import { query } from './pg';
import { record } from './engineEvents';
import { isFormerBuilder } from './sources';
import * as slack from './slack';
import * as timers from './timers';

export const RULE = {
  gap_hours: 18,
  lookback_days: 14,
  regular_days: 5,
  every_minutes: 60,
  never_flag: ['U0A9V97949F'], // Jason reviews logs; he does not submit them.
} as const;

export const DESTINY = 'U0AEW3TBYH1';

export interface Builder {
  user_id: string;
  name: string | null;
  days_logged: number;
  last_log_at: string;
  /** The end of the latest approved excused day after the newest log (SOP 8996e4da), if any. */
  excused_until?: string | null;
  /** The approved session that end belongs to: its EXS id, incident id and whether it is a marked test. */
  excused_session?: { session_id: string; incident_id: string; day: string; test: boolean } | null;
}

/**
 * A builder the check would have flagged but for an approved excused day (29 Nov 2026, Destiny — Jason in
 * C0AFEAEHWR2 1795129017.299389: the first real case is the reference proof that the gap counts from the end of
 * the excused day and no reminder fires for it). Pure.
 */
export interface ExcusedHold {
  user_id: string;
  name: string | null;
  session_id: string;
  incident_id: string;
  day: string;
  test: boolean;
  last_log_at: string;
  excused_until: string;
  hours_since_last_log: number;
  next_reminder_due_at: string;
  dedupe_key: string;
}

export interface Gap extends Builder {
  hours_since: number;
  dedupe_key: string;
}

/** The pure rule: who is a regular logger with a gap now. */
export function findGaps(builders: Builder[], now: Date): Gap[] {
  return builders
    .filter((b) => !RULE.never_flag.includes(b.user_id as (typeof RULE.never_flag)[number]))
    .filter((b) => !isFormerBuilder(b.user_id))
    .filter((b) => b.days_logged >= RULE.regular_days)
    // An approved excused day is not a missed log (28 Nov 2026, SOP 8996e4da): the gap is counted from the
    // later of the newest log and the end of the latest excused day after it.
    .map((b) => {
      const from = Math.max(new Date(b.last_log_at).getTime(), b.excused_until ? new Date(b.excused_until).getTime() : 0);
      return { ...b, hours_since: (now.getTime() - from) / 3_600_000, dedupe_key: `codex_gap:${b.user_id}:${new Date(b.last_log_at).toISOString()}` };
    })
    .filter((g) => g.hours_since >= RULE.gap_hours)
    .sort((a, b) => b.hours_since - a.hours_since);
}

/** Who would be past the gap on their newest log alone, and is held back only by an approved excused day. Pure. */
export function excusedHolds(builders: Builder[], now: Date): ExcusedHold[] {
  return builders
    .filter((b) => !RULE.never_flag.includes(b.user_id as (typeof RULE.never_flag)[number]))
    .filter((b) => !isFormerBuilder(b.user_id))
    .filter((b) => b.days_logged >= RULE.regular_days && b.excused_until && b.excused_session)
    .flatMap((b) => {
      const last = new Date(b.last_log_at).getTime();
      const until = new Date(b.excused_until as string).getTime();
      const sinceLast = (now.getTime() - last) / 3_600_000;
      const sinceUntil = (now.getTime() - until) / 3_600_000;
      if (sinceLast < RULE.gap_hours || sinceUntil >= RULE.gap_hours) return [];
      const s = b.excused_session!;
      return [{
        user_id: b.user_id,
        name: b.name,
        session_id: s.session_id,
        incident_id: s.incident_id,
        day: s.day,
        test: s.test,
        last_log_at: new Date(last).toISOString(),
        excused_until: new Date(until).toISOString(),
        hours_since_last_log: Math.floor(sinceLast),
        next_reminder_due_at: new Date(until + RULE.gap_hours * 3_600_000).toISOString(),
        dedupe_key: `codex_gap_excused:${b.user_id}:${new Date(last).toISOString()}:${s.session_id}`,
      }];
    });
}

/** Where the first real case is posted: Jason's excused-session thread. */
export const REFERENCE_THREAD = { channel: 'C0AFEAEHWR2', ts: '1795129017.299389' } as const;
export const REFERENCE_KEY = 'codex_gap_excused:reference';

export function referenceText(h: ExcusedHold, reminderSent: boolean): string {
  return [
    `First real excused day, checked live by the missing-log check (SOP 8996e4da, GENIE run).`,
    `Builder: <@${h.user_id}> (${h.user_id}). Excused session ${h.session_id}, incident ${h.incident_id}, day ${h.day} UTC.`,
    `Before: newest log ${h.last_log_at}, ${h.hours_since_last_log} hours ago, past the ${RULE.gap_hours}-hour line, so without the excused day a reminder would have gone out.`,
    `After: the gap counts from the end of the excused day, ${h.excused_until}. The next reminder is due ${h.next_reminder_due_at} if no log arrives.`,
    reminderSent ? `A reminder WAS sent for this gap before the check ran, which is a fault: <@${DESTINY}> to look.` : `No reminder was sent for the excused day.`,
  ].join('\n');
}

const lagos = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function builderText(g: Gap): string {
  return [
    `Hi <@${g.user_id}>, no Codex log from you has reached the engine since ${lagos(g.last_log_at)} Lagos time (${Math.floor(g.hours_since)} hours ago).`,
    `If you worked since then, please submit it now. If you did submit one and no Bays card came back in your log channel, it did not land: reply here or tell <@${DESTINY}> so we can find it.`,
    `If you were off, ignore this. You will get one note per gap, not more.`,
  ].join('\n');
}

export function destinyText(g: Gap): string {
  return `Missing Codex log: <@${g.user_id}> has no log in the engine since ${lagos(g.last_log_at)} Lagos (${Math.floor(g.hours_since)} hours). Logs on ${g.days_logged} of the last ${RULE.lookback_days} days. Bays DM'd them.`;
}

/** Every builder who submitted in the lookback, with the days they logged and their newest submission. */
export async function builders(now = new Date()): Promise<Builder[]> {
  const r = await query<{ user_id: string; name: string | null; days_logged: string; last_log_at: string }>(
    `WITH subs AS (
       SELECT fields->>'Builder User ID' AS uid, NULLIF(fields->>'Builder Name', '') AS name, created_time::timestamptz AS at FROM engine_codex_submissions
       UNION ALL
       SELECT fields->>'Builder User ID', NULLIF(fields->>'Builder Username', ''), created_time::timestamptz FROM engine_layer0_holds
     )
     SELECT uid AS user_id, max(name) AS name,
            count(DISTINCT (at AT TIME ZONE 'UTC')::date) FILTER (WHERE at > $1::timestamptz - make_interval(days => $2)) AS days_logged,
            max(at) AS last_log_at
       FROM subs
      WHERE uid ~ '^U[A-Z0-9]+$'
      GROUP BY uid
     HAVING max(at) > $1::timestamptz - make_interval(days => $2)`,
    [now.toISOString(), RULE.lookback_days],
  );
  const out = r.rows.map((x) => ({ user_id: x.user_id, name: x.name, days_logged: Number(x.days_logged), last_log_at: new Date(x.last_log_at).toISOString(), excused_until: null as string | null, excused_session: null as Builder['excused_session'] }));
  const { approvedFor, coveredUntil } = await import('./excusedSessions');
  for (const b of out) {
    const rows = await approvedFor(b.user_id, new Date(b.last_log_at)).catch(() => []);
    const until = coveredUntil(rows, new Date(b.last_log_at));
    b.excused_until = until ? until.toISOString() : null;
    const covering = until ? rows.filter((r) => r.status === 'approved' && new Date(`${r.day}T00:00:00Z`).getTime() + 86_400_000 === until.getTime()).sort((x, y) => String(x.session_id).localeCompare(String(y.session_id)))[0] : null;
    b.excused_session = covering ? { session_id: covering.session_id, incident_id: covering.incident_id, day: covering.day, test: covering.test === true } : null;
  }
  return out;
}

export interface CheckResult {
  checked: number;
  gaps: Array<Gap & { outcome: 'flagged' | 'already_flagged' | 'would_flag' | 'dm_failed'; detail?: string }>;
  excused: Array<ExcusedHold & { outcome: 'recorded' | 'already_recorded' | 'would_record' | 'test_left_out'; reference?: 'posted' | 'already_posted' | 'post_failed' | 'would_post'; detail?: string }>;
}

export async function check(opts: { now?: Date; dry_run?: boolean; send?: typeof slack.dm; postReference?: typeof postReferenceAsGenie } = {}): Promise<CheckResult> {
  const now = opts.now ?? new Date();
  const send = opts.send ?? slack.dm;
  const all = await builders(now);
  const out: CheckResult = { checked: all.length, gaps: [], excused: [] };
  await excusedPass(all, now, opts, out);
  for (const g of findGaps(all, now)) {
    if (opts.dry_run) {
      const held = await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [g.dedupe_key]);
      out.gaps.push({ ...g, outcome: held.rows.length ? 'already_flagged' : 'would_flag' });
      continue;
    }
    const claim = await record({
      event_type: 'codex_log_gap_flagged',
      subject_id: g.user_id,
      lane: 'BAYS',
      actor: 'codex-gap-check',
      detail: { last_log_at: g.last_log_at, hours_since: Math.floor(g.hours_since), days_logged: g.days_logged, rule: RULE },
      dedupe_key: g.dedupe_key,
    });
    if (!claim.recorded) {
      out.gaps.push({ ...g, outcome: 'already_flagged' });
      continue;
    }
    const sent = await send(g.user_id, builderText(g));
    if (!sent.ok) {
      // Give the claim back so the next pass tries again; never leave a flag that nobody received.
      await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]);
      console.error(`[codex-gap] DM to ${g.user_id} not sent, will retry: ${sent.detail}`);
      out.gaps.push({ ...g, outcome: 'dm_failed', detail: sent.detail });
      continue;
    }
    const told = await send(DESTINY, destinyText(g));
    if (!told.ok) console.error(`[codex-gap] the copy to Destiny about ${g.user_id} was not sent: ${told.detail}`);
    out.gaps.push({ ...g, outcome: 'flagged', detail: told.ok ? 'builder and Destiny told' : `builder told; Destiny copy failed: ${told.detail}` });
  }
  return out;
}

/**
 * Every builder held back only by an approved excused day gets one record (codex_log_gap_excused, lane GENIE,
 * proof_type live_natural) with the before and after times and whether a reminder was sent for that gap. The
 * first real one is also posted as Genie in Jason's thread as the reference proof, once (a claim event written
 * before the post, given back if Genie cannot post, so the next pass tries again). A marked test session is never
 * recorded or posted. Nothing here sends a reminder or changes a session, log or pay row.
 */
async function excusedPass(all: Builder[], now: Date, opts: { dry_run?: boolean; postReference?: typeof postReferenceAsGenie }, out: CheckResult): Promise<void> {
  const post = opts.postReference ?? postReferenceAsGenie;
  for (const h of excusedHolds(all, now)) {
    if (h.test) { out.excused.push({ ...h, outcome: 'test_left_out' }); continue; }
    const flagged = await query(`SELECT 1 FROM engine_events WHERE event_type = 'codex_log_gap_flagged' AND dedupe_key = $1`, [`codex_gap:${h.user_id}:${h.last_log_at}`]);
    const reminderSent = flagged.rows.length > 0;
    if (opts.dry_run) {
      const held = await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [h.dedupe_key]);
      const ref = await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [REFERENCE_KEY]);
      out.excused.push({ ...h, outcome: held.rows.length ? 'already_recorded' : 'would_record', reference: ref.rows.length ? 'already_posted' : 'would_post' });
      continue;
    }
    const detail = { schema: 'codex.gap.excused.v1', sop: '8996e4da-66bb-4685-9de9-1b6b7405f5c8', proof_type: 'live_natural', builder_user_id: h.user_id, session_id: h.session_id, incident_id: h.incident_id, day: h.day, before: { last_log_at: h.last_log_at, hours_since_last_log: h.hours_since_last_log }, after: { gap_counted_from: h.excused_until, next_reminder_due_at: h.next_reminder_due_at }, reminder_sent_for_excused_day: reminderSent, checked_at: now.toISOString(), rule: RULE };
    const rec = await record({ event_type: 'codex_log_gap_excused', subject_id: h.user_id, lane: 'GENIE', actor: 'codex-gap-check', source_ref: h.session_id, detail, dedupe_key: h.dedupe_key });
    const row: CheckResult['excused'][number] = { ...h, outcome: rec.recorded ? 'recorded' : 'already_recorded' };
    const claim = await record({ event_type: 'codex_gap_excused_reference_posted', subject_id: h.user_id, lane: 'GENIE', actor: 'codex-gap-check', source_ref: h.session_id, detail: { ...detail, thread: REFERENCE_THREAD }, dedupe_key: REFERENCE_KEY });
    if (!claim.recorded) { row.reference = 'already_posted'; out.excused.push(row); continue; }
    const sent = await post(referenceText(h, reminderSent));
    if (!sent.ok) {
      await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]);
      console.error(`[codex-gap] the excused-day reference proof was not posted, will retry: ${sent.error}`);
      row.reference = 'post_failed';
      row.detail = sent.error;
    } else {
      await query(`UPDATE engine_events SET detail = detail || $2::jsonb WHERE id = $1`, [claim.id, JSON.stringify({ posted_ts: sent.ts })]);
      row.reference = 'posted';
    }
    out.excused.push(row);
  }
}

async function postReferenceAsGenie(text: string): Promise<{ ok: true; ts: string } | { ok: false; error: string }> {
  const { postAsGenie } = await import('./genieSlack');
  return postAsGenie(REFERENCE_THREAD.channel, text, [], undefined, { thread_ts: REFERENCE_THREAD.ts, guarded: true });
}

/* ----------------------------------------------------------------- timer */

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  timer = timers.every(() => {
    timers.beat('codex log gap');
    if (busy) return;
    busy = true;
    check()
      .then((r) => {
        const flagged = r.gaps.filter((g) => g.outcome === 'flagged' || g.outcome === 'dm_failed');
        for (const e of r.excused) if (e.outcome === 'recorded' || e.reference === 'posted' || e.reference === 'post_failed') console.log(`[codex-gap] excused day held back ${e.user_id} (${e.session_id}): ${e.outcome}${e.reference ? `, reference ${e.reference}` : ''}`);
        if (flagged.length) console.log(`[codex-gap] ${r.checked} builders looked at: ${flagged.map((g) => `${g.user_id} ${g.outcome}`).join(', ')}`);
      })
      .catch((e) => console.error(`[codex-gap] check failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  }, RULE.every_minutes * 60 * 1000);
  timer.unref();
}
