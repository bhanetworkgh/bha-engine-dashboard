/**
 * The drain lane's Research Twin rules on the Engine (9 Dec 2026, Destiny — Jason in #bha-loop-updates,
 * C0CJUTHBBH8 1796729050.827769, LOOP-1795555659627-H5VJ, Jegan's receipt 5 EV-1796729298486-MF8Y).
 *
 * Jason accepted two of Jegan's five cards, for Tray A only:
 *   R-DRAIN-2 slow drain: baseline 173,000 ms (median of the 27 Nov stopwatch drains 170/173/179 s),
 *     window 270,000 ms; open when a day's median drain of normal cycles is over 1.25 x the baseline,
 *     closed when a day's median is back under 1.1 x.
 *   R-DRAIN-5 missed drain: Tray A's wet_loop runs once a day at 17:00 (24 h interval); a cycle is late
 *     when no drain_cycle row has landed by the deadline.
 * R-DRAIN-1, 3 and 4 (receipt 5, EV-1796729298486-MF8Y) were held until the 3 min vs 5 min drain step was
 * settled (180 s, Jegan and Kavin, 9 Dec); Jason accepted them as written on 9 Dec (C0CJUTHBBH8, 14:06 UTC),
 * with one arm condition: they arm and operate only while program fdbc4719 is enabled, and while it is
 * disabled they stay dormant (no drain rows are expected). They are present now. Tray B is pending
 * measurement: no baseline is generalised to it.
 *
 * Jason's contract: each rule reads either "rule present, program disabled" or "rule and program both live
 * and firing", and counts as operational only once program fdbc4719 is enabled and several days of 17:00
 * drain rows show no false alarm. So nothing here opens a Research Twin job: the rules are read, at read
 * time, from the drain rows vFarm already sends (`history.sections.drain_cycles`) and the program's state
 * (`history.sections.automations`, one row per program with `enabled`). Until vFarm sends the program's
 * state the rules say so, and R-DRAIN-5 never arms.
 *
 * The R-DRAIN-5 deadline: the program starts at 17:00 and drains last (valve 4 min, wait 10 min, drain
 * 3 min, 1,020 s in all, Jegan's 8 Dec read of the automation), so "17:00 + window" read literally falls
 * before the drain step even starts and would call every day late. The deadline is 17:00 + the program's
 * run + the window. A change to any number here is an edit to RULE and a BUILD_LOG line.
 *
 * 23 Dec 2026 (LOOP-1797431226263-Q34J): `actual_duration_ms` is how long the drain relay was held on, which is
 * the program's step, not the time the water took to leave. The 173 s above is a stopwatch time to an empty
 * tray, so every normal run read 1.74 x slow. The program that runs (fdbc4719) drains for 300 s, so Tray A's
 * baseline is 300 s, the window is the step plus the Pi's default 60 s grace, and the run is 4 + 10 + 5 min.
 * What this cannot see: a drain that empties slowly. The timer closes the valve at 300 s and the safety stop at
 * 360 s, both under the 375 s this rule opens at; that needs a level signal or a stopwatch time.
 */
import { query, type Queryable } from './pg';

