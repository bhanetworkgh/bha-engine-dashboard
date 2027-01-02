/**
 * engine_events — the engine's own structured events (2026-10-03, Destiny —
 * LOOP-1791015066302-MG0X, spec SOP-ENGINE-GUARDS-EVENTS-001).
 *
 * One append-only table in the shape engine.event.v1:
 *   { event_type, at, subject_id, lane, actor, source_ref, detail }
 *
 * It exists for the two things the 2 Oct hardening pass found were not
 * queryable: whether a digest was dispatched (`digest_dispatch_succeeded` /
 * `digest_dispatch_failed`, posted by n8n's Bays — Slack Send from Slack's own
 * answer) and when a lane's blocker cleared (`lane_blocker_cleared`, written
 * here). Everything else the SOP lists already has a home and is not copied.
 *
 * **Append-only.** Nothing updates or deletes a row. A `dedupe_key` makes a
 * repeat a no-op rather than a second event: n8n retries a failed HTTP node,
 * and the blocker sweep sees the same closed loop every time it runs.
 */
import { query, type Queryable } from './pg';
import * as timers from './timers';

export const EVENT_SHAPE = 'engine.event.v1';
/**
 * Lower case for the events this dashboard named itself; upper case is allowed
 * from 9 Oct 2026 because Jason named the vFarm gate events that way
 * (`VFARM_STAGE1_STATE_CHANGED`, …) and a consumer should find the name he wrote.
 */
const TYPE = /^[A-Za-z][A-Za-z0-9_]{2,63}$/;

export interface EngineEvent {
  event_type: string;
  at?: string | null;
  subject_id: string;
  lane?: string | null;
  actor?: string | null;
  source_ref?: string | null;
  detail?: Record<string, unknown> | null;
  dedupe_key?: string | null;
}

export class EventError extends Error {}

/**
 * Event types that carry a decision something else acts on (10 Nov 2026, Destiny — Hardik's finding on
 * PR #23: the shared inbound key lets any n8n workflow post any event type, so an authentic post could be
 * read as an authorised decision). These are written only in process, by the code that owns the decision,
 * and POST /api/engine/events refuses them whatever the key. doctrine_claim_used has its own refusal
 * (doctrineConsumer.externalUseRefusal). Adding a type here is the whole change; never post one from n8n.
 */