export const RULE = {
  farm_id: '21dde23e-f7f6-46bc-9b54-e97fabaaafd7',
  program_prefix: 'fdbc4719',
  timezone: 'Asia/Kolkata',
  accepted: { by: 'Jason Bays', at: '2026-12-08', source: 'https://bayshorizonnetwork.slack.com/archives/C0CJUTHBBH8/p1796729050827769', loop: 'LOOP-1795555659627-H5VJ', evidence: 'EV-1796729298486-MF8Y' },
  trays: [
    { label: 'Tray A', tray: 'Sub Location A', baseline_ms: 300_000, window_ms: 360_000, schedule: '17:00', interval_h: 24, program_run_ms: 1_140_000 },
    { label: 'Tray B', tray: null, pending: 'pending measurement: Tray B has not been stopwatch-timed, so it has no baseline and no rule' },
  ],
  drift_open: 1.25,
  drift_close: 1.1,
  days: 7,
  /** Accepted 9 Dec 2026 as written on receipt 5; they arm only while the program is enabled. */
  present: [
    { id: 'R-DRAIN-1', name: 'Safety timer trips', open_when: '2 safety-timer closes on one tray in 24 h, or 3 in 7 days', close_when: '3 normal cycles in a row after the last trip' },
    { id: 'R-DRAIN-3', name: 'Relay not confirmed', open_when: '2 relay-not-confirmed closes on one tray in 7 days', close_when: '3 cycles in a row with the relay confirmed' },
    { id: 'R-DRAIN-4', name: 'Agent crash around a cycle', open_when: '2 agent-crash closes on one tray in 7 days', close_when: '7 days with no agent-crash close' },
  ],
  present_accepted: { by: 'Jason Bays', at: '2026-12-09', source: 'https://bayshorizonnetwork.slack.com/archives/C0CJUTHBBH8/p1796729050827769', evidence: 'EV-1796729298486-MF8Y' },
  arm_condition: 'program enabled',
} as const;

/**
 * LOOP-1797431247466-K8U0 (16 Dec 2026): who owns each drain rule, as a record and not as a name in a message.
 * Destiny owns every drain-class rule (scope on the loop's decision_log). A rule with no owner here is never
 * nudged to a guess: `ownerNudge` answers `no_owner` and the caller escalates to Destiny and Jason.
 */
export const OWNERS: Record<string, { user_id: string; name: string }> = {
  'R-DRAIN-1': { user_id: 'U0AEW3TBYH1', name: 'Destiny' },
  'R-DRAIN-2': { user_id: 'U0AEW3TBYH1', name: 'Destiny' },
  'R-DRAIN-3': { user_id: 'U0AEW3TBYH1', name: 'Destiny' },
  'R-DRAIN-4': { user_id: 'U0AEW3TBYH1', name: 'Destiny' },
  'R-DRAIN-5': { user_id: 'U0AEW3TBYH1', name: 'Destiny' },
};
const ESCALATE = ['U0AEW3TBYH1', 'U0A9V97949F'];

/** The one nudge for an open rule: routed to its recorded owner, only what the rule itself says, no manual override. */
export function ownerNudge(ruleId: string, rule: { open?: boolean; open_since?: string | null; open_when?: string; close_when?: string } | null | undefined) {
  const owner = OWNERS[ruleId];
  if (!owner) return { routed: false as const, reason: 'no_owner' as const, escalate_to: ESCALATE, text: `${ruleId} is open and has no owner on record. Someone needs to be named as its owner.` };
  if (!rule || !rule.open) return { routed: false as const, reason: 'not_open' as const, owner_user_id: owner.user_id };
  const since = rule.open_since ? ` since ${rule.open_since}` : '';
  return {
    routed: true as const,
    reason: 'open' as const,
    owner_user_id: owner.user_id,
    recipients: [owner.user_id],
    text: `${ruleId} is open${since}. It opened because ${rule.open_when ?? 'its rule was met'}. It closes when ${rule.close_when ?? 'its rule clears'}.`,
  };
}

export interface DrainRow { at: string; tray: string | null; status: string | null; actual_duration_ms: number | null; opened_at: string | null; failure_reason?: string | null; safety_timer_tripped?: boolean | null; relay_confirmed?: boolean | null }
export type ProgramState = { state: 'not_sent' } | { state: 'enabled' | 'disabled'; program_id: string; read_at: string | null };

/** Pure: the local calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function localDay(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** Pure: the UTC instant of a local wall time (YYYY-MM-DD, HH:MM) in a time zone. */
export function zonedInstant(day: string, hhmm: string, tz: string): number {
  const [y, mo, d] = day.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asLocal = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
  return guess - (asLocal - guess);
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Pure: R-DRAIN-2 over one tray's rows. Days are walked oldest first so open and close keep their hysteresis. */
export function slowDrain(rows: DrainRow[], baselineMs: number, tz: string, now: number, days = RULE.days) {
  const since = now - days * 86_400_000;
  const byDay = new Map<string, number[]>();
  for (const r of rows) {
    const t = Date.parse(r.at);
    if (!(t >= since) || r.status !== 'ok' || typeof r.actual_duration_ms !== 'number') continue;
    const d = localDay(t, tz);
    byDay.set(d, [...(byDay.get(d) ?? []), r.actual_duration_ms]);
  }
  const daysOut = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, xs]) => ({ day, cycles: xs.length, median_ms: median(xs), ratio: Math.round((median(xs) / baselineMs) * 100) / 100 }));
  let open = false;
  let since_day: string | null = null;
  for (const d of daysOut) {
    if (!open && d.median_ms > RULE.drift_open * baselineMs) { open = true; since_day = d.day; }
    else if (open && d.median_ms < RULE.drift_close * baselineMs) { open = false; since_day = null; }
  }
  return { open, open_since: since_day, days: daysOut, open_when: `a day's median normal drain is over ${RULE.drift_open} x ${baselineMs} ms`, close_when: `a day's median is back under ${RULE.drift_close} x ${baselineMs} ms` };
}

/** Pure: R-DRAIN-5 over one tray's rows, for each scheduled day in the window whose deadline has passed. */
export function missedDrain(rows: DrainRow[], t: { schedule: string; program_run_ms: number; window_ms: number }, tz: string, now: number, days = RULE.days) {
  const out: Array<{ day: string; due_at: string; late_after: string; drained: boolean }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = localDay(now - i * 86_400_000, tz);
    const due = zonedInstant(day, t.schedule, tz);
    const late = due + t.program_run_ms + t.window_ms;
    if (late > now) continue;
    const drained = rows.some((r) => { const at = Date.parse(r.opened_at ?? r.at); return at >= due && at <= late; });
    out.push({ day, due_at: new Date(due).toISOString(), late_after: new Date(late).toISOString(), drained });
  }
  return out;
}

/** Pure: the newest automations row for the program, as the program's state. */
export function programState(rows: Array<{ source_id: string; row: Record<string, unknown> }>, prefix: string): ProgramState {
  const hit = rows.find((r) => String(r.source_id).startsWith(prefix) || String(r.row.id ?? r.row.program_id ?? '').startsWith(prefix));
  if (!hit || typeof hit.row.enabled !== 'boolean') return { state: 'not_sent' };
  return { state: hit.row.enabled ? 'enabled' : 'disabled', program_id: String(hit.row.id ?? hit.row.program_id ?? hit.source_id), read_at: typeof hit.row.updated_at === 'string' ? hit.row.updated_at : typeof hit.row.at === 'string' ? hit.row.at : null };
}


const DAY = 86_400_000;
const when = (r: DrainRow) => Date.parse(r.opened_at ?? r.at);
const isTrip = (r: DrainRow) => r.failure_reason === 'safety_timer_trip' || r.safety_timer_tripped === true;
const isNoRelay = (r: DrainRow) => r.failure_reason === 'relay_no_confirm' || r.relay_confirmed === false;
const isCrash = (r: DrainRow) => r.failure_reason === 'agent_crash';
/** Rows of one tray, oldest first, up to now. */
const sorted = (rows: DrainRow[], now: number) => rows.filter((r) => when(r) <= now).sort((a, b) => when(a) - when(b));
/** How many cycles in a row, newest back, since the last event, are normal for this rule. */
const normalRunAfter = (rs: DrainRow[], isEvent: (r: DrainRow) => boolean, isNormal: (r: DrainRow) => boolean) => {
  let n = 0;
  for (let i = rs.length - 1; i >= 0 && !isEvent(rs[i]) && isNormal(rs[i]); i--) n++;
  return n;
};