export const IN_PROCESS_ONLY: Readonly<Record<string, string>> = Object.freeze({
  status_corrected: 'it says a steward corrected a status, so it is written only by the correction path (statusCorrection.ts)',
  status_correction_read: 'its claim stops one message being acted on twice, so it is written only by the correction path',
  past_due_miss_logged: 'it says a reminder was missed, so it is written only by the past-due miss path',
  past_due_miss_decided: 'it says a steward decided a miss, so it is written only by the decision itself',
  past_due_path_fault: 'its claim stops the fault being raised again (pastDueMiss.ts), so it is written only by the path itself',
  cab02_guard_step: 'a claim on it stops a safety alert being posted or written (cab02Guard.ts), so it is written only by the guard',
  cab02_guard_drill: 'it is read as proof the CAB-02 guard was exercised, so it is written only by the drill itself',
  fuse_doctrine_violation: 'it says a safety violation happened on CAB-02, so it is written only by the guard',
  p1_debrief_missing: 'it says a P1 debrief was missed, and its claim stops the line being written (p1Debrief.ts), so it is written only by the dashboard\'s own check',
  p1_debrief_checked: 'it says a day was judged, so the day is not judged again and the daily report quotes it (p1Debrief.ts)',
  p1_debrief_unchecked: 'the daily report quotes it as why a day was not judged, so it is written only by p1Debrief.ts',
  p1_coverage_sweep: 'it is read as proof the daily P1 coverage sweep ran, and it stops the day being swept again (p1CoverageSweep.ts)',
  p1_coverage_sweep_failed: 'its claim stops the failure alert being posted (p1CoverageSweep.ts)',
  guard_change_claimed: 'its claim stops a guard change being flagged (guardWatch.ts), so it is written only by the dashboard',
  guard_change_flagged: 'it names the watch guardWatch.ts closes, so it is written only by the dashboard',
  guard_change_encoded: 'it ends the judging of a guard change (guardWatch.ts), so it is written only by the dashboard',
  p1_guard_hit: 'it says a real run went through a P1 guard, and it closes a watch (p1Guards.ts), so it is written only by the guarded code',
  p1_guard_evidence_asked: 'it stops a second ask (p1Guards.ts), so it is written only by the dashboard',
  p1_guard_evidence_held: 'it stops an ask (p1Guards.ts), so it is written only by the dashboard',
  p1_guard_watch_opened: 'it names the watch p1Guards.ts tracks, so it is written only by the dashboard',
  p1_guard_watch_closed: 'it ends the tracking of a guard (p1Guards.ts), so it is written only by the dashboard',
  VFARM_SUBSCRIBER_STATE_CHANGED: "a farm's entitlement status is read from it (vfarmEntitlement), so it is written only by the dashboard's own payment and subscriber code",
  VFARM_SUBSCRIBER_UPGRADED: 'it changes what a paying farm is on, so it is written only by the dashboard\'s own subscriber code',
  code_check_marked_reviewed: "it stops a log's code check reminders, so it is written only by the dashboard when Destiny or Jason marks the card reviewed",
  typed_approval_recorded: "it says Destiny or Jason typed a decision on a request (typedApproval.ts, 3H8B), so it is written only by the dashboard's own read of the thread",
  card_decided_on_word: "it says Destiny decided a card in chat (decide_card, 25 Dec 2026), so it is written only when decide_card has decided one",
  loop_close_proposed: "a yes to it closes a loop (loopClosure.ts, JQBA), so it is written only by the dashboard's own check",
  p1_safety_bar_checked: "it says a loop's closure was read against the P1 safety bar, so it is written only by the dashboard's own check (safetyBarShadow.ts)",
  document_claims_checked: "an agent's close is refused while the newest one on the loop is not a pass (documentCheck.ts, mediaCheck.ts, ERC2), so it is written only by check_document_evidence and check_media_evidence inside the dashboard",
  cooler_sweep_triggered: 'it says the cooler sweep ran on a deploy, an approval or a watch reminder, which closes EX0F, so it is written only by the sweep itself',
  cooler_run_violation: 'it says a cooler run broke the safety rule and holds back a repeat alert (coolerSweep.ts), so it is written only by the dashboard\'s own sweep',
  builder_harness_run: "it is the daily Genie Builder check's own result (builderHarness.ts, 2DRC), so it is written only by the dashboard's own run",
  gb_checks_run: "it is evidence toward Genie's autonomy ladder (gbChecks.ts), so it is written only by the dashboard's own run",
  p1_safety_bar_dm: 'it holds back the next owner DM, so it is written only when the dashboard sent one',
  farm_health_signal: "it is the Farm Health ledger entry Genie quotes (farmHealthLedger.ts, F1V5), so it is written only from vFarm's own snapshot",
  acceptance_evidence_recorded: "it will be an acceptance decision (U0MN, PR #23), so it is written only by the dashboard's trusted acceptance writer once that exists",
  acceptance_evidence_checked: "it is the validator's own result on a real record (acceptanceCheck.ts, 13 Nov 2026), so it is written only by check_acceptance_evidence inside the dashboard",
});

/** The refusal for an outside post of an in-process-only event type, or null. Pure. */
export function externalRefusal(eventType: unknown): string | null {
  const t = typeof eventType === 'string' ? eventType.trim() : '';
  const why = Object.prototype.hasOwnProperty.call(IN_PROCESS_ONLY, t) ? IN_PROCESS_ONLY[t] : null;
  return why ? `${t} cannot be posted from outside the dashboard: ${why}.` : null;
}

/**
 * The vFarm customer families (lead, buyer, subscriber) have a fixed set of
 * types and fields (vfarmCustomerEvents.ts, ZX0W). That file registers its
 * check here, so every writer goes through it without this file importing it.
 */