/** Pure: R-DRAIN-1 over one tray's rows (receipt 5: 2 trips in 24 h or 3 in 7 days; closes on 3 normal cycles in a row). */
export function safetyTimerTrips(rows: DrainRow[], now: number) {
  const rs = sorted(rows, now);
  const trips = rs.filter(isTrip);
  const in24 = trips.filter((r) => when(r) > now - DAY).length;
  const in7 = trips.filter((r) => when(r) > now - 7 * DAY).length;
  const normal = normalRunAfter(rs, isTrip, (r) => r.status === 'ok' && !isTrip(r));
  const tripped = in24 >= 2 || in7 >= 3;
  return { open: tripped && normal < 3, trips_24h: in24, trips_7d: in7, normal_cycles_since_last_trip: normal };
}

/** Pure: R-DRAIN-3 over one tray's rows (2 relay-not-confirmed closes in 7 days; closes on 3 confirmed cycles in a row). */
export function relayNotConfirmed(rows: DrainRow[], now: number) {
  const rs = sorted(rows, now);
  const events = rs.filter(isNoRelay).filter((r) => when(r) > now - 7 * DAY).length;
  const confirmed = normalRunAfter(rs, isNoRelay, (r) => r.relay_confirmed === true);
  return { open: events >= 2 && confirmed < 3, events_7d: events, confirmed_cycles_since_last: confirmed };
}

/** Pure: R-DRAIN-4 over one tray's rows (2 agent-crash closes in 7 days; closes after 7 days with none). */
export function agentCrashes(rows: DrainRow[], now: number) {
  const crashes = sorted(rows, now).filter(isCrash).filter((r) => when(r) > now - 7 * DAY).length;
  return { open: crashes >= 2, crashes_7d: crashes };
}


/** R-DRAIN-1, 3 and 4 for one tray: read only while the program is enabled; otherwise present and dormant (Jason, 9 Dec). */
function armedRules(mine: DrainRow[], program: ProgramState, now: number) {
  const armed = program.state === 'enabled';
  const why = program.state === 'disabled' ? 'the program is disabled, so no drain rows are expected and the rule is dormant' : 'vFarm does not send the program\'s enabled state yet, so the rule stays dormant';
  const def = (id: 'R-DRAIN-1' | 'R-DRAIN-3' | 'R-DRAIN-4') => RULE.present.find((p) => p.id === id)!;
  const wrap = <T extends object>(id: 'R-DRAIN-1' | 'R-DRAIN-3' | 'R-DRAIN-4', name: string, read: () => T) => ({
    name,
    armed,
    arm_condition: RULE.arm_condition,
    open_when: def(id).open_when,
    close_when: def(id).close_when,
    ...(armed ? read() : { open: false as const, not_armed_because: why }),
  });
  return {
    'R-DRAIN-1': wrap('R-DRAIN-1', 'Safety timer trips', () => safetyTimerTrips(mine, now)),
    'R-DRAIN-3': wrap('R-DRAIN-3', 'Relay not confirmed', () => relayNotConfirmed(mine, now)),
    'R-DRAIN-4': wrap('R-DRAIN-4', 'Agent crash around a cycle', () => agentCrashes(mine, now)),
  };
}

/** Pure: the whole answer from the rows. */
export function evaluate(rows: DrainRow[], program: ProgramState, now: number) {
  const tz = RULE.timezone;
  const programWords = program.state === 'enabled' ? 'enabled' : program.state === 'disabled' ? 'disabled' : 'not sent by vFarm yet';
  const trays = RULE.trays.map((t) => {
    if (!('baseline_ms' in t)) return { label: t.label, status: 'pending_measurement', note: t.pending };
    const mine = rows.filter((r) => r.tray === t.tray);
    const lastAt = mine.reduce<number | null>((m, r) => { const x = Date.parse(r.at); return m === null || x > m ? x : m; }, null);
    const missed = program.state === 'enabled' ? missedDrain(mine, t, tz, now) : [];
    const firing = program.state === 'enabled' && missed.length > 0 && missed[missed.length - 1].drained;
    const status = program.state === 'enabled' ? (firing ? 'live_and_firing' : 'live_not_firing') : program.state === 'disabled' ? 'present_program_disabled' : 'present_program_state_not_sent';
    const late = missed.filter((m) => !m.drained);
    const onTimeRun = (() => { let n = 0; for (let i = missed.length - 1; i >= 0 && missed[i].drained; i--) n++; return n; })();
    return {
      label: t.label,
      tray: t.tray,
      status,
      program: programWords,
      operational: false as const,
      operational_when: 'program fdbc4719 enabled and several days of 17:00 drain rows with no false alarm (Jason, 8 Dec)',
      drain_rows: mine.length,
      last_drain_at: lastAt === null ? null : new Date(lastAt).toISOString(),
      rules: {
        ...armedRules(mine, program, now),
        'R-DRAIN-2': { name: 'Slow drain', owner: OWNERS['R-DRAIN-2'], baseline_ms: t.baseline_ms, window_ms: t.window_ms, ...slowDrain(mine, t.baseline_ms, tz, now) },
        'R-DRAIN-5': {
          name: 'Missed drain',
          owner: OWNERS['R-DRAIN-5'],
          schedule: `${t.schedule} ${tz}, every ${t.interval_h} h`,
          late_when: `no drain_cycle row by ${t.schedule} + the program's run (${t.program_run_ms / 1000} s) + the window (${t.window_ms / 1000} s)`,
          armed: program.state === 'enabled',
          ...(program.state === 'enabled'
            ? { days: missed, late_days: late.map((m) => m.day), on_time_streak_days: onTimeRun }
            : { not_armed_because: program.state === 'disabled' ? 'the program is disabled, so no scheduled drain is due' : 'vFarm does not send the program\'s enabled state yet, so a missed drain cannot be told from a switched-off program' }),
        },
      },
    };
  });
  return {
    schema: 'vfarm.drain_rules.v1',
    as_of: new Date(now).toISOString(),
    farm_id: RULE.farm_id,
    accepted: RULE.accepted,
    program: { id_prefix: RULE.program_prefix, ...program, words: programWords },
    trays,
    held: [] as Array<{ id: string; name: string; status: string; why: string }>,
    present: RULE.present.map((p) => ({ ...p, status: program.state === 'enabled' ? 'present_armed' : 'present_dormant', arm_condition: RULE.arm_condition, accepted: RULE.present_accepted })),
    opens_research: false,
    note: 'Read from the drain rows and the program state vFarm sends; nothing here opens a Research Twin job until a rule is operational.',
  };
}

/** The read: rows from engine_vfarm_history. */
export async function read(db: Queryable = { query }, now = Date.now()) {
  const [cyc, auto] = await Promise.all([
    db.query<{ row: Record<string, unknown> }>(
      `SELECT row FROM engine_vfarm_history WHERE section = 'drain_cycles' AND farm_id = $1 AND gone_at IS NULL AND synthetic = false AND at >= now() - interval '30 days' ORDER BY at`,
      [RULE.farm_id],
    ),
    db.query<{ source_id: string; row: Record<string, unknown> }>(
      `SELECT source_id, row FROM engine_vfarm_history WHERE section = 'automations' AND farm_id = $1 AND gone_at IS NULL ORDER BY updated_at DESC`,
      [RULE.farm_id],
    ),
  ]);
  const rows: DrainRow[] = cyc.rows.map(({ row: r }) => ({
    at: String(r.at ?? r.opened_at ?? ''),
    tray: typeof r.tray === 'string' ? r.tray : null,
    status: typeof r.status === 'string' ? r.status : null,
    actual_duration_ms: typeof r.actual_duration_ms === 'number' ? r.actual_duration_ms : null,
    opened_at: typeof r.opened_at === 'string' ? r.opened_at : null,
    failure_reason: typeof r.failure_reason === 'string' ? r.failure_reason : null,
    safety_timer_tripped: typeof r.safety_timer_tripped === 'boolean' ? r.safety_timer_tripped : null,
    relay_confirmed: typeof r.relay_confirmed === 'boolean' ? r.relay_confirmed : null,
  }));
  return evaluate(rows, programState(auto.rows, RULE.program_prefix), now);
}