let customerCheck: ((e: EngineEvent) => void) | null = null;
export function setCustomerCheck(fn: (e: EngineEvent) => void): void {
  customerCheck = fn;
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

/**
 * Stores one event. `recorded: false` means its dedupe_key was already held.
 * Pass `db` to write it inside a transaction, so the event and the change it
 * describes land together or not at all.
 */
const listeners = new Set<(type: string) => void>();
/** Told the type of every event this process records (the cooler sweep runs when an approval is decided, EX0F). */
export function onRecorded(fn: (type: string) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export async function record(e: EngineEvent, db?: Queryable): Promise<{ recorded: boolean; id: number | null }> {
  const type = str(e.event_type, 64);
  if (!type || !TYPE.test(type)) throw new EventError('event_type is required: letters, digits and underscores, 3 to 64 characters, starting with a letter.');
  const subject = str(e.subject_id, 300);
  if (!subject) throw new EventError('subject_id is required: the id of the thing the event is about.');
  let at: string | null = null;
  if (e.at != null && e.at !== '') {
    const d = new Date(String(e.at));
    if (Number.isNaN(d.getTime())) throw new EventError('at must be an ISO 8601 time, or left out for now.');
    at = d.toISOString();
  }
  if (e.detail != null && (typeof e.detail !== 'object' || Array.isArray(e.detail))) throw new EventError('detail must be an object.');
  if (customerCheck) customerCheck(e);
  const run = db ? (text: string, values: unknown[]) => db.query<{ id: string }>(text, values) : (text: string, values: unknown[]) => query<{ id: string }>(text, values);
  const r = await run(
    `INSERT INTO engine_events (event_type, at, subject_id, lane, actor, source_ref, detail, dedupe_key)
     VALUES ($1, coalesce($2::timestamptz, now()), $3, $4, $5, $6, $7::jsonb, $8)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [type, at, subject, str(e.lane, 80), str(e.actor, 200), str(e.source_ref, 1000), JSON.stringify(e.detail ?? {}), str(e.dedupe_key, 300)],
  );
  if (!r.rows.length) return { recorded: false, id: null };
  for (const fn of listeners) fn(type);
  return { recorded: true, id: Number(r.rows[0].id) };
}

/**
 * Writes `lane_blocker_cleared` once for every loop a lane names in
 * blocked_by that is now Closed. Dated by the loop's own last write, which is
 * its close; `detail.observed_at` is when this sweep first saw it. Lane health
 * stays a read: this runs on its own timer, and after a lane_health call only
 * so the event is there by the time somebody asks.
 */
export async function sweepClearedBlockers(): Promise<number> {
  const rows = (
    await query<{ lane_id: string; loop_id: string; owner: string | null; what: string; closed_at: string }>(
      `WITH named AS (
         SELECT lane_id, unnest(blocked_by) AS loop_id FROM engine_lane_profiles WHERE cardinality(blocked_by) > 0
       ), latest AS (
         SELECT DISTINCT ON (fields->>'loop_id') fields->>'loop_id' AS loop_id, coalesce(fields->>'Status', '') AS status,
                builder_id AS owner, left(coalesce(fields->>'What', ''), 160) AS what, updated_at
           FROM engine_loops WHERE fields->>'loop_id' IN (SELECT loop_id FROM named)
          ORDER BY fields->>'loop_id', updated_at DESC
       )
       SELECT n.lane_id, n.loop_id, l.owner, l.what, l.updated_at AS closed_at
         FROM named n JOIN latest l USING (loop_id)
        WHERE lower(l.status) = 'closed'
          AND NOT EXISTS (SELECT 1 FROM engine_events e WHERE e.dedupe_key = 'lane_blocker_cleared:' || n.lane_id || ':' || n.loop_id)`,
    )
  ).rows;
  let n = 0;
  for (const b of rows) {
    const r = await record({
      event_type: 'lane_blocker_cleared',
      at: new Date(b.closed_at).toISOString(),
      subject_id: `${b.lane_id}:${b.loop_id}`,
      lane: b.lane_id,
      actor: 'the dashboard (blocker sweep)',
      source_ref: `https://dashboard.bhanetwork.org/open-loops/${b.loop_id}`,
      detail: { loop_id: b.loop_id, owner: b.owner, what: b.what, observed_at: new Date().toISOString() },
      dedupe_key: `lane_blocker_cleared:${b.lane_id}:${b.loop_id}`,
    });
    if (r.recorded) n++;
  }
  return n;
}

const SWEEP_MS = 5 * 60_000;

export function startSweeping(): void {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    sweepClearedBlockers()
      .then((n) => {
        if (n) console.log(`[engine-events] ${n} lane_blocker_cleared written`);
      })
      .catch((e) => console.error(`[engine-events] blocker sweep failed: ${(e as Error).message}`))
      .finally(() => {
        busy = false;
      });
  };
  setTimeout(tick, 90_000).unref();
  timers.every(() => (timers.beat('lane blocker sweep'), tick()), SWEEP_MS).unref();
}
